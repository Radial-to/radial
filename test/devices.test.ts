// `radial devices` (Device protocol v1): pairing, the connection, jobs, containment and token hygiene, against a fake
// server that speaks the protocol and fake `claude` and `codex` commands that emit the agents' own event formats.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import * as devices from '../src/headless/devices';
import * as agents from '../src/headless/devices/agents';
import * as gitwork from '../src/headless/devices/gitwork';
import { backoffMs, STOP_MESSAGES } from '../src/headless/devices/client';
import { CLI_RULES, killAllNow, Runner } from '../src/headless/devices/runner';
import { configDir, cacheDir, deviceFile, readDevice, sameHost } from '../src/headless/devices/store';
import { makeOrigin, startFakeServer, writeFakeAgents } from './support/fakeDevices';
import type { FakeServer, Msg } from './support/fakeDevices';
import { tmpDir } from './support/tmp';

const READ = 'ghs_' + 'R'.repeat(36);
const realDeps = { ...devices.deps };
const realGit = gitwork.gitDeps.run;
const savedEnv = { ...process.env };

interface Rig { dir: string; server: FakeServer; env: NodeJS.ProcessEnv; out: string[]; err: string[]; io: { stdout: { write(t: string): void }; stderr: { write(t: string): void }; env: NodeJS.ProcessEnv }; origin: { gitDir: string; sha: string }; log: string; gitCalls: { args: string[]; env: NodeJS.ProcessEnv }[]; interrupt: () => void; config: string; cache: string }
let rig: Rig;

async function setup(files: Record<string, string> = { 'index.html': '<h1>Hello</h1>\n', 'old.txt': 'old\n', 'web/index.html': '<h1>Hello</h1>\n', 'web/old.txt': 'old\n' }): Promise<Rig> {
  const dir = tmpDir('radial-devices-');
  const server = await startFakeServer();
  const config = path.join(dir, 'config'), cache = path.join(dir, 'cache');
  writeFakeAgents(path.join(dir, 'bin'));
  process.env.PATH = `${path.join(dir, 'bin')}${path.delimiter}${savedEnv.PATH}`;
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: config, XDG_CACHE_HOME: cache, RADIAL_URL: server.url };
  process.env.FAKE_LOG = path.join(dir, 'agent.log');
  const origin = makeOrigin(path.join(dir, 'remote'), files);
  const out: string[] = [], err: string[] = [], gitCalls: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const r: Rig = { dir, server, env, out, err, io: { stdout: { write: (t) => { out.push(t); } }, stderr: { write: (t) => { err.push(t); } }, env }, origin, log: process.env.FAKE_LOG, gitCalls, interrupt: () => {}, config, cache };
  Object.assign(devices.deps, {
    where: () => ({ env, platform: 'linux' as const, home: path.join(dir, 'home') }),
    timing: { connectFloorMs: 0, pingMs: 60, idleMs: 5000, recheckMs: 600000, backoffBaseMs: 20, backoffMaxMs: 200, stableMs: 100000, jitter: 0, random: () => 0.5 },
    onInterrupt: (fn: () => void) => { r.interrupt = fn; return () => {}; },
  });
  // GitHub's address stands for the local remote; every git call is noted.
  gitwork.gitDeps.run = (args, o) => {
    gitCalls.push({ args: [...args], env: o.env });
    return realGit(args.map((a) => (a === 'https://github.com/acme/site.git' ? `file://${origin.gitDir}` : a)), o);
  };
  rig = r;
  return r;
}
afterEach(async () => {
  Object.assign(devices.deps, realDeps); gitwork.gitDeps.run = realGit;
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
  if (rig) await rig.server.close();
});

const job = (over: Record<string, unknown> = {}): Msg => ({
  type: 'job', jobId: 'job_1', repo: { cloneUrl: 'https://github.com/acme/site.git', branch: 'radial/draft', baseSha: rig.origin.sha, folder: '' }, git: { token: READ, expiresAt: '2026-12-21T07:00:00Z' },
  agent: { id: 'claude-code', model: null }, prompt: 'Change the heading. Files are in {attachments}.', instructions: 'Be brief.', attachments: [], limits: { maxTurns: 40, timeoutSec: 60 },
  patchUrl: `${rig.server.url}/api/devices/jobs/job_1/patch`, ...over,
});
const paired = async (): Promise<void> => { assert.equal(await devices.command('devices pair', ['abcd-efgh'], {}, rig.io), 0, rig.err.join('')); };
/** `radial devices start`, running; stop() ends it the way Ctrl-C does and answers its exit code. */
async function started(): Promise<{ done: Promise<number>; stop: () => Promise<number> }> {
  const before = rig.server.received.filter((m) => m.type === 'hello').length;
  const done = devices.command('devices start', [], {}, rig.io);
  await rig.server.waitFor(() => rig.server.received.filter((m) => m.type === 'hello').length > before);
  return { done, stop: async () => { rig.interrupt(); return done; } };
}
const result = (id = 'job_1') => rig.server.waitFor((m) => (m.type === 'result' || m.type === 'error') && m.jobId === id);
const forJob = (id = 'job_1') => rig.server.received.filter((m) => m.jobId === id);
const lines = () => rig.out.join('').split('\n').filter(Boolean);
const agentLog = (): Record<string, any>[] => (fs.existsSync(rig.log) ? fs.readFileSync(rig.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const jobsLeft = (): string[] => { try { return fs.readdirSync(path.join(rig.cache, 'radial', 'jobs')); } catch { return []; } };

test('pairing: posts the code, name and platform; writes device.json at 0600 in a 0700 folder; says what to run next', async () => {
  await setup();
  assert.equal(await devices.command('devices pair', ['abcd efgh', ], { name: 'Work Mac' }, rig.io), 0, rig.err.join(''));
  assert.equal(rig.out.join(''), 'Paired as Work Mac. Run `radial devices start` to take requests.\n');
  assert.deepEqual(Object.keys(rig.server.pairs[0]).sort(), ['arch', 'cliVersion', 'code', 'name', 'os']);
  assert.deepEqual([rig.server.pairs[0].code, rig.server.pairs[0].name, rig.server.pairs[0].os], ['ABCD-EFGH', 'Work Mac', process.platform]);
  const w = devices.deps.where(rig.env);
  assert.equal(configDir(w), path.join(rig.config, 'radial'));
  assert.equal(fs.statSync(deviceFile(w)).mode & 0o777, 0o600);
  assert.equal(fs.statSync(configDir(w)).mode & 0o777, 0o700);
  const d = readDevice(w)!;
  assert.deepEqual([d.token, d.deviceId, d.name, d.base], [rig.server.token, 'dev_test1', 'Work Mac', rig.server.url]);
  assert.ok(!rig.out.join('').includes(rig.server.token) && !rig.err.join('').includes(rig.server.token), 'the token is never printed');
  // Paired once: a second pair says so and changes nothing.
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, rig.io), 1);
  assert.match(rig.err.join(''), /already paired as Work Mac\. Run `radial devices remove` first/);
});

test('pairing: the name defaults to the computer’s own; a wrong, used or expired code, a rate limit, a missing code and an unreachable host each say so and write nothing', async () => {
  await setup();
  devices.deps.hostname = () => 'Ines-MacBook.local';
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, rig.io), 0);
  assert.equal(rig.server.pairs[0].name, 'Ines-MacBook');
  fs.rmSync(deviceFile(devices.deps.where(rig.env)));
  rig.err.length = 0;
  assert.equal(await devices.command('devices pair', ['ZZZZ-ZZZZ'], {}, rig.io), 1);
  assert.match(rig.err.join(''), /^That code didn't work: That code is wrong, used or expired\. Get a new code in Radial and try again\.\n$/);
  rig.server.pairMode = 'invalid'; rig.err.length = 0;
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, rig.io), 1);
  assert.match(rig.err.join(''), /didn't work/);
  for (const [mode, status] of [['toomany', 409], ['invalid', 400]] as const) {
    rig.server.pairMessage = 'Hi\x1b]52;c;QUJD\x07\x1b[2J \u009b31m bye é'; rig.server.pairMode = mode; rig.err.length = 0;
    assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, rig.io), 1, String(status));
    const said = rig.err.join('');
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(said.replace(/\n$/, '')), JSON.stringify(said));
    assert.ok(said.includes('Hi]52;c;QUJD[2J 31m bye é'), JSON.stringify(said)); // é survives
    assert.equal(fs.existsSync(deviceFile(devices.deps.where(rig.env))), false, 'nothing saved');
  }
  rig.server.pairMessage = ''; rig.server.pairMode = 'ratelimit'; rig.err.length = 0;
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, rig.io), 1);
  assert.match(rig.err.join(''), /Too many tries/);
  for (const [mode, want] of [['toomany', /^You have 10 computers paired\. Remove one to add another\.\n$/], ['toomany_bare', /^This account has too many computers paired\. Remove one in Radial, then try again\.\n$/], ['toobig', /^Radial couldn't read that pairing request\. Update radial-cli and try again\.\n$/]] as const) {
    rig.server.pairMode = mode; rig.err.length = 0;
    assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, rig.io), 1, mode);
    assert.match(rig.err.join(''), want, mode);
    assert.equal(fs.existsSync(deviceFile(devices.deps.where(rig.env))), false, 'nothing saved');
  }
  rig.server.pairMode = 'ratelimit';
  rig.err.length = 0;
  assert.equal(await devices.command('devices pair', [], {}, rig.io), 2);
  rig.env.RADIAL_URL = 'http://127.0.0.1:1'; rig.err.length = 0;
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, rig.io), 1);
  assert.match(rig.err.join(''), /Couldn't reach 127\.0\.0\.1:1/);
  assert.equal(fs.existsSync(deviceFile(devices.deps.where(rig.env))), false, 'nothing was saved');
});

