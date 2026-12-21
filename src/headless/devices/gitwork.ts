/**
 * The git side of a job: a cached bare mirror per repository (fetched shallowly
 * at the job's base commit, with the read token passed only through git's
 * GIT_CONFIG_* environment), a fresh checkout for each job that borrows the
 * mirror's objects and never touches the person's own clone, and the patch
 * made from the checkout with its limits and refusals.
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';

export interface GitRun { code: number | null; stdout: Buffer; stderr: string; tooBig?: boolean }
export interface GitOpts { cwd?: string; env: NodeJS.ProcessEnv; input?: Buffer; timeoutMs?: number; maxOut?: number }
/** The running job's cancel/deadline signal: every git command it starts is killed (whole process group) when it fires. */
export const jobSignal = new AsyncLocalStorage<AbortSignal>();
/** Git commands running now, so a forced exit can kill them without waiting. */
export const liveGit = new Set<number>();
export function killGitNow(): void { for (const pid of liveGit) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } } liveGit.clear(); }

/** What the job runner calls git through; tests look at what it was given. */
export const gitDeps = {
  run(args: string[], o: GitOpts): Promise<GitRun> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = []; let size = 0, err = '', tooBig = false, done = false;
      const max = o.maxOut ?? 64 * 1024 * 1024;
      const signal = jobSignal.getStore();
      if (signal && signal.aborted) return resolve({ code: null, stdout: Buffer.alloc(0), stderr: 'stopped' });
      const child = spawn('git', args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
      const pid = child.pid;
      if (pid) liveGit.add(pid);
      const killGroup = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
      const onAbort = () => { killGroup(); finish({ code: null, stdout: Buffer.concat(chunks), stderr: 'stopped' }); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const finish = (r: GitRun) => { if (!done) { done = true; clearTimeout(timer); if (pid) liveGit.delete(pid); if (signal) signal.removeEventListener('abort', onAbort); resolve(r); } };
      const timer = setTimeout(() => { killGroup(); finish({ code: null, stdout: Buffer.concat(chunks), stderr: err || 'git took too long' }); }, o.timeoutMs ?? 10 * 60 * 1000);
      child.stdout.on('data', (d: Buffer) => { size += d.length; if (size > max) { tooBig = true; killGroup(); } else chunks.push(d); });
      child.stderr.on('data', (d: Buffer) => { if (err.length < 4000) err += d.toString(); });
      child.on('error', (e) => finish({ code: null, stdout: Buffer.alloc(0), stderr: e.message }));
      child.on('close', (code) => finish({ code, stdout: Buffer.concat(chunks), stderr: err, tooBig }));
      child.stdin.on('error', () => { /* git exited before reading its input */ });
      child.stdin.end(o.input);
    });
  },
};

export const LIMITS = { patchBytes: 10 * 1024 * 1024, files: 500, fileBytes: 5 * 1024 * 1024, pathBytes: 400 };

export class JobError extends Error {
  code: 'git_failed' | 'patch_too_big' | 'agent_failed' | 'internal';
  constructor(code: 'git_failed' | 'patch_too_big' | 'agent_failed' | 'internal', message: string) { super(message); this.code = code; }
}

const GITHUB = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?(?:\.git)?$/;
export const validCloneUrl = (u: string): boolean => GITHUB.test(u);
export const validSha = (s: string): boolean => /^[0-9a-f]{40}$/.test(s);
/** A folder inside the repository: relative, no `..`, no backslash. '' is the root. */
export function validFolder(f: string): boolean {
  if (f === '') return true;
  if (f.startsWith('/') || f.includes('\\') || f.includes('\0')) return false;
  return f.split('/').every((p) => p !== '..' && p !== '.git' && p.toLowerCase() !== '.git');
}

