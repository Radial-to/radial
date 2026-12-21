// A route the site doesn't have, and which browser answers, end to end (plans/headless-core.md phase 3):
// radial serve under plain Node with a real browser, on a synthetic site whose own server answers a
// route it doesn't have with a custom 404 page (it has fields, and text the real pages share), driven
// through the real `radial` CLI and `radial mcp`:
//   fields of the missing route: its route and HTTP 404 in text and JSON, the fields labeled as the
//     error page's with ids no edit takes; the same over MCP's list_fields; a shot says so too;
//   a field id from an earlier page can't edit once the missing route was listed (no stale retargeting),
//     and nothing in the site's files changes;
//   a route that exists, before and after, lists and edits as ever, in its own file only, and undo puts
//     back the exact bytes;
//   a subresource that 404s (an image) doesn't make its page a missing one;
//   the browser's choice: doctor starts it and says which file and where from; RADIAL_BROWSER_PATH
//     alone when set (an invalid one refuses with what's wrong, a valid one is the source).
// `npm run test:headless:missing-route` (it requires a browser that starts); skipped without one
// unless RADIAL_BROWSER_REQUIRED=1. Runs on macOS and Linux.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test } from 'node:test';
import { execFile, execFileSync, spawn } from 'node:child_process';
import type { ErrorReply } from '../src/main/cliProto.ts';
import type { ListedField, OpName, OpReplies } from '../src/main/cliServer.ts';
import type { ServeReply } from '../src/headless/serve.ts';
import type { Check } from '../src/headless/doctor.ts';

