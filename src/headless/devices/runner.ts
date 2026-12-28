/**
 * One job at a time: acknowledge it, fetch the repository into a fresh
 * checkout, run the agent in it contained to that folder, turn what the agent
 * does into steps, and send back only the change as a patch. The job's folder
 * is deleted when it ends, whatever happened.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import * as agents from './agents';
import * as gitwork from './gitwork';
import { cacheDir, sameHost } from './store';
import { plain } from './text';
import type { DeviceFile, Where } from './store';

export interface Job {
  type: 'job'; jobId: string;
  repo: { cloneUrl: string; branch?: string; baseSha: string; folder: string };
  git: { token: string; expiresAt?: string };
  agent: { id: string; model: string | null };
  prompt: string; instructions?: string;
  attachments?: { name: string; url: string; bytes?: number }[];
  limits?: { maxTurns?: number; timeoutSec?: number };
  patchUrl: string;
}

export interface RunnerDeps {
  w: Where;
  device: DeviceFile;
  /** What was last found on this machine. */
  agents(): agents.AgentInfo[];
  /** Sends a message to Radial; held until a connection is up. */
  send(message: Record<string, unknown>): void;
  /** One plain line for the person at the terminal. */
  log(line: string): void;
  fetch?: typeof fetch;
  /** Whether a job's result (or error) is still waiting to be sent. */
  pending?(jobId: string): boolean;
  /** How long a cancelled agent gets to stop before it is killed. */
  graceMs?: number;
}

/** What Radial will not take back, said to the agent: it refuses added or changed binary files, and a change that looks like a password or key. */
export const CLI_RULES = 'Do not create or change binary files (images, fonts, archives, compiled files); deleting one is fine. Do not write passwords, API keys, tokens or other credentials into any file.';

/** The longest a job may take, from its start to its result, whatever Radial asks for. */
export const MAX_JOB_SECONDS = 900;
const FINISHED_KEPT = 50;

/** What a running job needs undone when the CLI is forced out: its agent's process group, its git commands and its folder. */
const emergency = new Set<() => void>();
/** Synchronous and final: no agent, git command or job folder outlives the CLI. */
export function killAllNow(): void {
  for (const f of [...emergency]) { try { f(); } catch { /* best effort */ } }
  emergency.clear();
  gitwork.killGitNow();
}

type JobState = { cancelled: string | null; timedOut: boolean; ac: AbortController; kill: null | (() => Promise<void>) };

const KINDS: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor' };

export class Runner {
  private current: { jobId: string; cancel(reason: string): Promise<void> } | null = null;
  /** Jobs whose result has gone out; a repeat of one is not run again. */
  private finished: string[] = [];
  private d: RunnerDeps;
  constructor(d: RunnerDeps) { this.d = d; }

  get running(): string | null { return this.current ? this.current.jobId : null; }

  /** A job message: answered with an ack and run, or refused as busy. */
  handleJob(job: Job): void {
    if (!job || typeof job.jobId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(job.jobId)) return;
    if (this.current) {
      if (this.current.jobId === job.jobId) { this.d.send({ type: 'ack', jobId: job.jobId }); return; } // the same job sent again after a reconnect
      this.d.send({ type: 'error', jobId: job.jobId, code: 'busy', message: 'This computer is already running a job.' });
      return;
    }
    if (this.finished.includes(job.jobId)) {
      // Never run twice. Its one result is still queued: say so with an ack and let the queue deliver it. Already delivered: nothing to say to Radial.
      if (this.d.pending && this.d.pending(job.jobId)) this.d.send({ type: 'ack', jobId: job.jobId });
      else this.d.log(`Job ${job.jobId} already ran here, so it was not run again.`);
      return;
    }
    this.d.send({ type: 'ack', jobId: job.jobId });
    const state: JobState = { cancelled: null, timedOut: false, ac: new AbortController(), kill: null };
    const seconds = Math.min(MAX_JOB_SECONDS, Math.max(1, Number(job.limits?.timeoutSec) || MAX_JOB_SECONDS));
    const deadline = setTimeout(() => { state.timedOut = true; state.ac.abort(); if (state.kill) void state.kill(); }, seconds * 1000);
    const done = gitwork.jobSignal.run(state.ac.signal, () => this.run(job, state)).catch(() => { /* run reports its own failures */ }).finally(() => {
      clearTimeout(deadline);
      this.finished.push(job.jobId); if (this.finished.length > FINISHED_KEPT) this.finished.shift();
      if (this.current && this.current.jobId === job.jobId) this.current = null;
    });
    this.current = { jobId: job.jobId, cancel: async (reason) => { state.cancelled = reason; state.ac.abort(); if (state.kill) await state.kill(); await done; } };
  }

