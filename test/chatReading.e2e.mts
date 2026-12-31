import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatEvent, ChatMessage, RadialApi } from '../src/shared/radialApi.ts';
import { launchApp } from './support/app.ts';

declare function openProjectPath(dir: string): Promise<unknown>;
declare function activeTab(): { _previewReady: boolean; _documentLoading: boolean; webview: { executeJavaScript(code: string): Promise<boolean> } };
declare function agentTab(): { repoDir: string };
declare const window: Window & typeof globalThis & {
  radial: RadialApi;
  RadialNativeChat: { send(text: string): Promise<boolean>; stage(text: string): boolean; createFor(tab: { repoDir: string }, engine: 'codex'): Promise<unknown>; select(id: string): Promise<void> };
};

test('local changes are reviewable in the answer and a reader can leave and return mid-stream', { timeout: 45000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-reading-'));
  const repo = path.join(root, 'site'), resume = path.join(root, 'continue');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>Our design studio</h1>');
  fs.writeFileSync(path.join(repo, 'styles.css'), 'h1 { margin: 24px; }');
  fs.writeFileSync(path.join(repo, 'unrelated.txt'), 'Separate local work');
  const image = path.join(repo, 'project image.png');
  fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64'));
  let cli = path.resolve('test/fixtures/codex-shared.cjs');
  if (process.platform === 'win32') {
    const bin = path.join(root, 'Agent tools');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'agent.cjs'), 'require(' + JSON.stringify(cli) + ');');
    cli = path.join(bin, 'codex.cmd');
    fs.writeFileSync(cli, '@echo off\r\n"%_prog%" "%dp0%\\agent.cjs" %*\r\n');
  }
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: path.join(root, 'profile'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0',
      RADIAL_DAEMON_EPHEMERAL: '1', RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CONTINUE: resume,
      RADIAL_CHAT_TEST_CLI: cli },
  });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => typeof openProjectPath === 'function');
    await page.evaluate(() => localStorage.setItem('radial.chatView.project', 'chat'));
    await page.evaluate(dir => openProjectPath(dir), repo);
    const preview = await page.evaluate(file => window.radial.nativeChatPreview(agentTab().repoDir, file), image);
    assert.equal(preview.name, 'project image.png');
    assert.equal(preview.type, 'image/png');
    await page.evaluate(() => window.RadialNativeChat.createFor(agentTab(), 'codex'));
    const input = page.locator('#nativeChatInput');
    await page.waitForFunction(() => activeTab()?._previewReady && !activeTab()._documentLoading);
    await input.fill('Keep my draft');
    await page.locator('.native-chat-empty').getByRole('button', { name: 'Check the mobile layout' }).click();
    assert.match(await input.inputValue(), /^Keep my draft\n\nReview this page at phone width/);
    assert.ok(await input.evaluate(el => el === document.activeElement));
    assert.equal(await page.locator('.native-chat-message.user').count(), 0);
    await input.fill('Shorten the headline and tighten the spacing');
    await input.press('Enter');
    const review = page.locator('.chat-turn-review');
    await review.getByText('2 files changed').waitFor();
    assert.deepEqual(await review.locator('summary').allTextContents(), ['index.html', 'styles.css']);
    assert.equal(await review.locator('.radial-diff-view').count(), 0, 'no diffs built before opening a file');
    await review.locator('summary').filter({ hasText: 'styles.css' }).click();
    await review.getByRole('region', { name: 'Changes in styles.css' }).waitFor();
    // The provider double reports edits. Change the live page too so the
    // comparison must display two different images of the same route.
    await page.evaluate(() => activeTab().webview.executeJavaScript(`
      document.querySelector('h1').textContent = 'Our studio';
      document.body.style.backgroundColor = 'tan';
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))
    `));
    const headingEdit = review.locator('summary').filter({ hasText: 'index.html' });
    await headingEdit.hover();
    await page.waitForFunction(() => activeTab().webview.executeJavaScript(
      "document.querySelector('h1').getAnimations().some(animation => animation.id === 'radial-edit-peek')"));
    assert.equal(await headingEdit.evaluate(el => el.closest('details')!.open), false);
    assert.equal(await page.evaluate(() => activeTab().webview.executeJavaScript('scrollY === 0')), true);
    await review.getByRole('button', { name: 'Compare' }).click();
    const compare = page.getByRole('dialog', { name: 'Compare page previews' });
    const currentImage = await compare.locator('img').getAttribute('src');
    await compare.getByText('Before request').click();
    assert.ok(currentImage && currentImage !== await compare.locator('img').getAttribute('src'));
    assert.match((await compare.locator('img').getAttribute('alt'))!, /Before this request/);
    await page.keyboard.press('ArrowRight');
    assert.match((await compare.locator('img').getAttribute('alt'))!, /Current preview/);
    await page.keyboard.press('Escape');
    await review.getByText('Show on page').click();
    await page.waitForFunction(() => activeTab().webview.executeJavaScript("!!document.querySelector('h1.radial-review-flash')"));
    fs.appendFileSync(path.join(repo, 'styles.css'), '\nbody { color: tan; }\n');
    await review.getByText('Undo edit').click();
    await page.locator('#confirmCancel').click();
    assert.match(fs.readFileSync(path.join(repo, 'styles.css'), 'utf8'), /24px/);
    await review.getByText('Undo edit').click();
    await page.locator('#confirmOk').click();
    await review.getByText('Undone').waitFor();
    assert.equal(fs.readFileSync(path.join(repo, 'styles.css'), 'utf8'), 'h1 { margin: 40px; }\nbody { color: tan; }\n');
    assert.equal(fs.readFileSync(path.join(repo, 'unrelated.txt'), 'utf8'), 'Separate local work');
    const diff = await review.locator('.radial-diff-content').elementHandle();
    await review.locator('summary').filter({ hasText: 'styles.css' }).click();
    const original = await page.locator('.native-chat-message.assistant strong').elementHandle();
    const id = await page.locator('#nativeChatToolbar').getAttribute('data-chat-id');
    await input.press('ArrowUp');
    assert.equal(await input.inputValue(), 'Shorten the headline and tighten the spacing');
    await page.getByRole('button', { name: 'Cancel edit' }).click();
    assert.equal(await input.inputValue(), '');
    await input.fill('Keep these notes');
    await input.press('ArrowUp');
    assert.equal(await input.inputValue(), 'Keep these notes');
    await page.locator('.native-chat-message.user').getByRole('button', { name: 'Edit and resend' }).click();
    await page.locator('#confirmOk').click();
    await page.getByRole('button', { name: 'Cancel edit' }).click();
    assert.equal(await input.inputValue(), 'Keep these notes');
    assert.equal(await page.locator('.native-chat-message.user').count(), 1);
    await input.fill('Stream a long answer');
    await input.press('Enter');
    const log = page.locator('#nativeChatMessages'), latest = page.locator('#nativeChatLatest');
    await log.getByText('A long reply.', { exact: true }).waitFor();
    assert.ok(await original.evaluate(el => el.isConnected), 'new turns do not repaint previous answers');
    assert.ok(await diff.evaluate(el => el.isConnected), 'previously loaded diffs survive streaming');
    const top = await log.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 48; return el.scrollTop; });
    assert.ok(top > 0);
    await latest.waitFor();
    await input.fill('This draft stays here');
    await input.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(5, 10));
    fs.writeFileSync(resume, 'continue');
    await page.locator('#nativeChatStop').waitFor({ state: 'hidden' });
    assert.equal(await log.getByText('Another paragraph.', { exact: true }).count(), 20);
    assert.ok(Math.abs(await log.evaluate(el => el.scrollTop) - top) < 2);
    assert.equal(await review.count(), 1, 'a response without edits does not inherit previous changes');
    // A project reopen writes the loading label even if the spinner lasts less than a frame.
    await page.locator('#loadingText').evaluate(el => { el.textContent = ''; });
    await page.evaluate(() => window.RadialNativeChat.createFor(agentTab(), 'codex'));
    assert.equal(await review.count(), 0);
    await input.focus();
    await page.evaluate(id => window.RadialNativeChat.select(id!), id);
    assert.ok(await input.evaluate(el => el === document.activeElement), 'switching chats keeps keyboard focus in the composer');
    await latest.waitFor();
    assert.equal(await page.locator('#loadingText').textContent(), '', 'switching chats leaves the active project open');
    assert.ok(Math.abs(await log.evaluate(el => el.scrollTop) - top) < 2, 'reopening restores the reader’s position');
    assert.equal(await input.evaluate(el => {
      const field = el as HTMLTextAreaElement;
      return field.value.slice(field.selectionStart, field.selectionEnd);
    }), 'draft');
    await latest.click();
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await latest.waitFor({ state: 'hidden' });
    assert.ok(await log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 4));
    assert.equal(await input.inputValue(), 'This draft stays here');
    // An idle transcript can be reused only until something changes offscreen.
    await page.evaluate(() => window.RadialNativeChat.createFor(agentTab(), 'codex'));
    await page.evaluate(id => window.radial.nativeChatSend(id!, 'Rich response demo while away'), id);
    await page.waitForFunction(async id => (await window.radial.nativeChatGet(id!)).state === 'idle', id);
    await page.evaluate(id => window.RadialNativeChat.select(id!), id);
    await log.getByText('Preview ready', { exact: true }).waitFor();
    assert.equal(await log.locator('.native-chat-message.user').count(), 3);
    assert.equal(await input.inputValue(), 'This draft stays here');
    // Pasting in the composer must bypass the dock's terminal paste handler.
    await input.evaluate(el => {
      const data = new DataTransfer();
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      data.items.add(new File([png], 'paste.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const chip = page.locator('#nativeChatForm').getByRole('button', { name: /^Remove / });
    await chip.waitFor();
    assert.equal(await input.inputValue(), 'This draft stays here');
    assert.equal(await page.evaluate(() => window.RadialNativeChat.send('Rich response demo from another control')), true);
    const message = await page.evaluate(async id => (await window.radial.nativeChatGet(id!)).messages.filter(m => m.role === 'user').at(-1), id);
    assert.equal(message?.text, 'Rich response demo from another control');
    assert.equal(message?.attachments?.length || 0, 0);
    assert.equal(await chip.count(), 1);
    assert.equal(await input.inputValue(), 'This draft stays here');
    assert.equal(await page.evaluate(() => window.RadialNativeChat.stage('Additional context')), true);
    assert.equal(await input.inputValue(), 'This draft stays here\n\nAdditional context');
    assert.deepEqual(errors, []);
  } finally { await app.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 }); }
});