test('pairing refuses a connect address on another host, and a token that is not one', async () => {
  const r = await setup();
  const real = devices.deps.fetch;
  devices.deps.fetch = async (u, init) => { if (String(u).endsWith('/api/devices/pair')) return new Response(JSON.stringify({ deviceId: 'dev_x', token: r.server.token, connectUrl: 'wss://evil.example/api/devices/connect' }), { status: 200 }); return real(u, init); };
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, r.io), 1);
  assert.match(r.err.join(''), /different address/);
  devices.deps.fetch = async () => new Response(JSON.stringify({ deviceId: 'dev_x', token: 'short', connectUrl: `ws://127.0.0.1:${r.server.port}/api/devices/connect` }), { status: 200 });
  r.err.length = 0;
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, r.io), 1);
  assert.equal(readDevice(devices.deps.where(r.env)), null);
});

test('the config and cache folders: $XDG_CONFIG_HOME/radial, Application Support on a Mac, %APPDATA% on Windows', () => {
  const w = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}) => ({ env, platform, home: '/home/u' });
  assert.equal(configDir(w('linux', { XDG_CONFIG_HOME: '/x' })), '/x/radial');
  assert.equal(configDir(w('linux')), '/home/u/.config/radial');
  assert.equal(configDir(w('darwin')), '/home/u/Library/Application Support/radial');
  assert.equal(configDir(w('win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' })), path.join('C:\\Users\\u\\AppData\\Roaming', 'radial'));
  assert.equal(cacheDir(w('darwin')), '/home/u/Library/Caches/radial');
  assert.equal(cacheDir(w('linux', { XDG_CACHE_HOME: '/c' })), '/c/radial');
  assert.ok(sameHost('wss://app.radial.to/api/devices/connect', 'https://app.radial.to') && !sameHost('http://app.radial.to/x', 'https://app.radial.to') && !sameHost('https://evil.example/x', 'https://app.radial.to'));
});

test('connect: the token goes as a Bearer header and never in the URL; hello says what this computer can run, from the agents’ own commands; pings are answered', async () => {
  await setup(); await paired();
  const run = await started();
  assert.equal(rig.server.connects[0].auth, `Bearer ${rig.server.token}`);
  assert.ok(!rig.server.connects[0].url.includes('rdt_') && !rig.server.connects[0].url.includes('?'), 'the token is not in the URL');
  const hello = rig.server.received.find((m) => m.type === 'hello')!;
  assert.deepEqual([hello.os, hello.arch, hello.name, hello.running], [process.platform, process.arch, devices.defaultName(), null]);
  assert.deepEqual(hello.agents, [{ id: 'claude-code', version: '2.1.353', signedIn: true }, { id: 'codex', version: '0.178.0', signedIn: true }, { id: 'antigravity', version: '1.6.4', signedIn: true }, { id: 'cursor', version: '2026.12.15', signedIn: false }]);
  await rig.server.waitFor((m) => m.type === 'ping');
  assert.match(lines().join('\n'), /Connected as .*\. Waiting for jobs\./);
  assert.equal(await run.stop(), 0);
  assert.ok(!rig.out.join('').includes(rig.server.token));
});

test('sign-in comes only from the agent’s own status command: signed out reads false, and the agents’ files are never opened', async () => {
  await setup(); await paired();
  process.env.FAKE_SIGNED_OUT = '1'; process.env.FAKE_CODEX_OUT = '1';
  const found = await agents.detectAgents(process.env);
  assert.deepEqual(found.map((a) => [a.id, a.signedIn]), [['claude-code', false], ['codex', false], ['antigravity', true], ['cursor', false]]);
  assert.equal(agents.signedInFrom('codex', { code: 0, stdout: 'Logged in using ChatGPT', timedOut: false, missing: false }), true);
  assert.equal(agents.signedInFrom('codex', { code: null, stdout: '', timedOut: true, missing: false }), null);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'headless', 'devices', 'agents.ts'), 'utf8');
  assert.ok(!/\.claude|\.codex|auth\.json|readFileSync|readFile\b/.test(src), 'agents.ts reads no agent file');
});

test('backoff: 1, 2, 4 … up to 60 s, with ±20% jitter', () => {
  const t = { backoffBaseMs: 1000, backoffMaxMs: 60000, jitter: 0.2, random: () => 0.5 };
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 20].map((n) => backoffMs(n, t)), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.equal(backoffMs(2, { ...t, random: () => 0 }), 3200); assert.equal(backoffMs(2, { ...t, random: () => 1 }), 4800);
});

test('reconnect: after a plain close it connects again, says hello again, and waits longer each time; a quiet connection counts as offline after the idle limit', async () => {
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, backoffBaseMs: 40, backoffMaxMs: 1000 };
  const run = await started();
  const at: number[] = [];
  for (let i = 2; i <= 4; i++) { rig.server.closeSocket(1001); await rig.server.waitConnections(i); at.push(Date.now()); }
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(rig.server.received.filter((m) => m.type === 'hello').length, rig.server.connects.length, 'hello on every connect');
  assert.ok(lines().filter((l) => /^Disconnected\. Trying again in/.test(l)).length >= 3);
  await run.stop();
  await rig.server.close();
  // Silence: the server stops answering; the client gives the connection up and connects again.
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, idleMs: 200, pingMs: 5000 };
  rig.server.respondPongs = false;
  const quiet = await started();
  await rig.server.waitConnections(2, 4000);
  await quiet.stop();
});

test('close codes: 4401 deletes the token file, 4409 and 4426 stop and say so; all end the command with 1', async () => {
  for (const code of [4401, 4409, 4426]) {
    await setup(); await paired();
    const run = await started();
    rig.server.closeSocket(code);
    assert.equal(await run.done, 1, String(code));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(rig.server.connects.length, 1, `${code}: it does not reconnect`);
    assert.ok(lines().includes(STOP_MESSAGES[code]), `${code}: ${lines().join('|')}`);
    assert.equal(fs.existsSync(deviceFile(devices.deps.where(rig.env))), code !== 4401, `${code}: the token file`);
    await rig.server.close();
  }
  assert.match(STOP_MESSAGES[4401], /^This device was removed\. Pair it again/); assert.match(STOP_MESSAGES[4426], /^Update radial-cli: run `npm install -g radial-cli@latest`/); assert.match(STOP_MESSAGES[4409], /connected again from another place/);
  await setup(); await paired(); rig.server.welcomeMin = '99.0.0';
  const old = devices.command('devices start', [], {}, rig.io);
  assert.equal(await old, 1); assert.ok(lines().includes(STOP_MESSAGES[4426]));
});

