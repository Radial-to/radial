/**
 * The browser `radial serve` does its page work with (plans/headless-core.md,
 * phase 3): Playwright's Chrome Headless Shell, at the build the pinned
 * playwright-core fetches, in Playwright's own cache (PLAYWRIGHT_BROWSERS_PATH
 * moves it, as for any Playwright install).
 * - browserInfo(): whether playwright-core is here, which browser it fetches,
 *   and whether that's installed;
 * - install(): `radial browser install`. It downloads the browser and nothing
 *   else, and leaves other Playwright installs' browsers alone. On Linux the
 *   browser also needs system libraries: as root it installs them with
 *   Playwright's own installer; anyone else gets the exact command to run;
 * - candidates(), launchFirst(), probe(): which browser radial uses, one choice
 *   for doctor, fields, shot and MCP: RADIAL_BROWSER_PATH, else the managed
 *   browser, else a Chrome or Chromium at a few fixed system paths. A browser
 *   counts when it starts and closes, not when its file exists;
 * - libraryReport(), libraryFix(): on Linux, the libraries a browser links that
 *   this machine lacks (ldd), and the distro's command for an admin to add them;
 * - command(): `radial browser [install]` as the CLI runs it.
 */
import fs from 'fs';
import path from 'path';
import { format } from 'util';
import type { Browser } from 'playwright-core';
import { spawn } from 'child_process';
import { installRoot, isPackage } from './install';
import type { CliIo, Flags } from '../main/cli';

/** Playwright's name for the browser radial serve uses. */
export const SHELL = 'chromium-headless-shell';
/** What people call it. */
export const SHELL_NAME = 'Chrome Headless Shell';

/**
 * Why a launch with Chrome's sandbox failed for want of one, in a few words,
 * or null when it failed for another reason: Chrome refuses its sandbox as
 * root, and on Linux it needs user namespaces (which a container or a
 * hardened kernel may not give) or a setuid helper. page.ts falls back to no
 * sandbox only for these; doctor says which.
 */
export function sandboxFailure(message: string): string | null {
  if (/Running as root without --no-sandbox/i.test(message)) return 'it runs as root, where Chrome refuses its sandbox';
  if (/No usable sandbox|user namespace|move to new namespace|unprivileged_userns|apparmor/i.test(message)) return 'this machine gives it no user namespaces';
  if (/SUID sandbox|setuid sandbox|sandbox helper|chrome-sandbox/i.test(message)) return 'its sandbox helper isn\'t set up';
  return null;
}
/** browser.json in the data dir: whether radial serve's browser runs with its sandbox, and why not (doctor reads it). */
export interface SandboxRecord { sandbox: boolean; reason: string | null; pid: number; at: number }
export const sandboxFile = (dataDir: string): string => path.join(dataDir, 'browser.json');

/** One browser in Playwright's registry, as far as Radial reads it. */
export interface RegistryExecutable {
  name: string;
  directory?: string;
  browserVersion?: string;
  executablePath(): string | undefined;
}
/** Playwright's browser registry (playwright-core/lib/coreBundle): an internal of the pinned version, read through this shape only. */
export interface Registry {
  findExecutable(name: string): RegistryExecutable | undefined;
  install(executables: RegistryExecutable[], options?: { force?: boolean; gc?: boolean }): Promise<void>;
}
/** What a child process printed and how it ended. */
export interface RunResult { code: number | null; stdout: string; stderr: string; error?: string }

/** The calls deps holds: Playwright's registry and CLI, the platform, and running a command; or a test's stand-ins. */
export interface BrowserDeps {
  /** playwright-core's registry, or null when playwright-core isn't installed. */
  registry(): Registry | null;
  /** The installed playwright-core's version, or null. */
  playwrightVersion(): string | null;
  /** playwright-core's own command line (its cli.js), or null. */
  playwrightCli(): string | null;
  /** playwright-core, to launch a browser with, or null. */
  playwright(): Pick<typeof import('playwright-core'), 'chromium'> | null;
  platform: NodeJS.Platform;
  isRoot(): boolean;
  env: NodeJS.ProcessEnv;
  /** A file's facts, symlinks followed; null when it isn't there. */
  stat(file: string): { file: boolean; mode: number; uid: number } | null;
  uid(): number | null;
  readFile(file: string): string | null;
  /** Whether a folder holds a font file, in it or a few folders down. */
  hasFont(dir: string): boolean;
  /** Runs a command; onOutput hears its output as it comes. */
  run(command: string, args: string[], onOutput?: (text: string) => void, timeoutMs?: number): Promise<RunResult>;
}

