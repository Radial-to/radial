// A stand-in for Radial's side of Device protocol v1 (pairing, the connection, patch and file endpoints) and for the
// agents' own command lines, for test/devices.test.ts. Synthetic: it speaks the protocol and nothing else.
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

export interface Msg { type: string; [k: string]: any }
export const b64url = (n: number): string => crypto.randomBytes(n).toString('base64url').slice(0, n === 32 ? 43 : n);
export const newToken = (): string => 'rdt_' + crypto.randomBytes(32).toString('base64url').slice(0, 43);

export interface FakeServer {
  url: string; port: number; token: string;
  /** What the server saw. */
  pairs: Record<string, any>[]; unpairs: string[]; connects: { auth: string | undefined; url: string }[]; received: Msg[]; patches: { jobId: string; body: Buffer; sha: string; ok: boolean; auth: string | undefined }[]; fileGets: string[];
  pairMode: 'ok' | 'invalid' | 'ratelimit' | 'toobig' | 'toomany' | 'toomany_bare'; code: string; welcomeMin: string; pairMessage: string; welcomeProtocol: number | undefined; respondPongs: boolean;
  /** Every frame the device sent, as the exact text. */
  frames: string[];
  /** Radial's limits: 120 messages at once and 4 a second on a connection (pings answered by the automatic pong don't count; past it the connection closes with 4429); 10 connects, then one every 6 s (past it the upgrade gets HTTP 429 with retry-after: 6). */
  limits: { burst: number; perSec: number; connectBurst: number; connectEveryMs: number };
  /** Accepted connections' times, the count of 429s, and the biggest message count seen waiting in a bucket; closeEvery closes each new socket with that code right after the welcome. */
  connectTimes: number[]; refused: number; tooMany: number; closeEvery: number | null;
  /** Each job's state as Radial keeps it: a patch is taken only between its ack and its result. */
  jobState: Map<string, 'acked' | 'result'>;
  files: Map<string, Buffer>;
  send(m: Msg): void;
  closeSocket(code: number): void;
  waitFor(pred: (m: Msg) => boolean, ms?: number): Promise<Msg>;
  connectionCount(): number;
  waitConnections(n: number, ms?: number): Promise<void>;
  close(): Promise<void>;
}

