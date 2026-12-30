import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchApp } from './support/app.ts';

declare function openProjectPath(dir: string): Promise<{ ok: boolean; repoDir: string }>;
declare function agentTab(): { repoDir: string };
declare const window: Window & typeof globalThis & {
  RadialNativeChat: { createFor(tab: { repoDir: string }, engine: 'codex'): Promise<{ id: string }> };
};

test('first-run and Settings share project navigation without losing chats', { timeout: 60000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-navigation-'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  let cli = path.resolve('test/fixtures/codex-shared.cjs');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, 'agent.cjs'), 'require(' + JSON.stringify(cli) + ');');
    cli = path.join(bin, 'codex.cmd');
    fs.writeFileSync(cli, '@echo off\r\n"%_prog%" "%dp0%\\agent.cjs" %*\r\n');
  } else fs.symlinkSync(cli, path.join(bin, 'codex'));
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'), args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, RADIAL_USERDATA: path.join(root, 'profile'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0',
      RADIAL_DAEMON_EPHEMERAL: '1', RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLI: cli },
  });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    const nav = page.locator('#projectNav'), chats = page.locator('#projectChats');
    const input = page.locator('#nativeChatInput');
    const open = async (name: string) => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'index.html'), '<title>' + name + '</title><h1>' + name + '</h1>');
      const result = await page.evaluate(folder => openProjectPath(folder), dir);
      assert.ok(result.ok);
      await page.waitForFunction(folder => agentTab()?.repoDir === folder, result.repoDir);
    };
    const settings = async (layout: string) => {
      await nav.getByRole('button', { name: 'Projects', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
      await page.locator('[data-settings-nav="general"]').click();
      await page.locator('#settingsView .pn-picker input[value="' + layout + '"]').check();
      await page.locator('#settingsClose').click();
    };
    await page.locator('#hgNavigation input[value=tabs]').check();
    await page.evaluate(() => localStorage.setItem('radial.chatView.project', 'chat'));
    await nav.evaluate(el => el.classList.add('mac'));
    await open('Studio');
    await page.locator('body[data-project-nav=solo]').waitFor();
    const projectPicker = nav.locator('button');
    assert.ok((await projectPicker.boundingBox())!.x >= 76, 'clear the Mac window controls');
    assert.ok(await projectPicker.evaluate(el => el.scrollWidth <= el.clientWidth), 'single project name fits');
    const first = await page.evaluate(() => window.RadialNativeChat.createFor(agentTab(), 'codex'));
    await input.fill('Keep this draft');
    await open('Journal');
    await page.locator('body[data-project-nav=tabs]').waitFor();
    assert.equal(await nav.locator('.pn-tab').count(), 2);
    await nav.getByRole('button', { name: 'Studio', exact: true }).click();
    await page.waitForFunction(id => document.querySelector('#nativeChatToolbar')?.getAttribute('data-chat-id') === id, first.id);
    assert.equal(await input.inputValue(), 'Keep this draft');
    assert.ok(await page.evaluate(() => document.querySelector('#projectNav')!.getBoundingClientRect().bottom <= document.querySelector('#canvasHeader')!.getBoundingClientRect().top));
    await settings('compact');
    await page.locator('body[data-project-nav=compact]').waitFor();
    await chats.locator('[data-nav=new]').click();
    await page.getByRole('menuitem', { name: /Codex/ }).click();
    await chats.locator('.pn-chat').nth(1).waitFor();
    await input.fill('Second draft');
    await chats.locator('.pn-chat').first().locator('button').first().click();
    await page.waitForFunction(id => document.querySelector('#nativeChatToolbar')?.getAttribute('data-chat-id') === id, first.id);
    assert.equal(await input.inputValue(), 'Keep this draft');
    await chats.locator('.pn-chat:not(.active)').hover();
    await chats.locator('.pn-chat:not(.active) [data-nav^=hide-]').click();
    await chats.locator('[data-nav=history]').click();
    assert.equal(await page.getByRole('menuitemradio').count(), 2);
    await page.keyboard.press('Escape');
    await nav.locator('[data-nav=projects]').click();
    await page.getByRole('menuitem', { name: 'Show sidebar' }).click();
    await page.locator('#railCollapse').click();
    await page.locator('body[data-project-nav=compact]').waitFor();
    await page.reload();
    await page.waitForFunction(() => typeof openProjectPath === 'function');
    await page.evaluate(folder => openProjectPath(folder), path.join(root, 'Studio'));
    await page.locator('body[data-project-nav=compact]').waitFor();
    await settings('sidebar');
    await page.locator('#projectsRail').waitFor();
    assert.equal(await nav.isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
