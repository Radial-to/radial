// An image swap (src/core/edits.ts swapImageFile, behind the window's image
// panels and `radial edit image`): the new file goes where the old one lives,
// so the src, whose file name is all the swap rewrites, still finds it. The
// page names its images by URL (an <img>'s currentSrc), and the file behind
// that URL is in the repo, or in the folder its dev server serves (public/,
// static/…).

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import net from 'net';
import path from 'path';

import { createCore } from '../src/core';
import type { CoreHost } from '../src/core';
import { cliApi } from '../src/core/api';
import { beginImagePicker, swapImageFile } from '../src/core/edits';
import { doUndo, histories } from '../src/core/history';
import { sessions } from '../src/core/sessions';
import * as cli from '../src/main/cli';
import { start } from '../src/main/cliServer';
import { ChildProcess } from 'node:child_process';
import { astroLaunchRoot, detectProject, start as startPreview } from '../src/main/devServer';
import { createHandler, socketApi } from '../src/main/mcp';
import { activate, init as initStorage, isLocal, set as setStorage } from '../src/main/projectData';
import * as projectState from '../src/main/projectState';
import * as recents from '../src/main/recents';
import { readConfig } from '../src/main/publish';
import { tmpDir } from './support/tmp';

const dataDir = tmpDir('radial-swap-');
const host: CoreHost = {
  platform: { version: '9.9.9', flavor: 'dev', dataDir, home: dataDir, osVersion: 'test', cliBin: path.join(dataDir, 'radial'), keepAwake() {} },
  page: null,
  viewer: null,
  events: { send() {}, listening: () => false },
};
recents.init(dataDir);
projectState.init(dataDir);
createCore(host, { idleSleepMs: null, parkAgents: false, browserShims: false });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==', 'base64');
/** A site in a new folder: its files by path. */
function site(files: Record<string, string | Buffer>): string {
  const dir = path.join(tmpDir('radial-swap-site-'), 'site');
  for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); }
  return dir;
}
const chosen = path.join(dataDir, 'new.png');
fs.writeFileSync(chosen, PNG);

test('a static site’s image: the new file goes beside the old one, named by its URL or by its path', () => {
  for (const src of ['http://127.0.0.1:4321/img/logo.png', '/img/logo.png']) {
    const dir = site({ 'index.html': '<!doctype html><html><body><img src="/img/logo.png" alt="Logo"></body></html>', 'img/logo.png': PNG });
    const r = swapImageFile(dir, src, chosen);
    assert.equal(r.ok, true, `${src}: ${JSON.stringify(r)}`);
    assert.equal(r.copiedTo, path.join('img', 'logo-radial.png'), `${src}: beside the old file`);
    assert.equal(r.newSrc, '/img/logo-radial.png');
    assert.ok(fs.existsSync(path.join(dir, 'img', 'logo-radial.png')));
    assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /<img src="\/img\/logo-radial\.png" alt="Logo">/, 'and the src that served the old one serves the new one');
  }
});

test('a framework’s image in public/: the new file goes in the same folder there', () => {
  const dir = site({ 'package.json': '{"name":"app"}', 'src/pages/index.astro': '<img src="/images/hero/hero.png" alt="Hero" />', 'public/images/hero/hero.png': PNG, 'public/favicon.svg': '<svg/>' });
  const r = swapImageFile(dir, 'http://localhost:4321/images/hero/hero.png?v=2', chosen);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.copiedTo, path.join('public', 'images', 'hero', 'hero-radial.png'));
  assert.equal(r.newSrc, '/images/hero/hero-radial.png');
  assert.match(fs.readFileSync(path.join(dir, 'src', 'pages', 'index.astro'), 'utf8'), /<img src="\/images\/hero\/hero-radial\.png" alt="Hero" \/>/);
});

test('a relative src keeps its folder too', () => {
  const dir = site({ 'index.html': '<img src="img/logo.png">', 'img/logo.png': PNG });
  const r = swapImageFile(dir, 'img/logo.png', chosen);
  assert.deepEqual([r.ok, r.copiedTo, r.newSrc], [true, path.join('img', 'logo-radial.png'), 'img/logo-radial.png']);
});

test('an image that isn’t on disk (a CDN’s, say) goes to the site’s asset folder, as before', () => {
  const dir = site({ 'index.html': '<img src="https://cdn.example.com/a/photo.png">', 'public/robots.txt': '' });
  const r = swapImageFile(dir, 'https://cdn.example.com/a/photo.png', chosen);
  assert.equal(r.copiedTo, path.join('public', 'photo-radial.png'));
  assert.ok(fs.existsSync(path.join(dir, 'public', 'photo-radial.png')));
});

test('a URL that climbs out of the site finds nothing there', () => {
  const outside = path.join(path.dirname(dataDir), 'outside.png');
  const dir = site({ 'index.html': '<img src="/../../outside.png">' });
  const r = swapImageFile(dir, '/../../../../../../' + path.basename(outside), chosen);
  assert.ok(!r.copiedTo || !r.copiedTo.startsWith('..'), `stays inside the site: ${r.copiedTo}`);
});

