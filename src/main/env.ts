/**
 * Resolve the user's real shell PATH and a sane child-process environment.
 *
 * A macOS app launched from Finder/Dock does NOT inherit the login shell's
 * PATH — it gets a minimal `/usr/bin:/bin:/usr/sbin:/sbin`. That means
 * `npm`, `node`, `git`, and `claude` (all of which live in Homebrew / nvm /
 * Volta dirs) are invisible to spawned processes, so dev servers and the
 * agent silently fail with ENOENT. We fix this once, at startup, by asking
 * the login shell for its PATH and merging in the usual install locations.
 *
 * In dev (`npm start`) PATH is already correct, so this is a harmless no-op.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

let cachedPath: string | null = null;

// With SHELL unset, the first of these that exists: zsh is the Mac's, bash and
// sh cover Linux images that have no zsh.
const FALLBACK_SHELLS = ['/bin/zsh', '/bin/bash', '/bin/sh'];

/**
 * The person's shell: SHELL, or when it's unset (Docker and other containers
 * set none) the first of zsh, bash and sh that exists. Not for Windows.
 * `env` and `exists` are seams for the tests.
 */
export function userShell(env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = fs.existsSync): string {
  if (env.SHELL) return env.SHELL;
  return FALLBACK_SHELLS.find((file) => exists(file)) || '/bin/sh';
}