const packageJson = (): string | null => { try { return require.resolve('playwright-core/package.json'); } catch { return null; } };
export const deps: BrowserDeps = {
  registry() {
    try { return (require('playwright-core/lib/coreBundle') as { registry: { registry: Registry } }).registry.registry; } catch { return null; }
  },
  playwrightVersion() { const p = packageJson(); try { return p ? (JSON.parse(fs.readFileSync(p, 'utf8')) as { version: string }).version : null; } catch { return null; } },
  playwrightCli() { const p = packageJson(); return p ? path.join(path.dirname(p), 'cli.js') : null; },
  playwright() { try { return require('playwright-core') as typeof import('playwright-core'); } catch { return null; } },
  platform: process.platform,
  env: process.env,
  stat(file) { try { const st = fs.statSync(file); return { file: st.isFile(), mode: st.mode, uid: st.uid }; } catch { return null; } },
  uid: () => (typeof process.getuid === 'function' ? process.getuid() : null),
  readFile(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } },
  hasFont(dir) {
    const look = (d: string, depth: number): boolean => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return false; }
      return entries.some((e) => (e.isDirectory() ? depth > 0 && look(path.join(d, e.name), depth - 1) : /\.(ttf|otf|ttc|pfb|woff2?)$/i.test(e.name)));
    };
    return look(dir, 4);
  },
  isRoot: () => typeof process.getuid === 'function' && process.getuid() === 0,
  run(command, args, onOutput, timeoutMs) {
    return new Promise((resolve) => {
      let stdout = '', stderr = '';
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }); // a command that isn't there is an 'error' event
      if (timeoutMs) setTimeout(() => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); resolve({ code: null, stdout, stderr, error: `${command} took longer than ${Math.round(timeoutMs / 1000)} s` }); } }, timeoutMs).unref();
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d: string) => { stdout += d; onOutput?.(d); });
      child.stderr.on('data', (d: string) => { stderr += d; onOutput?.(d); });
      child.on('error', (e) => resolve({ code: null, stdout, stderr, error: e.message }));
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
  },
};

/** The browser radial serve uses: whether playwright-core is here, what it fetches, and whether that's installed. */
export interface BrowserInfo {
  /** The installed playwright-core's version; null when it isn't installed next to Radial, and nothing below is known. */
  playwright: string | null;
  name: string;
  /** The browser's version, as Playwright names it. */
  version: string | null;
  /** Where the browser is, or goes once installed. */
  dir: string | null;
  executable: string | null;
  installed: boolean;
}

export function browserInfo(): BrowserInfo {
  const registry = deps.registry();
  const exe = registry?.findExecutable(SHELL);
  const executable = (exe && exe.executablePath()) || null;
  return { playwright: registry ? deps.playwrightVersion() : null, name: SHELL_NAME, version: exe?.browserVersion || null, dir: exe?.directory || null, executable, installed: !!executable && fs.existsSync(executable) };
}

/** Why there's no browser to install: playwright-core itself is missing. */
export function noPlaywright(): string {
  // The npm package has it as an optional dependency, which npm leaves out with --omit=optional (or when it failed to install).
  if (isPackage()) return 'Radial\'s page work needs playwright-core, an optional dependency of radial-cli that isn\'t installed. Install radial-cli again with its optional dependencies (npm install -g radial-cli), then radial browser install.';
  return `Radial's page work needs playwright-core, which isn't installed next to Radial. Run npm install in ${installRoot()} (it's one of Radial's dependencies), then radial browser install.`;
}

// ── Which browser ──────────────────────────────────────────────────────────