test('an unresolved swap neither creates nor overwrites the replacement asset', () => {
  const missing = '<p>No image</p>';
  const missingDir = site({ 'index.html': missing, 'img/logo.png': PNG });
  const notFound = swapImageFile(missingDir, '/img/logo.png', chosen);
  assert.deepEqual([notFound.ok, notFound.reason], [false, 'not-found']);
  assert.equal(fs.readFileSync(path.join(missingDir, 'index.html'), 'utf8'), missing);
  assert.deepEqual(fs.readdirSync(path.join(missingDir, 'img')), ['logo.png']);

  const twin = '<img src="/img/logo.png">';
  const previous = Buffer.from('existing replacement');
  const ambiguousDir = site({ 'index.html': twin, 'other.html': twin, 'img/logo.png': PNG, 'img/logo-radial.png': previous });
  const ambiguous = swapImageFile(ambiguousDir, '/img/logo.png', chosen);
  assert.deepEqual([ambiguous.ok, ambiguous.reason], [false, 'ambiguous']);
  assert.equal(fs.readFileSync(path.join(ambiguousDir, 'index.html'), 'utf8'), twin);
  assert.equal(fs.readFileSync(path.join(ambiguousDir, 'other.html'), 'utf8'), twin);
  assert.deepEqual(fs.readFileSync(path.join(ambiguousDir, 'img', 'logo-radial.png')), previous);
});

test('CLI and MCP report an image retry as applied only when its destination matches', async (t) => {
  const socket = path.join(dataDir, 'image.sock');
  const server = start({ socketPath: socket, api: cliApi() });
  t.after(() => server.stop());
  assert.deepEqual(await server.ready, { ok: true });
  const markup = '<img src="/img/logo-radial.png">';
  const requested = fs.readFileSync(chosen);
  const mismatched = Buffer.from(requested);
  mismatched[mismatched.length - 1] ^= 1;
  const localPreview = 'http://localhost:4321/';
  const unknownOrigin = /cannot verify the preview origin/i;

  const cases = [
    { name: 'missing', bytes: null, failure: /is missing/ },
    { name: 'different', bytes: mismatched, failure: /different bytes/ },
    { name: 'identical' },
    { name: 'relative source', source: '<img src="./img/logo-radial.png">' },
    { name: 'relative request', original: 'img/logo.png' },
    { name: 'absolute source with matching preview', source: '<img src="http://localhost:4321/img/logo-radial.png?v=2">', original: 'http://localhost:4321/img/logo.png?v=2', preview: localPreview },
    { name: 'protocol-relative source with matching preview', source: '<img src="//localhost:4321/img/logo-radial.png">', original: '//localhost:4321/img/logo.png', preview: localPreview },
    { name: 'rooted source with absolute request and matching preview', original: 'http://localhost:4321/img/logo.png', preview: localPreview },
    { name: 'absolute CDN with no preview', source: '<img src="https://cdn.example.invalid/img/logo-radial.png">', original: 'https://cdn.example.invalid/img/logo.png', failure: unknownOrigin },
    { name: 'protocol-relative CDN with no preview', source: '<img src="//cdn.example.invalid/img/logo-radial.png">', original: '//cdn.example.invalid/img/logo.png', failure: unknownOrigin },
    { name: 'absolute CDN with mismatched preview', source: '<img src="https://cdn.example.invalid/img/logo-radial.png">', original: 'https://cdn.example.invalid/img/logo.png', preview: localPreview, failure: unknownOrigin },
    { name: 'protocol-relative CDN with mismatched preview', source: '<img src="//cdn.example.invalid/img/logo-radial.png">', original: '//cdn.example.invalid/img/logo.png', preview: localPreview, failure: unknownOrigin },
    { name: 'localhost origin without a preview', source: '<img src="http://localhost/img/logo-radial.png">', original: 'http://localhost/img/logo.png', failure: unknownOrigin },
    { name: 'rooted request cannot prove protocol-relative markup without a preview', source: '<img src="//localhost/img/logo-radial.png">', failure: unknownOrigin },
    { name: 'stopped preview cannot prove an origin', original: 'http://localhost:4321/img/logo.png', preview: localPreview, stopped: true, failure: unknownOrigin },
    { name: 'paragraph mention', source: '<p>Use logo-radial.png here.</p>', failure: /cannot verify an image source/i },
    { name: 'different image URL', source: '<img src="/other/logo-radial.png">', failure: /cannot verify an image source/i },
    { name: 'different origin', source: '<img src="http://localhost:4322/img/logo-radial.png">', original: 'http://localhost:4321/img/logo.png', preview: localPreview, failure: /cannot verify an image source/i },
    { name: 'duplicate image sources', source: markup.repeat(2), failure: /more than one image source/i },
    { name: 'image source inside an alt value', source: `<img alt="src='/img/logo-radial.png'" src="/other/logo-radial.png">`, failure: /cannot verify an image source/i },
    { name: 'image inside a template', source: `<template>${markup}</template>`, failure: /cannot verify an image source/i },
    { name: 'image with a responsive override', source: '<img src="/img/logo-radial.png" srcset="/other/logo-radial.png 2x">', failure: /cannot verify an image source/i },
    { name: 'asset mentioned before genuine reference', source: `<p>logo-radial.png</p>\n${markup}`, line: 2 },
    { name: 'relative source on an ambiguous route', file: 'other/index.html', source: '<img src="img/logo-radial.png">', failure: /cannot verify an image source.*document URL/i },
    { name: 'relative source resolving to the expected path', file: 'other/index.html', source: '<img src="../img/logo-radial.png">' },
  ];
  for (const { name, bytes = requested, source = markup, original = '/img/logo.png', file = 'index.html', failure, line = 1, preview, stopped = false } of cases) {
    await t.test(name, async (t) => {
      const dir = site({ 'index.html': '<h1>Home</h1>', [file]: source, 'logo-radial.png': requested });
      assert.equal(isLocal(dir), false);
      if (preview) {
        const project = { type: 'static', framework: 'static', staticRoot: dir, name: 'site' } as const;
        sessions.set(dir, { project, handle: { project, url: preview, stopped, stop: async () => {} }, config: readConfig(dir), suspended: false, lastActive: 0 });
        t.after(() => { sessions.delete(dir); });
      }
      fs.mkdirSync(path.join(dir, 'img'));
      const destination = path.join(dir, 'img', 'logo-radial.png');
      if (bytes) {
        fs.writeFileSync(destination, bytes);
        fs.utimesSync(destination, 100, 100);
      }
      const filesBefore = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
      let output = '';
      const io: cli.CliIo = {
        env: { RADIAL_CLI_SOCK: socket }, cwd: dir, isTTY: false,
        stdout: { write: (text) => { output += text; } }, stderr: { write() {} },
        connect: (address) => new Promise((resolve, reject) => {
          const conn = net.createConnection(address);
          conn.once('connect', () => resolve(conn));
          conn.once('error', reject);
        }),
        launch: () => assert.fail('the fixture socket must already be listening'),
      };
      const exit = await cli.main(['edit', 'image', dir, '--src', original, '--file', chosen, '--json'], io);
      const reply = JSON.parse(output);
      const mcp = createHandler(socketApi(cli, io));
      const rpc = await mcp({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'swap_image', arguments: { project: dir, src: original, file: chosen } },
      });
      assert.ok(rpc && 'result' in rpc);
      const result = rpc.result as { isError: boolean; content: [{ text: string }] };
      if (!failure) {
        assert.equal(exit, 0, output);
        assert.equal(reply.already, true);
        assert.equal(reply.relFile, file);
        assert.equal(reply.line, line);
        assert.equal(result.isError, false);
        assert.equal(JSON.parse(result.content[0].text).already, true);
      } else {
        assert.equal(exit, 1, JSON.stringify({ cli: reply, mcp: result }));
        assert.equal(reply.reason, 'image-destination-unverified');
        assert.match(reply.error, /img\/logo-radial\.png/);
        assert.match(reply.error, failure);
        assert.equal(result.isError, true);
        assert.equal(result.content[0].text, `error: ${reply.error}`);
      }
      assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), source);
      assert.deepEqual(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort(), filesBefore);
      assert.deepEqual(fs.readFileSync(path.join(dir, 'logo-radial.png')), requested, 'an unrelated same-name asset is untouched');
      assert.deepEqual(fs.readdirSync(path.join(dir, 'img')), bytes ? ['logo-radial.png'] : []);
      if (bytes) {
        assert.deepEqual(fs.readFileSync(destination), bytes);
        assert.equal(fs.statSync(destination).mtimeMs, 100_000);
      }
      assert.equal(histories.has(dir), false);
    });
  }
});