test('reply deltas leave an expanded activity row alone until its tool changes', { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-activity-'));
  const repo = path.join(root, 'site');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>Studio</h1>');
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: path.join(root, 'profile'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0',
      RADIAL_DAEMON_EPHEMERAL: '1', RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs') },
  });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(8000);
    await page.waitForFunction(() => typeof openProjectPath === 'function');
    await page.evaluate(dir => openProjectPath(dir), repo);
    await page.evaluate(() => window.RadialNativeChat.createFor(agentTab(), 'codex'));
    const id = (await page.locator('#nativeChatToolbar').getAttribute('data-chat-id'))!;
    const { messages, ...base } = await page.evaluate(id => window.radial.nativeChatGet(id), id);
    assert.equal(messages.length, 0);
    let revision = base.revision || 0;
    // Drive the same incremental patches as a provider, one paint at a time.
    const patch = (state: 'working' | 'idle', from: number, ...messages: ChatMessage[]) => app.evaluate(({ BrowserWindow }, event: ChatEvent) => {
      BrowserWindow.getAllWindows()[0].webContents.send('nativeChat:event', event);
    }, { ...base, state, revision: ++revision, messageCount: from + messages.length, messagePatch: { from, messages } });
    const tool: ChatMessage = { id: 'job', role: 'tool', status: 'inProgress', name: 'Terminal', text: 'npm test' };
    const answer: ChatMessage = { id: 'answer', role: 'assistant', text: 'Checking' };
    await patch('working', 0, { id: 'prompt', role: 'user', text: 'Test the page' }, tool, answer);
    await page.locator('.native-chat-activity').getByRole('button', { name: /^1 step/ }).click();
    const step = page.locator('.native-chat-tool');
    await step.locator('summary').click();
    const status = await step.locator('summary small').evaluateHandle(el => el.firstChild!);
    await patch('working', 2, { ...answer, text: 'Checking the page' });
    await page.getByText('Checking the page', { exact: true }).waitFor();
    assert.ok(await status.evaluate(node => node.isConnected), 'unrelated reply text must not replace the running status');
    await patch('working', 1, { ...tool, status: 'failed', detail: 'Missing styles' }, answer);
    await step.getByText('Failed', { exact: true }).waitFor();
    await step.locator('pre').getByText(/Missing styles/).waitFor();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    assert.equal(await retry.isDisabled(), true);
    await patch('idle', 3);
    await page.locator('#nativeChatStop').waitFor({ state: 'hidden' });
    assert.equal(await retry.isEnabled(), true, 'a metadata-only update re-enables retry');
  } finally { await app.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 }); }
});

