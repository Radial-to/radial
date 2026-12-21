// `radial browser [install]` and `radial doctor` (src/headless/browser.ts and
// doctor.ts): the browser radial serve does page work with, and what serve
// needs on a machine. Playwright's registry, its install-deps and the machine
// are stand-ins here (browser.deps, doctor.deps): nothing is downloaded and
// apt never runs. test/headlessBrowser.e2e.mts runs the real browser.

import { test, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';

import * as browser from '../src/headless/browser';
import * as doctor from '../src/headless/doctor';
import * as cli from '../src/main/cli';
import type { BrowserDeps, Registry, RegistryExecutable, RunResult } from '../src/headless/browser';
import type { DoctorDeps } from '../src/headless/doctor';
import type { CliIo } from '../src/main/cli';
import { tmpDir } from './support/tmp';

const realBrowser: BrowserDeps = { ...browser.deps };
const realDoctor: DoctorDeps = { ...doctor.deps };
afterEach(() => { Object.assign(browser.deps, realBrowser); Object.assign(doctor.deps, realDoctor); });

/** Playwright's registry as the stand-in sees it: the shell's executable lives in dir; install writes it and logs the way Playwright does. */
function fakeRegistry(dir: string) {
  const executable = path.join(dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
  const installs: { names: string[]; options: unknown }[] = [];
  const shell: RegistryExecutable = { name: 'chromium-headless-shell', directory: dir, browserVersion: '151.0.7922.34', executablePath: () => executable };
  const registry: Registry = {
    findExecutable: (name) => (name === 'chromium-headless-shell' ? shell : undefined),
    async install(executables, options) {
      installs.push({ names: executables.map((e) => e.name), options });
      console.log('Downloading Chrome Headless Shell 151.0.7922.34 from https://cdn.example/x.zip');
      fs.mkdirSync(path.dirname(executable), { recursive: true }); fs.writeFileSync(executable, '');
    },
  };
  return { registry, executable, installs, shell };
}
/** What /etc/os-release says on the two machines the missing libraries were measured on (a node:22 image is Debian 12). */
const UBUNTU_2404 = 'PRETTY_NAME="Ubuntu 24.04.5 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\nUBUNTU_CODENAME=noble\n';
const DEBIAN_12 = 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nNAME="Debian GNU/Linux"\nVERSION_ID="12"\nVERSION_CODENAME=bookworm\nID=debian\n';
/** The libraries `ldd chrome-headless-shell` reported missing for a non-root user on those two images, as measured. */
const LDD_DEBIAN_12 = ['libnspr4.so', 'libnss3.so', 'libnssutil3.so', 'libatk-1.0.so.0', 'libatk-bridge-2.0.so.0', 'libdbus-1.so.3', 'libXcomposite.so.1', 'libXdamage.so.1', 'libXfixes.so.3', 'libXrandr.so.2', 'libgbm.so.1', 'libxkbcommon.so.0', 'libasound.so.2', 'libatspi.so.0'];
const LDD_UBUNTU_2404 = ['libglib-2.0.so.0', 'libgobject-2.0.so.0', 'libnspr4.so', 'libnss3.so', 'libnssutil3.so', 'libgio-2.0.so.0', 'libatk-1.0.so.0', 'libatk-bridge-2.0.so.0', 'libdbus-1.so.3', 'libX11.so.6', 'libXcomposite.so.1', 'libXdamage.so.1', 'libXext.so.6', 'libXfixes.so.3', 'libXrandr.so.2', 'libgbm.so.1', 'libexpat.so.1', 'libxcb.so.1', 'libxkbcommon.so.0', 'libasound.so.2', 'libatspi.so.0'];
const lddOutput = (missing: string[]): RunResult => ({ code: 0, stderr: '', stdout: `\tlinux-vdso.so.1 (0x00007ffd)\n${missing.map((l) => `\t${l} => not found\n`).join('')}\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x00007f)\n` });
const LDD_NONE = lddOutput([]);
/** A browser as the stand-in Playwright starts it. */
function fakeStarted() { const b = { closed: false, version: () => '151.0.7922.34', close: async () => { b.closed = true; } }; return b; }
/**
 * The machine as a test describes it: the platform, root or not, what ldd and each other command it runs
 * answer (a list answers in turn, its last one from then on), which os-release it has, the browsers on its
 * system paths, and what launching does. Playwright and the system are stand-ins: nothing starts.
 */
function machine({ platform, root = false, answers = [], ldd = LDD_NONE, os = UBUNTU_2404, files = {}, env = {}, fonts = true, launch }: {
  platform: NodeJS.Platform; root?: boolean; answers?: [RegExp, RunResult | RunResult[]][]; ldd?: RunResult | RunResult[]; os?: string;
  /** Files that exist: path → { mode, uid } (a regular file). */
  files?: Record<string, { mode?: number; uid?: number; dir?: boolean }>; env?: NodeJS.ProcessEnv; /** Whether the machine has a font. */ fonts?: boolean; launch?: (options: Record<string, unknown>) => unknown;
}) {
  const ran: string[] = [], launched: Record<string, unknown>[] = [], started: ReturnType<typeof fakeStarted>[] = [];
  const next = (answer: RunResult | RunResult[]) => (Array.isArray(answer) ? (answer.length > 1 ? answer.shift()! : answer[0]) : answer);
  Object.assign(browser.deps, {
    platform, isRoot: () => root, playwrightCli: () => __filename, playwrightVersion: () => '1.62.1', // a cli.js that exists
    env, uid: () => (root ? 0 : 1000), hasFont: () => fonts,
    readFile: (f: string) => (f === '/etc/os-release' ? os : null),
    stat: (f: string) => { const x = files[f]; return x ? { file: !x.dir, mode: x.mode ?? 0o755, uid: x.uid ?? 0 } : null; },
    playwright: () => ({ chromium: { async launch(options: Record<string, unknown>) {
      launched.push(options);
      if (launch) { const r = launch(options); if (r instanceof Error) throw r; if (r) return r; }
      const b = fakeStarted(); started.push(b); return b;
    } } }),
    async run(command: string, args: string[], onOutput?: (text: string) => void): Promise<RunResult> {
      if (command === 'ldd') { ran.push('ldd'); return next(ldd); }
      const line = args.slice(1).join(' ');
      ran.push(line);
      const hit = answers.find(([re]) => re.test(line));
      const r = next(hit ? hit[1] : { code: 0, stdout: '', stderr: '' });
      if (onOutput && r.stdout) onOutput(r.stdout);
      return r;
    },
  });
  return Object.assign(ran, { launched, started });
}
/**
 * doctor's view of a machine that has everything beyond the tools a test
 * names: node-pty prebuilt, plenty of inotify watches, Claude Code signed in
 * with an API key, no Codex. Tests override what they look at.
 */
function readyMachine(): Partial<DoctorDeps> {
  return {
    pty: () => ({ ok: true, from: 'prebuilt', target: 'linux-x64 (glibc)', root: '/radial/node_modules/node-pty' }),
    readFile: (file: string) => (file === '/proc/sys/fs/inotify/max_user_watches' ? '524288\n' : null),
    size: () => null,
    version: (command: string) => (command === 'claude' ? '2.1.282 (Claude Code)' : command === 'codex' ? 'codex-cli 0.163.0' : null),
    keychainHas: () => false,
    env: { ANTHROPIC_API_KEY: 'sk-test-never-printed' },
    home: '/home/someone',
  };
}
/** A CLI io that keeps what's written. */
function io(): Pick<CliIo, 'stdout' | 'stderr'> & { out(): string; err(): string } {
  let out = '', err = '';
  return { stdout: { write: (s: string) => { out += s; } }, stderr: { write: (s: string) => { err += s; } }, out: () => out, err: () => err };
}

test('browserInfo: which browser radial serve uses, where it goes, and whether it is there', () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry; browser.deps.playwrightVersion = () => '1.62.1';
  assert.deepEqual(browser.browserInfo(), { playwright: '1.62.1', name: 'Chrome Headless Shell', version: '151.0.7922.34', dir: fake.shell.directory, executable: fake.executable, installed: false });
  fs.mkdirSync(path.dirname(fake.executable), { recursive: true }); fs.writeFileSync(fake.executable, '');
  assert.equal(browser.browserInfo().installed, true);
  browser.deps.registry = () => null;
  assert.deepEqual(browser.browserInfo(), { playwright: null, name: 'Chrome Headless Shell', version: null, dir: null, executable: null, installed: false });
});

test('install on a Mac downloads the shell and nothing else, leaves other installs’ browsers be, starts and closes it, and says so the second time', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  const ran = machine({ platform: 'darwin' });
  const progress: string[] = [];
  const first = await browser.install((t) => progress.push(t));
  assert.deepEqual(first, { ok: true, state: 'installed', name: 'Chrome Headless Shell', version: '151.0.7922.34', executable: fake.executable, launched: true, sandbox: true });
  assert.deepEqual(fake.installs, [{ names: ['chromium-headless-shell'], options: { force: false, gc: false } }], 'one browser, no garbage collection');
  assert.match(progress.join(''), /^Downloading Chrome Headless Shell/, 'Playwright’s console output goes where progress goes');
  assert.deepEqual([...ran], [], 'no system libraries to check on a Mac');
  assert.equal(ran.launched.length, 1, 'it was started…'); assert.equal(ran.started[0].closed, true, '…and closed');
  assert.equal(ran.launched[0].executablePath, undefined, 'the managed browser is Playwright’s own pick');
  const again = await browser.install();
  assert.equal(again.ok && again.state, 'already'); assert.equal(fake.installs.length, 1, 'nothing downloaded again');
});

