/**
 * The agents a paired computer can run: finding them and their sign-in state
 * (only from each agent's own status command, never from its files), the
 * headless command for a job with its containment, and the mapping of each
 * agent's event stream to the protocol's steps.
 */
import { spawn } from 'child_process';
import path from 'path';

export type AgentId = 'claude-code' | 'codex' | 'cursor' | 'antigravity';
export interface AgentInfo { id: AgentId; version: string; signedIn: boolean | null }
export type Step = { kind: 'text'; text: string } | { kind: 'tool'; verb: string; detail: string };
export type ErrorCode = 'agent_missing' | 'agent_signed_out' | 'agent_limit' | 'agent_failed' | 'git_failed' | 'patch_too_big' | 'busy' | 'timeout' | 'internal';

export const ANTIGRAVITY_MIN = '1.6.4';

/** Claude Code's `blockReadsOutsideWorkingDirectories` (what keeps Read, Grep and Glob inside the job) arrived in this version. */
export const CLAUDE_MIN = '2.1.257';

interface Tool { id: AgentId; bin: string; version: string[]; status: string[] }
const TOOLS: Tool[] = [
  { id: 'claude-code', bin: 'claude', version: ['--version'], status: ['auth', 'status'] },
  { id: 'codex', bin: 'codex', version: ['--version'], status: ['login', 'status'] },
  { id: 'antigravity', bin: 'agy', version: ['--version'], status: ['login', '--status'] },
  { id: 'cursor', bin: 'cursor-agent', version: ['--version'], status: ['status'] },
];

/** The environment an agent gets: the person's own, minus git's config variables and Radial's. */
export function agentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!/^GIT_CONFIG_/.test(k) && !/^RADIAL_/.test(k)) out[k] = v;
  return out;
}

export interface Ran { code: number | null; stdout: string; timedOut: boolean; missing: boolean }
/** Runs a command to completion with a time limit, with no stdin. */
export function runShort(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 10000): Promise<Ran> {
  return new Promise((resolve) => {
    let out = '', done = false;
    const finish = (r: Ran) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let child: ReturnType<typeof spawn>;
    try { child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return resolve({ code: null, stdout: '', timedOut: false, missing: true }); }
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish({ code: null, stdout: out, timedOut: true, missing: false }); }, timeoutMs);
    child.stdout!.on('data', (d: Buffer) => { if (out.length < 20000) out += d.toString(); });
    child.stderr!.on('data', (d: Buffer) => { if (out.length < 20000) out += d.toString(); });
    child.on('error', (e: NodeJS.ErrnoException) => finish({ code: null, stdout: out, timedOut: false, missing: e.code === 'ENOENT' }));
    child.on('close', (code) => finish({ code, stdout: out, timedOut: false, missing: false }));
  });
}

/** A signed-in answer from a status command: false for a non-zero exit or "not logged in", true for a zero exit that doesn't say so, null when it can't tell. */
export function signedInFrom(id: AgentId, r: Ran): boolean | null {
  if (r.missing || r.timedOut) return null;
  const text = r.stdout.trim();
  if (id === 'antigravity') return r.code === 0 && /^Signed in(?: as [^\r\n]+)? \(Google OAuth(?:,[^\r\n)]*)?\)\.?$/im.test(text);
  if (id === 'claude-code') {
    try { const j = JSON.parse(text) as { loggedIn?: unknown }; if (typeof j.loggedIn === 'boolean') return j.loggedIn; } catch { /* not JSON: the exit code and words below */ }
  }
  if (/not (logged|signed) in|no (active )?(login|session|credentials)|unauthenticated/i.test(text)) return false;
  if (r.code === 0) return true;
  return r.code === null ? null : false;
}

/** The agents found on this machine, with the version and the sign-in state each one's own commands report. */
export async function detectAgents(env: NodeJS.ProcessEnv): Promise<AgentInfo[]> {
  const e = agentEnv(env);
  const found = await Promise.all(TOOLS.map(async (t): Promise<AgentInfo | null> => {
    const env = t.id === 'antigravity' ? googleEnv(e) : e;
    const v = await runShort(t.bin, t.version, env);
    const version = /\d+\.\d+\.\d+/.exec(v.stdout)?.[0];
    if (v.missing || v.code !== 0 || !version) return null;
    if (t.id === 'antigravity' && !versionAtLeast(version, ANTIGRAVITY_MIN)) return null;
    return { id: t.id, version, signedIn: signedInFrom(t.id, await runShort(t.bin, t.status, env)) };
  }));
  return found.filter((a): a is AgentInfo => !!a);
}