function runningPreview(dir: string) {
  const project = detectProject(dir);
  if (project.type !== 'static') throw new Error('Expected a static preview fixture');
  const handle = { project, url: 'http://localhost:4321/', stopped: false, stop: async () => {} };
  sessions.set(dir, { project, handle, config: readConfig(dir), suspended: false, lastActive: 0 });
  return handle;
}

function snapshot(dir: string) {
  return fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort().map((file) => {
    const full = path.join(dir, file);
    const stat = fs.statSync(full);
    return [file, stat.mtimeMs, stat.isFile() ? fs.readFileSync(full) : null];
  });
}

test('a pending selection belongs to the original session and running handle, even at the same URL', (t) => {
  const files = { 'index.html': '<img src="/img/logo.png">', 'img/logo.png': PNG };
  const dir = site(files);
  const handle = runningPreview(dir);
  t.after(() => { sessions.delete(dir); });
  const open = () => beginImagePicker(dir, '/img/logo.png', handle.url);
  const before = snapshot(dir);
  const session = sessions.get(dir)!;
  const restarted = open()!;
  handle.stopped = true;
  assert.equal(open(), null);
  session.handle = { ...handle, stopped: false };
  assert.equal(restarted(chosen), null);
  const reopened = open()!;
  sessions.set(dir, { ...session });
  assert.equal(reopened(chosen), null);
  assert.deepEqual(snapshot(dir), before);
  assert.equal(histories.has(dir), false);

  assert.equal(open()!(chosen)?.ok, true);
  const swapped = snapshot(dir);
  assert.equal(open()!(chosen)?.reason, 'already-applied');
  assert.deepEqual(snapshot(dir), swapped);
  assert.equal(histories.get(dir)?.undo.length, 1);
  assert.ok(doUndo(dir));
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), files['index.html']);
  assert.equal(histories.get(dir)?.undo.length, 0);
});

function npmOnPath(search = process.env.PATH) {
  return search?.split(path.delimiter).map(bin => path.join(bin, 'npm')).find(p => fs.existsSync(p));
}

