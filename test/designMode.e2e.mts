import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebviewTag } from 'electron';
import { launchApp } from './support/app.ts';

declare function openProjectPath(repo: string): Promise<unknown>;
declare function activeTab(): { webview: WebviewTag; _previewReady: boolean };
declare function agentTab(): unknown;
declare const window: Window & {
  RadialNativeChat: { createFor(tab: unknown, engine: string): Promise<void> };
};

test('design a real preview, then stage only in the owning chat', {timeout: 60000}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'radial-design-'));
  const repo = path.join(root,'site');
  fs.mkdirSync(repo);
  const html = `<!doctype html><style>body{margin:0;font:16px system-ui}section{padding:40px;height:300px;background:#e5efd6}section+section{background:#ffdcc8}section:last-child{background:#dce3fa}</style>
    <nav>Header</nav><main><section><h1>Welcome</h1></section><section><h2>Projects</h2></section><section><h2>Contact</h2></section></main><footer>Footer</footer>`;
  fs.writeFileSync(path.join(repo,'index.html'),html);
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: {...process.env, HOME:root, RADIAL_USERDATA:path.join(root,'profile'), RADIAL_OPEN:' ', RADIAL_AUTO_RELOAD:'0',
      RADIAL_DAEMON_EPHEMERAL:'1', RADIAL_CHAT_EXPERIMENT:'1', RADIAL_CHAT_TEST_CLI:path.resolve('test/fixtures/codex-shared.cjs')},
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.waitForFunction(()=>typeof openProjectPath==='function');
    await page.evaluate(dir=>openProjectPath(dir),repo);
    await page.waitForFunction(()=>activeTab()?._previewReady && !activeTab().webview.isLoading());
    await page.evaluate(()=>window.RadialNativeChat.createFor(agentTab(),'codex'));
    const input = page.locator('#nativeChatInput');
    await input.fill('Previous draft');
    const design = page.locator('#designMode');
    const action = (key:string) => design.locator('[data-action="'+key+'"]');
    const open = async () => {
      await page.locator('[data-mode=design]:visible').first().click();
      await design.locator('.dm-list button').first().waitFor();
    };
    await open();
    const rows = design.locator('.dm-list button');
    assert.equal(await rows.count(),3);
    await design.locator('img').first().waitFor();
    assert.ok(await design.locator('img').first().evaluate(async img=>{
      await (img as HTMLImageElement).decode();
      return (img as HTMLImageElement).naturalHeight>0;
    }));
    await rows.nth(0).dragTo(rows.nth(2),{targetPosition:{x:10,y:25}});
    assert.match(await rows.nth(2).innerText(),/Welcome/);
    await action('undo').click();
    await action('redo').click();
    assert.match(await rows.nth(2).innerText(),/Welcome/);
    await action('undo').click();
    await rows.nth(1).click();
    await action('duplicate').click();
    await design.locator('textarea').fill('Feature a second project');
    await action('up').click();
    assert.match(await rows.nth(1).innerText(),/Copy of Projects/);
    await action('compare').click();
    assert.equal(await rows.count(),3);
    await action('compare').click();
    await action('undo').click();
    await rows.nth(0).click();
    await action('redesign').click();
    await action('box').click();
    await design.locator('input[maxlength]').fill('Full width video');
    await design.locator('.dm-gap').nth(1).click();
    await action('split').click();
    const divider = design.locator('.dm-divider');
    const grip = (await divider.boundingBox())!;
    await page.mouse.move(grip.x+12,grip.y+grip.height/2);
    await page.mouse.down();
    await page.mouse.move(grip.x+80,grip.y+grip.height/2,{steps:5});
    await page.mouse.up();
    assert.ok(Number(await divider.inputValue())>50);
    await action('swap').click();
    await action('phone').click();
    assert.match(await design.locator('.dm-stack button').first().innerText(),/Heading/);
    await action('phone').click();
    await action('add').click();
    const board = design.locator('.dm-selected .dm-board');
    await board.scrollIntoViewIfNeeded();
    const rect = (await board.boundingBox())!;
    await page.mouse.move(rect.x+12,rect.y+15);
    await page.mouse.down();
    await page.mouse.move(rect.x+rect.width/2,rect.y+120,{steps:6});
    await page.mouse.up();
    await design.locator('input[type=text], input[maxlength]').fill('Client logos');
    await action('chat').click();
    await design.waitFor({state:'detached'});
    const plan = await input.inputValue();
    assert.match(plan,/^Previous draft\n\nUpdate the page/);
    assert.match(plan,/Revise #1 "Welcome"[^]*Full width video/);
    assert.match(plan,/Heading and text.*\n.*Image/);
    assert.match(plan,/Client logos/);
    assert.match(plan,/Duplicate #2 "Projects".*Feature a second project/);
    assert.ok(!plan.includes('Footer'));
    await open();
    await action('down').click();
    await page.evaluate(()=>activeTab().webview.executeJavaScript("document.querySelector('h1').textContent='Different'"));
    await action('chat').click();
    await design.getByText(/The page changed/).waitFor();
    assert.equal(await input.inputValue(),plan);
    await action('close').click();
    await action('close').click();
    await design.waitFor({state:'detached'});
    assert.equal(fs.readFileSync(path.join(repo,'index.html'),'utf8'),html);
    assert.deepEqual(errors,[]);
  } finally {
    await app.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
});
