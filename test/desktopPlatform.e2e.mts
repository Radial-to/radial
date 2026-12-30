import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RadialApi } from '../src/shared/radialApi.ts';
import { launchApp } from './support/app.ts';

declare const window: Window & { radial: RadialApi };
declare function openProjectPath(dir: string): Promise<{ ok: boolean; error?: string }>;
declare function activeTab(): { id: string; repoDir: string; webview: { executeJavaScript(s: string): Promise<string> } } | null;

test('Node project in a spaced path opens with a working local terminal', { timeout: 90000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-platform-'));
  const project = path.join(root, 'Studio site');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'studio', scripts: { dev: 'node serve.cjs' } }));
  fs.mkdirSync(path.join(project, 'node_modules'));
  fs.writeFileSync(path.join(project, 'serve.cjs'), `
    require('node:fs').writeFileSync('server.pid', String(process.pid));
    setTimeout(() => process.exit(1), 60000).unref();
    const server = require('node:http').createServer((req,res) => { res.setHeader('Content-Type', 'text/html'); res.end('<h1>Studio site</h1>'); });
    server.listen(Number(process.env.PORT || 0), '127.0.0.1', () => console.log('Local: http://127.0.0.1:' + server.address().port));
  `);
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: path.join(root, 'profile'), RADIAL_DAEMON_EPHEMERAL: '1', RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0' },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => typeof openProjectPath === 'function');
    console.log('Opening the Node project');
    const opened = await page.evaluate(dir => openProjectPath(dir), project);
    assert.ok(opened.ok, opened.error);
    const deadline = Date.now() + 40000;
    let rendered = false;
    while (Date.now() < deadline && !rendered) {
      rendered = await page.evaluate(async () => {
        try { return (await activeTab()?.webview.executeJavaScript('document.querySelector("h1")?.textContent')) === 'Studio site'; } catch { return false; }
      });
      if (!rendered) await page.waitForTimeout(150);
    }
    assert.ok(rendered, 'preview rendered the local npm project');
    console.log('Preview loaded, starting the terminal');
    const result = await page.evaluate(async () => {
      const { id } = await window.radial.termStart(activeTab()!.repoDir, 100, 32);
      if (!id) throw new Error('Terminal did not start');
      try {
        return await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), 15000);
          let output = '';
          window.radial.onTermData(event => {
            if (event.id !== id) return;
            output += event.data;
            if (output.includes('RADIAL-42')) { clearTimeout(timer); resolve(true); }
          });
          window.radial.termAttach(id);
          window.radial.termInput(id, 'node -p "String.fromCharCode(82,65,68,73,65,76,45)+(6*7)"\r');
        });
      } finally { await window.radial.termKill(id); }
    });
    assert.equal(result, true, 'terminal executed Node and returned output');
    console.log('Quitting with the project still running');
  } finally {
    console.log('Closing Radial');
    await app.close();
    console.log('Radial closed');
    const file = path.join(project, 'server.pid');
    const pid = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : null;
    const alive = () => {
      if (!pid) return false;
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    const deadline = Date.now() + 5000;
    while (alive() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    const orphan = alive();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    assert.ok(!orphan, 'the project server exited when Radial quit');
  }
});