/** The environment variable that names the browser's executable: a person's explicit choice, read from the environment of the process that runs the browser (radial serve), never from a project's files. */
export const BROWSER_ENV = 'RADIAL_BROWSER_PATH';
/** Where a browser came from: the person's variable, Radial's own download, or a Chrome or Chromium already on this machine. */
export type BrowserSource = 'env' | 'managed' | 'system';
/** Chrome and Chromium at fixed, conventional places, and nowhere else: never a PATH search, never a path from a project. */
export const SYSTEM_PATHS: Record<string, string[]> = {
  linux: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/lib/chromium/chromium', '/usr/bin/chromium-browser', '/usr/lib/chromium-browser/chromium-browser'],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
};
/** One browser radial could use. */
export interface Candidate { source: BrowserSource; executable: string; name: string }
/** The browsers to try in order, or why there are none to try. */
export interface Candidates { list: Candidate[]; /** The variable is set, so nothing else is tried. */ explicit: boolean; /** What's wrong with the variable's path. */ problem: string | null }

const sourceLabel = (s: BrowserSource): string => (s === 'env' ? `from ${BROWSER_ENV}` : s === 'managed' ? 'downloaded by radial browser install' : 'found on this machine');
/** A candidate in words: what it is, where it came from, where it is. */
export const describe = (c: Candidate): string => `${c.name} (${sourceLabel(c.source)}: ${c.executable})`;

/** What's wrong with a path the person named in RADIAL_BROWSER_PATH, in words, or null. */
function explicitProblem(file: string): string | null {
  if (!path.isAbsolute(file)) return `${BROWSER_ENV} is "${file}", which isn't an absolute path. Give the full path of a Chrome or Chromium executable, or unset it to use the browser radial browser install fetches.`;
  const st = deps.stat(file);
  if (!st) return `${BROWSER_ENV} points at ${file}, which doesn't exist. Give the full path of a Chrome or Chromium executable, or unset it to use the browser radial browser install fetches.`;
  if (!st.file) return `${BROWSER_ENV} points at ${file}, which is not a file. Give the full path of a Chrome or Chromium executable.`;
  if (!(st.mode & 0o111)) return `${BROWSER_ENV} points at ${file}, which isn't executable. Give the full path of a Chrome or Chromium executable.`;
  return null;
}
/** Whether a system path is one to trust: a regular executable that only root or this user can change. */
function trusted(file: string): boolean {
  const st = deps.stat(file);
  if (!st || !st.file || !(st.mode & 0o111) || (st.mode & 0o022)) return false;
  const me = deps.uid();
  return st.uid === 0 || (me !== null && st.uid === me);
}

/** The browsers radial may start, in the order it tries them: RADIAL_BROWSER_PATH alone when it's set, else the managed browser, then Chrome or Chromium at SYSTEM_PATHS. */
export function candidates(): Candidates {
  const set = (deps.env[BROWSER_ENV] || '').trim();
  if (set) {
    const problem = explicitProblem(set);
    return { list: problem ? [] : [{ source: 'env', executable: set, name: path.basename(set) }], explicit: true, problem };
  }
  const list: Candidate[] = [];
  const managed = browserInfo();
  if (managed.installed && managed.executable) list.push({ source: 'managed', executable: managed.executable, name: `${SHELL_NAME}${managed.version ? ' ' + managed.version : ''}` });
  for (const file of SYSTEM_PATHS[deps.platform] || []) if (trusted(file)) list.push({ source: 'system', executable: file, name: path.basename(file) });
  return { list, explicit: false, problem: null };
}

// ── Missing libraries ──────────────────────────────────────────────────────

/** Where ldd lives on Debian, Ubuntu and most others. */
const LDD = '/usr/bin/ldd';
/** What ldd found for a browser: whether it could tell, and the libraries (sonames, like libnss3.so.0) the browser links that aren't here. */
export interface LibraryReport { checked: boolean; missing: string[] }
/** The libraries a Linux executable links that this machine lacks: `ldd` reads them offline and without root. Other platforms, a script instead of a binary, or no ldd: not checked. */
export async function libraryReport(executable: string): Promise<LibraryReport> {
  if (deps.platform !== 'linux') return { checked: false, missing: [] };
  const r = await deps.run(deps.stat(LDD) ? LDD : 'ldd', [executable], undefined, 10000); // /usr/bin/ldd where it is; only without it a PATH lookup
  const text = r.stdout + '\n' + r.stderr;
  if (r.error || /not a dynamic executable/i.test(text)) return { checked: false, missing: [] };
  const missing = [...text.matchAll(/^\s*(\S+) => not found\s*$/gm), ...text.matchAll(/Error loading shared library (\S+?):/g)].map((m) => m[1]);
  return { checked: true, missing: [...new Set(missing)] };
}