/** The environment of a git command that touches the network: the person's own, plus the read token for github.com as git's own extra header, in memory only. */
export function fetchEnv(base: NodeJS.ProcessEnv, readToken: string): NodeJS.ProcessEnv {
  const basic = Buffer.from(`x-access-token:${readToken}`).toString('base64');
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!/^GIT_CONFIG_/.test(k) && !/^RADIAL_/.test(k)) env[k] = v;
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
}
/** A local git command's environment: the person's global and system config don't apply, and nothing prompts. */
export function localEnv(base: NodeJS.ProcessEnv, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!/^GIT_/.test(k) && !/^RADIAL_/.test(k)) env[k] = v;
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', ...extra };
}
const SAFE = ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${os.devNull}`, '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false', '-c', 'core.symlinks=true'];

async function git(args: string[], o: GitOpts, fail: string, code: 'git_failed' | 'internal' = 'git_failed'): Promise<GitRun> {
  const r = await gitDeps.run(args, o);
  if (r.code !== 0) throw new JobError(code, fail);
  return r;
}

export const mirrorPath = (cache: string, cloneUrl: string): string => path.join(cache, 'mirrors', crypto.createHash('sha256').update(cloneUrl).digest('hex').slice(0, 20) + '.git');

/** The mirror has the base commit: fetched shallowly with the read token when it didn't. */
export async function ensureMirror(cache: string, cloneUrl: string, baseSha: string, readToken: string, baseEnv: NodeJS.ProcessEnv): Promise<string> {
  const mirror = mirrorPath(cache, cloneUrl);
  fs.mkdirSync(path.dirname(mirror), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(path.join(mirror, 'HEAD'))) await git(['init', '--bare', '--quiet', mirror], { env: localEnv(baseEnv) }, 'Git could not set up its cache.');
  const have = await gitDeps.run(['--git-dir', mirror, 'cat-file', '-e', `${baseSha}^{commit}`], { env: localEnv(baseEnv) });
  if (have.code === 0) return mirror;
  // The token is in the environment of this one command: not in the arguments, the URL or any file.
  await git(['--git-dir', mirror, '-c', 'credential.helper=', 'fetch', '--quiet', '--no-tags', '--depth', '1', cloneUrl, baseSha], { env: fetchEnv(baseEnv, readToken), timeoutMs: 15 * 60 * 1000 }, 'Radial could not fetch the repository from GitHub.');
  await git(['--git-dir', mirror, 'update-ref', `refs/radial/${baseSha}`, baseSha], { env: localEnv(baseEnv) }, 'Git could not keep the fetched commit.');
  return mirror;
}

export interface Checkout { root: string; checkout: string; gitDir: string; attachments: string; cwd: string }

/**
 * The job's folder: a checkout of the base commit whose git directory sits
 * outside it (so the agent's own tools can't reach the repository's config),
 * borrowing the mirror's objects, and an attachments folder beside it.
 */
export async function makeCheckout(cache: string, jobId: string, mirror: string, baseSha: string, folder: string, baseEnv: NodeJS.ProcessEnv): Promise<Checkout> {
  const root = path.join(cache, 'jobs', jobId.replace(/[^A-Za-z0-9_-]/g, '_'));
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const checkout = path.join(root, 'checkout'), gitDir = path.join(root, 'git'), attachments = path.join(root, 'attachments');
  fs.mkdirSync(attachments, { mode: 0o700 });
  const env = localEnv(baseEnv);
  await git(['init', '--quiet', `--separate-git-dir=${gitDir}`, checkout], { env }, 'Git could not set up the checkout.');
  fs.mkdirSync(path.join(gitDir, 'objects', 'info'), { recursive: true });
  fs.writeFileSync(path.join(gitDir, 'objects', 'info', 'alternates'), path.join(mirror, 'objects') + '\n');
  if (fs.existsSync(path.join(mirror, 'shallow'))) fs.copyFileSync(path.join(mirror, 'shallow'), path.join(gitDir, 'shallow'));
  await git(['--git-dir', gitDir, '--work-tree', checkout, ...SAFE, 'checkout', '--quiet', '--detach', baseSha], { env }, 'Git could not check out the base commit.');
  const cwd = folder ? path.join(checkout, ...folder.split('/')) : checkout;
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new JobError('git_failed', 'The folder for this job is not in the repository.');
  return { root, checkout, gitDir, attachments, cwd };
}

/** A `.git` in any spelling git treats as one (case, trailing dots and spaces, 8.3 names). */
const isDotGit = (name: string): boolean => /^(\.git|git~\d+)$/i.test(name.replace(/[. ]+$/, ''));
/** The first `.git` anywhere in the checkout but the pointer file at its root, not following links; null when there is none. */
export function findDotGit(checkout: string, limit = 200000): string | null {
  let seen = 0;
  const walk = (dir: string, rel: string): string | null => {
    let names: fs.Dirent[];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const d of names) {
      if (++seen > limit) return null;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (isDotGit(d.name) && !(rel === '' && d.name === '.git')) return r;
      if (d.isDirectory() && !d.isSymbolicLink()) { const hit = walk(path.join(dir, d.name), r); if (hit) return hit; }
    }
    return null;
  };
  return walk(checkout, '');
}

export interface MadePatch { patch: Buffer; sha256: string; files: number }

/** What may not be in a patch: a path that is not a plain repository-relative one, or one with a `.git` part in any case. */
export function badPath(p: string): string | null {
  if (Buffer.byteLength(p) > LIMITS.pathBytes) return 'a path that is too long';
  if (p.startsWith('/') || p.includes('\\') || p.includes('\0')) return 'a path that is not repository-relative';
  const parts = p.split('/');
  if (parts.some((x) => x === '..' || x === '.' || x === '')) return 'a path with .. in it';
  if (parts.some(isDotGit)) return 'a .git folder';
  return null;
}

/**
 * The change as a patch against the base commit: everything the agent added,
 * changed or deleted (anything the repository ignores stays out), checked
 * against the limits, the modes and paths allowed, and `git apply --check`.
 * Null when nothing changed.
 */
export async function makePatch(c: Checkout, baseSha: string, baseEnv: NodeJS.ProcessEnv): Promise<MadePatch | null> {
  if (findDotGit(c.checkout)) throw new JobError('agent_failed', 'The change includes a .git folder, which Radial does not take.');
  const index = path.join(c.root, 'index.tmp'), check = path.join(c.root, 'index.check');
  const base = ['--git-dir', c.gitDir, '--work-tree', c.checkout, ...SAFE];
  const env = localEnv(baseEnv, { GIT_INDEX_FILE: index });
  await git([...base, 'read-tree', baseSha], { env, cwd: c.checkout }, 'Git could not read the base commit.', 'internal');
  await git([...base, 'add', '-A', '--', '.'], { env, cwd: c.checkout }, 'Git could not read the changes.', 'internal');
  const raw = await git([...base, 'diff', '--cached', '--raw', '-z', '--no-abbrev', '--no-renames', baseSha], { env, cwd: c.checkout }, 'Git could not list the changes.', 'internal');
  const parts = raw.stdout.toString('utf8').split('\0'); const entries: { newMode: string; oldMode: string; newSha: string; path: string }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([A-Z])\d*$/.exec(parts[i]);
    if (m) entries.push({ oldMode: m[1], newMode: m[2], newSha: m[4], path: parts[i + 1] });
  }
  if (!entries.length) return null;
  if (entries.length > LIMITS.files) throw new JobError('patch_too_big', `The change touches ${entries.length} files; Radial takes at most ${LIMITS.files}.`);
  for (const e of entries) {
    const bad = badPath(e.path); if (bad) throw new JobError('agent_failed', `The change includes ${bad}, which Radial does not take.`);
    for (const mode of [e.oldMode, e.newMode]) {
      if (mode === '120000') throw new JobError('agent_failed', 'The change includes a symbolic link, which Radial does not take.');
      if (mode === '160000') throw new JobError('agent_failed', 'The change includes a submodule or a nested repository, which Radial does not take.');
      if (mode !== '000000' && mode !== '100644' && mode !== '100755') throw new JobError('agent_failed', 'The change includes a file of a kind Radial does not take.');
    }
  }
  const live = entries.filter((e) => e.newMode !== '000000');
  if (live.length) {
    const sizes = await git([...base, 'cat-file', '--batch-check=%(objectsize)'], { env, cwd: c.checkout, input: Buffer.from(live.map((e) => e.newSha).join('\n') + '\n') }, 'Git could not measure the changes.', 'internal');
    if (sizes.stdout.toString().split('\n').some((s) => Number(s) > LIMITS.fileBytes)) throw new JobError('patch_too_big', `A file in the change is larger than ${LIMITS.fileBytes / 1024 / 1024} MiB.`);
  }
  const diff = await gitDeps.run([...base, 'diff', '--cached', '--binary', '--full-index', '--no-renames', baseSha], { env, cwd: c.checkout, maxOut: LIMITS.patchBytes });
  if (diff.tooBig) throw new JobError('patch_too_big', `The change is larger than ${LIMITS.patchBytes / 1024 / 1024} MiB.`);
  if (diff.code !== 0) throw new JobError('internal', 'Git could not make the patch.');
  // It must apply to the base commit: tried against an index of the base alone.
  const env2 = localEnv(baseEnv, { GIT_INDEX_FILE: check });
  await git([...base, 'read-tree', baseSha], { env: env2, cwd: c.checkout }, 'Git could not read the base commit.', 'internal');
  const ok = await gitDeps.run([...base, 'apply', '--check', '--cached', '-'], { env: env2, cwd: c.checkout, input: diff.stdout });
  if (ok.code !== 0) throw new JobError('internal', 'The change does not apply to the base commit.');
  return { patch: diff.stdout, sha256: crypto.createHash('sha256').update(diff.stdout).digest('hex'), files: entries.length };
}