test('a job with Claude Code: ack first, steps numbered from 1 with paths relative to the folder, a patch PUT with its sha256, then the result; the folder is deleted', async () => {
  await setup(); await paired();
  const run = await started();
  rig.server.send(job({ attachments: [{ name: '1-image.png', url: `${rig.server.url}/api/devices/files/f1`, bytes: 5 }] }));
  rig.server.files.set('f1', Buffer.from('PNG-5'));
  const res = await result();
  const msgs = forJob();
  assert.equal(msgs[0].type, 'ack', 'the ack comes before any other message');
  const steps = msgs.filter((m) => m.type === 'step');
  assert.deepEqual(steps.map((s) => s.seq), steps.map((_, i) => i + 1));
  assert.deepEqual(steps.map((s) => s.step), [
    { kind: 'text', text: 'Looking at the page' }, { kind: 'tool', verb: 'Read', detail: 'index.html' },
    { kind: 'tool', verb: 'Searched', detail: 'Hello' }, { kind: 'tool', verb: 'Looked in', detail: '.' },
    { kind: 'tool', verb: 'Edited', detail: 'index.html' }, { kind: 'tool', verb: 'Wrote', detail: 'notes.txt' }, { kind: 'tool', verb: 'WebFetch', detail: '' },
    { kind: 'text', text: 'Changed the heading.' }]);
  assert.equal(res.type, 'result'); assert.equal(res.outcome, 'changed');
  assert.equal(res.final, 'Changed the heading to say Hi there.');
  const put = rig.server.patches[0];
  assert.ok(put.ok, 'the sha256 header matches the uncompressed body, and the Bearer is the device token');
  assert.deepEqual(res.patch, { sha256: put.sha, bytes: put.body.length, files: 2 });
  // It applies to the base commit, and makes the change.
  const check = path.join(rig.dir, 'check'); execFileSync('git', ['clone', '-q', rig.origin.gitDir, check], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  execFileSync('git', ['apply'], { cwd: check, input: put.body });
  assert.equal(fs.readFileSync(path.join(check, 'index.html'), 'utf8'), '<h1>Hi there</h1>\n');
  assert.equal(fs.readFileSync(path.join(check, 'notes.txt'), 'utf8'), 'done\n');
  assert.deepEqual(jobsLeft(), [], 'the job folder is gone after the result');
  assert.deepEqual(lines().filter((l) => /job_1/.test(l)), ['Started job_1: Claude Code on acme/site.', 'Done job_1: changed 2 files.']);
  assert.equal(rig.server.fileGets[0], `f1|Bearer ${rig.server.token}`);
  // The command line holds the agent to the job's folder.
  const a = agentLog().find((l) => l.argv.includes('-p'))!.argv as string[];
  const after = (flag: string) => a.slice(a.indexOf(flag) + 1);
  assert.equal(a[a.indexOf('--tools') + 1], 'Read,Edit,Write,Glob,Grep', 'no Bash');
  assert.ok(!a.includes('Bash') && !a.some((x) => /^Bash/.test(x)));
  assert.deepEqual(after('--permission-mode')[0], 'dontAsk'); assert.equal(after('--setting-sources')[0], 'user');
  assert.ok(a.includes('--strict-mcp-config') && a.includes('--no-session-persistence') && a.includes('--verbose'));
  assert.deepEqual(JSON.parse(after('--settings')[0]), { permissions: { blockReadsOutsideWorkingDirectories: true } });
  const allowed = after('--allowedTools').slice(0, 6);
  assert.deepEqual(allowed.slice(0, 5), ['Read(./**)', 'Edit(./**)', 'Write(./**)', 'Glob(./**)', 'Grep(./**)']);
  const attDir = a[a.indexOf('--add-dir') + 1];
  assert.equal(allowed[5], `Read(/${attDir}/**)`, 'the attachments are readable, and no rule lets them be written');
  assert.deepEqual([after('--max-turns')[0], after('--append-system-prompt')[0]], ['40', `Be brief.\n\n${CLI_RULES}`]);
  assert.ok(!a.includes('--model'), 'null model: the agent’s own default');
  assert.equal(agentLog().find((l) => l.argv.includes('-p'))!.prompt, `Change the heading. Files are in ${attDir}.`);
  await run.stop();
});

test('attachments land in <job>/attachments outside the checkout and read-only for the agent’s rules; the placeholder becomes that folder', async () => {
  await setup(); await paired();
  process.env.FAKE_SCENARIO = 'attachments';
  const run = await started();
  rig.server.files.set('f9', Buffer.from('a note from the person'));
  rig.server.send(job({ attachments: [{ name: '2-note.txt', url: `${rig.server.url}/api/devices/files/f9` }] }));
  await result();
  const log = agentLog();
  const read = log.find((l) => l.attachment)!;
  assert.deepEqual([read.attachment, read.content], ['2-note.txt', 'a note from the person']);
  const main = log.find((l) => l.argv)!;
  assert.ok(!path.relative(main.cwd, main.argv[main.argv.indexOf('--add-dir') + 1]).split(path.sep).includes('') && path.relative(main.cwd, main.argv[main.argv.indexOf('--add-dir') + 1]).startsWith('..'), 'outside the checkout');
  const steps = forJob().filter((m) => m.type === 'step').map((m) => m.step);
  assert.ok(steps.some((s) => s.kind === 'tool' && s.verb === 'Read' && s.detail === '2-note.txt'), 'an attachment is named, not located: ' + JSON.stringify(steps));
  await run.stop();
});

test('no change is "unchanged" with no patch; a repository folder is the agent’s working directory and its patch paths are repo-relative', async () => {
  await setup(); await paired();
  const run = await started();
  process.env.FAKE_SCENARIO = 'noop';
  rig.server.send(job({ jobId: 'job_a', patchUrl: `${rig.server.url}/api/devices/jobs/job_a/patch` }));
  const res = await result('job_a');
  assert.deepEqual([res.outcome, res.patch, res.final], ['unchanged', null, 'Nothing to change.']);
  assert.equal(rig.server.patches.length, 0);
  process.env.FAKE_SCENARIO = 'edit';
  rig.server.send(job({ jobId: 'job_b', repo: { cloneUrl: 'https://github.com/acme/site.git', branch: 'x', baseSha: rig.origin.sha, folder: 'web' }, patchUrl: `${rig.server.url}/api/devices/jobs/job_b/patch` }));
  const res2 = await result('job_b');
  assert.equal(res2.outcome, 'changed');
  assert.ok(agentLog().some((l) => l.cwd && l.cwd.endsWith(path.join('checkout', 'web'))), 'the working directory is <checkout>/web');
  assert.match(rig.server.patches[0].body.toString(), /^diff --git a\/web\/index\.html b\/web\/index\.html/m);
  assert.deepEqual(forJob('job_b').filter((m) => m.type === 'step').slice(1, 2).map((m) => m.step), [{ kind: 'tool', verb: 'Read', detail: 'index.html' }]);
  await run.stop();
});

test('Antigravity uses its own sign-in, reads a single turn from stdin and returns the checkout patch', async () => {
  await setup(); await paired();
  const run = await started();
  try {
    rig.server.send(job({ agent: { id: 'antigravity', model: null } }));
    const res = await result();
    assert.equal(res.outcome, 'changed');
    assert.equal(res.final, 'Changed the heading.');
    assert.equal(res.patch.files, 1);
  } finally { await run.stop(); }
});

test('Antigravity requires Google sign-in and keeps provider errors and progress private', () => {
  const n = { cwd: '/site', root: '/job', attachments: '/files', secrets: [] };
  const signedIn = (stdout: string, code = 0) => agents.signedInFrom('antigravity', { code, stdout, timedOut: false, missing: false });
  assert.equal(signedIn('Signed in as test@example.invalid (Google OAuth).'), true);
  assert.equal(signedIn('Signed in (Google OAuth, tier: premium).'), true);
  assert.equal(signedIn('Signed in (Google OAuth).', 1), false);
  assert.equal(signedIn('Not signed in (Google OAuth).'), false);
  assert.equal(signedIn('Signed in (Google Cloud / Enterprise).'), false);
  assert.equal(signedIn('Unknown'), false);
  assert.deepEqual(agents.googleEnv({ PATH: 'bin', GOOGLE_API_KEY: 'unused', GEMINI_API_KEY: 'unused', RADIAL_URL: 'unused' }), { PATH: 'bin' });
  assert.equal(agents.parseAntigravity('{"event":"step_update"}', n), null);
  const failure = agents.parseAntigravity('{"event":"result","result":{"status":"ERROR","error":"private quota error"}}', n);
  assert.equal(failure?.error?.code, 'agent_limit');
  assert.ok(!JSON.stringify(failure).includes('private'));
});

test('a job with Codex: its flags, the instructions in front of the prompt, and its events as steps (Ran, Wrote, Edited, Deleted, Searched, text)', async () => {
  await setup(); await paired();
  const run = await started();
  rig.server.send(job({ agent: { id: 'codex', model: 'gpt-x' } }));
  const res = await result();
  assert.equal(res.outcome, 'changed');
  const steps = forJob().filter((m) => m.type === 'step').map((m) => m.step);
  assert.deepEqual(steps, [
    { kind: 'tool', verb: 'Ran', detail: 'cat index.html' }, { kind: 'tool', verb: 'Searched', detail: 'astro heading' },
    { kind: 'tool', verb: 'Edited', detail: 'index.html' }, { kind: 'tool', verb: 'Wrote', detail: 'notes.txt' }, { kind: 'tool', verb: 'Deleted', detail: 'old.txt' },
    { kind: 'text', text: 'Changed the heading.' }]);
  const l = agentLog().find((x) => x.argv.includes('exec'))!;
  const a = l.argv as string[];
  const tmp = String(l.tmpdir);
  assert.deepEqual(a.slice(0, 14), ['exec', '--json', '--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=false', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true', '-c', `sandbox_workspace_write.writable_roots=[${JSON.stringify(tmp)}]`, '--ephemeral', '--skip-git-repo-check']);
  assert.equal(path.basename(tmp), 'tmp'); assert.equal(l.tmpExists, true);
  const jobRoot = String(l.cwd).split(path.sep + 'checkout')[0];
  assert.equal(tmp, path.join(jobRoot, 'tmp'), 'a sibling of the checkout, not inside it')
  assert.ok(!tmp.startsWith(path.join(jobRoot, 'checkout') + path.sep));
  assert.ok(a.every((x, i) => x !== '-c' || /^sandbox_workspace_write\./.test(a[i + 1] || '')), 'every -c keeps its value');
  assert.equal(a[a.length - 1], '-'); assert.equal(fs.existsSync(tmp), false, 'removed with the job folder');
  assert.ok(a.includes('--ignore-rules') && a[a.indexOf('-C') + 1] === l.cwd && a[a.indexOf('-m') + 1] === 'gpt-x' && a[a.length - 1] === '-');
  assert.ok(l.prompt.startsWith(`Be brief.\n\n${CLI_RULES}\n\n`) && l.prompt.includes('Change the heading.'), 'instructions come before the prompt');
  assert.match(rig.server.patches[0].body.toString(), /deleted file mode/);
  await run.stop();
});

test('step mapping: each agent’s events, tool by tool; nothing absolute, no secret, details capped', () => {
  const n: agents.Names = { root: '/c/jobs/j', cwd: '/c/jobs/j/checkout/web', attachments: '/c/jobs/j/attachments', secrets: ['sekrit-value-1234'] };
  const c = (o: unknown) => agents.parseClaude(JSON.stringify(o), n)!;
  const use = (name: string, input: Record<string, unknown>) => c({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } }).steps[0];
  assert.deepEqual(use('Read', { file_path: '/c/jobs/j/checkout/web/src/a.astro' }), { kind: 'tool', verb: 'Read', detail: 'src/a.astro' });
  assert.deepEqual(use('Read', { file_path: '/c/jobs/j/attachments/1-image.png' }), { kind: 'tool', verb: 'Read', detail: '1-image.png' });
  assert.deepEqual(use('Read', { file_path: '/etc/passwd' }), { kind: 'tool', verb: 'Read', detail: 'passwd' });
  assert.deepEqual(use('MultiEdit', { file_path: '/c/jobs/j/checkout/web/b.css' }), { kind: 'tool', verb: 'Edited', detail: 'b.css' });
  assert.deepEqual(use('Bash', { command: 'ls /c/jobs/j/checkout/web/src && echo sekrit-value-1234' }), { kind: 'tool', verb: 'Ran', detail: 'ls src && echo …' });
  assert.deepEqual(use('WebSearch', { query: 'css grid' }), { kind: 'tool', verb: 'Searched', detail: 'css grid' });
  assert.deepEqual(use('TodoWrite', {}), { kind: 'tool', verb: 'Planned', detail: '' });
  assert.deepEqual(use('mcp__x__y', {}), { kind: 'tool', verb: 'mcp__x__y', detail: '' });
  assert.equal((use('Bash', { command: 'x'.repeat(500) }) as { detail: string }).detail.length, 120);
  assert.equal((c({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(9000) }] } }).steps[0] as { text: string }).text.length, 4000);
  assert.deepEqual(agents.parseClaude(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }), n), { steps: [], end: true, final: 'done' });
  assert.equal(c({ type: 'assistant', error: 'authentication_failed', message: { content: [] } }).error!.code, 'agent_signed_out');
  assert.equal(c({ type: 'assistant', error: 'rate_limit', message: { content: [] } }).error!.code, 'agent_limit');
  assert.equal(c({ type: 'assistant', error: 'billing_error', message: { content: [] } }).error!.code, 'agent_limit');
  assert.equal(c({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'x' }).error!.code, 'agent_failed');
  const seen = new Set<string>();
  const x = (o: unknown) => agents.parseCodex(JSON.stringify(o), n, seen)!;
  assert.deepEqual(x({ type: 'item.started', item: { id: '1', type: 'command_execution', command: 'npm test' } }).steps, [{ kind: 'tool', verb: 'Ran', detail: 'npm test' }]);
  assert.deepEqual(x({ type: 'item.completed', item: { id: '1', type: 'command_execution', command: 'npm test' } }).steps, [], 'a command is one step, not two');
  assert.deepEqual(x({ type: 'item.completed', item: { id: '2', type: 'file_change', changes: [{ path: '/c/jobs/j/checkout/web/a.txt', kind: 'add' }, { path: 'b.txt', kind: 'update' }, { path: 'c.txt', kind: 'delete' }] } }).steps.map((s) => (s as { verb: string }).verb), ['Wrote', 'Edited', 'Deleted']);
  assert.deepEqual(x({ type: 'item.completed', item: { id: '3', type: 'agent_message', text: 'hi' } }), { steps: [{ kind: 'text', text: 'hi' }], final: 'hi' });
  assert.equal(x({ type: 'item.completed', item: { id: '4', type: 'web_search', query: 'q' } }).steps[0].kind, 'tool');
  assert.deepEqual(x({ type: 'turn.completed' }), { steps: [], end: true });
  assert.equal(x({ type: 'turn.failed', error: { message: 'You have hit your usage limit' } }).error!.code, 'agent_limit');
  assert.equal(x({ type: 'error', message: 'Not logged in' }).error!.code, 'agent_signed_out');
  assert.equal(x({ type: 'turn.failed', error: { message: 'boom' } }).error!.code, 'agent_failed');
  assert.equal(agents.parseCodex('not json', n, seen), null);
});