test('install on Linux as root: the libraries ldd finds missing come from Playwright’s installer, then ldd checks again, then the browser starts and closes', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  let ran = machine({ platform: 'linux', root: true, ldd: [lddOutput(['libnss3.so', 'libgbm.so.1']), LDD_NONE], answers: [[/^install-deps chromium-headless-shell$/, { code: 0, stdout: 'Installing dependencies...\n', stderr: '' }]] });
  const progress: string[] = [];
  const r = await browser.install((t) => progress.push(t));
  assert.ok(r.ok && r.libraries === 'installed' && r.launched, JSON.stringify(r));
  assert.deepEqual([...ran], ['ldd', 'install-deps chromium-headless-shell', 'ldd']);
  assert.match(progress.join(''), /Installing dependencies/);
  // Nothing missing: Playwright's installer isn't run at all.
  ran = machine({ platform: 'linux', root: true });
  const present = await browser.install();
  assert.ok(present.ok && present.libraries === 'present' && present.state === 'already', JSON.stringify(present));
  assert.deepEqual([...ran], ['ldd'], 'nothing to install');
  // The installer fails.
  machine({ platform: 'linux', root: true, ldd: lddOutput(['libnss3.so']), answers: [[/^install-deps/, { code: 1, stdout: '', stderr: 'E: no' }]] });
  const failed = await browser.install();
  assert.deepEqual(failed.ok ? null : [failed.code, failed.error], ['failed', 'Installing the browser\'s system libraries failed. Its output is above.']);
  // It ran, and the libraries are still missing: named, with the command (root: no sudo).
  machine({ platform: 'linux', root: true, ldd: lddOutput(['libnss3.so', 'libasound.so.2']) });
  const still = await browser.install();
  assert.deepEqual(still.ok ? null : [still.code, still.missing, still.fix], ['missing-libraries', ['libnss3.so', 'libasound.so.2'], 'apt-get update && apt-get install -y --no-install-recommends libnss3 libasound2t64']);
});