test('npm default shells: a real preview launch authorizes only the configured image root', async (t) => {
  const home = tmpDir('radial-implicit-');
  const saved = process.env;
  process.env = {
    HOME: home, SHELL: '/bin/false', PATH: saved.PATH,
    npm_config_userconfig: path.join(home, 'user.npmrc'), npm_config_globalconfig: path.join(home, 'global.npmrc'),
    npm_config_offline: 'true', npm_config_update_notifier: 'false',
  };
  initStorage(home);
  t.after(() => { process.env = saved; initStorage(dataDir); });
  for (const shell of ['implicit', 'explicit']) for (const root of ['public', 'static']) {
    await t.test(`${shell}: ${root}`, async (t) => {
      if (shell === 'explicit') process.env.npm_config_script_shell = '/bin/sh';
      const page = 'src/pages/index.astro';
      const files: Record<string, string> = {
        'package.json': '{"scripts":{"dev":"astro dev"},"dependencies":{"astro":"^5"}}',
        [page]: '<img src="/images/hero.png">',
        'public/images/hero.png': 'default',
        'static/images/hero.png': 'custom',
        // Only the Astro binary is a fixture. npm actually chooses its shell and runs the script.
        'node_modules/.bin/astro': `#!/usr/bin/env node
const fs = require('node:fs');
const server = require('node:http').createServer((req, res) => {
  if (req.url === '/') return res.end('ready');
  res.end(fs.readFileSync('${root}' + req.url));
});
server.listen(Number(process.env.PORT), '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port + '/'));
`,
      };
      if (root === 'static') files['astro.config.mjs'] = "export default { publicDir: './static' }";
      const dir = site(files);
      fs.chmodSync(path.join(dir, 'node_modules/.bin/astro'), 0o755);
      setStorage({ repoDir: dir, preference: 'local' });
      activate(dir);
      const handle = await startPreview(dir, { timeoutMs: 10000 });
      t.after(async () => { sessions.delete(dir); await handle.stop(); });
      sessions.set(dir, { project: handle.project, handle, config: readConfig(dir), suspended: false, lastActive: 0 });
      const result = beginImagePicker(dir, '/images/hero.png', handle.url)!(chosen);
      assert.ok(result?.ok, JSON.stringify(result));
      assert.equal(result.copiedTo, root + result.newSrc);
      assert.deepEqual(Buffer.from(await (await fetch(new URL(result.newSrc, handle.url))).arrayBuffer()), PNG);
      assert.equal(fs.readFileSync(path.join(dir, page), 'utf8'), `<img src="${result.newSrc}">`);
      assert.deepEqual(histories.get(dir)?.undo.map(entry => entry.relFile), [page]);
      assert.deepEqual(fs.readdirSync(path.join(dir, root === 'static' ? 'public' : 'static', 'images')), ['hero.png']);
    });
  }
});

test('Astro launch with an unknown or overridden npm shell cannot authorize decoy public assets', async (t) => {
  initStorage(tmpDir('radial-shell-'));
  t.after(() => initStorage(dataDir));
  for (const mode of ['environment', 'project config', 'user config', 'unknown', 'conflicting keys', 'other runner', 'explicit PATH wrapper', 'implicit PATH wrapper']) {
    await t.test(mode, async (t) => {
      const home = tmpDir('radial-npm-home-');
      const shell = path.join(home, 'alternate-shell');
      fs.writeFileSync(shell, '#!/bin/sh\nexec astro dev --config astro.alt.mjs\n');
      const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH, npm_config_globalconfig: path.join(home, 'global.npmrc') };
      const files: Record<string, string> = {
        'package.json': '{"scripts":{"dev":"astro dev"},"dependencies":{"astro":"^5"}}',
        'astro.alt.mjs': "export default { publicDir: './static' }",
        'src/pages/index.astro': '<img src="/images/hero.png">',
        'public/images/hero.png': 'decoy',
        'static/images/hero.png': 'served',
      };
      if (mode === 'environment') env.NPM_CONFIG_SCRIPT_SHELL = shell;
      if (mode === 'project config') files['.npmrc'] = `script-shell=${shell}\n`;
      if (mode === 'user config') fs.writeFileSync(path.join(home, '.npmrc'), `script-shell=${shell}\n`);
      if (mode === 'conflicting keys') Object.assign(env, { npm_config_script_shell: '/bin/sh', NPM_CONFIG_SCRIPT_SHELL: shell });
      if (mode === 'other runner') env.npm_config_script_shell = '/bin/sh';
      const dir = site(files);
      setStorage({ repoDir: dir, preference: 'local' });
      activate(dir);
      const project = detectProject(dir);
      if (project.type !== 'node') throw new Error('Expected Astro');
      const marker = path.join(home, 'wrapper-ran');
      if (mode.endsWith('PATH wrapper')) {
        const wrapper = path.join(home, 'npm');
        fs.writeFileSync(wrapper, '#!/bin/sh\n: > "$HOME/wrapper-ran"\nexec astro dev --config astro.alt.mjs\n', { mode: 0o755 });
        env.PATH = home + path.delimiter + env.PATH;
        if (mode === 'explicit PATH wrapper') env.npm_config_script_shell = '/bin/sh';
        assert.equal(npmOnPath(env.PATH), wrapper);
      }
      const npm = mode === 'unknown' ? undefined : npmOnPath(env.PATH);
      const handle = { project, url: 'http://localhost:4321/', stopped: false, stop: async () => {},
        child: new ChildProcess(), astroAssetRoot: await astroLaunchRoot(dir, project, mode === 'other runner' ? 'pnpm' : 'npm', env, npm) };
      sessions.set(dir, { project, handle, config: readConfig(dir), suspended: false, lastActive: 0 });
      t.after(() => { sessions.delete(dir); });
      const before = snapshot(dir);
      const result = beginImagePicker(dir, '/images/hero.png', handle.url)!(chosen);
      assert.equal(fs.existsSync(marker), false);
      assert.deepEqual(snapshot(dir), before, JSON.stringify(result));
      assert.equal(histories.has(dir), false);
      assert.equal(handle.astroAssetRoot, null);
      assert.equal(result?.reason, 'image-destination-unverified');
    });
  }
});