export const binOf = (id: AgentId): string => TOOLS.find((t) => t.id === id)!.bin;
export const versionAtLeast = (have: string, need: string): boolean => {
  const a = have.split('.').map(Number), b = need.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); }
  return true;
};

export interface JobSpec { cwd: string; attachments: string; model: string | null; instructions: string; prompt: string; maxTurns: number;
  /** A private temp folder for this job, outside the checkout (Codex only: /tmp and $TMPDIR are closed to it). */
  tmp?: string }
export interface Launch { bin: string; args: string[]; stdin: string; env?: Record<string, string> }

/**
 * Claude Code, held to the job's folder: the file tools only (no Bash, because
 * its sandbox limits writes but not reads, so a shell could read the person's
 * files), their rules scoped to the checkout, the attachments readable and not
 * writable, reads outside the working directories refused, the person's own
 * settings and nothing a repository adds.
 */
export function claudeLaunch(j: JobSpec): Launch {
  const att = j.attachments.replace(/\\/g, '/').replace(/^\/+/, '');
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--permission-mode', 'dontAsk',
    '--tools', 'Read,Edit,Write,Glob,Grep',
    '--allowedTools', 'Read(./**)', 'Edit(./**)', 'Write(./**)', 'Glob(./**)', 'Grep(./**)', `Read(//${att}/**)`,
    '--setting-sources', 'user', '--strict-mcp-config',
    '--settings', JSON.stringify({ permissions: { blockReadsOutsideWorkingDirectories: true } }),
    '--max-turns', String(j.maxTurns)];
  if (j.model) args.push('--model', j.model);
  if (j.instructions) args.push('--append-system-prompt', j.instructions);
  args.push('--add-dir', j.attachments);
  return { bin: 'claude', args, stdin: j.prompt };
}

/** Codex: its workspace-write sandbox with the network off, the folder as its root, no session saved, no rules files read. */
export function codexLaunch(j: JobSpec): Launch {
  const args = ['exec', '--json', '--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=false', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true', ...(j.tmp ? ['-c', `sandbox_workspace_write.writable_roots=[${JSON.stringify(j.tmp)}]`] : []), '--ephemeral', '--skip-git-repo-check', '--ignore-rules', '-C', j.cwd];
  if (j.model) args.push('-m', j.model);
  args.push('-');
  return { bin: 'codex', args, stdin: j.instructions ? `${j.instructions}\n\n${j.prompt}` : j.prompt, ...(j.tmp ? { env: { TMPDIR: j.tmp } } : {}) };
}

/** Start outside the checkout so a site's own agent settings, hooks and plugins
 * do not become the user's workspace configuration. Only the checkout can be
 * edited. Never put the request or its instructions on the command line. */
export function antigravityLaunch(j: JobSpec): Launch {
  const permissions = {
    allow: [`read_file(${j.cwd})`, `write_file(${j.cwd})`, `read_file(${j.attachments})`],
    deny: ['command(*)', 'mcp(*)', 'read_url(*)', 'download_url(*)', 'execute_url(*)', `write_file(${j.attachments})`,
      `write_file(${path.join(j.cwd, '.git')})`, `read_file(${path.join(j.cwd, '.git')})`],
  };
  const args = ['--no-server', '--disable-slash-commands', '--sandbox', '--mode', 'accept-edits',
    '--settings', JSON.stringify({ allowNonWorkspaceAccess: false, permissions }), '--input-format', 'stream-json', '--output-format', 'stream-json', '-p', ''];
  const content = [`Work only in ${j.cwd}. Use absolute paths and built-in file tools. Do not run commands. Attachments in ${j.attachments} are read-only.`, j.instructions, j.prompt].join('\n\n');
  return { bin: 'agy', args, stdin: JSON.stringify({ event: 'user', message: { content } }) + '\n' };
}

/** No API key or alternate provider when a device was chosen for its Google sign-in. */
export function googleEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => /^(PATH|HOME|USER|LOGNAME|LANG|LC_\w+|TMPDIR|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|SYSTEMROOT|APPDATA|LOCALAPPDATA|USERPROFILE|TEMP|TMP)$/i.test(k)));
}