const ROOT = path.join(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin', 'radial');

interface CliRun { code: number; stdout: string; stderr: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(label: string, ms: number, fn: () => T | Promise<T>): Promise<NonNullable<T>> {
  const t0 = Date.now(); let last: unknown;
  while (Date.now() - t0 < ms) { try { last = await fn(); if (last) return last as NonNullable<T>; } catch (e) { last = (e as Error).message; } await sleep(200); }
  throw new Error(`timeout: ${label} (${JSON.stringify(last)})`);
}
const git = (cwd: string, args: string[]) => String(execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' })).trim();
function mcpSession(env: NodeJS.ProcessEnv) {
  const child = spawn('/bin/sh', [CLI, 'mcp'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const answers = new Map<number, Record<string, unknown>>();
  let buf = '', seq = 0;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d: string) => { buf += d; let nl; while ((nl = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (line.trim()) { const m = JSON.parse(line) as { id: number }; answers.set(m.id, m); } } });
  const call = async (method: string, params: unknown = {}) => {
    const id = ++seq;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return until(`mcp ${method}`, 90000, () => answers.get(id)) as Promise<{ result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }; error?: unknown }>;
  };
  return { call, close: () => { child.stdin.end(); child.kill(); } };
}

// The synthetic site: a server of its own (the dev server Radial runs) that serves two pages and answers anything else with its
// custom 404 page. The header text is the same on all three files, so a wrong-page edit by wording would show; the home page also
// links an image that 404s, which is a subresource failing, not a missing page.
// (Block elements carry the text the test reads: a machine with no fonts at all lays inline text out zero-wide, and the overlay skips what has no size.)
const NAV = '<header><h2>Acme</h2><nav><a href="/">Home</a> <a href="/pricing">Pricing</a></nav></header>';
const PAGES: Record<string, string> = {
  'index.html': `<!doctype html><html><head><title>Home</title></head><body>${NAV}<h1>Welcome home</h1><p>Ship it today.</p><img src="/gone.png" alt="Gone" width="10" height="10"></body></html>`,
  'pricing.html': `<!doctype html><html><head><title>Pricing</title></head><body>${NAV}<h1>Plans and pricing</h1><p>Pick a plan.</p></body></html>`,
  '404.html': `<!doctype html><html><head><title>Not found</title></head><body>${NAV}<h1>Page not found</h1><p>Try the pricing page.</p><a href="/">Back home</a></body></html>`,
};
const SERVER = `const http = require('http'), fs = require('fs'), path = require('path');
const port = Number(process.env.PORT) || 3000;
const routes = { '/': 'index.html', '/pricing': 'pricing.html' };
http.createServer((req, res) => {
  const route = req.url.split('?')[0];
  const file = routes[route];
  if (file) { res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); res.end(fs.readFileSync(path.join(__dirname, file))); return; }
  res.writeHead(404, { 'content-type': 'text/html', 'cache-control': 'no-store' }); res.end(fs.readFileSync(path.join(__dirname, '404.html')));
}).listen(port, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:' + port + '/'));
`;
const snapshot = (dir: string) => Object.fromEntries(Object.keys(PAGES).concat(['server.js', 'package.json']).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));

test('a missing route is reported as one, with its fields labeled and uneditable, in the CLI and MCP; routes that exist stay as they were; the browser is the one chosen', { timeout: 600000 }, async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rmr-'));
  const data = path.join(scratch, 'data');
  const baseEnv: NodeJS.ProcessEnv = { ...process.env, RADIAL_CLI_FLAVOR: 'headless', RADIAL_USERDATA: data, RADIAL_AUTO_RELOAD: '0', RADIAL_NO_CAFFEINATE: '1' };
  for (const k of ['RADIAL_CLI_SOCK', 'RADIAL_DATA_DIR', 'RADIAL_CLI_APP', 'RADIAL_CLI_APP_ARG', 'ELECTRON_RUN_AS_NODE']) delete baseEnv[k];
  let env = baseEnv;
  const radial = (args: string[], timeout = 300000) => new Promise<CliRun>((resolve) => execFile('/bin/sh', [CLI, ...args], { env, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })));
  const json = async <K extends OpName, R = OpReplies[K]>(args: string[]) => { const r = await radial([...args, '--json']); let j: R | null = null; try { j = JSON.parse(r.stdout); } catch {} return { ...r, json: j! }; };
  const doctorBrowser = async () => { const r = await radial(['doctor', '--json']); return (JSON.parse(r.stdout) as { checks: Check[] }).checks.find((c) => c.name === 'browser')!; };

  const first = await doctorBrowser();
  if (!first.ok) {
    if (process.env.RADIAL_BROWSER_REQUIRED === '1') assert.fail(`No browser starts here: ${first.detail}`);
    t.skip(`No browser that starts (${first.detail.slice(0, 120)}).`); fs.rmSync(scratch, { recursive: true, force: true }); return;
  }
  t.diagnostic(`browser: ${first.source} ${first.executable}`);

  const site = path.join(scratch, 'site'); fs.mkdirSync(site);
  for (const [name, body] of Object.entries(PAGES)) fs.writeFileSync(path.join(site, name), body);
  fs.writeFileSync(path.join(site, 'server.js'), SERVER);
  fs.writeFileSync(path.join(site, 'package.json'), JSON.stringify({ name: 'acme', private: true, scripts: { dev: 'node server.js' } }, null, 2));
  git(site, ['init', '-q', '-b', 'main']); git(site, ['add', '-A']); git(site, ['commit', '-q', '-m', 'init']);
  const before = snapshot(site);

  let mcp: ReturnType<typeof mcpSession> | null = null;
  const stop = async () => { await radial(['serve', 'stop']); };
  try {
    const started = await radial(['serve', '--detach', '--json']);
    assert.equal(started.code, 0, started.stderr + started.stdout);
    assert.equal((await json<'open'>(['open', site])).code, 0);

    // The browser doctor started is the one page work uses, and doctor says where it came from.
    const doc = await doctorBrowser();
    assert.deepEqual([doc.ok, typeof doc.executable, ['env', 'managed', 'system'].includes(doc.source!)], [true, 'string', true]);

    // A route that exists: a normal listing, nothing new in its reply, and an image that 404s doesn't change that.
    const home = await json<'fields', { route: string; status?: number; missing?: boolean; fields: ListedField[] }>(['fields', site, '/']);
    assert.equal(home.code, 0, home.stderr + home.stdout);
    assert.deepEqual([home.json.route, 'status' in home.json, 'missing' in home.json], ['/', false, false], 'the 404 image is a subresource, not the page');
    assert.ok(home.json.fields.slice(0, 2).every((f, i) => new RegExp(`^f${i + 1}-[0-9a-f]{8}$`).test(f.id)), 'ids name their listing: ' + home.json.fields.map((f) => f.id).join(','));
    const homeFirst = home.json.fields[0].id;
    const homeText = await radial(['fields', site, '/']);
    assert.match(homeText.stdout, /^\/: \d+ fields?\n/);

    // A route that doesn't exist: the custom 404 page's fields, labeled, with its route and status said.
    const gone = await json<'fields', { route: string; status: number; missing: boolean; fields: (ListedField & { errorPage?: number })[] }>(['fields', site, '/no-such-page']);
    assert.equal(gone.code, 0, gone.stderr + gone.stdout);
    assert.deepEqual([gone.json.route, gone.json.status, gone.json.missing], ['/no-such-page', 404, true]);
    assert.ok(gone.json.fields.length >= 3 && gone.json.fields.some((f) => f.kind === 'text' && f.text === 'Acme'), 'the 404 page has fields: ' + JSON.stringify(gone.json.fields.map((f) => f.kind === 'text' ? f.text : f.kind)));
    assert.ok(gone.json.fields.every((f) => /^e\d+-[0-9a-f]{8}$/.test(f.id) && f.errorPage === 404));
    assert.ok(gone.json.fields.some((f) => f.kind === 'text' && f.text === 'Page not found'));
    const goneText = await radial(['fields', site, '/no-such-page']);
    assert.match(goneText.stdout, /^\/no-such-page: HTTP 404, no such route on this site\. \d+ fields below are the error page's own \(ids start with e\)/);
    assert.match(goneText.stdout, /\ne\d+-[0-9a-f]{8} +Heading +h1 +"Page not found"\n/);
    const shot = await json<'shot', { route: string; status?: number; path: string }>(['shot', site, '/no-such-page']);
    assert.deepEqual([shot.code, shot.json.route, shot.json.status], [0, '/no-such-page', 404]);
    assert.ok(fs.existsSync(shot.json.path));

    // Nothing can edit by those ids, or by an id of the page listed before: the listing was replaced.
    for (const field of [gone.json.fields[0].id, gone.json.fields[1].id, 'e1', homeFirst]) {
      const edit = await json<'editText', ErrorReply>(['edit', 'text', site, '--field', field, '--to', 'Hijacked']);
      assert.equal(edit.code !== 0 && edit.json.code, 'bad-request', `${field}: ${edit.stdout}`);
      assert.match(edit.json.error!, /^The last listing, \/no-such-page, was HTTP 404: a page that doesn't exist on the site\./);
    }
    assert.deepEqual(snapshot(site), before, 'no file changed');
    assert.equal(git(site, ['status', '--porcelain', '--untracked-files=no']), '', 'and no tracked file differs');

    // The same over MCP.
    mcp = mcpSession(env);
    assert.ok((await mcp.call('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'e2e' } })).result);
    const listed = (await mcp.call('tools/call', { name: 'list_fields', arguments: { project: site, route: '/no-such-page' } })).result!;
    assert.match(listed.content![0].text, /^Route \/no-such-page answered HTTP 404: no such route on this site\. The \d+ fields below are the error page's own/);
    assert.match(listed.content![0].text, /\ne\d+-[0-9a-f]{8}  \[Heading\] h1: "Page not found"/);
    const refused = (await mcp.call('tools/call', { name: 'edit_text', arguments: { project: site, field: gone.json.fields[0].id, to: 'Hijacked' } })).result!;
    assert.equal(refused.isError, true); assert.match(refused.content![0].text, /was HTTP 404/);
    assert.deepEqual(snapshot(site), before);

    // A good route afterwards: a normal listing, an edit that lands in that page's file alone, and undo puts the bytes back.
    const pricing = await json<'fields', { route: string; fields: ListedField[] }>(['fields', site, '/pricing']);
    assert.equal(pricing.json.route, '/pricing'); assert.match(pricing.json.fields[0].id, /^f1-[0-9a-f]{8}$/);
    const plans = pricing.json.fields.find((f) => f.kind === 'text' && f.text === 'Plans and pricing')!;
    const edit = await json<'editText'>(['edit', 'text', site, '--field', plans.id, '--to', 'Plans']);
    assert.equal(edit.code, 0, edit.stderr + edit.stdout);
    const after = snapshot(site);
    assert.match(after['pricing.html'], /<h1>Plans<\/h1>/);
    assert.deepEqual({ ...after, 'pricing.html': before['pricing.html'] }, before, 'only the page that was listed changed');
    const mcpOk = (await mcp.call('tools/call', { name: 'list_fields', arguments: { project: site, route: '/pricing' } })).result!;
    assert.match(mcpOk.content![0].text, /^Route \/pricing: \d+ fields\. Use an id/);
    const undo = await json<'undo'>(['undo', site]);
    assert.equal(undo.code, 0, undo.stderr + undo.stdout);
    assert.deepEqual(snapshot(site), before, 'undo restores every byte');
    assert.equal(git(site, ['status', '--porcelain', '--untracked-files=no']), '');
    mcp.close(); mcp = null;

    // RADIAL_BROWSER_PATH is the whole choice. An invalid one refuses every page op, saying what's wrong, and doctor says so too.
    await stop();
    env = { ...baseEnv, RADIAL_BROWSER_PATH: path.join(scratch, 'no-such-chrome') };
    assert.equal((await radial(['serve', '--detach', '--json'])).code, 0);
    assert.equal((await json<'open'>(['open', site])).code, 0);
    const refusedFields = await json<'fields', ErrorReply>(['fields', site, '/']);
    assert.equal(refusedFields.code === 0, false);
    assert.equal(refusedFields.json.code, 'no-browser');
    assert.match(refusedFields.json.error!, /^RADIAL_BROWSER_PATH points at .*no-such-chrome, which doesn't exist\./);
    const badDoctor = await doctorBrowser();
    assert.deepEqual([badDoctor.ok, /RADIAL_BROWSER_PATH points at/.test(badDoctor.detail)], [false, true]);
    await stop();
    // A valid one is used, and said to be the source.
    env = { ...baseEnv, RADIAL_BROWSER_PATH: doc.executable! };
    assert.equal((await radial(['serve', '--detach', '--json'])).code, 0);
    assert.equal((await json<'open'>(['open', site])).code, 0);
    const viaEnv = await doctorBrowser();
    assert.deepEqual([viaEnv.ok, viaEnv.source, viaEnv.executable], [true, 'env', doc.executable]);
    assert.equal((await json<'fields'>(['fields', site, '/pricing'])).code, 0);
  } finally {
    mcp?.close();
    await stop();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
