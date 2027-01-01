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
    const height = design.getByRole('spinbutton',{name:'Section height in pixels'});
    const resize = design.locator('.dm-resize');
    const frame = design.locator('.dm-selected .dm-frame');
    const initial = (await frame.boundingBox())!;
    assert.equal(await height.getAttribute('placeholder'),'380');
    await resize.scrollIntoViewIfNeeded();
    const handle = (await resize.boundingBox())!;
    await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
    await page.mouse.down();
    await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2+42,{steps:5});
    assert.equal(await resize.getAttribute('data-size'),await height.inputValue()+' px');
    await page.mouse.up();
    assert.equal(await resize.getAttribute('data-size'),null);
    const target = Number(await height.inputValue());
    assert.ok(target>380);
    assert.ok(Math.abs((await frame.boundingBox())!.height-initial.height-42)<2);
    assert.ok(Math.abs((await frame.locator('.dm-crop').boundingBox())!.height-initial.height)<1);
    await action('undo').click();
    assert.equal(await height.inputValue(),'');
    await action('redo').click();
    assert.equal(Number(await height.inputValue()),target);
    await action('auto').click();
    assert.equal(await action('chat').isDisabled(),true);
    await rows.nth(0).dragTo(rows.nth(2),{targetPosition:{x:10,y:25}});
    assert.match(await rows.nth(2).innerText(),/Welcome/);
    await action('undo').click();
    await action('redo').click();
    assert.match(await rows.nth(2).innerText(),/Welcome/);
    await action('undo').click();
    await rows.nth(1).click();
    await height.fill('260');
    await height.press('Enter');
    assert.ok(Math.abs((await frame.boundingBox())!.height-initial.height*260/380)<1);
    await action('duplicate').click();
    assert.equal(await height.inputValue(),'260');
    await height.fill('540');
    await design.locator('textarea').fill('Feature a second project');
    await action('up').click();
    assert.match(await rows.nth(1).innerText(),/Copy of Projects/);
    await action('compare').click();
    assert.equal(await rows.count(),3);
    assert.equal(await design.locator('.dm-sized').count(),0);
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
    await height.fill('620');
    await height.press('Enter');
    await action('phone').click();
    assert.ok(await height.isDisabled());
    assert.match(await design.locator('.dm-stack button').first().innerText(),/Heading/);
    await action('phone').click();
    assert.equal(await height.inputValue(),'620');
    const resizedBoard = (await design.locator('.dm-selected .dm-board').boundingBox())!;
    assert.ok(Math.abs(resizedBoard.height-initial.height*620/380)<1);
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
    assert.match(plan,/Revise #2 "Projects"\n +Target section height: 260px at \d+px/);
    assert.match(plan,/Duplicate #2 "Projects".*\n +Target section height: 540px/);
    assert.match(plan,/New section\n +Target section height: 620px/);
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