/** Only the terminal result is the answer. Never relay tool arguments, reasoning or raw provider errors. */
export function parseAntigravity(line: string, n: Names): Parsed | null {
  let event;
  try { event = JSON.parse(line); } catch { return null; }
  if (event?.event !== 'result') return null;
  const result = event.result;
  if (result?.status === 'SUCCESS' && typeof result.response === 'string') {
    return { steps: [], final: clean(result.response, n), end: true };
  }
  const error = typeof result?.error === 'string' ? result.error : '';
  if (LIMIT.test(error)) return { steps: [], error: { code: 'agent_limit', message: 'Antigravity has reached its usage limit for now.' } };
  if (/sign[ -]?in|login|unauthenticated|authentication/i.test(error)) return { steps: [], error: { code: 'agent_signed_out', message: 'Sign in to Antigravity on this computer, then try again.' } };
  return { steps: [], error: { code: 'agent_failed', message: 'Antigravity did not finish this request.' } };
}

/** What a line of an agent's output means for the job. */
export interface Parsed { steps: Step[]; final?: string; end?: boolean; error?: { code: ErrorCode; message: string } }

export interface Names {
  /** The job's folder, which holds the checkout and the attachments. */
  root: string;
  /** The agent's working directory: paths in steps are relative to it. */
  cwd: string;
  attachments: string;
  /** Strings that must never appear in what leaves this computer. */
  secrets: string[];
}

const LIMIT = /usage limit|rate.?limit|quota|limit reached|too many requests|billing|out of credits|credit balance/i;
const SIGNED_OUT = /not logged in|please (run )?\/?login|log ?in again|authentication[_ ]failed|invalid api key|unauthori[sz]ed|sign in/i;

/** Removes anything that must not leave: known secrets, token-shaped strings, and the job's own absolute paths. */
export function clean(text: string, n: Names): string {
  let t = text;
  for (const s of n.secrets) if (s && s.length >= 8) t = t.split(s).join('…');
  t = t.replace(/\b(?:gh[pousr]_|github_pat_|rdt_|sk-ant-|sk-)[A-Za-z0-9_-]{16,}/g, '…').replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 …').replace(/x-access-token:[^\s@'"]+/g, 'x-access-token:…');
  for (const [dir, to] of [[n.attachments + path.sep, ''], [n.attachments, 'attachments'], [n.cwd + path.sep, ''], [n.cwd, '.'], [n.root, '…']] as const) if (dir.length > 1) t = t.split(dir).join(to);
  return t;
}

/** A path as the step shows it: relative to the folder, an attachment by its name, anything else by its last part. */
export function showPath(p: string, n: Names): string {
  if (!p) return '';
  if (!path.isAbsolute(p)) return p.split(path.sep).join('/');
  const rel = path.relative(n.cwd, p);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  if (rel === '') return '.';
  return path.basename(p);
}

const short = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
export const tool = (verb: string, detail: string, n: Names): Step => ({ kind: 'tool', verb, detail: short(clean(detail, n).replace(/\s+/g, ' ').trim(), 120) });
const text = (s: string, n: Names): Step => ({ kind: 'text', text: short(clean(s, n), 4000) });

/** A Claude Code tool call as a step. */
export function claudeStep(name: string, input: Record<string, unknown>, n: Names): Step {
  const s = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '');
  switch (name) {
    case 'Read': return tool('Read', showPath(s('file_path'), n), n);
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return tool('Edited', showPath(s('file_path') || s('notebook_path'), n), n);
    case 'Write': return tool('Wrote', showPath(s('file_path'), n), n);
    case 'Bash': return tool('Ran', s('command'), n);
    case 'Grep': return tool('Searched', s('pattern'), n);
    case 'WebSearch': return tool('Searched', s('query'), n);
    case 'Glob': return tool('Looked in', showPath(s('path'), n) || s('pattern'), n);
    case 'TodoWrite': case 'ExitPlanMode': case 'Task': return tool('Planned', '', n);
    default: return tool(name, '', n);
  }
}