test('install on Linux without root names the libraries that are missing and the exact command, with the packages the distro calls them: Ubuntu 24.04’s t64 names, Debian 12’s plain ones', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  machine({ platform: 'linux', os: UBUNTU_2404, ldd: lddOutput(LDD_UBUNTU_2404) });
  const ubuntu = await browser.install();
  assert.equal(ubuntu.ok, false);
  assert.ok(!ubuntu.ok && ubuntu.code === 'missing-libraries' && ubuntu.executable === fake.executable);
  assert.deepEqual(!ubuntu.ok && ubuntu.missing, LDD_UBUNTU_2404);
  assert.deepEqual(!ubuntu.ok && ubuntu.packages, ['libglib2.0-0t64', 'libnspr4', 'libnss3', 'libatk1.0-0t64', 'libatk-bridge2.0-0t64', 'libdbus-1-3', 'libx11-6', 'libxcomposite1', 'libxdamage1', 'libxext6', 'libxfixes3', 'libxrandr2', 'libgbm1', 'libexpat1', 'libxcb1', 'libxkbcommon0', 'libasound2t64', 'libatspi2.0-0t64']);
  assert.equal(!ubuntu.ok && ubuntu.fix, 'sudo apt-get update && sudo apt-get install -y --no-install-recommends libglib2.0-0t64 libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libdbus-1-3 libx11-6 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libgbm1 libexpat1 libxcb1 libxkbcommon0 libasound2t64 libatspi2.0-0t64');
  assert.match(!ubuntu.ok ? ubuntu.error : '', /^Chrome Headless Shell can't start: this machine is missing 21 system libraries, libglib-2\.0\.so\.0, .*, libatspi\.so\.0 \(Ubuntu 24\.04\.5 LTS: libglib2\.0-0t64, .*\)\. Adding them needs an admin, or root in a container build\.$/);
  assert.ok(fs.existsSync(fake.executable), 'the download itself needs no root');
  assert.equal(machine({ platform: 'linux', os: UBUNTU_2404, ldd: lddOutput(LDD_UBUNTU_2404) }).launched.length, 0, 'a browser with libraries missing isn’t started');
  machine({ platform: 'linux', os: DEBIAN_12, ldd: lddOutput(LDD_DEBIAN_12) });
  const debian = await browser.install();
  assert.equal(!debian.ok && debian.fix, 'sudo apt-get update && sudo apt-get install -y --no-install-recommends libnspr4 libnss3 libatk1.0-0 libatk-bridge2.0-0 libdbus-1-3 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libxkbcommon0 libasound2 libatspi2.0-0');
  // ldd can't read the browser (a stand-in for a machine without it): the launch itself says what's missing, in Chrome's own words.
  machine({ platform: 'linux', os: UBUNTU_2404, ldd: { code: 127, stdout: '', stderr: '', error: 'spawn ldd ENOENT' }, launch: () => new Error('browserType.launch: \n[pid=9][err] chrome-headless-shell: error while loading shared libraries: libnss3.so: cannot open shared object file: No such file or directory') });
  const viaLaunch = await browser.install();
  assert.deepEqual(viaLaunch.ok ? null : [viaLaunch.code, viaLaunch.missing, viaLaunch.fix], ['missing-libraries', ['libnss3.so'], 'sudo apt-get update && sudo apt-get install -y --no-install-recommends libnss3']);
  // A distro Radial has no package names for: the libraries, and Playwright's own installer.
  machine({ platform: 'linux', os: 'PRETTY_NAME="Alpine Linux v3.20"\nID=alpine\n', ldd: lddOutput(['libnss3.so']) });
  const other = await browser.install();
  assert.match(!other.ok ? other.error : '', /Radial has no package name for libnss3\.so on Alpine Linux v3\.20: install what provides it\./);
  assert.match(!other.ok ? other.fix! : '', /^sudo .* install-deps chromium-headless-shell$/);
  // A browser that links everything but still won't start: its own error, not a library claim.
  machine({ platform: 'linux', launch: () => new Error('browserType.launch: Failed to launch: spawn EACCES') });
  const eacces = await browser.install();
  assert.deepEqual(eacces.ok ? null : [eacces.code, eacces.missing], ['failed', undefined]);
  assert.match(eacces.ok ? '' : eacces.error, /didn't start: Failed to launch: spawn EACCES$/);
});

test('install without playwright-core says how to get it', async () => {
  browser.deps.registry = () => null;
  const r = await browser.install();
  assert.equal(r.ok ? null : r.code, 'no-playwright');
  assert.match(r.ok ? '' : r.error, /needs playwright-core, which isn't installed next to Radial\. Run npm install in .*, then radial browser install\./);
});

test('libraryFix: Ubuntu 24.04 and Debian 13 name the t64 packages, Ubuntu 22.04 and Debian 12 don’t, and a library with no known package is said so', () => {
  const missing = ['libasound.so.2', 'libatk-1.0.so.0', 'libatk-bridge-2.0.so.0', 'libatspi.so.0', 'libcups.so.2', 'libglib-2.0.so.0', 'libgio-2.0.so.0', 'libnss3.so', 'libgbm.so.1', 'libpangocairo-1.0.so.0', 'libX11.so.6'];
  const t64 = ['libasound2t64', 'libatk1.0-0t64', 'libatk-bridge2.0-0t64', 'libatspi2.0-0t64', 'libcups2t64', 'libglib2.0-0t64', 'libnss3', 'libgbm1', 'libpangocairo-1.0-0', 'libx11-6'];
  const plain = ['libasound2', 'libatk1.0-0', 'libatk-bridge2.0-0', 'libatspi2.0-0', 'libcups2', 'libglib2.0-0', 'libnss3', 'libgbm1', 'libpangocairo-1.0-0', 'libx11-6'];
  const on = (os: string, root = false) => { machine({ platform: 'linux', os, root }); return browser.libraryFix(missing); };
  assert.deepEqual(on(UBUNTU_2404).packages, t64);
  assert.deepEqual(on('ID=ubuntu\nVERSION_ID="25.10"\nPRETTY_NAME="Ubuntu 25.10"\n').packages, t64, 'later Ubuntus too');
  assert.deepEqual(on('ID=ubuntu\nVERSION_ID="22.04"\nPRETTY_NAME="Ubuntu 22.04.5 LTS"\n').packages, plain);
  assert.deepEqual(on(DEBIAN_12).packages, plain);
  assert.deepEqual(on('ID=debian\nVERSION_ID="13"\nPRETTY_NAME="Debian GNU/Linux 13 (trixie)"\n').packages, t64);
  assert.deepEqual(on('ID=debian\nPRETTY_NAME="Debian GNU/Linux forky/sid"\nVERSION_CODENAME=forky\n').packages, t64, 'testing has no VERSION_ID');
  assert.deepEqual(on('ID=linuxmint\nID_LIKE="ubuntu debian"\nUBUNTU_CODENAME=noble\nPRETTY_NAME="Linux Mint 22"\n').packages, t64, 'a derivative follows the Ubuntu it is built on');
  assert.equal(on(UBUNTU_2404, true).command, `apt-get update && apt-get install -y --no-install-recommends ${t64.join(' ')}`, 'as root there is no sudo');
  machine({ platform: 'linux', os: UBUNTU_2404 });
  const odd = browser.libraryFix(['libnss3.so', 'libfoo.so.1']);
  assert.deepEqual([odd.packages, odd.unmapped, odd.command], [['libnss3'], ['libfoo.so.1'], 'sudo apt-get update && sudo apt-get install -y --no-install-recommends libnss3']);
  assert.deepEqual(browser.libraryFix(['libfoo.so.1']).command, null);
});

test('libraryReport: ldd’s missing libraries, nothing when it finds none, and "can’t tell" for a script, no ldd, or another OS', async () => {
  machine({ platform: 'linux', ldd: lddOutput(['libnss3.so', 'libnss3.so', 'libgbm.so.1']) });
  assert.deepEqual(await browser.libraryReport('/x'), { checked: true, missing: ['libnss3.so', 'libgbm.so.1'] });
  machine({ platform: 'linux' });
  assert.deepEqual(await browser.libraryReport('/x'), { checked: true, missing: [] });
  machine({ platform: 'linux', ldd: { code: 1, stdout: '', stderr: '\tnot a dynamic executable\n' } });
  assert.deepEqual(await browser.libraryReport('/usr/bin/chromium'), { checked: false, missing: [] });
  machine({ platform: 'linux', ldd: { code: null, stdout: '', stderr: '', error: 'spawn ldd ENOENT' } });
  assert.equal((await browser.libraryReport('/x')).checked, false);
  machine({ platform: 'darwin' });
  assert.equal((await browser.libraryReport('/x')).checked, false);
});

test('candidates: RADIAL_BROWSER_PATH alone, else the managed browser, then system Chrome or Chromium that only root or this user can change; an invalid path is a problem, not a fallback', () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  fs.mkdirSync(path.dirname(fake.executable), { recursive: true }); fs.writeFileSync(fake.executable, '');
  const exe = { mode: 0o755, uid: 0 };
  // Order: the managed browser, then each system path in the list's order.
  machine({ platform: 'linux', files: { '/usr/bin/chromium': exe, '/usr/bin/google-chrome-stable': exe } });
  assert.deepEqual(browser.candidates().list.map((c) => [c.source, c.executable]), [['managed', fake.executable], ['system', '/usr/bin/google-chrome-stable'], ['system', '/usr/bin/chromium']]);
  // No managed browser: the system one is the choice.
  fs.rmSync(fake.executable);
  assert.deepEqual(browser.candidates().list.map((c) => c.executable), ['/usr/bin/google-chrome-stable', '/usr/bin/chromium']);
  // Not trusted: writable by group or everyone, owned by another user, not executable, a directory.
  machine({ platform: 'linux', files: { '/usr/bin/google-chrome-stable': { mode: 0o775, uid: 0 }, '/usr/bin/google-chrome': { mode: 0o757, uid: 0 }, '/opt/google/chrome/chrome': { mode: 0o755, uid: 4242 }, '/usr/bin/chromium': { mode: 0o644, uid: 0 }, '/usr/lib/chromium/chromium': { dir: true, mode: 0o755 }, '/usr/bin/chromium-browser': { mode: 0o755, uid: 1000 } } });
  assert.deepEqual(browser.candidates().list.map((c) => c.executable), ['/usr/bin/chromium-browser'], 'only the one this user owns passes');
  machine({ platform: 'linux' });
  assert.deepEqual(browser.candidates(), { list: [], explicit: false, problem: null });
  // The macOS apps, and nothing system-wide on Windows.
  machine({ platform: 'darwin', files: { '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome': exe } });
  assert.deepEqual(browser.candidates().list.map((c) => c.source), ['system']);
  machine({ platform: 'win32', files: { '/usr/bin/chromium': exe } });
  assert.deepEqual(browser.candidates().list, []);
  // The variable: one candidate, nothing else even when others exist.
  machine({ platform: 'linux', env: { RADIAL_BROWSER_PATH: '/opt/mine/chrome' }, files: { '/opt/mine/chrome': { mode: 0o700, uid: 1000 }, '/usr/bin/chromium': exe } });
  assert.deepEqual(browser.candidates(), { list: [{ source: 'env', executable: '/opt/mine/chrome', name: 'chrome' }], explicit: true, problem: null });
  // Invalid: each says what's wrong and what to do.
  const problem = (value: string, files: Record<string, { mode?: number; uid?: number; dir?: boolean }> = {}) => { machine({ platform: 'linux', env: { RADIAL_BROWSER_PATH: value }, files: { '/usr/bin/chromium': exe, ...files } }); return browser.candidates(); };
  assert.match(problem('chrome').problem!, /^RADIAL_BROWSER_PATH is "chrome", which isn't an absolute path\./);
  assert.match(problem('/nowhere/chrome').problem!, /^RADIAL_BROWSER_PATH points at \/nowhere\/chrome, which doesn't exist\. Give the full path of a Chrome or Chromium executable, or unset it/);
  assert.match(problem('/opt/dir', { '/opt/dir': { dir: true } }).problem!, /which is not a file\./);
  assert.match(problem('/opt/data', { '/opt/data': { mode: 0o644 } }).problem!, /which isn't executable\./);
  assert.deepEqual(problem('/nowhere/chrome').list, [], 'and the system browser is not used instead');
  assert.deepEqual(problem('  ').explicit, false, 'blank is unset');
});

test('launchFirst and probe: the first candidate that starts and closes; one that fails over to the next, with why; the variable alone; no browser at all', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  fs.mkdirSync(path.dirname(fake.executable), { recursive: true }); fs.writeFileSync(fake.executable, '');
  const exe = { mode: 0o755, uid: 0 };
  // The managed browser starts.
  let m = machine({ platform: 'linux', files: { '/usr/bin/chromium': exe } });
  const first = await browser.probe();
  assert.ok(first.ok && first.candidate.source === 'managed' && first.version === '151.0.7922.34' && first.sandbox, JSON.stringify(first));
  assert.equal(m.started.length, 1); assert.equal(m.started[0].closed, true, 'it was closed again');
  // It's missing libraries; Chromium starts instead, and the answer says what the managed one lacked.
  m = machine({ platform: 'linux', files: { '/usr/bin/chromium': exe }, ldd: [lddOutput(['libnss3.so']), LDD_NONE], launch: (o) => (o.executablePath ? undefined : new Error('browserType.launch: error while loading shared libraries: libnss3.so: cannot open')) });
  const fell = await browser.probe();
  assert.ok(fell.ok && fell.candidate.source === 'system' && fell.candidate.executable === '/usr/bin/chromium', JSON.stringify(fell));
  assert.deepEqual(fell.ok && fell.attempts.map((a) => [a.source, a.ok, a.missing]), [['managed', false, ['libnss3.so']], ['system', true, undefined]]);
  assert.deepEqual(m.launched.map((l) => l.executablePath), [undefined, '/usr/bin/chromium'], 'the managed one by Playwright’s pick, then the system one by its path');
  // Neither starts: every reason, in order, and the first fix.
  machine({ platform: 'linux', files: { '/usr/bin/chromium': exe }, ldd: [lddOutput(['libnss3.so']), LDD_NONE], launch: (o) => new Error(o.executablePath ? 'browserType.launch: Failed to launch: spawn EACCES' : 'browserType.launch: error while loading shared libraries: libnss3.so: x') });
  const none = await browser.probe();
  assert.ok(!none.ok);
  assert.match(!none.ok ? none.error : '', /^Chrome Headless Shell .* can't start: this machine is missing a system library, libnss3\.so \(Ubuntu 24\.04\.5 LTS: libnss3\)\. Adding them needs an admin, or root in a container build\. chromium \(found on this machine: \/usr\/bin\/chromium\) didn't start: Failed to launch: spawn EACCES$/);
  assert.equal(!none.ok && none.fix, 'sudo apt-get update && sudo apt-get install -y --no-install-recommends libnss3');
  // RADIAL_BROWSER_PATH: only it, its source said; failing, no fallback.
  m = machine({ platform: 'linux', env: { RADIAL_BROWSER_PATH: '/opt/mine/chrome' }, files: { '/opt/mine/chrome': { mode: 0o755, uid: 1000 }, '/usr/bin/chromium': exe } });
  const mine = await browser.probe();
  assert.ok(mine.ok && mine.candidate.source === 'env'); assert.deepEqual(m.launched.map((l) => l.executablePath), ['/opt/mine/chrome']);
  machine({ platform: 'linux', env: { RADIAL_BROWSER_PATH: '/opt/mine/chrome' }, files: { '/opt/mine/chrome': { mode: 0o755, uid: 1000 }, '/usr/bin/chromium': exe }, launch: () => new Error('browserType.launch: Failed to launch: spawn ENOEXEC') });
  const broken = await browser.probe();
  assert.ok(!broken.ok && broken.explicit);
  assert.match(!broken.ok ? broken.error : '', /^chrome \(from RADIAL_BROWSER_PATH: \/opt\/mine\/chrome\) didn't start: Failed to launch: spawn ENOEXEC$/);
  // An invalid path never starts anything.
  m = machine({ platform: 'linux', env: { RADIAL_BROWSER_PATH: '/nowhere' }, files: { '/usr/bin/chromium': exe } });
  const invalid = await browser.probe();
  assert.ok(!invalid.ok && invalid.explicit && /doesn't exist/.test(invalid.error)); assert.equal(m.launched.length, 0);
  // Nothing installed, nothing on the system.
  fs.rmSync(fake.executable);
  machine({ platform: 'linux' });
  const empty = await browser.probe();
  assert.ok(!empty.ok && empty.fix === 'radial browser install' && /isn't installed, and there's no Chrome or Chromium at the usual system paths/.test(empty.error));
  // Sandbox: a launch that fails only for want of one is retried without it, and says why; another failure isn't.
  m = machine({ platform: 'linux', root: true, launch: (o) => (o.chromiumSandbox ? new Error('browserType.launch: Running as root without --no-sandbox is not supported.') : undefined) });
  fs.writeFileSync(fake.executable, '');
  const root = await browser.probe();
  assert.deepEqual(root.ok && [root.sandbox, root.reason], [false, 'it runs as root, where Chrome refuses its sandbox']);
  assert.deepEqual(m.launched.map((l) => l.chromiumSandbox), [true, false]);
});

test('radial browser: which browser it would use (exit 0 or 1), install with --json prints one object and its progress on stderr, a wrong action is a usage error', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  machine({ platform: 'darwin' });
  const before = io(); assert.equal(await browser.command([], {}, before), 1);
  assert.equal(before.out(), `No browser yet. \`radial browser install\` fetches Chrome Headless Shell 151.0.7922.34 into ${fake.shell.directory}; a Chrome or Chromium on this machine works too (RADIAL_BROWSER_PATH names one).\n`);
  const inst = io(); assert.equal(await browser.command(['install'], { json: true }, inst), 0);
  const reply = JSON.parse(inst.out()) as browser.InstallReply;
  assert.equal(reply.ok && reply.state, 'installed');
  assert.match(inst.err(), /^Downloading Chrome Headless Shell/, 'progress on stderr, so stdout stays one JSON object');
  const after = io(); assert.equal(await browser.command([], { json: true }, after), 0);
  const said = JSON.parse(after.out()) as browser.BrowserInfo & { selected: browser.Candidate };
  assert.deepEqual([said.installed, said.selected.source], [true, 'managed']);
  const human = io(); assert.equal(await browser.command(['install'], {}, human), 0);
  assert.match(human.out(), /^Chrome Headless Shell 151\.0\.7922\.34 was already installed: .*\nIt starts and closes here \(with Chrome's sandbox\)\.\nA running radial serve uses it from its next page op\.\n$/);
  const bad = io(); assert.equal(await browser.command(['remove'], {}, bad), 2);
  assert.match(bad.err(), /Unknown browser command: remove/);
  // Libraries missing on Linux: exit 1, the libraries named, the command to run.
  machine({ platform: 'linux', ldd: lddOutput(['libnss3.so', 'libasound.so.2']) });
  const missing = io(); assert.equal(await browser.command(['install'], {}, missing), 1);
  assert.match(missing.err(), /^radial: Chrome Headless Shell can't start: this machine is missing 2 system libraries, libnss3\.so, libasound\.so\.2 \(Ubuntu 24\.04\.5 LTS: libnss3, libasound2t64\)\. .*\n {2}Fix: sudo apt-get update && sudo apt-get install -y --no-install-recommends libnss3 libasound2t64\n$/);
  // A system browser alone is a choice too; an invalid RADIAL_BROWSER_PATH is exit 1 with what's wrong.
  fs.rmSync(fake.executable);
  machine({ platform: 'linux', files: { '/usr/bin/chromium': { mode: 0o755, uid: 0 } } });
  const system = io(); assert.equal(await browser.command([], {}, system), 0);
  assert.match(system.out(), /^radial serve uses chromium \(found on this machine: \/usr\/bin\/chromium\) for screenshots/);
  machine({ platform: 'linux', env: { RADIAL_BROWSER_PATH: '/nowhere' } });
  const invalid = io(); assert.equal(await browser.command([], {}, invalid), 1);
  assert.match(invalid.out(), /^RADIAL_BROWSER_PATH points at \/nowhere, which doesn't exist\./);
});

test('doctor: Node and git are required, ps, lsof and the browser are not, and each missing one says what to run', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  machine({ platform: 'linux' });
  Object.assign(doctor.deps, { ...readyMachine(), nodeVersion: '24.12.0', gitVersion: () => '2.39.5', which: (name: string) => (name === 'apt-get' ? '/usr/bin/apt-get' : name === 'ps' ? '/bin/ps' : name === 'claude' ? '/usr/bin/claude' : null) });
  const list = await doctor.checks();
  assert.deepEqual(list.map((c) => [c.name, c.ok, c.required]), [['node', true, true], ['git', true, true], ['node-pty', true, false], ['ps', true, false], ['lsof', false, false], ['inotify', true, false], ['claude', true, false], ['codex', true, false], ['browser', false, false]]);
  assert.equal(list.find((c) => c.name === 'lsof')!.fix, 'sudo apt-get install -y lsof');
  assert.equal(list.find((c) => c.name === 'browser')!.fix, 'radial browser install');
  const out = io(); assert.equal(await doctor.command([], {}, out), 0, 'serve runs without the optional ones');
  assert.match(out.out(), /^What radial serve needs on this machine:\n {2}ok {7}node {7}24\.12\.0\n/);
  assert.match(out.out(), /\n {2}missing {2}lsof .*\n {22}Fix: sudo apt-get install -y lsof\n/);
  assert.match(out.out(), /radial serve runs; it can do more with lsof and the browser\.\n$/);
  // The browser installed: doctor starts it and closes it, and says which file that was and where it came from; on Linux its libraries too, and whether it runs with Chrome's sandbox.
  fs.mkdirSync(path.dirname(fake.executable), { recursive: true }); fs.writeFileSync(fake.executable, '');
  const dataDir = tmpDir('radial-doctor-');
  let m = machine({ platform: 'linux', root: true, launch: (o) => (o.chromiumSandbox ? new Error('browserType.launch: Running as root without --no-sandbox is not supported. See https://crbug.com/638180.') : undefined) });
  const withBrowser = await doctor.checks(dataDir);
  const b = withBrowser.find((c) => c.name === 'browser')!;
  assert.deepEqual([b.ok, b.executable, b.source], [true, fake.executable, 'managed']);
  assert.equal(b.detail, `Chrome Headless Shell 151.0.7922.34 (downloaded by radial browser install: ${fake.executable}) version 151.0.7922.34 started and closed.`);
  assert.equal(m.started.length, 1, 'one launch, for the browser and the sandbox both'); assert.equal(m.started[0].closed, true);
  assert.deepEqual(withBrowser.find((c) => c.name === 'libraries')!.ok, true);
  assert.equal(withBrowser.find((c) => c.name === 'libraries')!.detail, 'Everything the browser links is installed.');
  const sandbox = withBrowser.find((c) => c.name === 'sandbox')!;
  assert.deepEqual([sandbox.ok, sandbox.required, sandbox.fix], [false, false, 'run radial serve as a user other than root']);
  assert.equal(sandbox.detail, 'The browser runs without Chrome\'s sandbox: it runs as root, where Chrome refuses its sandbox. Page work still works, with less protection from the sites it opens.');
  // A running serve's own record wins over a launch: what its browser is doing now.
  fs.writeFileSync(browser.sandboxFile(dataDir), JSON.stringify({ sandbox: true, reason: null, pid: process.pid, at: Date.now() }));
  const running = (await doctor.checks(dataDir)).find((c) => c.name === 'sandbox')!;
  assert.deepEqual([running.ok, running.detail], [true, 'radial serve\'s browser runs with Chrome\'s sandbox.']);
  // A record left by a serve that's gone is ignored.
  fs.writeFileSync(browser.sandboxFile(dataDir), JSON.stringify({ sandbox: true, reason: null, pid: 2 ** 22 + 12345, at: 0 }));
  assert.equal((await doctor.checks(dataDir)).find((c) => c.name === 'sandbox')!.ok, false);
  // Libraries missing, no other browser: the browser line says which and why, the libraries line says what to run, no sandbox line.
  m = machine({ platform: 'linux', ldd: lddOutput(['libnss3.so', 'libasound.so.2']), launch: () => new Error('browserType.launch: error while loading shared libraries: libnss3.so: cannot open shared object file') });
  const broken = await doctor.checks(dataDir);
  const bb = broken.find((c) => c.name === 'browser')!, lib = broken.find((c) => c.name === 'libraries')!;
  assert.equal(bb.ok, false); assert.equal(bb.detail, `${fake.executable} can't start: 2 system libraries it links are missing (below).`);
  assert.deepEqual([lib.ok, lib.missing, lib.packages, lib.fix], [false, ['libnss3.so', 'libasound.so.2'], ['libnss3', 'libasound2t64'], 'sudo apt-get update && sudo apt-get install -y --no-install-recommends libnss3 libasound2t64']);
  assert.equal(broken.some((c) => c.name === 'sandbox'), false);
  const text = io(); await doctor.command([], {}, text);
  assert.match(text.out(), /\n {2}missing {2}libraries {2}Missing: libnss3\.so, libasound\.so\.2 \(packages libnss3, libasound2t64\)\..*\n {22}Fix: sudo apt-get update && sudo apt-get install -y --no-install-recommends libnss3 libasound2t64\n/);
  // The managed browser can't start but a system Chromium can: that's the one doctor reports, and why the other wasn't.
  m = machine({ platform: 'linux', files: { '/usr/bin/chromium': { mode: 0o755, uid: 0 } }, ldd: [lddOutput(['libnss3.so']), LDD_NONE], launch: (o) => (o.executablePath ? undefined : new Error('browserType.launch: error while loading shared libraries: libnss3.so: x')) });
  const fell = (await doctor.checks(dataDir)).find((c) => c.name === 'browser')!;
  assert.deepEqual([fell.ok, fell.source, fell.executable], [true, 'system', '/usr/bin/chromium']);
  assert.match(fell.detail, /^chromium \(found on this machine: \/usr\/bin\/chromium\) version 151\.0\.7922\.34 started and closed\. Used instead of: Chrome Headless Shell .* can't start: this machine is missing a system library, libnss3\.so/);
  // RADIAL_BROWSER_PATH is the whole choice: its source is said, and a bad one is the browser line's problem with no launch.
  m = machine({ platform: 'linux', env: { RADIAL_BROWSER_PATH: '/opt/mine/chrome' }, files: { '/opt/mine/chrome': { mode: 0o755, uid: 1000 } } });
  const mine = (await doctor.checks(dataDir)).find((c) => c.name === 'browser')!;
  assert.deepEqual([mine.ok, mine.source, mine.executable], [true, 'env', '/opt/mine/chrome']);
  m = machine({ platform: 'linux', env: { RADIAL_BROWSER_PATH: '/nowhere' } });
  const bad = (await doctor.checks(dataDir)).find((c) => c.name === 'browser')!;
  assert.deepEqual([bad.ok, m.launched.length], [false, 0]); assert.match(bad.detail, /^RADIAL_BROWSER_PATH points at \/nowhere, which doesn't exist\./);
  // A launch that fails for another reason: the browser line says so, and there is no sandbox line.
  machine({ platform: 'linux', launch: () => new Error('browserType.launch: Failed to launch: spawn EACCES') });
  const other = await doctor.checks(dataDir);
  assert.match(other.find((c) => c.name === 'browser')!.detail, /didn't start: Failed to launch: spawn EACCES/);
  assert.equal(other.some((c) => c.name === 'sandbox' || c.name === 'libraries'), false);
  assert.equal(browser.sandboxFailure('Running as root without --no-sandbox is not supported. See https://crbug.com/638180.'), 'it runs as root, where Chrome refuses its sandbox');
  assert.equal(browser.sandboxFailure('[FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! If you are running on Ubuntu 23.10+'), 'this machine gives it no user namespaces');
  assert.equal(browser.sandboxFailure('Host system is missing dependencies to run browsers'), null);
  // Too old a Node, and no git: serve can't run.
  Object.assign(doctor.deps, { nodeVersion: '20.11.0', gitVersion: () => null });
  const json = io(); assert.equal(await doctor.command([], { json: true }, json), 1);
  const r = JSON.parse(json.out()) as { ok: boolean; checks: doctor.Check[] };
  assert.equal(r.ok, false);
  assert.match(r.checks[0].detail, /^20\.11\.0 is too old: Radial runs on Node 22\.18 or newer\.$/);
  assert.equal(r.checks[1].fix, 'sudo apt-get install -y git');
  const human = io(); assert.equal(await doctor.command([], {}, human), 1);
  assert.match(human.out(), /\nradial serve can't run without Node 22\.18 or newer and git\.\n$/);
});

test('doctor: node-pty, the inotify watch limit on Linux, and which agent CLIs are installed and signed in, never printing a secret', async () => {
  machine({ platform: 'linux' });
  browser.deps.registry = () => null; // no playwright-core: the browser line says so and nothing launches
  const dir = tmpDir('radial-doctor-agents-');
  const files: Record<string, string> = { '/proc/sys/fs/inotify/max_user_watches': '8192\n' };
  Object.assign(doctor.deps, {
    ...readyMachine(), nodeVersion: '24.12.0', gitVersion: () => '2.39.5',
    which: (name: string) => (['apt-get', 'ps', 'lsof', 'claude', 'codex'].includes(name) ? `/usr/bin/${name}` : null),
    pty: () => ({ ok: false, from: null, target: 'linux-x64 (musl)', root: '/radial/node_modules/node-pty', error: 'Error loading shared library ld-linux-x86-64.so.2', fix: 'sudo apt-get install -y python3 make g++, then npm rebuild -g radial-cli' }),
    readFile: (file: string) => files[file] ?? null,
    size: (file: string) => (files[file] != null ? files[file].length : null),
    env: {}, home: dir,
  });
  const byName = async () => Object.fromEntries((await doctor.checks(dir)).map((c) => [c.name, c]));
  let c = await byName();
  // node-pty doesn't load: agent sessions can't start, serve still runs, and the fix is the build tools then a rebuild.
  assert.deepEqual([c['node-pty'].ok, c['node-pty'].required], [false, false]);
  assert.match(c['node-pty'].detail, /^It doesn't load on linux-x64 \(musl\) \(Error loading shared library ld-linux-x86-64\.so\.2\), so agent sessions can't start; everything else works\.$/);
  assert.match(c['node-pty'].fix!, /^sudo apt-get install -y python3 make g\+\+, then npm rebuild /);
  // 8192 watches is low: the sysctl line, and how to keep it.
  assert.deepEqual([c.inotify.ok, c.inotify.label], [false, 'low']);
  assert.equal(c.inotify.fix, 'sudo sysctl fs.inotify.max_user_watches=524288, and to keep it after a restart: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-radial.conf (in a container, run both on the host)');
  // Both CLIs installed, neither signed in: both say what to run.
  assert.deepEqual([c.claude.ok, c.claude.label, c.codex.ok, c.codex.label], [false, 'sign in', false, 'sign in']);
  assert.match(c.claude.detail, /^2\.1\.282 \(Claude Code\), but no sign-in found\./);
  assert.match(c.claude.fix!, /ANTHROPIC_API_KEY/); assert.match(c.codex.fix!, /codex login --with-api-key/);
  const out = io(); assert.equal(await doctor.command([], {}, out), 0, 'none of these stop serve');
  assert.match(out.out(), /\n {2}low {6}inotify {4}Only 8192 file watches per user\./);
  assert.match(out.out(), /\n {2}sign in {2}claude {5}2\.1\.282/);
  assert.match(out.out(), /radial serve runs; it can do more with node-pty, more file watches, a signed-in Claude Code, a signed-in Codex and the browser\.\n$/);
  // Signed in: Claude Code's credentials file, Codex's auth.json with ChatGPT tokens. Only the kind is said, never what's inside.
  files[path.join(dir, '.claude', '.credentials.json')] = JSON.stringify({ claudeAiOauth: { accessToken: 'secret-access-token-value' } });
  files[path.join(dir, '.codex', 'auth.json')] = JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: 'secret-id-token-value' } });
  files['/proc/sys/fs/inotify/max_user_watches'] = '524288';
  c = await byName();
  assert.deepEqual([c.claude.ok, c.claude.detail, c.codex.ok, c.codex.detail], [true, '2.1.282 (Claude Code), signed in with a Claude account.', true, 'codex-cli 0.163.0, signed in with a ChatGPT account.']);
  assert.deepEqual([c.inotify.ok, c.inotify.detail], [true, '524288 file watches per user.']);
  // An API key in the environment, or Codex's own: named by variable, never by value.
  Object.assign(doctor.deps, { env: { ANTHROPIC_API_KEY: 'sk-test-value-never-printed', CODEX_HOME: path.join(dir, 'elsewhere') } });
  files[path.join(dir, 'elsewhere', 'auth.json')] = JSON.stringify({ OPENAI_API_KEY: 'sk-test-codex-value-never-printed' });
  const json = io(); await doctor.command([], { json: true }, json);
  assert.ok(!/never-printed|secret-/.test(json.out()), 'no secret in the output');
  c = await byName();
  assert.equal(c.claude.detail, '2.1.282 (Claude Code), signed in with an API key (ANTHROPIC_API_KEY).');
  assert.equal(c.codex.detail, 'codex-cli 0.163.0, signed in with an API key (codex login --with-api-key).');
  // Codex alone, signed in: a missing Claude Code is no problem, as sessions run Codex.
  Object.assign(doctor.deps, { env: {}, which: (name: string) => (['apt-get', 'codex'].includes(name) ? `/usr/bin/${name}` : null) });
  files[path.join(dir, '.codex', 'auth.json')] = JSON.stringify({ tokens: { id_token: 'x' } });
  c = await byName();
  assert.deepEqual([c.claude.ok, c.claude.detail, c.claude.fix], [true, 'Not installed. Agent sessions run Codex.', undefined]);
  // Neither installed: Claude Code is what to install; Codex stays optional.
  Object.assign(doctor.deps, { which: () => null });
  c = await byName();
  assert.deepEqual([c.claude.ok, c.codex.ok], [false, true]);
  assert.match(c.claude.fix!, /^npm install -g @anthropic-ai\/claude-code/);
  // Not on Linux: no inotify line.
  machine({ platform: 'darwin' });
  assert.equal((await byName()).inotify, undefined);
});

test('the CLI runs radial browser and radial doctor on this machine, and tells a Mac app’s user they need neither', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  machine({ platform: 'darwin' });
  const mac = { ...io(), env: { RADIAL_CLI_FLAVOR: 'packaged' }, cwd: '/', isTTY: false, connect: () => Promise.reject(new Error('no')), launch: () => {} } as CliIo & { out(): string };
  assert.equal(await cli.main(['browser', 'install'], mac), 0);
  assert.match(mac.out(), /^Radial for Mac shows pages in its own window, so it needs no browser install\. `radial browser` is for radial serve/);
  assert.deepEqual(fake.installs, [], 'nothing downloaded for a Mac app');
  const serve = { ...io(), env: { RADIAL_CLI_FLAVOR: 'headless', RADIAL_DATA_DIR: tmpDir('radial-browser-data-') }, cwd: '/', isTTY: false, connect: () => Promise.reject(new Error('no')), launch: () => {} } as CliIo & { out(): string };
  assert.equal(await cli.main(['browser', '--json'], serve), 1, 'not installed');
  assert.equal((JSON.parse(serve.out()) as browser.BrowserInfo).installed, false);
});

test('fonts: a Linux machine with no font file is said so (Chrome then gives inline text no width, and radial fields leaves it out), in install and in doctor, with the package to add; one with a font says nothing', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  machine({ platform: 'linux', fonts: false });
  const bare = await browser.install();
  assert.ok(bare.ok && /^No font is installed, so Chrome lays text out with no width and `radial fields` leaves inline text/.test(bare.warning!), JSON.stringify(bare));
  assert.equal(bare.ok && bare.fix, 'sudo apt-get update && sudo apt-get install -y --no-install-recommends fonts-liberation');
  const human = io(); assert.equal(await browser.command(['install'], {}, human), 0, 'a browser that runs is installed; the warning is a warning');
  assert.match(human.out(), /\nNo font is installed, so Chrome .*\n {2}Fix: sudo apt-get update && sudo apt-get install -y --no-install-recommends fonts-liberation\n$/);
  Object.assign(doctor.deps, { ...readyMachine(), nodeVersion: '24.12.0', gitVersion: () => '2.39.5', which: () => '/usr/bin/x' });
  const fonts = (await doctor.checks(tmpDir('radial-doctor-'))).find((c) => c.name === 'fonts')!;
  assert.deepEqual([fonts.ok, fonts.required, fonts.fix], [false, false, 'sudo apt-get update && sudo apt-get install -y --no-install-recommends fonts-liberation']);
  machine({ platform: 'linux', os: 'PRETTY_NAME="Alpine Linux"\nID=alpine\n', fonts: false });
  assert.match((await doctor.checks(tmpDir('radial-doctor-'))).find((c) => c.name === 'fonts')!.fix!, /^install a font package/);
  machine({ platform: 'linux' });
  const fine = await browser.install();
  assert.ok(fine.ok && fine.warning === undefined);
  assert.equal((await doctor.checks(tmpDir('radial-doctor-'))).some((c) => c.name === 'fonts'), false);
  machine({ platform: 'darwin', fonts: false });
  assert.equal(browser.fontsMissing(), null, 'only Linux has the problem');
});

test('ldd: /usr/bin/ldd when it is there, a PATH lookup only when it is not, and a stuck ldd is given up on', async () => {
  const seen: [string, number | undefined][] = [];
  const record = (m: ReturnType<typeof machine>) => { const run = browser.deps.run; browser.deps.run = (c, a, o, t) => { seen.push([c, t]); return run(c, a, o, t); }; return m; };
  record(machine({ platform: 'linux', files: { '/usr/bin/ldd': {} } }));
  await browser.libraryReport('/x');
  record(machine({ platform: 'linux' }));
  await browser.libraryReport('/x');
  assert.deepEqual(seen, [['/usr/bin/ldd', 10000], ['ldd', 10000]]);
  // The real runner kills a command that outlives its limit, and says so.
  Object.assign(browser.deps, realBrowser);
  const t0 = Date.now();
  const hung = await browser.deps.run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], undefined, 200);
  assert.match(hung.error || '', /took longer than \d+ s/);
  assert.ok(Date.now() - t0 < 5000);
});

test('launchFirst gives the whole choice a time limit and names the candidate that used it', async () => {
  const exe = { mode: 0o755, uid: 0 };
  machine({ platform: 'linux', files: { '/usr/bin/chromium': exe, '/usr/bin/google-chrome': exe } });
  const list = browser.candidates();
  assert.ok(list.list.length >= 2);
  let closed = false;
  const slow = await browser.launchFirst(async (c) => {
    if (c === list.list[0]) { await new Promise((r) => setTimeout(r, 80)); return { close: async () => { closed = true; } }; }
    return { close: async () => {} };
  }, list, 30);
  assert.ok(!slow.ok);
  assert.equal(slow.attempts.length, 1, 'no other candidate is tried once the time is up');
  assert.match(slow.attempts[0].error || '', /didn't start within \d+ s/);
  assert.ok(browser.LAUNCH_BUDGET_MS === 90000);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(closed, true, 'a browser that arrives late is closed');
});

test('the install-deps command single-quotes the node and the cli.js paths; Kali is a t64 distro', () => {
  machine({ platform: 'linux', os: 'ID=kali\nID_LIKE=debian\nVERSION_ID="2025.4"\n' });
  assert.equal(browser.libraryFix(['libasound.so.2'])!.packages[0], 'libasound2t64');
  const was = process.execPath;
  Object.defineProperty(process, 'execPath', { value: "/opt/my node/it's/node", configurable: true });
  try { assert.match(browser.depsCommand(), /^sudo '\/opt\/my node\/it'\\''s\/node' '.*' install-deps /); }
  finally { Object.defineProperty(process, 'execPath', { value: was, configurable: true }); }
});

test('doctor: when ldd can’t read the browser, the libraries check says "not checked", not that everything is installed', async () => {
  const fake = fakeRegistry(tmpDir('radial-browser-'));
  browser.deps.registry = () => fake.registry;
  fs.mkdirSync(path.dirname(fake.executable), { recursive: true }); fs.writeFileSync(fake.executable, '');
  machine({ platform: 'linux', ldd: { code: 1, stdout: '', stderr: 'not a dynamic executable' } });
  Object.assign(doctor.deps, { ...readyMachine(), nodeVersion: '24.12.0', gitVersion: () => '2.39.5', which: () => '/usr/bin/x' });
  assert.match((await doctor.checks(tmpDir('radial-doctor-'))).find((c) => c.name === 'libraries')!.detail!, /^Not checked: /);
});