export async function startFakeServer(): Promise<FakeServer> {
  const wss = new WebSocketServer({ noServer: true });
  let sock: WebSocket | null = null;
  let connectTokens = 0, connectAt = 0;
  const s: FakeServer = {
    url: '', port: 0, token: newToken(), pairs: [], unpairs: [], connects: [], received: [], patches: [], fileGets: [],
    pairMode: 'ok', pairMessage: '', code: 'ABCD-EFGH', welcomeMin: '0.1.0', welcomeProtocol: 1, respondPongs: true, files: new Map(), frames: [], limits: { burst: 120, perSec: 4, connectBurst: 10, connectEveryMs: 6000 }, connectTimes: [], refused: 0, tooMany: 0, closeEvery: null, jobState: new Map(),
    send: (m) => { sock && sock.send(JSON.stringify(m)); },
    closeSocket: (code) => { sock && sock.close(code, 'test'); },
    waitFor: (pred, ms = 8000) => new Promise((resolve, reject) => {
      const hit = s.received.find(pred); if (hit) return resolve(hit);
      const t0 = Date.now(); const iv = setInterval(() => {
        const m = s.received.find(pred); if (m) { clearInterval(iv); resolve(m); }
        else if (Date.now() - t0 > ms) { clearInterval(iv); reject(new Error('timed out; saw ' + JSON.stringify(s.received.map((x) => x.type + (x.code ? ':' + x.code : ''))))); }
      }, 15);
    }),
    connectionCount: () => s.connects.length,
    waitConnections: (n, ms = 8000) => new Promise((resolve, reject) => { const t0 = Date.now(); const iv = setInterval(() => { if (s.connects.length >= n) { clearInterval(iv); resolve(); } else if (Date.now() - t0 > ms) { clearInterval(iv); reject(new Error(`only ${s.connects.length} connections`)); } }, 15); }),
    close: async () => { for (const c of wss.clients) c.terminate(); wss.close(); await new Promise<void>((r) => server.close(() => r())); },
  };
  const readBody = (req: http.IncomingMessage): Promise<Buffer> => new Promise((r) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
  connectTokens = s.limits.connectBurst; connectAt = Date.now();
  const server = http.createServer(async (req, res) => {
    const auth = req.headers.authorization;
    const json = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'POST' && req.url === '/api/devices/pair') {
      const body = JSON.parse((await readBody(req)).toString()); s.pairs.push(body);
      if (s.pairMode === 'toobig') return void json(413, { error: 'too_big', message: 'That request is too big.' });
      if (s.pairMode === 'toomany') return void json(409, { error: 'too_many', message: s.pairMessage || 'You have 10 computers paired. Remove one to add another.' });
      if (s.pairMode === 'toomany_bare') return void json(409, { error: 'too_many' });
      if (s.pairMode === 'ratelimit') return void json(429, { error: 'rate_limited' });
      if (s.pairMode === 'invalid' || body.code !== s.code) return void json(400, { error: 'code_invalid', message: s.pairMessage || 'That code is wrong, used or expired.' });
      return void json(200, { deviceId: 'dev_test1', token: s.token, connectUrl: `ws://127.0.0.1:${s.port}/api/devices/connect` });
    }
    if (req.method === 'POST' && req.url === '/api/devices/unpair') { s.unpairs.push(auth || ''); if (auth === `Bearer ${s.token}`) { res.writeHead(204); res.end(); } else json(401, { error: 'token_invalid' }); return; }
    const put = /^\/api\/devices\/jobs\/([^/]+)\/patch$/.exec(req.url || '');
    if (req.method === 'PUT' && put) {
      let body = await readBody(req); if (req.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body);
      const sha = String(req.headers['x-radial-sha256'] || '');
      const ok = auth === `Bearer ${s.token}` && crypto.createHash('sha256').update(body).digest('hex') === sha;
      s.patches.push({ jobId: put[1], body, sha, ok, auth });
      if (s.jobState.get(put[1]) !== 'acked') { json(409, { error: 'not_running' }); return; } // before its ack, or after its result
      if (!/^[0-9a-f]{64}$/.test(sha)) { json(400, { error: 'sha_missing' }); return; }
      if (!ok) { json(400, { error: 'sha_mismatch' }); return; }
      res.writeHead(204); res.end(); return;
    }
    const file = /^\/api\/devices\/files\/(.+)$/.exec(req.url || '');
    if (req.method === 'GET' && file) {
      s.fileGets.push(file[1] + '|' + auth);
      const data = s.files.get(file[1]);
      if (auth !== `Bearer ${s.token}` || !data) { res.writeHead(404); return void res.end(); }
      s.files.delete(file[1]); // one use
      res.writeHead(200); return void res.end(data);
    }
    res.writeHead(200); res.end('ok');
  });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url!.startsWith('/api/devices/connect')) { socket.destroy(); return; }
    const now = Date.now();
    connectTokens = Math.min(s.limits.connectBurst, connectTokens + (now - connectAt) / s.limits.connectEveryMs); connectAt = now;
    if (connectTokens < 1) { s.refused++; socket.end('HTTP/1.1 429 Too Many Requests\r\nretry-after: 6\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); return; }
    connectTokens -= 1; s.connectTimes.push(now);
    s.connects.push({ auth: req.headers.authorization, url: req.url! });
    wss.handleUpgrade(req, socket, head, (ws) => {
      sock = ws;
      ws.send(JSON.stringify({ type: 'welcome', deviceId: 'dev_test1', ...(s.welcomeProtocol === undefined ? {} : { protocol: s.welcomeProtocol }), minCliVersion: s.welcomeMin }));
      if (s.closeEvery !== null) { ws.close(s.closeEvery, 'test'); return; }
      let tokens = s.limits.burst, at = Date.now();
      ws.on('message', (d) => {
        if (String(d) !== '{"type":"ping"}' || !s.respondPongs) {
          const t = Date.now(); tokens = Math.min(s.limits.burst, tokens + ((t - at) / 1000) * s.limits.perSec); at = t;
          if (tokens < 1) { s.tooMany++; ws.close(4429, 'Too many messages'); return; }
          tokens -= 1;
        }
        s.frames.push(String(d));
        const m = JSON.parse(String(d)) as Msg; s.received.push(m);
        if (m.type === 'ack') s.jobState.set(m.jobId, 'acked');
        if (m.type === 'result') s.jobState.set(m.jobId, 'result');
        if (m.type === 'ping' && s.respondPongs) ws.send('{"type":"pong"}');
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s.port = (server.address() as AddressInfo).port; s.url = `http://127.0.0.1:${s.port}`;
  return s;
}

/** A "remote": a bare repository with one commit, and the files of it. */
export function makeOrigin(dir: string, files: Record<string, string>): { gitDir: string; sha: string } {
  const work = path.join(dir, 'seed'), gitDir = path.join(dir, 'origin.git');
  fs.mkdirSync(work, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', TEMBO_BYPASS_GIT_RESTRICTIONS: '1' };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: work, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true }); fs.writeFileSync(path.join(work, f), text); }
  git('add', '-A'); git('commit', '-q', '-m', 'seed');
  const sha = git('rev-parse', 'HEAD');
  execFileSync('git', ['clone', '-q', '--bare', work, gitDir], { env });
  return { gitDir, sha };
}

const CLAUDE = String.raw`#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
const log = (o) => process.env.FAKE_LOG && fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(o) + '\n');
const out = (o) => console.log(JSON.stringify(o));
if (a[0] === '--version') { console.log(process.env.FAKE_CLAUDE_VERSION || '2.1.353 (Claude Code)'); process.exit(0); }
if (a[0] === 'auth' && a[1] === 'status') { const ok = !process.env.FAKE_SIGNED_OUT; console.log(JSON.stringify({ loggedIn: ok })); process.exit(ok ? 0 : 1); }
let input = ''; process.stdin.on('data', (d) => input += d).on('end', () => run(input));
function scan() { // does a secret show anywhere this agent can see?
  const hits = []; const forbid = (process.env.FAKE_FORBID || '').split(',').filter(Boolean);
  const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) { try { const t = fs.readFileSync(p, 'latin1'); for (const f of forbid) if (t.includes(f)) hits.push(p); } catch {} } } };
  for (const d of (process.env.FAKE_SCAN || '').split(',').filter(Boolean)) walk(d);
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('FAKE_')) for (const f of forbid) if (String(v).includes(f) || k.includes(f)) hits.push('env:' + k);
  return hits;
}
function run(prompt) {
  const sc = process.env.FAKE_SCENARIO || 'edit';
  if (process.env.FAKE_SCENARIO === 'slow' && !global.__d) { global.__d = 1; setTimeout(() => run(prompt), 700); return; }
  log({ argv: a, cwd: process.cwd(), prompt, envKeys: Object.keys(process.env).filter((k) => /^(GIT_CONFIG|RADIAL_)/.test(k)), hits: scan() });
  const asst = (content, extra) => out({ type: 'assistant', message: { role: 'assistant', content }, ...(extra || {}) });
  const att = (a[a.indexOf('--add-dir') + 1]) || '';
  const file = path.join(process.cwd(), 'index.html');
  if (sc === 'signedout') { asst([{ type: 'text', text: 'Invalid API key' }], { error: 'authentication_failed' }); out({ type: 'result', subtype: 'success', is_error: true, result: 'Please run /login' }); process.exit(1); }
  if (sc === 'limit') { asst([{ type: 'text', text: 'limit' }], { error: 'rate_limit' }); out({ type: 'result', subtype: 'success', is_error: true, result: 'You have hit your limit' }); process.exit(1); }
  if (sc === 'flood') for (let i = 0; i < 500; i++) { asst([{ type: 'tool_use', id: 'f' + i, name: 'Read', input: { file_path: path.join(process.cwd(), 'f' + i + '.txt') } }]); asst([{ type: 'text', text: 'note ' + i }]); }
  if (sc === 'floodtext') for (let i = 0; i < 300; i++) asst([{ type: 'text', text: 'line ' + i }]);
  if (sc === 'hang') {
    const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    fs.writeFileSync(process.env.FAKE_PIDFILE, String(child.pid));
    asst([{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }]);
    setInterval(() => {}, 1000); return;
  }
  asst([{ type: 'text', text: 'Looking at the page' }]);
  asst([{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }]);
  if (sc === 'attachments') { const f = fs.readdirSync(att)[0]; log({ attachment: f, content: fs.readFileSync(path.join(att, f), 'utf8'), writable: (() => { try { fs.writeFileSync(path.join(att, 'x'), 'x'); return true; } catch { return false; } })() }); asst([{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: path.join(att, f) } }]); }
  if (sc === 'noop') { out({ type: 'result', subtype: 'success', is_error: false, result: 'Nothing to change.' }); return; }
  asst([{ type: 'tool_use', id: 't3', name: 'Grep', input: { pattern: 'Hello' } }, { type: 'tool_use', id: 't4', name: 'Glob', input: { pattern: '**/*.html', path: process.cwd() } }]);
  if (sc === 'leak') asst([{ type: 'tool_use', id: 't5', name: 'Read', input: { file_path: '/etc/hostname' } }, { type: 'text', text: 'token ' + process.env.FAKE_LEAK + ' in ' + process.cwd() + '/index.html' }]);
  if (sc === 'symlink') fs.symlinkSync('/etc/passwd', 'link');
  else if (sc === 'dotgit') { fs.mkdirSync('sub/.Git', { recursive: true }); fs.writeFileSync('sub/.Git/config', 'x'); }
  else if (sc === 'big') fs.writeFileSync('big.bin', require('crypto').randomBytes(6 * 1024 * 1024));
  else if (sc === 'many') { fs.mkdirSync('many'); for (let i = 0; i < 501; i++) fs.writeFileSync('many/f' + i + '.txt', 'x' + i); }
  else if (sc === 'chmod') fs.chmodSync(file, 0o755);
  else { fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Hello', 'Hi there')); fs.writeFileSync('notes.txt', 'done\n'); }
  asst([{ type: 'tool_use', id: 't6', name: 'Edit', input: { file_path: file, old_string: 'Hello', new_string: 'Hi there' } }, { type: 'tool_use', id: 't7', name: 'Write', input: { file_path: path.join(process.cwd(), 'notes.txt'), content: 'done' } }, { type: 'tool_use', id: 't8', name: 'WebFetch', input: { url: 'https://example.com' } }]);
  asst([{ type: 'text', text: 'Changed the heading.' }]);
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Changed the heading to say Hi there.' });
}
`;

const CODEX = String.raw`#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
const log = (o) => process.env.FAKE_LOG && fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(o) + '\n');
const out = (o) => console.log(JSON.stringify(o));
if (a[0] === '--version') { console.log('codex-cli 0.178.0'); process.exit(0); }
if (a[0] === 'login' && a[1] === 'status') { if (process.env.FAKE_CODEX_OUT) { console.log('Not logged in'); process.exit(1); } console.log('Logged in using ChatGPT'); process.exit(0); }
let input = ''; process.stdin.on('data', (d) => input += d).on('end', () => run(input));
function run(prompt) {
  const sc = process.env.FAKE_SCENARIO || 'edit';
  log({ argv: a, cwd: process.cwd(), prompt, envKeys: Object.keys(process.env).filter((k) => /^(GIT_CONFIG|RADIAL_)/.test(k)), tmpdir: process.env.TMPDIR, tmpExists: !!process.env.TMPDIR && fs.existsSync(process.env.TMPDIR) });
  out({ type: 'thread.started', thread_id: 't' }); out({ type: 'turn.started' });
  if (sc === 'limit') { out({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again later." } }); process.exit(1); }
  if (sc === 'signedout') { out({ type: 'error', message: 'Not logged in' }); out({ type: 'turn.failed', error: { message: 'Not logged in' } }); process.exit(1); }
  const file = path.join(process.cwd(), 'index.html');
  out({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'cat ' + file, status: 'in_progress' } });
  out({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'cat ' + file, aggregated_output: 'x', exit_code: 0, status: 'completed' } });
  out({ type: 'item.completed', item: { id: 'i2', type: 'web_search', query: 'astro heading' } });
  if (sc !== 'noop') {
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Hello', 'Hi there')); fs.writeFileSync('notes.txt', 'done\n'); fs.rmSync('old.txt', { force: true });
    out({ type: 'item.completed', item: { id: 'i3', type: 'file_change', status: 'completed', changes: [{ path: file, kind: 'update' }, { path: path.join(process.cwd(), 'notes.txt'), kind: 'add' }, { path: path.join(process.cwd(), 'old.txt'), kind: 'delete' }] } });
  }
  out({ type: 'item.completed', item: { id: 'i4', type: 'agent_message', text: 'Changed the heading.' } });
  out({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
}
`;

const AGY = String.raw`#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('1.6.4'); process.exit(0); }
if (a[0] === 'login' && a[1] === '--status') { console.log('Signed in as test@example.invalid (Google OAuth, project: example, tier: premium).'); process.exit(0); }
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const settings = JSON.parse(a[a.indexOf('--settings') + 1]);
const perms = settings.permissions;
const site = perms.allow[1].slice('write_file('.length, -1);
const ok = input.event === 'user' && input.message.content.includes('Change the heading.') && input.message.content.includes('Be brief.')
  && a.includes('--disable-slash-commands') && a.includes('--no-server') && !a.join(' ').includes('Change the heading.')
  && settings.allowNonWorkspaceAccess === false && perms.deny.includes('download_url(*)')
  && perms.deny.includes('command(*)') && perms.deny.includes('mcp(*)') && process.cwd() !== site && !process.env.RADIAL_URL;
if (!ok) process.exit(2);
fs.writeFileSync(path.join(site, 'index.html'), '<h1>Hello again</h1>\n');
console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'Changed the heading.'}}));
`;

const CURSOR = String.raw`#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('2026.12.15-99da7c2'); process.exit(0); }
if (a[0] === 'status') { console.log('Not logged in'); process.exit(1); }
`;

/** A folder of `claude`, `codex` and `cursor-agent` commands that speak the agents' own command lines and event formats. */
export function writeFakeAgents(dir: string, which: ('claude' | 'codex' | 'cursor-agent' | 'agy')[] = ['claude', 'codex', 'cursor-agent', 'agy']): void {
  fs.mkdirSync(dir, { recursive: true });
  const src: Record<string, string> = { agy: AGY, claude: CLAUDE, codex: CODEX, 'cursor-agent': CURSOR };
  for (const n of which) { fs.writeFileSync(path.join(dir, n), src[n], { mode: 0o755 }); }
}