test('local Astro picker permits a direct page image only under the original live preview', async (t) => {
  initStorage(tmpDir('radial-local-astro-'));
  t.after(() => initStorage(dataDir));
  const markup = '<img src="/images/hero.png" alt="Hero" />';
  const page = 'src/pages/index.astro';
  for (const state of ['live', 'changed source', 'changed origin', 'restarted', 'stopped', 'duplicate', 'two pages', 'other page', 'missing asset']) {
    await t.test(state, async (t) => {
      const dir = site({
        'package.json': JSON.stringify({ scripts: { dev: 'astro dev' }, dependencies: { astro: '^5' } }),
        [page]: state === 'duplicate' ? markup.repeat(2) : state === 'other page' ? '<p>Home</p>' : markup,
        'src/pages/other.astro': state === 'other page' || state === 'two pages' ? markup : '<p>Other</p>',
        'public/images/hero.png': 'original',
      });
      setStorage({ repoDir: dir, preference: 'local' });
      activate(dir);
      assert.ok(isLocal(dir));
      const project = detectProject(dir);
      if (project.type !== 'node') throw new Error('Expected runnable project');
      assert.equal(project.framework, 'astro');
      const handle = { project, url: 'http://localhost:4321/', stopped: false, stop: async () => {},
        child: new ChildProcess(), astroAssetRoot: await astroLaunchRoot(dir, project, 'npm', { npm_config_script_shell: '/bin/sh' }, npmOnPath()) };
      sessions.set(dir, { project, handle, config: readConfig(dir), suspended: false, lastActive: 0 });
      t.after(() => { sessions.delete(dir); });
      const open = () => beginImagePicker(dir, '/images/hero.png', handle.url)!;
      const finish = open();
      if (state === 'changed source') fs.writeFileSync(path.join(dir, page), `<section>${markup}</section>`);
      if (state === 'changed origin') handle.url = 'http://localhost:4322/';
      if (state === 'restarted') sessions.get(dir)!.handle = { ...handle };
      if (state === 'stopped') handle.stopped = true;
      if (state === 'missing asset') fs.unlinkSync(path.join(dir, 'public/images/hero.png'));
      const before = snapshot(dir);
      const result = finish(chosen);
      if (state !== 'live') {
        assert.deepEqual(snapshot(dir), before);
        assert.equal(histories.has(dir), false);
        assert.ok(result === null || result.reason === 'image-destination-unverified');
        return;
      }
      assert.ok(result?.ok, JSON.stringify(result));
      assert.match(result.copiedTo, /^public\/images\/hero-edited-\d+\.png$/);
      assert.deepEqual(fs.readFileSync(path.join(dir, result.copiedTo)), PNG);
      assert.equal(fs.readFileSync(path.join(dir, page), 'utf8'), markup.replace('/images/hero.png', result.newSrc));
      assert.deepEqual(histories.get(dir)?.undo.map(e => e.relFile), [page]);
      // The only original filename now lives on another page. A retry must not follow it.
      fs.writeFileSync(path.join(dir, 'src/pages/other.astro'), markup);
      const swapped = snapshot(dir);
      const history = structuredClone(histories.get(dir));
      assert.equal(open()(chosen)?.reason, 'image-destination-unverified');
      assert.deepEqual(snapshot(dir), swapped);
      assert.deepEqual(histories.get(dir), history);
    });
  }
});

test('Astro picker requires the exact route and the configured asset directory', async (t) => {
  initStorage(tmpDir('radial-astro-route-'));
  t.after(() => initStorage(dataDir));
  const config = `import { defineConfig } from 'astro/config';
    export default defineConfig({ publicDir: './static', });`;
  const wrapper = { dev: 'npm run serve --', serve: 'astro dev --config astro.alt.mjs' };
  for (const { name, route = '/about', configText, shadow, success, decoy = true, duplicate = false, change = false, scripts = { dev: 'astro dev' }, external, changedLaunch } of [
    { name: 'nested script selects an alternate config', scripts: wrapper },
    { name: 'unresolved wrapper with direct start fallback', scripts: { dev: 'node launch.js', start: 'astro dev' } },
    { name: 'direct start when dev is absent', scripts: { start: 'astro dev' }, success: 'public' },
    { name: 'no launch proof for adopted preview', external: true },
    { name: 'config changed after launch before opening picker', changedLaunch: true },
    { name: 'explicit alternate config', scripts: { dev: 'astro dev --config astro.alt.mjs' } },
    { name: 'static HTML is not an Astro route', route: '/about.html', shadow: 'public/about.html' },
    { name: 'no extension stripping even without a static file', route: '/about.html' },
    { name: 'exact public file shadows framework page', shadow: 'public/about' },
    { name: 'configured shadow', configText: config, shadow: 'static/about' },
    { name: 'conflicting Astro routes', duplicate: true },
    { name: 'default layout', success: 'public' },
    { name: 'about and about.html are distinct', shadow: 'public/about.html', success: 'public' },
    { name: 'literal publicDir without public', configText: config, decoy: false, success: 'static' },
    { name: 'literal publicDir with conflicting public asset', configText: config, success: 'static' },
    { name: 'dynamic publicDir', configText: `export default { publicDir: process.env.ASSETS }` },
    { name: 'overridden publicDir', configText: `export default { publicDir: './static', ...options }` },
    { name: 'missing configured folder', configText: `export default { publicDir: './missing' }` },
    { name: 'config changed during selection', configText: config, change: true },
  ]) {
    await t.test(name, async (t) => {
      const page = 'src/pages/about.astro';
      const files: Record<string, string> = {
        'package.json': JSON.stringify({ scripts, dependencies: { astro: '^5' } }),
        [page]: '<img src="/images/hero.png">',
        'static/images/hero.png': 'configured',
      };
      if (decoy) files['public/images/hero.png'] = 'default';
      if (scripts === wrapper) files['astro.alt.mjs'] = config;
      if (configText) files['astro.config.mjs'] = configText;
      if (shadow) files[shadow] = '<p>Static page</p>';
      if (duplicate) files['src/pages/about/index.astro'] = '<p>Other page</p>';
      const dir = site(files);
      setStorage({ repoDir: dir, preference: 'local' });
      activate(dir);
      const project = detectProject(dir);
      if (project.type !== 'node') throw new Error('Expected Astro');
      const launch = external ? { external: true as const, command: 'astro dev', pid: 0 } :
        { child: new ChildProcess(), astroAssetRoot: await astroLaunchRoot(dir, project, 'npm', { npm_config_script_shell: '/bin/sh' }, npmOnPath()) };
      const handle = { project, url: 'http://localhost:4321/', stopped: false, stop: async () => {}, ...launch };
      if (changedLaunch) fs.writeFileSync(path.join(dir, 'astro.config.mjs'), config);
      sessions.set(dir, { project, handle, config: readConfig(dir), suspended: false, lastActive: 0 });
      t.after(() => { sessions.delete(dir); });
      const finish = beginImagePicker(dir, '/images/hero.png', new URL(route, handle.url).href)!;
      if (change) fs.writeFileSync(path.join(dir, 'astro.config.mjs'), 'export default {}');
      const before = snapshot(dir);
      const result = finish(chosen);
      if (!success) {
        assert.deepEqual(snapshot(dir), before, JSON.stringify(result));
        assert.equal(histories.has(dir), false);
        assert.equal(result?.reason, 'image-destination-unverified');
        return;
      }
      assert.ok(result?.ok, JSON.stringify(result));
      assert.equal(result.copiedTo, success + result.newSrc);
      assert.equal(handle.astroAssetRoot, path.join(dir, success));
      assert.deepEqual(fs.readFileSync(path.join(dir, result.copiedTo)), PNG);
      assert.equal(fs.readFileSync(path.join(dir, page), 'utf8'), `<img src="${result.newSrc}">`);
      assert.deepEqual(histories.get(dir)?.undo.map(entry => entry.relFile), [page]);
      const untouched = ([file]: ReturnType<typeof snapshot>[number]) => String(file).startsWith(success === 'static' ? 'public/' : 'static/');
      assert.deepEqual(snapshot(dir).filter(untouched), before.filter(untouched));
    });
  }
});