test('the composer keeps focus and queues a second request before the CLI is ready', { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-start-'));
  const repo = path.join(root, 'site'), ready = path.join(root, 'ready');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>Our studio</h1>');
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: path.join(root, 'profile'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0',
      RADIAL_DAEMON_EPHEMERAL: '1', RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_HOLD_START: ready,
      RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs') },
  });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(8000);
    await page.waitForFunction(() => typeof openProjectPath === 'function');
    await page.evaluate(() => localStorage.setItem('radial.chatView.project', 'chat'));
    await page.evaluate(dir => openProjectPath(dir), repo);
    await page.evaluate(() => window.RadialNativeChat.createFor(agentTab(), 'codex'));
    const input = page.locator('#nativeChatInput');
    const id = (await page.locator('#nativeChatToolbar').getAttribute('data-chat-id'))!;
    await input.fill('Tighten the headline');
    await input.press('Enter');
    await page.locator('.native-chat-message.user').waitFor();
    await page.waitForFunction(() => document.querySelector('#nativeChatInput:read-write'));
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await page.keyboard.insertText('Check it at phone width');
    await page.keyboard.press('Enter');
    await page.locator('[data-queue-id]').waitFor();
    const before = await page.evaluate(id => window.radial.nativeChatGet(id), id);
    assert.ok(!before.threadId, 'local feedback preceded the CLI handshake');
    assert.deepEqual(before.messages.map(item => item.text), ['Tighten the headline']);
    assert.deepEqual(before.queue?.map(item => item.text), ['Check it at phone width']);
    await input.fill('Next draft');
    fs.writeFileSync(ready, 'ready');
    const accept = page.locator('#nativeChatApproval [data-decision=accept]');
    await accept.click();
    await page.locator('[data-queue-id]').waitFor({ state: 'hidden' });
    await accept.waitFor();
    const after = await page.evaluate(id => window.radial.nativeChatGet(id), id);
    assert.deepEqual(after.messages.filter(item => item.role === 'user').map(item => item.text),
      ['Tighten the headline', 'Check it at phone width']);
    assert.equal(await input.inputValue(), 'Next draft');
  } finally { await app.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 }); }
});
