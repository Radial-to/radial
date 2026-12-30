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
    const defaultLayout = page.locator('#hgNavigation input[value=tabs]');
    await defaultLayout.waitFor();
    assert.ok(await defaultLayout.isChecked());
    assert.equal(await page.locator('#projectsRail').isVisible(), false);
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
    const sidebar = nav.locator('[data-nav=sidebar]');
    const home = nav.getByRole('button', { name: 'Home', exact: true });
    const tabPosition = await nav.locator('.pn-tab').first().boundingBox();
    assert.ok((await home.boundingBox())!.x < tabPosition!.x);
    await nav.getByRole('button', { name: 'Show sidebar', exact: true }).click();
    await page.locator('#projectsRail').waitFor();
    assert.equal(await sidebar.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#railCollapse').isVisible(), false);
    assert.equal(await page.locator('#railHome .rail-name').isVisible(), true, 'tabs already clear the Mac controls');
    assert.deepEqual(await nav.locator('.pn-tab').first().boundingBox(), tabPosition);
    assert.equal(await sidebar.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Enter');
    assert.equal(await sidebar.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#projectsRail').isVisible(), false);
    await sidebar.click();
    await page.locator('#settingsBtn').click();
    await page.locator('#settingsView').waitFor();
    assert.equal((await page.locator('#projectsRail').boundingBox())!.y, 0, 'Settings leaves no gap above Home');
    assert.ok((await page.locator('#railHome').boundingBox())!.x >= 76, 'Settings clears the Mac controls');
    await page.locator('#railCollapse').click();
    assert.equal(await page.locator('#projectsRail').isVisible(), false);
    assert.ok(await page.locator('#settingsClose').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Enter');
    await nav.waitFor();
    assert.equal(await sidebar.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('radial.projectNavigation')), null);
    assert.equal(await input.inputValue(), 'Keep this draft');
    await home.click();
    await page.locator('#homeGrid').waitFor();
    await page.evaluate(folder => openProjectPath(folder), path.join(root, 'Studio'));
    await page.locator('body[data-project-nav=tabs]').waitFor();
    await settings('compact');
    await page.locator('body[data-project-nav=compact]').waitFor();
    assert.equal(await sidebar.count(), 0);
    assert.equal(await home.count(), 0);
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
    // Reload reset the simulated Mac inset on Linux and Windows.
    await nav.evaluate(el => el.classList.add('mac'));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 760));
    await page.waitForFunction(() => window.innerWidth <= 1100);
    const logo = page.locator('#railHome');
    const logoBox = (await logo.boundingBox())!;
    const composeBox = (await page.locator('#railCompose').boundingBox())!;
    const toggleBox = (await page.locator('#railCollapse').boundingBox())!;
    assert.ok(logoBox.x >= 76, 'Home clears the Mac controls in the narrow sidebar');
    assert.equal(logoBox.y + logoBox.height / 2, toggleBox.y + toggleBox.height / 2);
    assert.ok(logoBox.x + logoBox.width <= composeBox.x && composeBox.x + composeBox.width <= toggleBox.x);
    await logo.press('ArrowDown');
    assert.ok(await page.locator('#railProjects').evaluate(el => el.contains(document.activeElement)));
    await page.keyboard.press('ArrowUp');
    assert.ok(await logo.evaluate(el => el === document.activeElement));
    await logo.press('Enter');
    await page.locator('#homeGrid').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