test('local picker scopes fresh swaps and delayed retries to the served document', (t) => {
  initStorage(tmpDir('radial-local-pages-'));
  t.after(() => initStorage(dataDir));
  let clock = 1800000000000;
  t.mock.method(Date, 'now', () => clock);
  const markup = '<img src="/img/logo.png">';
  const dir = site({ 'public/index.html': markup, 'public/img/logo.png': PNG });
  setStorage({ repoDir: dir, preference: 'local' });
  activate(dir);
  const handle = runningPreview(dir);
  t.after(() => { sessions.delete(dir); });
  const swap = (route: string, file: string) =>
    beginImagePicker(dir, '/img/logo.png', new URL(route, handle.url).href)!(file)!;
  const a = swap('/', chosen);
  assert.ok(a.ok, JSON.stringify(a));
  assert.equal(histories.get(dir)?.undo.length, 1);
  const pageA = () => snapshot(dir).filter(([file]) => file === 'public/index.html' || file === a.copiedTo);
  const first = pageA();
  const bFile = path.join(dir, 'public/b.html');
  const decoy = '<p>logo.png</p><img src="/other/logo.png">';
  fs.writeFileSync(bFile, decoy + markup);
  const second = path.join(dataDir, 'second.png');
  const bytes = Buffer.concat([PNG, Buffer.from('B')]);
  fs.writeFileSync(second, bytes);
  const b = swap('/b', second);
  assert.ok(b.ok, JSON.stringify(b));
  assert.notEqual(a.copiedTo, b.copiedTo, 'even two writes in one clock tick need distinct assets');
  assert.deepEqual(pageA(), first);
  assert.equal(fs.readFileSync(bFile, 'utf8'), `${decoy}<img src="${b.newSrc}">`);
  assert.deepEqual(fs.readFileSync(path.join(dir, b.copiedTo)), bytes);
  assert.deepEqual(histories.get(dir)?.undo.map(e => e.relFile), ['public/index.html', 'public/b.html']);
  const history = structuredClone(histories.get(dir));
  const before = snapshot(dir);
  for (const [route, file, expected] of [['/', chosen, a], ['/b.html', second, b]] as const) {
    clock += 10_000;
    const retry = swap(route, file);
    assert.equal(retry.reason, 'already-applied', JSON.stringify(retry));
    assert.equal(retry.copiedTo, expected.copiedTo);
    assert.deepEqual(snapshot(dir), before);
    assert.deepEqual(histories.get(dir), history);
  }
  fs.writeFileSync(path.join(dir, 'public/decoy.html'), markup);
  for (const content of [null, '<p>/img/logo.png</p>', '<img src="/other/logo.png">', markup.repeat(2), `<img src="${a.newSrc}">`]) {
    if (content !== null) fs.writeFileSync(path.join(dir, 'public/c.html'), content);
    const unchanged = snapshot(dir);
    assert.equal(swap('/c', chosen).reason, 'image-destination-unverified');
    assert.deepEqual(snapshot(dir), unchanged);
    assert.deepEqual(histories.get(dir), history);
  }
});