/** Debian's and Ubuntu's package for a library: [package, whether 64-bit time_t renamed it with a t64 suffix (Debian 13, Ubuntu 24.04)]. Keyed by soname without its version. */
export const APT: Record<string, [string, boolean?]> = {
  'libnspr4.so': ['libnspr4'], 'libnss3.so': ['libnss3'], 'libnssutil3.so': ['libnss3'], 'libsmime3.so': ['libnss3'], 'libssl3.so': ['libnss3'],
  'libatk-1.0.so': ['libatk1.0-0', true], 'libatk-bridge-2.0.so': ['libatk-bridge2.0-0', true], 'libatspi.so': ['libatspi2.0-0', true],
  'libdbus-1.so': ['libdbus-1-3'], 'libasound.so': ['libasound2', true], 'libcups.so': ['libcups2', true],
  'libglib-2.0.so': ['libglib2.0-0', true], 'libgobject-2.0.so': ['libglib2.0-0', true], 'libgio-2.0.so': ['libglib2.0-0', true], 'libgmodule-2.0.so': ['libglib2.0-0', true],
  'libgtk-3.so': ['libgtk-3-0', true], 'libgdk-3.so': ['libgtk-3-0', true],
  'libX11.so': ['libx11-6'], 'libX11-xcb.so': ['libx11-xcb1'], 'libxcb.so': ['libxcb1'], 'libXext.so': ['libxext6'], 'libXcomposite.so': ['libxcomposite1'], 'libXdamage.so': ['libxdamage1'],
  'libXfixes.so': ['libxfixes3'], 'libXrandr.so': ['libxrandr2'], 'libXrender.so': ['libxrender1'], 'libXi.so': ['libxi6'], 'libXtst.so': ['libxtst6'], 'libXcursor.so': ['libxcursor1'],
  'libgbm.so': ['libgbm1'], 'libdrm.so': ['libdrm2'], 'libxkbcommon.so': ['libxkbcommon0'], 'libexpat.so': ['libexpat1'], 'libudev.so': ['libudev1'],
  'libpango-1.0.so': ['libpango-1.0-0'], 'libpangocairo-1.0.so': ['libpangocairo-1.0-0'], 'libcairo.so': ['libcairo2'], 'libfontconfig.so': ['libfontconfig1'], 'libfreetype.so': ['libfreetype6'],
};
/** os-release's KEY=value lines. */
function osRelease(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (deps.readFile('/etc/os-release') || '').split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(line.trim()); if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2'); }
  return out;
}
/** The distro's family as far as the package names go, and whether its packages carry t64 suffixes. */
function distro(): { family: 'apt' | 'other'; t64: boolean; name: string } {
  const os = osRelease();
  const id = (os.ID || '').toLowerCase(), like = (os.ID_LIKE || '').toLowerCase().split(/\s+/);
  const apt = ['debian', 'ubuntu'].some((d) => id === d || like.includes(d));
  const name = os.PRETTY_NAME || os.NAME || 'this Linux';
  if (!apt) return { family: 'other', t64: false, name };
  const ver = (v: string | undefined): number[] => (v || '').split('.').map(Number);
  const atLeast = (v: number[], min: number[]) => v[0] > min[0] || (v[0] === min[0] && (v[1] || 0) >= min[1]);
  const noble = ['noble', 'oracular', 'plucky', 'questing', 'resolute'], trixie = ['trixie', 'forky', 'sid', 'duke'];
  let t64: boolean;
  if (id === 'ubuntu') t64 = atLeast(ver(os.VERSION_ID), [24, 4]);
  else if (os.UBUNTU_CODENAME) t64 = noble.includes(os.UBUNTU_CODENAME);
  else if (id === 'debian') t64 = os.VERSION_ID ? Number(os.VERSION_ID.split('.')[0]) >= 13 : trixie.includes(os.VERSION_CODENAME || 'sid');
  else if (id === 'kali') t64 = true; // rolling, and trixie-based now
  else t64 = trixie.includes(os.DEBIAN_CODENAME || os.VERSION_CODENAME || '');
  return { family: 'apt', t64, name };
}
/** How to add missing libraries: the distro's packages and the command for an admin (or a container build, as root) to run. command is null where Radial has no package names for the machine's distro. */
export interface LibraryFix { distro: string; packages: string[]; unmapped: string[]; command: string | null }
export function libraryFix(missing: string[]): LibraryFix {
  const d = distro();
  const packages: string[] = [], unmapped: string[] = [];
  if (d.family === 'apt') {
    for (const so of missing) {
      const hit = APT[so.replace(/\.so(\..*)?$/, '.so')];
      if (!hit) { unmapped.push(so); continue; }
      const pkg = hit[1] && d.t64 ? `${hit[0]}t64` : hit[0];
      if (!packages.includes(pkg)) packages.push(pkg);
    }
  } else unmapped.push(...missing);
  const sudo = deps.isRoot() ? '' : 'sudo ';
  return { distro: d.name, packages, unmapped, command: packages.length ? `${sudo}apt-get update && ${sudo}apt-get install -y --no-install-recommends ${packages.join(' ')}` : null };
}
/** Whether a Linux machine has no font at all, where fontconfig looks first. Chrome then lays text out with no width, and the page's inline text (a link in a paragraph) has no size for the overlay to find: `radial fields` leaves it out, without an error. null off Linux. */
export function fontsMissing(): boolean | null {
  if (deps.platform !== 'linux') return null;
  const home = deps.env.HOME;
  return !['/usr/share/fonts', '/usr/local/share/fonts', ...(home ? [path.join(home, '.fonts'), path.join(home, '.local', 'share', 'fonts')] : [])].some((d) => deps.hasFont(d));
}
/** What to run to give the machine a font: Debian's and Ubuntu's fonts-liberation (Playwright's own pick), else in words. */
export function fontsFix(): string {
  return distro().family === 'apt' ? `${deps.isRoot() ? '' : 'sudo '}apt-get update && ${deps.isRoot() ? '' : 'sudo '}apt-get install -y --no-install-recommends fonts-liberation` : 'install a font package (Liberation or DejaVu, say) with this machine\'s package manager';
}
/** The words for it. */
export const FONTS_MISSING = 'No font is installed, so Chrome lays text out with no width and `radial fields` leaves inline text (a link inside a paragraph, say) out without saying so.';
/** Playwright's own installer of a browser's libraries (Debian and Ubuntu), for when the missing ones can't be named. */
export function depsCommand(): string {
  const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`; // single-quoted, so a path with spaces pastes whole
  return `${deps.isRoot() ? '' : 'sudo '}${q(process.execPath)} ${q(deps.playwrightCli() || 'node_modules/playwright-core/cli.js')} install-deps ${SHELL}`;
}
/** The words for missing libraries: which, the packages that hold them, and who runs the fix. */
function librariesMessage(who: string, missing: string[], fix: LibraryFix): string {
  const unmapped = fix.unmapped.length ? ` Radial has no ${fix.packages.length ? 'other ' : ''}package name for ${fix.unmapped.join(', ')} on ${fix.distro}: install what provides ${fix.unmapped.length === 1 ? 'it' : 'them'}.` : '';
  const packages = fix.packages.length ? ` (${fix.distro}: ${fix.packages.join(', ')})` : '';
  return `${who} can't start: this machine is missing ${missing.length === 1 ? 'a system library' : `${missing.length} system libraries`}, ${missing.join(', ')}${packages}. Adding them needs an admin, or root in a container build.${unmapped}`;
}