/** One line of `claude -p --output-format stream-json`. */
export function parseClaude(line: string, n: Names): Parsed | null {
  let ev: Record<string, any>;
  try { ev = JSON.parse(line); } catch { return null; }
  if (!ev || typeof ev !== 'object') return null;
  if (ev.type === 'assistant') {
    const out: Parsed = { steps: [] };
    for (const c of (ev.message?.content as Array<Record<string, any>>) || []) {
      if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) out.steps.push(text(c.text, n));
      else if (c.type === 'tool_use' && typeof c.name === 'string') out.steps.push(claudeStep(c.name, c.input || {}, n));
    }
    const err = typeof ev.error === 'string' ? ev.error : '';
    if (err) out.error = claudeError(err);
    return out;
  }
  if (ev.type === 'rate_limit_event' && ev.rate_limit_info?.status === 'rejected') return { steps: [], error: { code: 'agent_limit', message: 'Your Claude Code plan has reached its limit for now.' } };
  if (ev.type === 'result') {
    const final = typeof ev.result === 'string' ? ev.result : '';
    if (ev.is_error) {
      const e = claudeError(typeof ev.error === 'string' ? ev.error : '', final);
      return { steps: [], end: true, final, error: e };
    }
    if (typeof ev.subtype === 'string' && ev.subtype.startsWith('error')) return { steps: [], end: true, final, error: ev.subtype === 'error_max_turns' ? undefined : { code: 'agent_failed', message: 'Claude Code stopped before it finished.' } };
    return { steps: [], end: true, final };
  }
  return { steps: [] };
}
function claudeError(kind: string, message = ''): { code: ErrorCode; message: string } {
  if (kind === 'authentication_failed' || SIGNED_OUT.test(message)) return { code: 'agent_signed_out', message: 'Claude Code is signed out on this computer. Sign in to it, then try again.' };
  if (kind === 'rate_limit' || kind === 'billing_error' || LIMIT.test(message)) return { code: 'agent_limit', message: 'Your Claude Code plan has reached its limit for now.' };
  return { code: 'agent_failed', message: 'Claude Code stopped with an error.' };
}

/** One line of `codex exec --json`. */
export function parseCodex(line: string, n: Names, seen: Set<string>): Parsed | null {
  let ev: Record<string, any>;
  try { ev = JSON.parse(line); } catch { return null; }
  if (!ev || typeof ev !== 'object') return null;
  const t = String(ev.type || '');
  if (t === 'turn.completed') return { steps: [], end: true };
  if (t === 'turn.failed' || t === 'error') {
    const m = String(ev.error?.message ?? ev.message ?? '');
    return { steps: [], end: t === 'turn.failed', error: LIMIT.test(m) ? { code: 'agent_limit', message: 'Your Codex plan has reached its limit for now.' } : SIGNED_OUT.test(m) ? { code: 'agent_signed_out', message: 'Codex is signed out on this computer. Sign in to it, then try again.' } : { code: 'agent_failed', message: 'Codex stopped with an error.' } };
  }
  if (t !== 'item.started' && t !== 'item.completed') return { steps: [] };
  const item = ev.item || {};
  const id = String(item.id ?? '');
  const key = `${item.type}:${id}`;
  switch (item.type) {
    case 'command_execution':
      if (id && seen.has(key)) return { steps: [] };
      if (id) seen.add(key);
      return { steps: [tool('Ran', String(item.command || ''), n)] };
    case 'file_change': {
      if (t === 'item.started') return { steps: [] };
      const verbs: Record<string, string> = { add: 'Wrote', update: 'Edited', delete: 'Deleted' };
      return { steps: ((item.changes as Array<{ path?: string; kind?: string }>) || []).map((c) => tool(verbs[String(c.kind)] || 'Edited', showPath(String(c.path || ''), n), n)) };
    }
    case 'agent_message':
      if (t === 'item.started') return { steps: [] };
      return typeof item.text === 'string' && item.text.trim() ? { steps: [text(item.text, n)], final: item.text } : { steps: [] };
    case 'web_search':
      if (id && seen.has(key)) return { steps: [] };
      if (id) seen.add(key);
      return { steps: [tool('Searched', String(item.query || ''), n)] };
    default: return { steps: [] };
  }
}