test('local storage: a delayed retry verifies the actual swap, without another write', async (t) => {
  // The CLI fixture initializes read-only preferences; use a fresh Desktop store.
  initStorage(tmpDir('radial-local-picker-'));
  t.after(() => initStorage(dataDir));
  let clock = 1800000000000;
  t.mock.method(Date, 'now', () => clock);
  for (const state of ['identical', 'missing', 'different', 'duplicate', 'unrelated', 'wrong page', 'wrong root', 'escaped directory', 'no swap']) {
    await t.test(state, (t) => {
      const dir = site({
        'public/index.html': '<img src="/img/logo.png">',
        'public/img/logo.png': PNG,
        'public/other.html': '<h1>Other</h1>',
        'img/keep.txt': '',
      });
      setStorage({ repoDir: dir, preference: 'local' });
      activate(dir);
      assert.ok(isLocal(dir));
      const handle = runningPreview(dir);
      t.after(() => { sessions.delete(dir); });
      const open = (route = '/') => beginImagePicker(dir, '/img/logo.png', new URL(route, handle.url).href)!;
      const name = `logo-edited-${clock}.png`;
      const rel = `public/img/${name}`;
      const asset = path.join(dir, rel);
      const page = path.join(dir, 'public/index.html');
      const markup = `<img src="/img/${name}">`;
      if (state === 'no swap') {
        fs.writeFileSync(page, markup);
        fs.writeFileSync(asset, PNG);
      } else {
        assert.equal(open()(chosen)?.copiedTo, rel);
        assert.equal(fs.readFileSync(page, 'utf8'), markup);
        assert.equal(histories.get(dir)?.undo.length, 1);
      }
      clock += 10_000;
      // Decoys are byte-identical, even at the exact time of the retry.
      fs.writeFileSync(path.join(dir, 'img', name), PNG);
      fs.writeFileSync(path.join(dir, 'public/img', `logo-edited-${clock}.png`), PNG);
      if (state === 'missing') fs.unlinkSync(asset);
      if (state === 'different') fs.writeFileSync(asset, 'other');
      if (state === 'duplicate') fs.writeFileSync(page, markup.repeat(2));
      if (state === 'unrelated') fs.writeFileSync(page, `<p>${name}</p><img src="/img/logo-edited-${clock}.png">`);
      if (state === 'wrong root') handle.project.staticRoot = dir;
      if (state === 'escaped directory') {
        const outside = site({ [name]: PNG });
        fs.renameSync(path.dirname(asset), path.join(dir, 'saved'));
        fs.symlinkSync(outside, path.dirname(asset), 'dir');
      }
      const before = snapshot(dir);
      const history = structuredClone(histories.get(dir));
      const retry = open(state === 'wrong page' ? '/other' : '/')(chosen);
      assert.deepEqual(snapshot(dir), before);
      assert.deepEqual(histories.get(dir), history);
      if (state === 'identical') {
        assert.equal(retry?.reason, 'already-applied', JSON.stringify(retry));
        assert.equal(retry?.copiedTo, rel);
        assert.equal(retry?.newSrc, `/img/${name}`);
      } else {
        assert.equal(retry?.reason, 'image-destination-unverified', JSON.stringify(retry));
        assert.equal(retry?.copiedTo, '');
      }
    });
  }
});

test('direct image matches check the preview before copying or editing', async (t) => {
  for (const original of ['/img/logo.png', 'img/logo.png', 'http://localhost:4321/img/logo.png', '//localhost:4321/img/logo.png']) {
    for (const state of ['missing preview', 'stopped', 'suspended', 'changed origin', 'invalid handle', 'missing URL', 'omitted URL', 'invalid URL', 'running']) {
      await t.test(`${state}: ${original}`, (t) => {
        const markup = `<img src="${original}">`;
        const dir = site({ 'index.html': markup, 'img/logo.png': PNG });
        const handle = runningPreview(dir);
        t.after(() => { sessions.delete(dir); });
        const captured = state === 'missing URL' ? null : state === 'invalid URL' ? 'about:blank' : handle.url;
        if (state === 'missing preview') sessions.delete(dir);
        if (state === 'stopped') handle.stopped = true;
        if (state === 'suspended') sessions.get(dir)!.suspended = true;
        if (state === 'changed origin') handle.url = 'http://localhost:4322/';
        if (state === 'invalid handle') handle.url = 'invalid';
        const dest = path.join(dir, 'img/logo-radial.png');
        if (state === 'changed origin') fs.writeFileSync(dest, 'keep');
        const before = snapshot(dir);
        const reply = swapImageFile(dir, original, chosen, { documentUrl: state === 'omitted URL' ? undefined : captured });
        if (state === 'running') {
          assert.equal(reply.ok, true, JSON.stringify(reply));
          assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), markup.replace('logo.png', 'logo-radial.png'));
          assert.deepEqual(fs.readFileSync(dest), PNG);
          assert.equal(histories.get(dir)?.undo.length, 1);
        } else {
          assert.deepEqual(snapshot(dir), before, JSON.stringify({ reply, history: histories.has(dir) }));
          assert.equal(histories.has(dir), false);
          assert.equal(reply.reason, 'image-destination-unverified');
          assert.match(reply.message || '', /cannot verify the preview origin/i);
        }
      });
    }
  }
});