  /** A cancel for the running job: its whole process group is killed and the result says stopped. */
  async cancel(jobId: string, reason: string): Promise<void> {
    if (this.current && this.current.jobId === jobId) await this.current.cancel(reason);
  }

  /** Stops whatever is running (Ctrl-C, a removed device). */
  async stop(reason = 'stopped'): Promise<void> { if (this.current) await this.current.cancel(reason); }

  private fail(jobId: string, code: agents.ErrorCode, message: string): void {
    message = plain(message, 300);
    this.d.send({ type: 'error', jobId, code, message });
    this.d.log(`Failed ${jobId}: ${message}`);
  }

  private async run(job: Job, state: JobState): Promise<void> {
    const { jobId } = job;
    const secrets = [this.d.device.token, job.git?.token || ''];
    const cache = cacheDir(this.d.w);
    let root = '';
    const forced = () => { try { fs.rmSync(root || path.join(cache, 'jobs', jobId.replace(/[^A-Za-z0-9_-]/g, '_')), { recursive: true, force: true }); } catch { /* best effort */ } };
    emergency.add(forced);
    try {
      const bad = this.validate(job);
      if (bad) return this.fail(jobId, 'internal', bad);
      const found = this.d.agents().find((a) => a.id === job.agent.id);
      const label = KINDS[job.agent.id] || plain(job.agent.id, 40);
      if (job.agent.id !== 'claude-code' && job.agent.id !== 'codex' && job.agent.id !== 'antigravity') return this.fail(jobId, 'agent_failed', `${label} is not supported for jobs yet.`);
      if (!found) return this.fail(jobId, 'agent_missing', `${label} is not installed on this computer.`);
      if (found.signedIn === false) return this.fail(jobId, 'agent_signed_out', `${label} is signed out on this computer. Sign in to it, then try again.`);
      if (job.agent.id === 'claude-code' && !agents.versionAtLeast(found.version, agents.CLAUDE_MIN)) return this.fail(jobId, 'agent_failed', `Claude Code ${agents.CLAUDE_MIN} or newer is needed to keep jobs inside their folder. Update it, then try again.`);
      const google = job.agent.id === 'antigravity';
      if (google && (found.signedIn !== true || !agents.versionAtLeast(found.version, agents.ANTIGRAVITY_MIN))) return this.fail(jobId, 'agent_signed_out', 'Update Antigravity and sign in with Google on this computer.');
      this.d.log(`Started ${jobId}: ${label} on ${job.repo.cloneUrl.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '')}.`);

      // The repository: the read token is used for this fetch and then dropped.
      let mirror: string;
      try { mirror = await gitwork.ensureMirror(cache, job.repo.cloneUrl, job.repo.baseSha, job.git.token, process.env); } finally { job.git.token = ''; }
      if (state.cancelled) return this.stopped(jobId);
      if (state.timedOut) return this.fail(jobId, 'timeout', 'The job ran past its time limit.');
      const co = await gitwork.makeCheckout(cache, jobId, mirror, job.repo.baseSha, job.repo.folder, process.env);
      root = co.root;
      if (state.cancelled) return this.stopped(jobId);

      const names: agents.Names = { root: co.root, cwd: co.cwd, attachments: co.attachments, secrets };
      const saved = await this.attachments(job, co.attachments, state.ac.signal);
      if (state.cancelled) return this.stopped(jobId);
      if (state.timedOut) return this.fail(jobId, 'timeout', 'The job ran past its time limit.');
      if (typeof saved === 'string') return this.fail(jobId, 'internal', saved);

      const spec: agents.JobSpec = { cwd: co.cwd, attachments: co.attachments, model: job.agent.model || null, instructions: [job.instructions || '', CLI_RULES].filter(Boolean).join('\n\n'), prompt: (job.prompt || '').split('{attachments}').join(co.attachments), maxTurns: job.limits?.maxTurns || 40 };
      if (job.agent.id === 'codex') { spec.tmp = path.join(co.root, 'tmp'); fs.mkdirSync(spec.tmp, { mode: 0o700 }); }
      const working = google ? path.join(co.root, 'session') : co.cwd;
      if (google) {
        if (fs.realpathSync(co.cwd) !== path.resolve(fs.realpathSync(co.checkout), path.relative(co.checkout, co.cwd)) || fs.readdirSync(co.cwd, { recursive: true, withFileTypes: true }).some((entry) => entry.isSymbolicLink())) {
          return this.fail(jobId, 'agent_failed', 'Antigravity needs a site folder without symbolic links.');
        }
        if (/[()*\r\n]/.test(co.cwd + co.attachments)) return this.fail(jobId, 'agent_failed', 'Antigravity cannot scope file access to this folder.');
        fs.mkdirSync(working, { mode: 0o700 });
      }
      const launch = google ? agents.antigravityLaunch(spec) : job.agent.id === 'claude-code' ? agents.claudeLaunch(spec) : agents.codexLaunch(spec);
      const outcome = await this.agent(job, launch, working, names, state);
      if (outcome.kind === 'stopped' || state.cancelled) return this.stopped(jobId);
      if (outcome.kind === 'timeout') return this.fail(jobId, 'timeout', 'The job ran past its time limit.');
      if (outcome.kind === 'error') return this.fail(jobId, outcome.code, outcome.message);

      const final = agents.clean(outcome.final || '', names).slice(0, 8000);
      const made = await gitwork.makePatch(co, job.repo.baseSha, process.env);
      if (!made) { this.d.send({ type: 'result', jobId, outcome: 'unchanged', final, patch: null }); this.d.log(`Done ${jobId}: no changes.`); return; }
      const up = await this.upload(job, made, state.ac.signal);
      if (up) {
        if (state.cancelled) return this.stopped(jobId);
        if (state.timedOut) return this.fail(jobId, 'timeout', 'The job ran past its time limit.');
        return this.fail(jobId, 'internal', up);
      }
      this.d.send({ type: 'result', jobId, outcome: 'changed', final, patch: { sha256: made.sha256, bytes: made.patch.length, files: made.files } });
      this.d.log(`Done ${jobId}: changed ${made.files} file${made.files === 1 ? '' : 's'}.`);
    } catch (e) {
      if (state.cancelled) return this.stopped(jobId);
      if (state.timedOut) return this.fail(jobId, 'timeout', 'The job ran past its time limit.');
      if (e instanceof gitwork.JobError) return this.fail(jobId, e.code, e.message);
      this.fail(jobId, 'internal', 'Something went wrong on this computer.');
    } finally {
      emergency.delete(forced);
      job.git = { token: '' };
      const dir = root || path.join(cache, 'jobs', jobId.replace(/[^A-Za-z0-9_-]/g, '_'));
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the cache dir is the person's; a leftover is harmless */ }
    }
  }

