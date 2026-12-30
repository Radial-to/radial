import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RadialApi } from '../src/shared/radialApi.ts';
import { launchApp } from './support/app.ts';

interface ProjectTab {
  id: string;
  repoDir: string;
  suspended: boolean;
  _previewReady: boolean;
  _previewHasDraft?: boolean;
  _documentLoading: boolean;
  _nav: unknown;
  currentRoute: string;
  webview: { isConnected: boolean; executeJavaScript(code: string): Promise<unknown> };
}
declare const window: Window & { radial: RadialApi };
declare function openProjectPath(dir: string): Promise<{ ok: boolean; repoDir: string }>;
declare function activeTab(): ProjectTab;
declare function tabByRepo(dir: string): ProjectTab;
declare function switchTab(id: string): Promise<void>;
declare function loadRoute(route: string): void;
declare function wakePreview(tab: ProjectTab): void;

test('compact layout preserves the wide inspector, sleeping previews restore position and keep forms', { timeout: 60000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-workspace-'));
  for (const name of ['one', 'two']) {
    const repo = path.join(root, name);
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, 'index.html'), '<h1>' + name + '</h1>');
    fs.writeFileSync(path.join(repo, 'about.html'), '<body style="height:6000px"><input placeholder="Draft"><h1>About</h1></body>');
  }
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: path.join(root, 'profile'), RADIAL_DAEMON_EPHEMERAL: '1', RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0' },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    await page.waitForFunction(() => typeof openProjectPath === 'function');
    await page.evaluate(() => localStorage.setItem('radial.chatView.project', 'chat'));
    const open = async (name: string) => {
      const result = await page.evaluate(dir => openProjectPath(dir), path.join(root, name));
      assert.ok(result.ok);
      await page.waitForFunction(dir => activeTab()?.repoDir === dir && activeTab()._previewReady && !activeTab()._documentLoading && !activeTab()._nav, result.repoDir);
      return result.repoDir;
    };
    const guests = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getType() === 'webview').length);
    const resize = (width: number) => app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 760), width);
    const home = page.locator('#homeGrid');
    await home.locator('#hgStarters').waitFor();
    assert.equal(await home.getByRole('button', { name: 'Open project', exact: true }).count(), 1);
    assert.ok(await home.locator('#hgStarters + #hgWorkspaceChat').isVisible());
    await home.locator('#hgSearch').fill('missing');
    await home.getByRole('button', { name: 'Show all projects' }).click();
    assert.equal(await home.locator('#hgSearch').inputValue(), '');
    assert.ok(await home.locator('#hgStarters').isVisible());
    const one = await open('one');
    await resize(1024);
    const toggle = page.locator('#inspectorToggle');
    await page.locator('#inspectorToggle[aria-expanded="false"]').waitFor();
    const width = () => page.locator('#previews').evaluate(el => el.clientWidth);
    const compact = await width();
    const controls = page.locator('#canvasHeader :is(.bn-url, .bn-tools, #publishBtn):visible');
    assert.deepEqual(await controls.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)), [30, 30, 30]);
    const selected = page.locator('#canvasHeader .bn-tool[aria-pressed="true"]');
    const original = await selected.getAttribute('data-mode');
    for (const mode of ['none', 'select']) {
      await page.locator(`#canvasHeader .bn-tool[data-mode="${mode}"]`).click();
      assert.equal(await selected.getAttribute('data-mode'), mode);
      const fill = await selected.evaluate(el => getComputedStyle(el).backgroundColor);
      const other = page.locator('#canvasHeader .bn-tool[aria-pressed="false"]').first();
      await other.hover();
      assert.notEqual(fill, await other.evaluate(el => getComputedStyle(el).backgroundColor));
      assert.notEqual(fill, await page.locator('#publishBtn').evaluate(el => getComputedStyle(el).backgroundColor));
      assert.equal(await selected.evaluate(el => getComputedStyle(el).backgroundColor), fill);
    }
    await page.locator(`#canvasHeader .bn-tool[data-mode="${original}"]`).click();
    await toggle.click();
    await page.locator('#inspectorToggle[aria-expanded="true"]').waitFor();
    await page.waitForFunction(w => document.querySelector('#previews')!.clientWidth < w, compact);
    await toggle.click();
    await resize(1260);
    await page.locator('#inspectorToggle[aria-expanded="true"]').waitFor();
    await page.evaluate(() => loadRoute('/about.html'));
    await page.waitForFunction(() => activeTab().currentRoute === '/about.html' && activeTab()._previewReady && !activeTab()._documentLoading && !activeTab()._nav);
    const guest = (code: string) => page.evaluate(s => activeTab().webview.executeJavaScript(s), code);
    await guest('scrollTo(0, 555)');
    assert.equal(await guest('scrollY'), 555);
    const two = await open('two');
    assert.equal(await guests(), 2);
    const sleep = () => page.evaluate(dir => window.radial.sleepProject(dir), one);
    assert.ok((await sleep()).ok);
    await page.waitForFunction(dir => !tabByRepo(dir).webview.isConnected, one);
    assert.equal(await guests(), 1);
    const focus = async (repo: string) => {
      await page.evaluate(dir => switchTab(tabByRepo(dir).id), repo);
      await page.waitForFunction(dir => activeTab().repoDir === dir && activeTab()._previewReady && !activeTab()._nav && !activeTab()._documentLoading, repo);
    };
    await focus(one);
    assert.equal(await guest('location.pathname'), '/about.html');
    await page.waitForFunction(async () => (await activeTab().webview.executeJavaScript('scrollY')) === 555);
    for (const reload of ['banner', 'menu']) {
      await guest('document.querySelector("input").value = "Keep me"');
      await focus(two);
      assert.ok((await sleep()).ok);
      await page.waitForFunction(dir => tabByRepo(dir).suspended, one);
      await page.evaluate(dir => tabByRepo(dir).webview.executeJavaScript('document.readyState'), one);
      assert.equal(await guests(), 2);
      await focus(one);
      assert.equal(await guest('document.querySelector("input").value'), 'Keep me');
      await page.locator('#savedPreviewNotice').waitFor();
      if (reload === 'banner') await page.locator('#savedPreviewNotice button').click();
      else {
        // A narrow preview hides the toolbar arrows. The menu still runs
        // the same reload command as the toolbar and Cmd/Ctrl+R.
        await app.evaluate(({ Menu, BrowserWindow }) => {
          const item = Menu.getApplicationMenu()!.getMenuItemById('shortcut-reload-preview')!;
          const win = BrowserWindow.getAllWindows()[0];
          item.click({ triggeredByAccelerator: false }, win, win.webContents);
        });
      }
      await page.waitForFunction(async () => activeTab()._previewReady && !activeTab()._nav && (await activeTab().webview.executeJavaScript('document.querySelector("input")?.value')) === '');
      assert.equal(await guest('location.pathname'), '/about.html');
      assert.equal(await page.locator('#savedPreviewNotice').count(), 0);
    }
    // Simulate a fixed-port server waking at the same URL. Dismissing the
    // banner alone would leave this draft in the old document.
    await guest('document.querySelector("input").value = "Same port"');
    await page.evaluate(() => {
      const tab = activeTab();
      tab._previewHasDraft = true;
      wakePreview(tab);
    });
    await page.locator('#savedPreviewNotice button').click();
    await page.waitForFunction(async () => !activeTab()._documentLoading && (await activeTab().webview.executeJavaScript('document.querySelector("input")?.value')) === '');
    assert.equal(await guest('location.pathname'), '/about.html');
    assert.equal(await page.locator('#savedPreviewNotice').count(), 0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
});