test('an agent that is signed out or at its limit ends the job with that code and one plain sentence', async () => {
  await setup(); await paired();
  const run = await started();
  for (const [agent, scenario, code] of [['claude-code', 'signedout', 'agent_signed_out'], ['claude-code', 'limit', 'agent_limit'], ['codex', 'limit', 'agent_limit'], ['codex', 'signedout', 'agent_signed_out']] as const) {
    process.env.FAKE_SCENARIO = scenario;
    const id = `job_${agent}_${scenario}`;
    rig.server.send(job({ jobId: id, agent: { id: agent, model: null }, patchUrl: `${rig.server.url}/api/devices/jobs/${id}/patch` }));
    const e = await result(id);
    assert.deepEqual([e.type, e.code], ['error', code], id);
    assert.ok(typeof e.message === 'string' && e.message.endsWith('.') && !/\n/.test(e.message));
  }
  assert.deepEqual(jobsLeft(), []);
  // Missing and unsupported agents, and a Claude Code too old to contain.
  rig.server.send(job({ jobId: 'job_cur', agent: { id: 'cursor', model: null } })); assert.equal((await result('job_cur')).code, 'agent_failed');
  await run.stop();
  fs.writeFileSync(path.join(rig.dir, 'bin', 'claude'), '#!/bin/sh\nexit 127\n', { mode: 0o755 }); // a claude that does not run: not found
  const again = await started();
  rig.server.send(job({ jobId: 'job_gone' })); assert.equal((await result('job_gone')).code, 'agent_missing');
  await again.stop();
});

test('cancel kills the agent’s whole process group, answers a stopped result with no patch, and deletes the folder; a cancel for no job sends nothing', async () => {
  await setup(); await paired();
  process.env.FAKE_SCENARIO = 'hang'; process.env.FAKE_PIDFILE = path.join(rig.dir, 'grandchild.pid');
  const run = await started();
  rig.server.send({ type: 'cancel', jobId: 'job_nobody', reason: 'stopped' });
  rig.server.send(job());
  await rig.server.waitFor((m) => m.type === 'step');
  await new Promise<void>((r) => { const iv = setInterval(() => { if (fs.existsSync(process.env.FAKE_PIDFILE!)) { clearInterval(iv); r(); } }, 20); });
  const pid = Number(fs.readFileSync(process.env.FAKE_PIDFILE!, 'utf8'));
  process.kill(pid, 0); // alive
  rig.server.send({ type: 'cancel', jobId: 'job_1', reason: 'stopped' });
  const res = await result();
  assert.deepEqual([res.type, res.outcome, res.patch], ['result', 'stopped', null]);
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the agent’s child went with it');
  assert.deepEqual(jobsLeft(), []);
  assert.equal(rig.server.received.some((m) => m.jobId === 'job_nobody'), false);
  assert.ok(lines().includes('Stopped job_1.'));
  await run.stop();
});

test('Ctrl-C stops a running job cleanly first: it answers stopped, then the command ends with 0', async () => {
  await setup(); await paired();
  process.env.FAKE_SCENARIO = 'hang'; process.env.FAKE_PIDFILE = path.join(rig.dir, 'g.pid');
  const run = await started();
  rig.server.send(job());
  await rig.server.waitFor((m) => m.type === 'step');
  assert.equal(await run.stop(), 0);
  const res = await result();
  assert.deepEqual([res.outcome, res.patch], ['stopped', null]);
  assert.deepEqual(jobsLeft(), []);
});

test('busy: a second job while one runs is refused with busy, and the first finishes', async () => {
  await setup(); await paired();
  process.env.FAKE_SCENARIO = 'hang'; process.env.FAKE_PIDFILE = path.join(rig.dir, 'b.pid');
  const run = await started();
  rig.server.send(job());
  await rig.server.waitFor((m) => m.type === 'step');
  rig.server.send(job({ jobId: 'job_2' }));
  const busy = await result('job_2');
  assert.deepEqual([busy.type, busy.code], ['error', 'busy']);
  assert.equal(forJob('job_2').some((m) => m.type === 'ack'), false, 'no ack for a job it will not run');
  rig.server.send({ type: 'cancel', jobId: 'job_1', reason: 'stopped' });
  assert.equal((await result()).outcome, 'stopped');
  await run.stop();
});