  private stopped(jobId: string): void {
    this.d.send({ type: 'result', jobId, outcome: 'stopped', final: '', patch: null });
    this.d.log(`Stopped ${jobId}.`);
  }

  private validate(job: Job): string | null {
    if (!job.repo || !gitwork.validCloneUrl(job.repo.cloneUrl)) return 'The repository address is not a GitHub one Radial can fetch.';
    if (!gitwork.validSha(job.repo.baseSha)) return 'The base commit is not a full commit id.';
    if (typeof job.repo.folder !== 'string' || !gitwork.validFolder(job.repo.folder)) return 'The job names a folder that is not inside the repository.';
    if (!job.git || typeof job.git.token !== 'string' || !job.git.token) return 'The job came without a way to read the repository.';
    if (!job.agent || typeof job.agent.id !== 'string') return 'The job names no agent.';
    if (typeof job.prompt !== 'string') return 'The job has no prompt.';
    if (!sameHost(job.patchUrl, this.d.device.base)) return 'The job names a place to send the change that is not Radial.';
    return null;
  }

  /** Saves each attachment into the job's folder, outside the checkout; a message when one can't be. */
  private async attachments(job: Job, dir: string, signal: AbortSignal): Promise<string | null> {
    const f = this.d.fetch || fetch;
    for (const a of job.attachments || []) {
      const name = path.basename(String(a.name || '')).replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^\.+/, '_').slice(0, 120);
      if (!name || !sameHost(a.url, this.d.device.base)) return 'An attachment could not be fetched from Radial.';
      if (typeof a.bytes === 'number' && a.bytes > 50 * 1024 * 1024) return 'An attachment is too large to fetch.';
      try {
        const r = await f(a.url, { headers: { authorization: `Bearer ${this.d.device.token}` }, redirect: 'error', signal });
        if (!r.ok) return 'An attachment could not be fetched from Radial.';
        fs.writeFileSync(path.join(dir, name), Buffer.from(await r.arrayBuffer()), { mode: 0o600 });
      } catch { return 'An attachment could not be fetched from Radial.'; }
    }
    return null;
  }

  /** Sends the patch; a message when Radial doesn't take it. */
  private async upload(job: Job, made: gitwork.MadePatch, signal: AbortSignal): Promise<string | null> {
    const f = this.d.fetch || fetch;
    const body = made.patch.length > 4096 ? zlib.gzipSync(made.patch) : made.patch;
    const headers: Record<string, string> = { authorization: `Bearer ${this.d.device.token}`, 'content-type': 'application/octet-stream', 'x-radial-sha256': made.sha256 };
    if (body !== made.patch) headers['content-encoding'] = 'gzip';
    let last = 'Radial did not take the change.';
    for (let i = 0; i < 3; i++) {
      try {
        const r = await f(job.patchUrl, { method: 'PUT', headers, body: new Uint8Array(body), redirect: 'error', signal });
        if (r.ok) return null;
        last = `Radial did not take the change (HTTP ${r.status}).`;
        if (r.status < 500) break;
      } catch { last = 'Radial could not be reached to send the change.'; }
      if (signal.aborted) break;
      await new Promise((res) => setTimeout(res, 500 * (i + 1)));
    }
    return last;
  }

  private agent(job: Job, launch: agents.Launch, cwd: string, names: agents.Names, state: JobState): Promise<
    { kind: 'done'; final: string } | { kind: 'stopped' } | { kind: 'timeout' } | { kind: 'error'; code: agents.ErrorCode; message: string }> {
    return new Promise((resolve) => {
      let child: ReturnType<typeof spawn>;
      try { child = spawn(launch.bin, launch.args, { cwd, env: job.agent.id === 'antigravity' ? agents.googleEnv(process.env) : { ...agents.agentEnv(process.env), ...(launch.env || {}) }, stdio: ['pipe', 'pipe', 'pipe'], detached: true }); }
      catch { return resolve({ kind: 'error', code: 'agent_missing', message: `${KINDS[job.agent.id]} could not be started.` }); }
      let seq = 0, buf = '', lastText = '', final = '', ended = false, settled = false, err = '';
      let failure: { code: agents.ErrorCode; message: string } | null = null;
      const seen = new Set<string>();
      const killGroup = (sig: NodeJS.Signals) => { try { process.kill(-child.pid!, sig); } catch { try { child.kill(sig); } catch { /* already gone */ } } };
      const hardKill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } };
      emergency.add(hardKill);
      const closed = new Promise<void>((r) => child.once('close', () => r()));
      state.kill = async () => { killGroup('SIGTERM'); const t = setTimeout(() => killGroup('SIGKILL'), this.d.graceMs ?? 3000); await closed; clearTimeout(t); killGroup('SIGKILL'); };
      if (state.cancelled || state.timedOut) void state.kill();
      const claude = job.agent.id === 'claude-code';
      const onLine = (line: string) => {
        if (!line.trim()) return;
        const p = job.agent.id === 'antigravity' ? agents.parseAntigravity(line, names) : claude ? agents.parseClaude(line, names) : agents.parseCodex(line, names, seen);
        if (!p) return;
        for (const s of p.steps) { this.d.send({ type: 'step', jobId: job.jobId, seq: ++seq, step: s }); if (s.kind === 'text') lastText = s.text; }
        if (p.final) final = p.final;
        if (p.error && !failure) failure = p.error;
        if (p.end) ended = true;
      };
      child.stdout!.on('data', (d: Buffer) => { buf += d.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } if (buf.length > 4_000_000) buf = ''; });
      child.stderr!.on('data', (d: Buffer) => { if (err.length < 4000) err += d.toString(); });
      child.stdin!.on('error', () => { /* the agent exited before reading its prompt */ });
      child.stdin!.end(launch.stdin);
      const finish = (r: Parameters<typeof resolve>[0]) => { if (!settled) { settled = true; state.kill = null; emergency.delete(hardKill); resolve(r); } };
      child.on('error', (e: NodeJS.ErrnoException) => finish({ kind: 'error', code: e.code === 'ENOENT' ? 'agent_missing' : 'agent_failed', message: e.code === 'ENOENT' ? `${KINDS[job.agent.id]} is not installed on this computer.` : `${KINDS[job.agent.id]} could not be started.` }));
      child.on('close', (code) => {
        if (buf.trim()) onLine(buf);
        killGroup('SIGKILL'); // anything the agent left running goes with it
        if (state.cancelled) return finish({ kind: 'stopped' });
        if (state.timedOut) return finish({ kind: 'timeout' });
        if (failure) return finish({ kind: 'error', code: failure.code, message: failure.message });
        if (job.agent.id === 'antigravity' ? code !== 0 || !ended : code !== 0 && !ended) {
          const m = /not logged in|log ?in|authentication|unauthori[sz]ed/i.test(err) ? { code: 'agent_signed_out' as const, message: `${KINDS[job.agent.id]} is signed out on this computer. Sign in to it, then try again.` }
            : /usage limit|rate.?limit|quota/i.test(err) ? { code: 'agent_limit' as const, message: `Your ${KINDS[job.agent.id]} plan has reached its limit for now.` }
            : { code: 'agent_failed' as const, message: `${KINDS[job.agent.id]} stopped with an error.` };
          return finish({ kind: 'error', ...m });
        }
        finish({ kind: 'done', final: final || lastText });
      });
    });
  }
}