function loginShellPath(): string {
  if (process.platform === 'win32') return process.env.PATH || '';
  const shell = userShell();
  const D = '__RADIAL_PATH__';
  try {
    // -i -l -c so rc files (which set up nvm/Volta/Homebrew) are sourced.
    const out = execFileSync(shell, ['-ilc', `printf '%s' "${D}$PATH${D}"`], {
      encoding: 'utf8',
      timeout: 6000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = out.match(new RegExp(D + '([^]*?)' + D));
    if (m && m[1]) return m[1];
  } catch {
    /* fall through to the static fallback below */
  }
  return process.env.PATH || '';
}

// Bin dirs registered at runtime — Radial-provisioned tools (tools.js), e.g.
// userData/tools/node-current/bin after a userland Node install. Listed with
// the common dirs, so the login shell's own PATH still wins when it has the
// tool (a machine with its own Node never sees the provisioned one).
const extraBinDirs: string[] = [];
export function registerExtraBin(dir: string | null | undefined): void {
  if (!dir || extraBinDirs.includes(dir)) return;
  extraBinDirs.push(dir);
  cachedPath = null; // recompute on next childEnv/which
  cachedClaude = undefined;
}

function commonBinDirs(): string[] {
  const home = os.homedir();
  if (process.platform === 'win32') return [...extraBinDirs, ...windowsBinDirs(process.env, home)];
  return [
    ...extraBinDirs,
    '/opt/homebrew/bin', '/opt/homebrew/sbin',
    '/usr/local/bin', '/usr/local/sbin',
    '/usr/bin', '/bin', '/usr/sbin', '/sbin',
    path.join(home, '.volta', 'bin'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.cargo', 'bin'),
    // npm's "global installs without sudo" convention (npm config prefix) —
    // where `npm i -g @anthropic-ai/claude-code` lands for many users.
    path.join(home, '.npm-global', 'bin'),
    // Claude Code's local-install location (`claude install` / migrate-installer).
    path.join(home, '.claude', 'local'),
    // nvm: include the most recent installed version's bin, if any.
    ...nvmBinDirs(home),
  ];
}

/** Where Windows installers put these CLIs, Node and Git. An app started before an install doesn't have them on its PATH. */
export function windowsBinDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const programs = env.ProgramFiles || 'C:\\Program Files';
  return [
    path.join(home, '.local', 'bin'), // Claude Code's own installer
    path.join(local, 'cursor-agent'),
    path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
    path.join(roaming, 'npm'), // npm install -g
    ...(env.PNPM_HOME ? [env.PNPM_HOME] : []),
    path.join(local, 'pnpm'),
    path.join(home, '.bun', 'bin'),
    path.join(local, 'Volta', 'bin'),
    path.join(home, 'scoop', 'shims'),
    path.join(local, 'Microsoft', 'WinGet', 'Links'),
    ...(env.NVM_SYMLINK ? [env.NVM_SYMLINK] : []),
    path.join(programs, 'nodejs'),
    path.join(programs, 'Git', 'cmd'),
  ];
}

function nvmBinDirs(home: string): string[] {
  const versionsDir = path.join(home, '.nvm', 'versions', 'node');
  try {
    return fs.readdirSync(versionsDir)
      .sort()
      .reverse()
      .map((v) => path.join(versionsDir, v, 'bin'));
  } catch {
    return [];
  }
}

/** The merged PATH: login shell first, then current env, then common dirs. */
export function enhancedPath(): string {
  if (cachedPath) return cachedPath;
  const seen = new Set<string>();
  const parts: string[] = [];
  const add = (p: string) => { if (p && !seen.has(p)) { seen.add(p); parts.push(p); } };
  loginShellPath().split(path.delimiter).forEach(add);
  (process.env.PATH || '').split(path.delimiter).forEach(add);
  commonBinDirs().forEach(add);
  cachedPath = parts.filter(Boolean).join(path.delimiter);
  return cachedPath;
}

// Env vars that must NOT propagate into the CLIs/processes Radial spawns. If
// Radial was launched from inside a Claude Code session (or any nested agent),
// process.env carries that session's runtime markers — and a real `claude` CLI
// started in a Radial terminal would see CLAUDECODE / CLAUDE_CODE_CHILD_SESSION
// and decide it's a nested child session, disabling session persistence (so its
// agents / backgrounding break). ELECTRON_RUN_AS_NODE is only meant for the PTY
// daemon process itself; leaking it would make child node/electron procs run as
// plain node. We scrub all of these so every spawned process starts clean. So
// are the e2e suites' background and foreground switches (e2eBackground.ts):
// they are for the app under test, never for what runs in its terminals.
const STRIP_ENV = new Set(['ELECTRON_RUN_AS_NODE', 'CLAUDECODE', 'AI_AGENT', 'RADIAL_E2E_BACKGROUND', 'RADIAL_E2E_FOREGROUND']);
// Claude Code's own settings, which the person sets and every CLI Radial starts
// should keep: the Bedrock, Vertex and Foundry switches and their auth skips,
// a sign-in token (`claude setup-token`), a client certificate, the key helper's
// cache, the output limit and, on Windows, where Git Bash is. Every other CLAUDE_CODE_ variable is a session's
// runtime marker and goes.
const KEEP_CLAUDE_CODE = new Set([
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH', 'CLAUDE_CODE_SKIP_VERTEX_AUTH', 'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_CLIENT_CERT', 'CLAUDE_CODE_CLIENT_KEY', 'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
  'CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_API_KEY_HELPER_TTL_MS', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
]);
function isInheritedAgentVar(key: string): boolean {
  return STRIP_ENV.has(key) || (key.startsWith('CLAUDE_CODE_') && !KEEP_CLAUDE_CODE.has(key));
}

/** process.env with the enhanced PATH merged in (plus any overrides), minus the
 *  inherited agent-session markers that would confuse a freshly spawned CLI. */
export function childEnv(extra?: NodeJS.ProcessEnv | null): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Windows spells it Path. This copy is case-sensitive, so both would reach the child.
    if (process.platform === 'win32' && k.toUpperCase() === 'PATH') continue;
    if (!isInheritedAgentVar(k)) out[k] = v;
  }
  // PATH must be set AFTER the process.env copy — a Finder launch has the
  // minimal /usr/bin:/bin PATH in process.env, and letting it clobber the
  // enhanced one makes every npm shebang die with `env: node: No such file
  // or directory` in packaged builds (dev launches mask this: their
  // process.env.PATH is already the full shell PATH).
  out.PATH = enhancedPath();
  return { ...out, ...(extra || {}) };
}