test('patch refusals and limits: a symlink, a .git folder in any case, a file over 5 MiB and more than 500 files each end the job with one plain error and no upload', async () => {
  await setup(); await paired();
  const run = await started();
  for (const [scenario, code, text] of [['symlink', 'agent_failed', /symbolic link/], ['dotgit', 'agent_failed', /\.git folder/], ['big', 'patch_too_big', /larger than 5 MiB/], ['many', 'patch_too_big', /501 files/]] as const) {
    process.env.FAKE_SCENARIO = scenario;
    const id = `job_${scenario}`;
    rig.server.send(job({ jobId: id, patchUrl: `${rig.server.url}/api/devices/jobs/${id}/patch` }));
    const e = await result(id);
    assert.deepEqual([e.type, e.code], ['error', code], scenario);
    assert.match(e.message, text);
    assert.deepEqual(jobsLeft(), [], scenario);
  }
  assert.equal(rig.server.patches.length, 0, 'nothing was uploaded');
  assert.ok(lines().some((l) => /^Failed job_symlink: /.test(l)));
  await run.stop();
  assert.deepEqual([gitwork.badPath('a/b.txt'), gitwork.badPath('/abs'), gitwork.badPath('a/../b'), gitwork.badPath('a\\b'), gitwork.badPath('x/.GIT/config'), gitwork.badPath('x/.git'), gitwork.badPath('git~1/x'), gitwork.badPath('.gitignore'), gitwork.badPath('x'.repeat(401))], [null, 'a path that is not repository-relative', 'a path with .. in it', 'a path that is not repository-relative', 'a .git folder', 'a .git folder', 'a .git folder', null, 'a path that is too long']);
  assert.deepEqual([gitwork.validFolder(''), gitwork.validFolder('apps/web'), gitwork.validFolder('../x'), gitwork.validFolder('/x'), gitwork.validFolder('a\\b'), gitwork.validFolder('a/.git')], [true, true, false, false, false, false]);
});

test('a file mode change is a patch; the modes a patch may carry are 100644 and 100755 only', async () => {
  await setup(); await paired();
  process.env.FAKE_SCENARIO = 'chmod';
  const run = await started();
  rig.server.send(job());
  assert.equal((await result()).outcome, 'changed');
  assert.match(rig.server.patches[0].body.toString(), /old mode 100644\nnew mode 100755/);
  await run.stop();
});

test('the same base commit is fetched once: the cached mirror serves the next job, and each job gets its own checkout, never the person’s clone', async () => {
  await setup(); await paired();
  const run = await started();
  for (const id of ['job_m1', 'job_m2']) { rig.server.send(job({ jobId: id, patchUrl: `${rig.server.url}/api/devices/jobs/${id}/patch` })); await result(id); }
  assert.equal(rig.gitCalls.filter((c) => c.args.includes('fetch')).length, 1);
  const cwds = agentLog().filter((l) => l.argv).map((l) => l.cwd);
  assert.equal(new Set(cwds).size, 2);
  assert.ok(cwds.every((c) => c.startsWith(path.join(rig.cache, 'radial', 'jobs'))), 'under the CLI’s cache dir');
  assert.ok(fs.existsSync(path.join(rig.cache, 'radial', 'mirrors')));
  await run.stop();
});