// ── Starting and choosing ─────────────────────────────────────────────────

/** Chrome's own switches: no new windows from a page (window.open answers null), no sound. */
export const LAUNCH_ARGS = ['--block-new-web-contents', '--mute-audio'];
/** One try at a candidate, and how it went. */
export interface Attempt { source: BrowserSource; executable: string; ok: boolean; error?: string; missing?: string[]; packages?: string[]; fix?: string }
/** No browser started: why, in words, and what to run. */
export interface Unavailable { ok: false; error: string; fix?: string; missing?: string[]; packages?: string[]; explicit: boolean; attempts: Attempt[] }
/** A browser that started, and what was tried before it. */
export interface Started<B> { ok: true; browser: B; candidate: Candidate; attempts: Attempt[] }
/** Thrown by a page host's launch when no browser started; launchFailure answers it as it is. */
export class BrowserUnavailable extends Error {
  readonly failure: Unavailable;
  constructor(failure: Unavailable) { super(failure.error); this.failure = failure; }
}

const firstLine = (message: string): string => message.split('\n').map((l) => l.replace(/^browserType\.launch:\s*/, '').trim()).find((l) => l && !/^[╔║╚═]/.test(l)) || 'unknown error';

/** Why a candidate didn't start: its missing libraries by ldd (all of them, where Chrome's own error names one), else the launch error's first line. */
async function diagnose(c: Candidate, e: unknown): Promise<Attempt> {
  const message = String((e as Error)?.message || e);
  const base = { source: c.source, executable: c.executable, ok: false as const };
  let missing = (await libraryReport(c.executable)).missing;
  if (!missing.length) { const m = /error while loading shared libraries: (\S+?):/.exec(message); if (m) missing = [m[1]]; }
  if (missing.length) {
    const fix = libraryFix(missing);
    return { ...base, error: librariesMessage(describe(c), missing, fix), missing, packages: fix.packages, ...(fix.command ? { fix: fix.command } : {}) };
  }
  if (/Host system is missing dependencies|missing dependencies to run browsers/i.test(message)) return { ...base, error: `${describe(c)} can't start: this machine is missing system libraries it needs, and Radial couldn't tell which.`, ...(c.source === 'managed' ? { fix: depsCommand() } : {}) };
  if (/Executable doesn't exist/i.test(message)) return { ...base, error: `${describe(c)} isn't there.`, ...(c.source === 'managed' ? { fix: 'radial browser install' } : {}) };
  return { ...base, error: `${describe(c)} didn't start: ${firstLine(message)}` };
}

/**
 * The one choice: tries each candidate by starting it (start decides how, so a
 * page host keeps the browser it started), and answers the first that does.
 * RADIAL_BROWSER_PATH alone when it's set. When none starts, the answer says
 * why for each, in order, with the fix of the first that has one.
 */
/** How long the whole choice may take, every candidate and the retry without a sandbox included. */
export const LAUNCH_BUDGET_MS = 90000;
export async function launchFirst<B>(start: (c: Candidate) => Promise<B>, list: Candidates = candidates(), budgetMs: number = LAUNCH_BUDGET_MS): Promise<Started<B> | Unavailable> {
  if (list.problem) return { ok: false, error: list.problem, explicit: true, attempts: [] };
  if (!list.list.length) return { ok: false, explicit: false, attempts: [], error: noBrowserYet(), fix: 'radial browser install' };
  const attempts: Attempt[] = [];
  const deadline = Date.now() + budgetMs;
  for (const c of list.list) {
    const left = deadline - Date.now();
    const TIMED_OUT = Symbol('timed out');
    let timer: NodeJS.Timeout | undefined;
    const started = start(c);
    try {
      const won = await Promise.race([started, new Promise<typeof TIMED_OUT>((r) => { timer = setTimeout(() => r(TIMED_OUT), Math.max(0, left)); })]);
      if (won === TIMED_OUT) {
        started.then((b) => (b as { close?: () => Promise<void> }).close?.(), () => {}); // a browser that arrives late is closed, not leaked
        attempts.push({ source: c.source, executable: c.executable, ok: false, error: `${describe(c)} didn't start within ${Math.round(budgetMs / 1000)} s (the limit for choosing a browser), so no other was tried.` });
        break;
      }
      attempts.push({ source: c.source, executable: c.executable, ok: true }); return { ok: true, browser: won, candidate: c, attempts };
    } catch (e) { attempts.push(await diagnose(c, e)); }
    finally { clearTimeout(timer); }
  }
  const first = attempts.find((a) => a.fix) || attempts[0];
  const alone = list.list.length === 1 && !list.explicit && list.list[0].source === 'managed' ? ` There's no other browser to fall back on: no Chrome or Chromium at the usual system paths, and ${BROWSER_ENV} isn't set.` : '';
  return { ok: false, explicit: list.explicit, attempts, error: attempts.map((a) => a.error).join(' ') + alone, ...(first.fix ? { fix: first.fix } : {}), ...(first.missing ? { missing: first.missing, packages: first.packages } : {}) };
}
function noBrowserYet(): string {
  const info = browserInfo();
  return info.playwright ? `There's no browser to start: ${info.name} ${info.version} isn't installed, and there's no Chrome or Chromium at the usual system paths or in ${BROWSER_ENV}.` : noPlaywright();
}

/** What starting a candidate did: the browser, and whether Chrome's sandbox is on (and why not). */
export interface Launched { browser: Browser; sandbox: boolean; reason: string | null }
/**
 * Starts a candidate the way radial serve does, with Chrome's sandbox where this
 * machine gives it one: tried first unless sandbox is false (a launch before
 * showed this machine can't), and given up only for a failure sandboxFailure
 * recognizes. The managed browser is Playwright's own pick; any other is
 * launched by its path.
 */
export async function startCandidate(pw: Pick<typeof import('playwright-core'), 'chromium'>, c: Candidate, sandbox: boolean | null = null): Promise<Launched> {
  const base = { headless: true, args: LAUNCH_ARGS, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, timeout: 60000, ...(c.source === 'managed' ? {} : { executablePath: c.executable }) };
  let reason: string | null = null;
  if (sandbox !== false) {
    try { return { browser: await pw.chromium.launch({ ...base, chromiumSandbox: true }), sandbox: true, reason: null }; }
    catch (e) { reason = sandboxFailure(String((e as Error)?.message || e)); if (!reason) throw e; }
  }
  return { browser: await pw.chromium.launch({ ...base, chromiumSandbox: false }), sandbox: false, reason };
}

/** What a launch test found: the browser started and closed, with or without Chrome's sandbox (and why not), or why nothing did. */
export type Probe = { ok: true; candidate: Candidate; version: string; sandbox: boolean; reason: string | null; attempts: Attempt[] } | Unavailable;
/** Starts the chosen browser (or only the one given) and closes it: the test doctor and the install make, which a file's existence isn't. */
export async function probe(only?: Candidate): Promise<Probe> {
  const pw = deps.playwright();
  if (!pw) return { ok: false, error: noPlaywright(), explicit: false, attempts: [] };
  const r = await launchFirst(async (c) => {
    const s = await startCandidate(pw, c);
    const version = s.browser.version();
    await s.browser.close();
    return { version, sandbox: s.sandbox, reason: s.reason };
  }, only ? { list: [only], explicit: true, problem: null } : candidates());
  return r.ok ? { ok: true, candidate: r.candidate, ...r.browser, attempts: r.attempts } : r;
}

/**
 * What `radial browser install` answers (and prints with --json). libraries,
 * on Linux: installed (as root, just now), present (nothing was missing), or
 * unknown (ldd couldn't read the browser here). launched: the browser was
 * started and closed, which is the proof it runs.
 */
export type InstallReply =
  | { ok: true; state: 'installed' | 'already'; name: string; version: string | null; executable: string; libraries?: 'installed' | 'present' | 'unknown'; launched: true; sandbox: boolean; /** Linux with no font installed: what that does, and what to run. */ warning?: string; fix?: string }
  | { ok: false; code: 'no-playwright' | 'failed' | 'missing-libraries'; error: string; fix?: string; missing?: string[]; packages?: string[]; executable?: string };

/**
 * Installs the browser: downloads it unless it's there, then on Linux looks
 * for the libraries it links that this machine lacks. As root it installs
 * them with Playwright's installer; anyone else gets them named, with the
 * command an admin runs. Last it starts the browser and closes it: that, not
 * the file, is what "installed" means. progress hears what the installers print.
 */
export async function install(progress: (text: string) => void = () => {}): Promise<InstallReply> {
  const registry = deps.registry();
  const exe = registry?.findExecutable(SHELL);
  if (!registry || !exe) return { ok: false, code: 'no-playwright', error: noPlaywright() };
  const before = browserInfo();
  if (!before.installed) {
    // Playwright's downloader prints its progress with console.log: send it where progress goes (stderr under --json).
    const log = console.log;
    console.log = (...args: unknown[]) => progress(format(...args) + '\n');
    try { await registry.install([exe], { force: false, gc: false }); } // gc: false leaves other Playwright installs' browsers be
    catch (e) { return { ok: false, code: 'failed', error: `Downloading ${SHELL_NAME} failed: ${String((e as Error).message || e).trim().split('\n')[0]}` }; }
    finally { console.log = log; }
  }
  const after = browserInfo();
  if (!after.installed || !after.executable) return { ok: false, code: 'failed', error: `${SHELL_NAME} isn't where Playwright put it (${after.dir || 'unknown'}).` };
  const candidate: Candidate = { source: 'managed', executable: after.executable, name: `${SHELL_NAME}${after.version ? ' ' + after.version : ''}` };
  let libraries: 'installed' | 'present' | 'unknown' | undefined;
  if (deps.platform === 'linux') {
    let report = await libraryReport(after.executable);
    libraries = report.checked ? 'present' : 'unknown';
    if (report.missing.length && deps.isRoot()) {
      progress(`Installing the libraries ${SHELL_NAME} needs (Playwright's install-deps)…\n`);
      const r = await deps.run(process.execPath, [deps.playwrightCli()!, 'install-deps', SHELL], progress); // the registry was found, so its cli.js is beside it
      if (r.code !== 0) return { ok: false, code: 'failed', error: `Installing the browser's system libraries failed${r.error ? ` (${r.error})` : ''}. Its output is above.`, executable: after.executable };
      report = await libraryReport(after.executable);
      libraries = 'installed';
    }
    if (report.missing.length) {
      const fix = libraryFix(report.missing);
      return { ok: false, code: 'missing-libraries', error: librariesMessage(SHELL_NAME, report.missing, fix), fix: fix.command || depsCommand(), missing: report.missing, packages: fix.packages, executable: after.executable };
    }
  }
  const started = await probe(candidate);
  if (!started.ok) return { ok: false, code: started.missing?.length ? 'missing-libraries' : 'failed', error: started.error, ...(started.fix ? { fix: started.fix } : {}), ...(started.missing ? { missing: started.missing, packages: started.packages } : {}), executable: after.executable };
  return { ok: true, state: before.installed ? 'already' : 'installed', name: SHELL_NAME, version: started.version || after.version, executable: after.executable, ...(libraries ? { libraries } : {}), launched: true, sandbox: started.sandbox, ...(fontsMissing() ? { warning: FONTS_MISSING, fix: fontsFix() } : {}) };
}

/**
 * `radial browser [install]` as the CLI runs it: with no action, whether the
 * browser is installed (exit 0) or not (1); install fetches it (0, or 1 when
 * it couldn't, or the libraries it needs are missing). --json prints one object.
 */
export async function command(positional: string[], flags: Flags, io: Pick<CliIo, 'stdout' | 'stderr'>): Promise<number> {
  const json = !!flags.json;
  const action = positional[0] || null;
  if (action && action !== 'install') {
    const error = `Unknown browser command: ${action}. Use radial browser or radial browser install.`;
    if (json) io.stdout.write(JSON.stringify({ ok: false, code: 'bad-request', error }) + '\n'); else io.stderr.write(`radial: ${error}\n`);
    return 2;
  }
  if (!action) {
    const info = browserInfo(), pick = candidates();
    const chosen = pick.list[0] || null;
    if (json) io.stdout.write(JSON.stringify({ ok: true, ...info, selected: chosen, ...(pick.problem ? { problem: pick.problem } : {}) }) + '\n');
    else if (pick.problem) io.stdout.write(pick.problem + '\n');
    else if (!info.playwright && !chosen) io.stdout.write(noPlaywright() + '\n');
    else if (chosen) io.stdout.write(`radial serve uses ${describe(chosen)} for screenshots, page fields and migration compares. \`radial doctor\` starts it to check.\n`);
    else io.stdout.write(`No browser yet. \`radial browser install\` fetches ${info.name} ${info.version} into ${info.dir}; a Chrome or Chromium on this machine works too (${BROWSER_ENV} names one).\n`);
    return chosen ? 0 : 1;
  }
  const progress = (text: string) => (json ? io.stderr : io.stdout).write(text);
  const r = await install(progress);
  if (json) io.stdout.write(JSON.stringify(r) + '\n');
  else if (r.ok) io.stdout.write(`${r.state === 'already' ? `${r.name} ${r.version} was already installed` : `Installed ${r.name} ${r.version}`}: ${r.executable}\n${r.libraries === 'installed' ? 'Its system libraries are installed too.\n' : ''}It starts and closes here (${r.sandbox ? 'with' : 'without'} Chrome's sandbox).\nA running radial serve uses it from its next page op.\n${r.warning ? `${r.warning}\n  Fix: ${r.fix}\n` : ''}`);
  else io.stderr.write(`radial: ${r.error}\n${r.fix ? `  Fix: ${r.fix}\n` : ''}`);
  return r.ok ? 0 : 1;
}