// ── Windows ──
// npm, pnpm and Cursor install a CLI there as a .cmd file. Node refuses to spawn
// one without a shell, and cmd.exe can't carry Radial's arguments: it cuts them at
// a line break and reads & | % in them as its own syntax. So Radial reads the .cmd
// for the program it starts, and starts that program itself.
const isFile = (file: string): boolean => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** Every match for a command in `dirs`, in Windows' order. Never the extensionless sh script npm puts beside the .cmd. */
function windowsMatches(cmd: string, dirs: readonly string[]): string[] {
  const names = /\.(exe|com|cmd|bat)$/i.test(cmd) ? [cmd] : ['.exe', '.com', '.cmd', '.bat'].map((ext) => cmd + ext);
  const out: string[] = [];
  for (const entry of dirs) {
    const dir = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(dir)) continue; // a relative entry would look inside the open project
    for (const name of names) { const file = path.join(dir, name); if (isFile(file)) out.push(file); }
  }
  return out;
}
const windowsNode = (dirs: readonly string[]): string | null => windowsMatches('node.exe', dirs)[0] || null;

/** The program and first arguments a .cmd file starts, or null when it isn't a kind Radial knows. */
function readWindowsShim(file: string, dirs: readonly string[]): { bin: string; args: string[] } | null {
  const dir = path.dirname(file);
  if (/^(cursor-)?agent\.cmd$/i.test(path.basename(file))) {
    // Cursor's starts a PowerShell script, which picks the newest dated version.
    const dated = (name: string) => { const m = name.match(/^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/); return m ? +m[1] * 10000 + +m[2] * 100 + +m[3] : 0; };
    let versions: string[] = [];
    try { versions = fs.readdirSync(path.join(dir, 'versions')).filter(dated).sort((a, b) => dated(b) - dated(a) || (a < b ? 1 : -1)); } catch { /* run from its own folder */ }
    for (const root of [dir, ...versions.map((v) => path.join(dir, 'versions', v))]) {
      const node = path.join(root, 'node.exe'), script = path.join(root, 'index.js');
      if (isFile(node) && isFile(script)) return { bin: node, args: [script] };
    }
    return null;
  }
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  // npm's and pnpm's line: <runner> [node flags] "%dp0%\path\to\target" %*
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(.*)"(?:%~dp0|%dp0%)\\?([^"%]+)"\s+%\*\s*$/i);
    if (!m) continue;
    const target = path.join(dir, ...m[2].split(/[\\/]+/));
    if (!isFile(target)) continue;
    if (/\.exe$/i.test(target)) return { bin: target, args: [] };
    if (!/\.[cm]?js$/i.test(target)) continue;
    const beside = path.join(dir, 'node.exe');
    const node = isFile(beside) ? beside : windowsNode(dirs);
    if (!node) return null;
    // The flags of the script's #! line, after the last quoted runner (or a bare `node`).
    const flags = m[1].replace(/^.*(?:"[^"]*"|\bnode)(?=\s)/i, '').trim().split(/\s+/).filter((flag) => flag.startsWith('-'));
    return { bin: node, args: [...flags, target] };
  }
  return null;
}

/**
 * What to hand to spawn (or a PTY) to run an installed CLI: on Windows the real
 * program behind a .cmd file, everywhere else `bin` and `args` as they are.
 * `bin` is a path or a name on the PATH; throws when Windows can't run it safely.
 * `platform` and `dirs` are seams for the tests.
 */
export function cliCommand(bin: string, args: readonly string[] = [], platform: NodeJS.Platform = process.platform, dirs?: readonly string[]): { bin: string; args: string[] } {
  if (platform !== 'win32') return { bin, args: [...args] };
  const search = dirs || enhancedPath().split(path.delimiter);
  for (const file of path.isAbsolute(bin) ? [bin] : windowsMatches(bin, search)) {
    if (/\.(exe|com)$/i.test(file)) return { bin: file, args: [...args] };
    const script = /\.[cm]?js$/i.test(file), node = script && windowsNode(search);
    const found = node ? { bin: node, args: [file] } : script ? null : readWindowsShim(file, search);
    if (found) return { bin: found.bin, args: [...found.args, ...args] };
  }
  throw new Error(`Radial couldn’t start ${path.basename(bin).replace(/\.\w+$/, '')} on Windows. Install its latest version, and Node.js if it came from npm, then try again.`);
}