test('token hygiene: the read token is only in the fetch’s GIT_CONFIG_* environment; after a job neither token is in the job dir, any .git/config, the cache, the output, the messages or the agent’s environment', async () => {
  await setup(); await paired();
  process.env.FAKE_FORBID = [rig.server.token, READ, Buffer.from(`x-access-token:${READ}`).toString('base64')].join(',');
  process.env.FAKE_SCAN = rig.cache;
  process.env.FAKE_SCENARIO = 'leak'; process.env.FAKE_LEAK = `${READ} and ${rig.server.token}`;
  process.env.RADIAL_SOMETHING = 'x'; process.env.GIT_CONFIG_COUNT = '1'; process.env.GIT_CONFIG_KEY_0 = 'user.name'; process.env.GIT_CONFIG_VALUE_0 = 'someone';
  const run = await started();
  rig.server.send(job());
  const res = await result();
  assert.equal(res.type, 'result');
  const seen = agentLog().find((l) => l.argv)!;
  assert.deepEqual(seen.hits, [], 'the agent could not see either token anywhere it can read');
  assert.deepEqual(seen.envKeys, [], 'no GIT_CONFIG_* and no RADIAL_* in the agent’s environment');
  const fetches = rig.gitCalls.filter((c) => c.args.includes('fetch'));
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert.equal(fetches[0].env.GIT_CONFIG_COUNT, '1');
  assert.equal(fetches[0].env.GIT_CONFIG_VALUE_0, `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${READ}`).toString('base64')}`);
  for (const c of rig.gitCalls) {
    assert.ok(!JSON.stringify(c.args).includes(READ) && !JSON.stringify(c.args).includes(Buffer.from(`x-access-token:${READ}`).toString('base64')), 'never in argv or a URL');
    if (c !== fetches[0]) assert.ok(!('GIT_CONFIG_VALUE_0' in c.env) || c.env.GIT_CONFIG_VALUE_0 !== fetches[0].env.GIT_CONFIG_VALUE_0, 'only the fetch carries it');
  }
  const everywhere = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? everywhere(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const needles = [rig.server.token, READ, Buffer.from(`x-access-token:${READ}`).toString('base64')];
  for (const f of everywhere(rig.cache)) { const t = fs.readFileSync(f, 'latin1'); for (const n of needles) assert.ok(!t.includes(n), `${f} has a token`); }
  for (const f of everywhere(rig.config)) if (path.basename(f) !== 'device.json') assert.ok(!fs.readFileSync(f, 'latin1').includes(rig.server.token));
  const said = rig.out.join('') + rig.err.join('') + JSON.stringify(rig.server.received);
  for (const n of needles) assert.ok(!said.includes(n), 'nothing printed or sent carries a token');
  const textSteps = forJob().filter((m) => m.type === 'step').map((m) => m.step);
  assert.ok(textSteps.some((s) => s.kind === 'text' && s.text.startsWith('token …')), 'a token the agent echoed is cut from the step: ' + JSON.stringify(textSteps.at(-3)));
  assert.ok(!JSON.stringify(textSteps).includes(rig.dir), 'no absolute path in a step');
  assert.ok(textSteps.some((s) => s.kind === 'tool' && s.verb === 'Read' && s.detail === 'hostname'));
  assert.equal(fs.readFileSync(deviceFile(devices.deps.where(rig.env)), 'utf8').includes(rig.server.token), true, 'the device token lives in device.json');
  await run.stop();
});

test('the device token goes only to the paired host: a patch or attachment address on another host is refused before anything is sent', async () => {
  await setup(); await paired();
  const run = await started();
  rig.server.send(job({ patchUrl: 'https://evil.example/patch' }));
  const e = await result();
  assert.deepEqual([e.type, e.code], ['error', 'internal']);
  rig.server.send(job({ jobId: 'job_att', attachments: [{ name: 'a.png', url: 'https://evil.example/f' }], patchUrl: `${rig.server.url}/api/devices/jobs/job_att/patch` }));
  assert.equal((await result('job_att')).code, 'internal');
  assert.equal(rig.server.patches.length, 0);
  rig.server.send(job({ jobId: 'job_url', repo: { cloneUrl: 'https://evil.example/acme/site.git', baseSha: rig.origin.sha, folder: '' }, patchUrl: `${rig.server.url}/api/devices/jobs/job_url/patch` }));
  assert.equal((await result('job_url')).code, 'internal');
  rig.server.send(job({ jobId: 'job_dir', repo: { cloneUrl: 'https://github.com/acme/site.git', baseSha: rig.origin.sha, folder: '../..' }, patchUrl: `${rig.server.url}/api/devices/jobs/job_dir/patch` }));
  assert.equal((await result('job_dir')).code, 'internal');
  await run.stop();
});

test('status shows the name, the host, whether it can be reached and each agent with its sign-in; unpaired it says to pair; remove tells Radial, deletes the file, and still removes it offline', async () => {
  await setup();
  assert.equal(await devices.command('devices status', [], {}, rig.io), 1);
  assert.match(rig.out.join(''), /^Not paired\. Run `radial devices pair <code>`/);
  assert.equal(await devices.command('devices start', [], {}, rig.io), 1);
  assert.match(rig.err.join(''), /This computer is not paired/);
  await paired(); rig.out.length = 0;
  assert.equal(await devices.command('devices status', [], {}, rig.io), 0);
  assert.equal(rig.out.join(''), `Name:   ${devices.defaultName()}\nHost:   127.0.0.1:${rig.server.port}\nReach:  can reach it\nAgents:\n  Claude Code 2.1.353, signed in\n  Codex 0.178.0, signed in\n  Antigravity 1.6.4, signed in\n  Cursor 2026.12.15, signed out (not used for jobs yet)\n`);
  assert.equal(rig.server.connects.length, 0, 'status does not connect, so it cannot take over a running start');
  rig.out.length = 0;
  assert.equal(await devices.command('devices status', [], { json: true }, rig.io), 0);
  assert.deepEqual(JSON.parse(rig.out.join('')).agents.map((a: { id: string }) => a.id), ['claude-code', 'codex', 'antigravity', 'cursor']);
  assert.ok(!rig.out.join('').includes(rig.server.token));
  rig.out.length = 0;
  assert.equal(await devices.command('devices remove', [], {}, rig.io), 0);
  assert.equal(rig.server.unpairs[0], `Bearer ${rig.server.token}`);
  assert.equal(fs.existsSync(deviceFile(devices.deps.where(rig.env))), false);
  assert.match(rig.out.join(''), /^Removed .*\. It no longer takes requests\.\n$/);
  await paired(); rig.env.RADIAL_URL = rig.server.url; rig.out.length = 0;
  const d = readDevice(devices.deps.where(rig.env))!; fs.writeFileSync(deviceFile(devices.deps.where(rig.env)), JSON.stringify({ ...d, base: 'http://127.0.0.1:1' }));
  assert.equal(await devices.command('devices remove', [], {}, rig.io), 0);
  assert.match(rig.out.join(''), /Radial could not be reached, so remove it there too/);
  assert.equal(fs.existsSync(deviceFile(devices.deps.where(rig.env))), false);
});

test('the CLI runs radial devices: the verbs are in the help, and the commands run through radial itself', async () => {
  await setup();
  const cli = require('../src/main/cli') as typeof import('../src/main/cli');
  const help: string[] = [];
  assert.equal(await cli.main(['--help'], { stdout: { write: (t: string) => { help.push(t); } }, stderr: { write() {} }, env: rig.env, cwd: rig.dir, isTTY: false } as never), 0);
  for (const v of ['devices pair <code>', 'devices start', 'devices status', 'devices remove']) assert.ok(help.join('').includes(`radial ${v}`), v);
  const out: string[] = [];
  const code = await cli.main(['devices', 'pair', 'ABCD-EFGH', '--name', 'Desk'], { stdout: { write: (t: string) => { out.push(t); } }, stderr: { write() {} }, env: rig.env, cwd: rig.dir, isTTY: false } as never);
  assert.deepEqual([code, out.join('')], [0, 'Paired as Desk. Run `radial devices start` to take requests.\n']);
  const bare = await cli.main(['devices'], { stdout: { write() {} }, stderr: { write: (t: string) => { out.push(t); } }, env: rig.env, cwd: rig.dir, isTTY: false } as never);
  assert.equal(bare, 2);
});

test('pings are exactly {"type":"ping"}, byte for byte, so Radial answers them without waking', async () => {
  await setup(); await paired();
  const run = await started();
  await rig.server.waitFor((m) => m.type === 'ping');
  await new Promise((r) => setTimeout(r, 200));
  const pings = rig.server.frames.filter((f) => f.includes('ping'));
  assert.ok(pings.length >= 2);
  assert.ok(pings.every((f) => f === '{"type":"ping"}'), JSON.stringify(pings));
  await run.stop();
});

test('welcome must say protocol 1: another number, or none, ends the command with the update line', async () => {
  for (const protocol of [2, undefined]) {
    await setup(); await paired();
    rig.server.welcomeProtocol = protocol;
    const code = await devices.command('devices start', [], {}, rig.io);
    assert.equal(code, 1, String(protocol));
    assert.ok(lines().some((l) => /Device protocol 1 and Radial answered with a different one\. Update radial-cli/.test(l)), lines().join('|'));
    assert.equal(rig.server.received.some((m) => m.type === 'job' || m.type === 'ack'), false);
    await rig.server.close();
  }
  await setup();
});

test('reconnecting mid-job: hello.running carries the jobId, and a job that finished while offline is still said to be running until its result is delivered', async () => {
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, backoffBaseMs: 1200, backoffMaxMs: 1200 };
  process.env.FAKE_SCENARIO = 'slow';
  const run = await started();
  rig.server.send(job());
  await rig.server.waitFor((m) => m.type === 'ack');
  rig.server.closeSocket(1001); // the connection drops while the agent works; the next try is 1.2 s away, and the agent is done in under a second
  await rig.server.waitConnections(2, 6000);
  await rig.server.waitFor((m) => m.type === 'result');
  const hellos = rig.server.received.filter((m) => m.type === 'hello');
  assert.deepEqual(hellos.map((h) => h.running), [null, 'job_1'], 'the second hello says the job is still its own');
  const order = rig.server.received.map((m) => m.type);
  assert.ok(order.lastIndexOf('hello') < order.indexOf('result'), 'hello comes before the queued result');
  assert.equal(rig.server.patches.length, 1);
  assert.ok(rig.server.patches[0].ok, 'the patch went in between ack and result');
  await run.stop();
});

test('pair --url: a Cloud that is not production gets its address saved and used; an address that is not an origin is a usage error', async () => {
  await setup();
  rig.env.RADIAL_URL = 'http://127.0.0.1:1'; // the variable loses to --url
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], { url: rig.server.url }, rig.io), 0, rig.err.join(''));
  assert.equal(readDevice(devices.deps.where(rig.env))!.base, rig.server.url);
  fs.rmSync(deviceFile(devices.deps.where(rig.env)));
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], { url: 'not a url' }, rig.io), 2);
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], { url: 'http://app.example.com' }, rig.io), 2);
  assert.match(rig.err.join(''), /--url must be an https address/);
  assert.equal(devices.chosenBase({ url: 'https://staging.example.com/some/path?x=1' }, {}), 'https://staging.example.com');
  assert.equal(devices.chosenBase({}, {}), 'https://app.radial.to');
  assert.equal(devices.chosenBase({}, { RADIAL_URL: 'https://x.example/' }), 'https://x.example');
  // The exact commands the Add device modal shows, through radial itself.
  const cli = require('../src/main/cli') as typeof import('../src/main/cli');
  const out: string[] = [];
  const io = { stdout: { write: (t: string) => { out.push(t); } }, stderr: { write(t: string) { out.push(t); } }, env: rig.env, cwd: rig.dir, isTTY: false } as never;
  assert.equal(await cli.main(['devices', 'pair', 'ABCD-EFGH', '--url', rig.server.url, '--name', 'Desk'], io), 0, out.join(''));
  assert.match(out.join(''), /^Paired as Desk\. Run `radial devices start` to take requests\.\n$/);
  assert.equal(readDevice(devices.deps.where(rig.env))!.base, rig.server.url);
});

test('the job’s instructions carry the CLI’s own rules (no binary files, no credentials) after Radial’s, for both agents', async () => {
  await setup(); await paired();
  const run = await started();
  rig.server.send(job());
  await result();
  const claude = agentLog().find((l) => l.argv && l.argv.includes('-p'))!;
  const text = claude.argv[claude.argv.indexOf('--append-system-prompt') + 1] as string;
  assert.ok(text.startsWith('Be brief.\n\n') && text.includes('Do not create or change binary files') && text.includes('Do not write passwords, API keys, tokens'), text);
  rig.server.send(job({ jobId: 'job_cx', agent: { id: 'codex', model: null }, patchUrl: `${rig.server.url}/api/devices/jobs/job_cx/patch` }));
  await result('job_cx');
  const codex = agentLog().find((l) => l.argv && l.argv.includes('exec'))!;
  assert.ok(codex.prompt.startsWith('Be brief.\n\nDo not create or change binary files') && codex.prompt.includes('Change the heading.'));
  await run.stop();
});

test('each attachment is fetched once, with the device token, from the paired host', async () => {
  await setup(); await paired();
  const run = await started();
  rig.server.files.set('job_1/0', Buffer.from('one')); rig.server.files.set('job_1/1', Buffer.from('two'));
  rig.server.send(job({ attachments: [{ name: '1-a.png', url: `${rig.server.url}/api/devices/files/job_1/0`, bytes: 3 }, { name: '2-b.png', url: `${rig.server.url}/api/devices/files/job_1/1`, bytes: 3 }] }));
  await result();
  assert.deepEqual(rig.server.fileGets, [`job_1/0|Bearer ${rig.server.token}`, `job_1/1|Bearer ${rig.server.token}`]);
  await run.stop();
});

const stepsOf = (id = 'job_1') => forJob(id).filter((m) => m.type === 'step');

test('limits: an agent that emits 1,000 steps in a few seconds never gets the connection closed, and the result still arrives', async () => {
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, burst: 100, perSec: 2 }; // the real budget
  process.env.FAKE_SCENARIO = 'flood';
  const run = await started();
  rig.server.send(job());
  const r = await result();
  assert.equal(r.type, 'result');
  assert.equal(rig.server.tooMany, 0, 'Radial never closed the connection for sending too much');
  assert.equal(rig.server.connects.length, 1);
  const steps = stepsOf();
  assert.ok(steps.length <= 300 && steps.length >= 90, String(steps.length));
  assert.deepEqual(steps.map((m) => m.seq), steps.map((_, i) => i + 1), 'steps are numbered 1, 2, 3 … with no gaps');
  assert.equal(rig.server.received.filter((m) => m.type === 'ack').length, 1);
  await run.stop();
});

test('limits: text steps that wait for the budget are merged, up to 4,000 characters, and nothing is lost', async () => {
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, burst: 5, perSec: 50 };
  process.env.FAKE_SCENARIO = 'floodtext';
  const run = await started();
  rig.server.send(job());
  await result();
  const texts = stepsOf().filter((m) => m.step.kind === 'text').map((m) => String(m.step.text));
  assert.ok(texts.length < 100, `${texts.length} text steps arrived merged`);
  assert.ok(texts.every((t) => t.length <= 4000));
  const all = texts.join('\n');
  for (const i of [0, 1, 150, 299]) assert.ok(all.includes(`line ${i}`), `line ${i} is in a merged step`);
  await run.stop();
});

test('limits: no more than 300 steps go out for a job, and the result still goes ahead of waiting steps', async () => {
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, burst: 100, perSec: 400 };
  process.env.FAKE_SCENARIO = 'flood';
  const run = await started();
  rig.server.send(job());
  await result();
  assert.ok(stepsOf().length <= 300, String(stepsOf().length));
  assert.equal(rig.server.received.filter((m) => m.type === 'result').length, 1);
  await run.stop();
});

test('limits: a 4429 close reconnects with the usual backoff, says so in one line, and the job continues', async () => {
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, backoffBaseMs: 300, backoffMaxMs: 300 };
  process.env.FAKE_SCENARIO = 'slow';
  const run = await started();
  rig.server.send(job());
  await rig.server.waitFor((m) => m.type === 'ack');
  const closedAt = Date.now();
  rig.server.closeSocket(4429);
  await rig.server.waitConnections(2, 6000);
  assert.ok(Date.now() - closedAt >= 280, 'it waited out the backoff');
  await result();
  const hellos = rig.server.received.filter((m) => m.type === 'hello');
  assert.equal(hellos[1].running, 'job_1');
  assert.equal(lines().filter((l) => /too many messages/i.test(l)).length, 1, lines().join('|'));
  assert.equal(rig.server.patches.filter((p) => p.ok).length, 1);
  await run.stop();
});

test('limits: HTTP 429 on connect is waited out, not retried at once', async () => {
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, backoffBaseMs: 20, backoffMaxMs: 20, connectFloorMs: 400 };
  rig.server.limits.connectBurst = 1; rig.server.limits.connectEveryMs = 700;
  const run = await started(); // the first connect takes the only token
  rig.server.closeSocket(1011);
  await rig.server.waitConnections(2, 8000);
  assert.ok(rig.server.refused >= 1, 'Radial turned at least one attempt away');
  const t = rig.server.connectTimes;
  assert.ok(t[1] - t[0] >= 400, `the second connect came ${t[1] - t[0]} ms after the first`);
  assert.ok(rig.server.refused <= 3, `${rig.server.refused} refused attempts, not a tight loop`);
  await run.stop();
});

test('limits: a retry-after from the socket is honoured, and a refused connect never goes faster than the backoff', async () => {
  await setup(); await paired();
  const times: number[] = [];
  const sockets: any[] = [];
  const t0 = Date.now();
  devices.deps.timing = { ...devices.deps.timing!, backoffBaseMs: 30, backoffMaxMs: 30, connectFloorMs: 0 };
  devices.deps.newSocket = () => {
    times.push(Date.now());
    const ws: any = { readyState: 0, send() {}, close() {} }; sockets.push(ws);
    setTimeout(() => ws.onclose && ws.onclose({ code: 1006, retryAfter: times.length === 1 ? 0.5 : 0 }), 5);
    return ws;
  };
  const run = devices.command('devices start', [], {}, rig.io);
  await new Promise((r) => setTimeout(r, 1200));
  assert.ok(times[1] - times[0] >= 500, `second attempt after ${times[1] - times[0]} ms`);
  assert.ok(times.length <= 1 + Math.ceil((Date.now() - t0 - 500) / 30) + 1);
  rig.interrupt(); await run;
});

test('limits: a server that closes every connection at once does not make the CLI loop faster than the backoff', async () => {
  await setup(); await paired();
  devices.deps.timing = { ...devices.deps.timing!, backoffBaseMs: 50, backoffMaxMs: 400 };
  rig.server.closeEvery = 1011;
  const run = devices.command('devices start', [], {}, rig.io);
  await new Promise((r) => setTimeout(r, 1500));
  rig.interrupt(); await run;
  const t = rig.server.connectTimes;
  assert.ok(t.length >= 3 && t.length <= 8, `${t.length} connects in 1.5 s`);
  for (let i = 2; i < t.length; i++) assert.ok(t[i] - t[i - 1] >= 90, `gap ${i}: ${t[i] - t[i - 1]} ms`); // 50, 100, 200, 400 …
});

test('RADIAL_URL gets the same check as --url: a plain-http address that is not this computer is refused before any request', async () => {
  await setup();
  let requests = 0;
  devices.deps.fetch = (async () => { requests++; return new Response('{}'); }) as typeof fetch;
  for (const bad of ['http://example.com', 'ftp://example.com', 'not a url']) {
    rig.env.RADIAL_URL = bad;
    assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], {}, rig.io), 2, bad);
  }
  assert.match(rig.err.join(''), /RADIAL_URL must be an https address/);
  assert.equal(requests, 0, 'the code was never posted');
  assert.equal(devices.chosenBase({}, { RADIAL_URL: 'http://127.0.0.1:8123/' }), 'http://127.0.0.1:8123');
  assert.equal(devices.chosenBase({}, { RADIAL_URL: 'https://staging.example.com/' }), 'https://staging.example.com');
  assert.throws(() => devices.chosenBase({}, { RADIAL_URL: 'http://example.com' }), /RADIAL_URL must be an https address/);
});

test('closing the terminal (SIGHUP) stops like SIGTERM, and a forced exit kills the agent’s whole group and removes the job folder at once', async () => {
  const seen: string[] = [];
  const handlers = new Map<string, number>();
  for (const sig of ['SIGHUP', 'SIGTERM', 'SIGINT']) handlers.set(sig, process.listenerCount(sig as NodeJS.Signals));
  let hits = 0; const off = realDeps.onInterrupt(() => { hits++; seen.push('x'); });
  process.emit('SIGHUP' as never); assert.equal(hits, 1);
  process.emit('SIGTERM' as never); assert.equal(hits, 2);
  off();
  for (const [sig, n] of handlers) assert.equal(process.listenerCount(sig as NodeJS.Signals), n, `${sig} handler removed`);

  await setup(); await paired();
  process.env.FAKE_SCENARIO = 'hang'; process.env.FAKE_PIDFILE = path.join(rig.dir, 'forced.pid');
  const exits: number[] = [];
  devices.deps.exit = ((code: number) => { exits.push(code); }) as never;
  const run = await started();
  rig.server.send(job());
  await rig.server.waitFor((m) => m.type === 'step');
  await new Promise<void>((r) => { const iv = setInterval(() => { if (fs.existsSync(process.env.FAKE_PIDFILE!)) { clearInterval(iv); r(); } }, 20); });
  const pid = Number(fs.readFileSync(process.env.FAKE_PIDFILE!, 'utf8'));
  assert.equal(jobsLeft().length, 1);
  rig.interrupt(); rig.interrupt(); // the second one is forced
  assert.deepEqual(exits, [130]);
  // Nothing waited: by the time the call returned the group was gone and the folder removed.
  assert.deepEqual(jobsLeft(), []);
  await new Promise((r) => setTimeout(r, 50));
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  await run.done;
  killAllNow();
});

test('the Claude Code version floor: an older Claude Code ends the job with one plain sentence, runs nothing and starts no checkout', async () => {
  await setup(); await paired();
  process.env.FAKE_CLAUDE_VERSION = rig.env.FAKE_CLAUDE_VERSION = '2.1.200 (Claude Code)';
  const run = await started();
  rig.server.send(job());
  const r = await result();
  assert.equal(r.type, 'error'); assert.equal(r.code, 'agent_failed');
  assert.match(r.message, /Claude Code 2\.1\.257 or newer is needed/);
  assert.deepEqual(agentLog().filter((l) => l.argv && l.argv.includes('-p')), []);
  assert.equal(rig.gitCalls.length, 0, 'no repository was fetched');
  assert.deepEqual(jobsLeft(), []);
  await run.stop();
});

test('the job deadline is at most 900 s whatever Radial asks, and it covers the git fetch: a hung fetch ends the job with timeout', async () => {
  await setup(); await paired();
  const delays: number[] = [];
  const realSet = globalThis.setTimeout;
  (globalThis as any).setTimeout = ((fn: any, ms?: number, ...rest: any[]) => { if (typeof ms === 'number' && ms >= 800_000) delays.push(ms); return realSet(fn, ms, ...rest); }) as typeof setTimeout;
  const run = await started();
  try {
    gitwork.gitDeps.run = (args, o) => args.includes('fetch') ? new Promise((resolve) => { const sig = gitwork.jobSignal.getStore()!; const stop = () => resolve({ code: null, stdout: Buffer.alloc(0), stderr: 'stopped' }); if (sig.aborted) stop(); else sig.addEventListener('abort', stop); }) : realGit(args, o);
    rig.server.send(job({ limits: { maxTurns: 40, timeoutSec: 99999 } }));
    await rig.server.waitFor((m) => m.type === 'ack');
    assert.ok(delays.includes(900_000) && !delays.some((d) => d > 900_000), JSON.stringify(delays));
    rig.server.send({ type: 'cancel', jobId: 'job_1', reason: 'stopped' });
    const r = await result();
    assert.equal(r.outcome, 'stopped');
  } finally { globalThis.setTimeout = realSet; }
  gitwork.gitDeps.run = realGit;
  rig.server.send(job({ jobId: 'job_2', limits: { maxTurns: 40, timeoutSec: 1 }, patchUrl: `${rig.server.url}/api/devices/jobs/job_2/patch` }));
  gitwork.gitDeps.run = (args, o) => args.includes('fetch') ? new Promise((resolve) => { const sig = gitwork.jobSignal.getStore()!; const stop = () => resolve({ code: null, stdout: Buffer.alloc(0), stderr: 'stopped' }); if (sig.aborted) stop(); else sig.addEventListener('abort', stop); }) : realGit(args, o);
  const t0 = Date.now();
  const r2 = await result('job_2');
  assert.deepEqual([r2.type, r2.code], ['error', 'timeout']);
  assert.ok(Date.now() - t0 < 4000);
  assert.deepEqual(jobsLeft(), []);
  await run.stop();
});

test('cancel and the deadline kill a running git command’s whole process group instead of waiting for it', async () => {
  const ac = new AbortController();
  const t0 = Date.now();
  const p = gitwork.jobSignal.run(ac.signal, () => realGit(['-c', 'alias.hang=!sleep 31337', 'hang'], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }));
  await new Promise((r) => setTimeout(r, 300));
  const alive = () => { try { return execFileSync('pgrep', ['-f', 'sleep 31337'], { encoding: 'utf8' }).trim().length > 0; } catch { return false; } };
  assert.ok(alive(), 'the git command is running');
  ac.abort();
  const r = await p;
  assert.equal(r.code, null);
  assert.ok(Date.now() - t0 < 3000);
  await new Promise((r2) => setTimeout(r2, 100));
  assert.equal(alive(), false, 'and its child went with it');
  // Already cancelled: nothing is started at all.
  assert.equal((await gitwork.jobSignal.run(ac.signal, () => realGit(['--version'], { env: process.env }))).code, null);
});

test('a job that already ran is not run again once its result went out; the repeat gets one plain line and no ack', async () => {
  await setup(); await paired();
  const run = await started();
  rig.server.send(job());
  await result();
  await new Promise((r) => setTimeout(r, 100));
  const acks = () => rig.server.received.filter((m) => m.type === 'ack' && m.jobId === 'job_1').length;
  assert.equal(acks(), 1);
  rig.server.send(job());
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(acks(), 1, 'no second ack');
  assert.equal(rig.server.received.filter((m) => m.type === 'result').length, 1);
  assert.equal(lines().filter((l) => /already ran here/.test(l)).length, 1, lines().join('|'));
  await run.stop();
});

test('a job that already finished is never run again: its result still queued gets a re-ack and no second run; once delivered it gets one line', async () => {
  await setup(); await paired();
  const w = devices.deps.where(rig.env);
  const sent: Msg[] = []; const logs: string[] = [];
  let pending = false;
  const runner = new Runner({ w, device: readDevice(w)!, agents: () => found, send: (m) => { sent.push(m as Msg); }, log: (l) => logs.push(l), pending: () => pending });
  const found = await devices.deps.detect(rig.env);
  rig.server.jobState.set('job_1', 'acked'); // Radial took the ack, so it takes the patch
  const runs = () => agentLog().filter((l) => l.argv && l.argv.includes('-p')).length;
  runner.handleJob(job() as never);
  for (let i = 0; i < 400 && !sent.some((m) => m.type === 'result'); i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sent.filter((m) => m.type === 'result').length, 1); assert.equal(runs(), 1);
  // The result is still queued (the socket dropped before it went out); Radial sends the job again after the reconnect.
  pending = true;
  runner.handleJob(job() as never);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(runs(), 1, 'one agent run');
  assert.deepEqual(sent.map((m) => m.type).filter((t) => t === 'ack' || t === 'result'), ['ack', 'result', 'ack'], 'a re-ack, and still one result');
  assert.equal(runner.running, null);
  // Delivered: one plain line, no ack, no run.
  pending = false;
  runner.handleJob(job() as never);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(sent.filter((m) => m.type === 'ack').length, 2); assert.equal(runs(), 1);
  assert.equal(logs.filter((l) => /already ran here/.test(l)).length, 1);
});

test('text from the server never reaches the terminal with control characters: a job naming an odd agent, and the long-message cap', async () => {
  await setup(); await paired();
  const run = await started();
  rig.server.send(job({ agent: { id: 'x\x1b]52;c;QUJD\x07\x1b[2Jé', model: null } }));
  const r = await result();
  assert.equal(r.type, 'error');
  const printed = rig.out.join('');
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(printed.replace(/\n/g, '')), JSON.stringify(printed));
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(String(r.message)), 'and what goes back is clean too');
  assert.ok(printed.includes('é'));
  const { plain } = require('../src/headless/devices/text') as { plain: (v: unknown, n?: number) => string };
  assert.equal(plain('a\x1b[2Jb\x07  c\n d é'), 'a[2Jb c d é');
  assert.equal(plain('x'.repeat(1000)).length, 300);
  await run.stop();
});

test('plain(): invisible format characters go (bidi controls, zero-width, BOM), line separators become spaces, letters, accents and emoji stay', () => {
  const { plain } = require('../src/headless/devices/text') as { plain: (v: unknown, n?: number) => string };
  assert.equal(plain('Ines\u202e-MacBook'), 'Ines-MacBook');
  assert.equal(plain('a\u202ab\u202cc\u202dd\u202ee\u2066f\u2067g\u2068h\u2069i'), 'abcdefghi');
  assert.equal(plain('\ufeffz\u200bw\u200ex\u200fy'), 'zwxy');
  assert.equal(plain('caf\u00e9 cafe\u0301 \u00fcber'), 'caf\u00e9 cafe\u0301 \u00fcber');
  assert.equal(plain('line one\u2028line two\u2029three'), 'line one line two three');
  assert.equal(plain('ok \u{1F600} \u65e5\u672c\u8a9e'), 'ok \u{1F600} \u65e5\u672c\u8a9e');
  assert.equal(plain('\x1b[2Jx\x07 y\ttab'), '[2Jx y tab');
});

test('a saved or chosen computer name with a right-to-left override prints without it, in pair, status and remove', async () => {
  await setup();
  assert.equal(await devices.command('devices pair', ['ABCD-EFGH'], { name: 'Ines\u202e-Mac\u200bbook' }, rig.io), 0);
  assert.equal(readDevice(devices.deps.where(rig.env))!.name, 'Ines-Macbook');
  // A name saved by an older or other tool is still cleaned when shown.
  const file = deviceFile(devices.deps.where(rig.env));
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')); saved.name = 'Desk\u202e\u2066 top x'; fs.writeFileSync(file, JSON.stringify(saved));
  rig.out.length = 0;
  assert.equal(await devices.command('devices status', [], {}, rig.io), 0);
  assert.ok(rig.out.join('').includes('Name:   Desk top x'), JSON.stringify(rig.out.join('')));
  assert.ok(!/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff\u2028]/.test(rig.out.join('')));
  rig.out.length = 0;
  assert.equal(await devices.command('devices remove', [], {}, rig.io), 0);
  assert.ok(rig.out.join('').startsWith('Removed Desk top x.'), JSON.stringify(rig.out.join('')));
});

test('plain(): joiners stay between letters, marks and emoji and go anywhere else; the length cap never cuts a character in half', () => {
  const { plain } = require('../src/headless/devices/text') as { plain: (v: unknown, n?: number) => string };
  const persian = 'mi\u200cravam'.replace('mi', '\u0645\u06cc').replace('ravam', '\u0631\u0648\u0645');
  assert.equal(plain(persian), persian, 'a Persian word keeps its zero-width non-joiner');
  const technologist = '\u{1F469}\u200d\u{1F4BB}';
  assert.equal(plain(technologist), technologist, 'an emoji sequence stays whole');
  const withTone = '\u{1F469}\u{1F3FD}\u200d\u{1F4BB}';
  assert.equal(plain(withTone), withTone);
  assert.equal(plain('\u200cabc'), 'abc'); assert.equal(plain('abc\u200d'), 'abc'); assert.equal(plain('\u200d'), '');
  assert.equal(plain('a \u200c b'), 'a b'); assert.equal(plain('a\u200d b'), 'a b'); assert.equal(plain('a \u200d\u200cb'), 'a b');
  assert.equal(plain('a\u200b\u200cb'), 'a\u200cb', 'the zero-width space goes; the joiner then sits between two letters, so it stays');
  assert.equal(plain('x\u202e\u200dy'), 'x\u200dy', 'the bidi control goes; the joiner then sits between letters');
  assert.equal(plain('\u{1F600}'.repeat(400)).length % 2, 0);
  const cut = plain('\u{1F600}'.repeat(400), 301);
  assert.equal(cut, '\u{1F600}'.repeat(150), 'ends on a whole emoji, never half of a pair');
  const family = '\u{1F469}\u200d\u{1F4BB}';
  assert.equal(plain(family.repeat(100), 50), family.repeat(Math.floor(50 / family.length)), 'whole sequences only');
  assert.equal(plain('x'.repeat(1000)).length, 300);
});