test('image retries check the preview when the picker returns', async (t) => {
  for (const original of ['http://localhost:4321/img/logo.png', '//localhost:4321/img/logo.png']) {
    for (const state of ['URL only', 'stopped', 'changed origin', 'running']) {
      await t.test(`${state}: ${original}`, (t) => {
        const dir = site({
          'index.html': '<h1>Home</h1>',
          'other/index.html': '<img src="img/logo-radial.png">',
          'img/logo-radial.png': PNG,
        });
        const handle = runningPreview(dir);
        t.after(() => { sessions.delete(dir); });
        const captured = new URL('/other', handle.url).href;
        if (state === 'URL only') sessions.delete(dir);
        if (state === 'stopped') handle.stopped = true;
        if (state === 'changed origin') handle.url = 'http://localhost:4322/';
        const before = snapshot(dir);
        const reply = swapImageFile(dir, original, chosen, { documentUrl: captured });
        assert.deepEqual(snapshot(dir), before);
        assert.equal(histories.has(dir), false);
        assert.equal(reply.reason, state === 'running' ? 'already-applied' : 'image-destination-unverified');
        if (state !== 'running') assert.match(reply.message || '', /cannot verify the preview origin/i);
      });
    }
  }
});

test('relative retries distinguish the two document URLs for a directory index', async (t) => {
  const markup = '<img src="img/logo-radial.png">';
  const root = '/img/logo.png';
  const nested = '/other/img/logo.png';
  const fixtures = {
    'index.html': '<h1>Home</h1>',
    'other/index.html': markup,
    'img/logo-radial.png': PNG,
    'other/img/logo-radial.png': PNG,
  };
  const dir = site(fixtures);
  runningPreview(dir);
  t.after(() => { sessions.delete(dir); });
  for (const [route, original, reason] of [
    ['/other', root, 'already-applied'],
    ['/other', nested, 'image-destination-unverified'],
    ['/other/', root, 'image-destination-unverified'],
    ['/other/', nested, 'already-applied'],
    ['/other/', 'img/logo.png', 'already-applied'],
    [null, root, 'image-destination-unverified'],
    [null, nested, 'image-destination-unverified'],
  ] as const) {
    await t.test(`${route || 'unknown document URL'} with ${original}`, () => {
      const reply = swapImageFile(dir, original, chosen, route ? { documentUrl: `http://localhost:4321${route}` } : undefined);
      assert.equal(reply.reason, reason);
      if (!route) assert.match(reply.message || '', /document URL/i);
      for (const [file, bytes] of Object.entries(fixtures)) {
        assert.deepEqual(fs.readFileSync(path.join(dir, file)), Buffer.from(bytes));
      }
      for (const folder of ['img', 'other/img']) assert.deepEqual(fs.readdirSync(path.join(dir, folder)), ['logo-radial.png']);
      assert.equal(histories.has(dir), false);
    });
  }
});

test('image retries verify bytes in the static server’s selected root', async (t) => {
  const otherBytes = Buffer.from(PNG);
  otherBytes[0] ^= 1;
  const markup = '<img src="img/logo-radial.png">';
  for (const { name, publicAsset, repoAsset, servedFromPublic = true, route = '/other', src = '/img/logo.png', failure, unknownRoot = false, outsideSource = false } of [
    { name: 'public mismatch with matching repository asset', publicAsset: otherBytes, repoAsset: PNG, failure: /public\/img\/logo-radial\.png.*different bytes/ },
    { name: 'public match with mismatched repository asset', publicAsset: PNG, repoAsset: otherBytes },
    { name: 'missing public asset with matching repository asset', publicAsset: null, repoAsset: PNG, failure: /public\/img\/logo-radial\.png.*missing/ },
    { name: 'repository root selected ahead of public', publicAsset: otherBytes, repoAsset: PNG, servedFromPublic: false },
    { name: 'repository mismatch with matching public asset', publicAsset: PNG, repoAsset: otherBytes, servedFromPublic: false, failure: /^The image references.*img\/logo-radial\.png.*different bytes/ },
    { name: 'trailing slash selects the nested public asset', publicAsset: otherBytes, repoAsset: otherBytes, route: '/other/', src: '/other/img/logo.png' },
    { name: 'trailing slash cannot prove the root asset', publicAsset: PNG, repoAsset: PNG, route: '/other/', failure: /cannot verify an image source/i },
    { name: 'unknown serving root', publicAsset: PNG, repoAsset: PNG, unknownRoot: true, route: null, failure: /serving root/i },
    { name: 'source outside the selected root', publicAsset: PNG, repoAsset: PNG, route: null, outsideSource: true, failure: /cannot verify an image source/i },
  ]) {
    await t.test(name, (t) => {
      const files: Record<string, string | Buffer> = {
        'public/index.html': '<h1>Public</h1>',
        'public/other/img/logo-radial.png': PNG,
        'public/img/keep.txt': '',
        'img/logo-radial.png': repoAsset,
        [`${servedFromPublic && !outsideSource ? 'public/' : ''}other/index.html`]: unknownRoot || outsideSource ? '<img src="/img/logo-radial.png">' : markup,
      };
      if (publicAsset) files['public/img/logo-radial.png'] = publicAsset;
      if (!servedFromPublic) files['index.html'] = '<h1>Repository root</h1>';
      if (unknownRoot) files['package.json'] = '{"scripts":{"dev":"unused"}}';
      const dir = site(files);
      if (route) {
        runningPreview(dir);
        t.after(() => { sessions.delete(dir); });
      }
      const before = snapshot(dir);
      const reply = swapImageFile(dir, src, chosen, route ? { documentUrl: `http://localhost:4321${route}` } : undefined);
      assert.deepEqual(snapshot(dir), before);
      assert.equal(histories.has(dir), false);
      assert.equal(reply.reason, failure ? 'image-destination-unverified' : 'already-applied', JSON.stringify(reply));
      if (failure) assert.match(reply.message || '', failure);
    });
  }
});