/** Node for a hook on Windows, where the CLI may run it with no shell or with PowerShell; null when there is none. */
export function windowsHookNode(): string | null { return windowsNode(enhancedPath().split(path.delimiter)); }

// These are run through a shell on Windows (devServer, newProject), which would
// split C:\Program Files\nodejs\npm.cmd at its space: they keep their bare name.
const SHELL_RUN = new Set(['npm', 'npx', 'pnpm', 'yarn', 'corepack']);

/**
 * Absolute path to an executable on the enhanced PATH, or null. On Windows a
 * .cmd (and a package manager) comes back as the bare name; start an agent CLI
 * through cliCommand().
 */
export function which(cmd: string): string | null {
  if (process.platform === 'win32') {
    const file = windowsMatches(cmd, enhancedPath().split(path.delimiter))[0];
    return !file ? null : /\.(exe|com)$/i.test(file) && !SHELL_RUN.has(cmd) ? file : cmd;
  }
  for (const dir of enhancedPath().split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* keep looking */ }
  }
  return null;
}

/** Every match for an executable across the enhanced PATH, deduped by realpath. */
export function whichAll(cmd: string): string[] {
  if (process.platform === 'win32') {
    return [...new Set(windowsMatches(cmd, enhancedPath().split(path.delimiter)))].filter((file) => { try { cliCommand(file); return true; } catch { return false; } });
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const dir of enhancedPath().split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (!fs.statSync(p).isFile()) continue;
      const real = (() => { try { return fs.realpathSync(p); } catch { return p; } })();
      if (!seen.has(real)) { seen.add(real); out.push(p); }
    } catch { /* keep looking */ }
  }
  return out;
}

// A machine can hold several `claude` installs (npm-global, ~/.local/bin, a
// stale root install in /usr/local/bin). Their PATH order comes from the login
// shell, which a Finder launch can't always reproduce — the fallback ordering
// put /usr/local/bin first, so a forgotten old CLI there shadowed the real one
// and new flags/models broke ("error: unknown option '--effort'"). So pick by
// VERSION, not by PATH position. Keep that selection while it is executable.
let cachedClaude: string | null | undefined; // undefined = not probed yet; null = no claude installed
let claudeProbedAt = 0;
export function claudeBin(): string | null {
  if (cachedClaude) {
    try {
      fs.accessSync(cachedClaude, fs.constants.X_OK);
      if (fs.statSync(cachedClaude).isFile()) return cachedClaude;
    } catch { /* A self-update can remove or relocate the selected executable. */ }
    cachedClaude = undefined;
    cachedPath = null;
  } else if (cachedClaude === null) {
    if (Date.now() - claudeProbedAt < 5000) return null;
    cachedPath = null;
  }
  type Version = [number, number, number];
  const cmp = (a: Version, b: Version) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
  let best: string | null = null, bestV: Version | null = null;
  for (const p of whichAll('claude')) {
    let v: Version | null = null;
    try {
      const run = cliCommand(p, ['--version']);
      const out = execFileSync(run.bin, run.args, { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      const m = out.match(/(\d+)\.(\d+)\.(\d+)/);
      if (m) v = [+m[1], +m[2], +m[3]];
    } catch { /* unprobeable — usable only as a last resort */ }
    if (!best) { best = p; bestV = v; }
    else if (v && (!bestV || cmp(v, bestV) > 0)) { best = p; bestV = v; }
  }
  cachedClaude = best;
  claudeProbedAt = Date.now();
  return cachedClaude;
}
