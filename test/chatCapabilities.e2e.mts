/// <reference path="../src/renderer/types.d.ts" />
// The window's own shapes (HomeTab, ChatResponseActions, RadialNativeChatApi) come from types.d.ts above.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OpenProjectOptions, OpenProjectResult, RadialApi } from '../src/shared/radialApi.ts';
import { launchApp } from './support/app.ts';

/**
 * A chat response's actions (types.d.ts ChatResponseActions), with describe answering what render
 * reads: it shows a described image only when it has a src, so these tests' stubs answer {} or a name and src.
 * Use ChatResponseActions itself once its describe allows that.
 */
type ResponseActions = Omit<ChatResponseActions, 'describe'> & { describe(reference: string): Promise<{ name?: string; src?: string }> };
/**
 * The app window (page functions run there): the globals these tests use (src/renderer/globals.d.ts), and the one a test sets.
 * RadialNativeChat is read only through ?., while the page may not have loaded nativeChat.js yet.
 */
declare const window: Window & typeof globalThis & {
  radial: RadialApi;
  RadialNativeChat?: RadialNativeChatApi;
  RadialChatResponses: { render(body: HTMLElement, text: string, actions: ResponseActions): void };
  __previewedImage?: string;
};
// renderer.ts's top-level declarations, which page functions reach by name.
declare const homeTab: HomeTab;
declare function showHomeDock(): void;
declare function openProjectPath(dir: string, opts?: OpenProjectOptions): Promise<OpenProjectResult & { repoDir?: string }>;

// Polls check() every 100 ms until it answers something truthy, and fails with the
// label and its last answer after ms. page.waitForFunction can't wait on an async
// check: the promise it returns is truthy, so it stops at the first poll.
const until = async <T,>(label: string, ms: number, check: () => Promise<T>): Promise<NonNullable<T>> => {
  const t0 = Date.now(); let last: unknown;
  for (;;) {
    try { const value = await check(); if (value) return value; last = value; } catch (e) { last = (e as Error).message; }
    if (Date.now() - t0 >= ms) throw new Error(`timed out after ${ms} ms waiting for ${label} (last: ${JSON.stringify(last)})`);
    await new Promise(r => setTimeout(r, 100));
  }
};

test('rich responses preserve useful content without allowing active markup', { timeout: 60000 }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-rich-'));
  fs.writeFileSync(path.join(scratch, 'radial-store.json'), JSON.stringify({ projectsDir: scratch, recents: [], session: { open: [], active: null } }));
  const app = await launchApp({ executablePath: process.env.RADIAL_APP_PATH || path.join(process.cwd(), 'node_modules/.bin/electron'), args: process.env.RADIAL_APP_PATH ? [] : ['.'], env: { ...process.env, RADIAL_USERDATA: scratch, RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1' } });
  try {
    const page = await app.firstWindow(); page.on('pageerror', error => console.error(error.message)); await page.waitForFunction(() => window.RadialChatResponses && typeof showHomeDock === 'function');
    await page.evaluate(() => {
      const body = document.createElement('div'); body.id = 'response-test'; body.style.cssText = 'position:fixed;inset:0;z-index:10000;overflow:auto;padding:24px;background:var(--bg-2)'; document.body.append(body);
      const text = '| Name | Status |\n| --- | --- |\n| Site | Ready |\n\n- [x] Done\n  - Child\n\n```js\nconst ready = true;\n```\n\n[File](<./hello world.md:12>)\n\n[Bad](javascript:alert(1))\n\n<img src=x onerror="alert(1)">';
      window.RadialChatResponses.render(body, text, { file() {}, describe: async () => ({}), previewImage() {} });
    });
    assert.equal(await page.locator('#response-test table tbody td').first().textContent(), 'Site');
    assert.equal(await page.locator('#response-test input[type=checkbox]:checked:disabled').count(), 1);
    assert.equal(await page.locator('#response-test li ul li').count(), 1);
    assert.equal(await page.locator('#response-test .hljs-keyword').textContent(), 'const');
    assert.equal(await page.locator('#response-test button[aria-label="Copy code"]').count(), 1);
    assert.equal(await page.locator('#response-test .chat-file').count(), 1);
    assert.equal(await page.locator('#response-test [href^="javascript:"], #response-test img, #response-test [onerror]').count(), 0);
    await page.evaluate(() => {
      const body = document.querySelector<HTMLDivElement>('#response-test')!;
      window.RadialChatResponses.render(body, '![Reference](reference.png)', {
        file() {}, describe: async () => ({ name: 'reference.png', src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==' }),
        previewImage: item => { window.__previewedImage = item.name; },
      });
    });
    await page.getByRole('button', { name: 'Preview Reference', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__previewedImage), 'reference.png');
  } finally { await app.close(); fs.rmSync(scratch, { recursive: true, force: true }); }
});

test('a first-message draft and attachments survive creating its Terminal view', { timeout: 60000 }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-first-view-'));
  fs.writeFileSync(path.join(scratch, 'radial-store.json'), JSON.stringify({ projectsDir: scratch, recents: [], session: { open: [], active: null } }));
  const app = await launchApp({ executablePath: process.env.RADIAL_APP_PATH || path.join(process.cwd(), 'node_modules/.bin/electron'), args: process.env.RADIAL_APP_PATH ? [] : ['.'], env: { ...process.env, RADIAL_USERDATA: scratch, RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1' } });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => window.RadialNativeChat?.enabled() && typeof homeTab !== 'undefined' && homeTab.repoDir);
    await page.evaluate(() => showHomeDock());
    await page.locator('#nativeChatInput').fill('Keep my first draft');
    await page.locator('#nativeChatForm input[type=file]').setInputFiles({ name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('First attachment') });
    await page.locator('.chat-context-chip').waitFor();
    await page.locator('[data-chat-view="terminal"]').click();
    await page.locator('#nativeChatPanel').waitFor({ state: 'hidden' });
    await page.locator('[data-chat-view="chat"]').click();
    await page.locator('#nativeChatPanel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#nativeChatInput').inputValue(), 'Keep my first draft');
    assert.match((await page.locator('.chat-context-chip').textContent())!, /first.txt/);
    assert.equal(await page.locator('.native-chat-message').count(), 0);
  } finally { await app.close(); fs.rmSync(scratch, { recursive: true, force: true }); }
});

test('chat composer supports attachments, file context, queueing and choices outside its input', { timeout: 60000 }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-capabilities-'));
  const repo = path.join(scratch, 'site'); fs.mkdirSync(repo); fs.writeFileSync(path.join(repo, 'index.html'), '<title>Chat QA</title><h1>Hello</h1>');
  fs.writeFileSync(path.join(scratch, 'radial-store.json'), JSON.stringify({ projectsDir: scratch, recents: [], session: { open: [], active: null } }));
  const app = await launchApp({ executablePath: process.env.RADIAL_APP_PATH || path.join(process.cwd(), 'node_modules/.bin/electron'), args: process.env.RADIAL_APP_PATH ? [] : ['.'], env: { ...process.env, RADIAL_USERDATA: scratch, RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1' } });
  try {
    const page = await app.firstWindow(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => window.RadialNativeChat?.enabled() && typeof homeTab !== 'undefined' && homeTab.repoDir);
    await page.evaluate(dir => openProjectPath(dir), repo);
    await page.locator('#nativeChatPanel').waitFor({ state: 'visible' });
    const input = page.locator('#nativeChatInput');
    // Use the Codex fixture regardless of installed providers.
    await page.locator('#nativeChatModel').click();
    await page.getByRole('menuitemradio', { name: 'Codex', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Test Codex', exact: true }).click();
    const picker = page.locator('#nativeChatContextPicker');
    await page.getByRole('button', { name: 'Add files and context' }).click();
    await page.getByRole('menuitem', { name: 'Reference project file' }).click();
    await picker.getByRole('option', { name: 'index.html' }).waitFor();
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await input.press('Escape');
    await input.fill('/');
    await input.press('ArrowDown');
    assert.ok(await input.evaluate(el => el === document.activeElement));
    assert.equal(await picker.locator('[aria-selected=true] .chat-command-name').textContent(), '/permissions');
    await page.keyboard.insertText('mod');
    assert.equal(await picker.locator('[aria-selected=true] .chat-command-name').textContent(), '/model');
    await input.press('Escape');
    assert.equal(await input.inputValue(), '/mod');
    await input.fill('/unmatched');
    assert.equal(await picker.count(), 0);
    await input.fill('@index');
    await picker.getByRole('option').waitFor();
    // Dispatch in the same task so the test doesn't race the file lookup.
    assert.equal(await input.evaluate(el => {
      document.execCommand('insertText', false, 'missing');
      return el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }), false);
    assert.equal(await picker.getByRole('option').count(), 0);
    await picker.getByText('No matching project files').waitFor();
    await input.press('Enter');
    assert.ok(await picker.isVisible(), 'Enter on an empty file picker must not submit the unfinished reference');
    assert.equal(await input.inputValue(), '@indexmissing');
    await input.press('Escape');
    await input.fill('Check @index');
    await picker.getByRole('option').waitFor();
    await input.press('ArrowLeft');
    await picker.waitFor({ state: 'hidden', timeout: 2000 });
    assert.equal(await input.inputValue(), 'Check @index');
    await input.fill('Check  on mobile');
    await input.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(6, 6));
    await page.keyboard.insertText('@index');
    await picker.getByRole('option').waitFor();
    await input.press('Tab');
    assert.equal(await input.inputValue(), 'Check  on mobile');
    assert.equal(await input.evaluate(el => (el as HTMLTextAreaElement).selectionStart), 6);
    await page.locator('#nativeChatForm').getByRole('button', { name: 'Remove index.html' }).click();
    assert.equal(await page.locator('.native-chat-message.user').count(), 0);
    await page.locator('#nativeChatForm input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Review this layout') });
    await page.locator('.chat-context-chip').waitFor();
    await page.locator('#nativeChatInput').fill('@index');
    await page.getByRole('option', { name: 'index.html', exact: true }).click();
    assert.equal(await page.locator('.chat-context-chip').count(), 2);
    await page.locator('#nativeChatInput').fill('Rich response demo'); await page.locator('#nativeChatSend').click();
    assert.ok(await input.evaluate(el => document.activeElement === el));
    await page.locator('.native-chat-body table').waitFor(); await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('#nativeChatStop')!.hidden);
    const id = (await page.locator('#nativeChatToolbar').getAttribute('data-chat-id'))!;
    const session = await page.evaluate(id => window.radial.nativeChatGet(id), id);
    assert.equal(session.messages[0].attachments!.length, 2); assert.equal(await page.locator('.chat-context-chip').count(), 0);
    assert.equal(await page.locator('.chat-sent-context button').count(), 2);
    assert.equal(await page.locator('.native-chat-message.assistant .chat-file').count(), 1);
    assert.equal(await page.locator('#nativeChatForm [role=status], #nativeChatForm #nativeChatStatus').count(), 0, 'progress and status never live in the input');
    await input.fill('@index');
    await picker.getByRole('option', { name: 'index.html' }).click();
    await input.press('ArrowUp');
    assert.equal(await input.inputValue(), '', 'recall leaves an attachment-only draft alone');
    await page.locator('.native-chat-message.user').getByRole('button', { name: 'Edit and resend' }).click();
    await page.locator('#confirmOk').click();
    await page.getByRole('button', { name: 'Cancel edit' }).click();
    assert.equal(await page.locator('.chat-context-chip').count(), 1);
    await page.locator('#nativeChatForm').getByRole('button', { name: 'Remove index.html' }).click();
    await page.locator('.native-chat-message.user').hover(); await page.getByRole('button', { name: 'Edit and resend', exact: true }).click();
    assert.equal(await page.locator('#nativeChatInput').inputValue(), 'Rich response demo'); assert.equal(await page.locator('#nativeChatEditNote').isVisible(), true);
    await page.locator('.chat-context-chip').getByRole('button', { name: /^Remove / }).first().click(); await page.locator('.chat-context-chip').getByRole('button', { name: /^Remove / }).first().click();
    await page.locator('#nativeChatInput').fill('Show working indicator'); await page.locator('#nativeChatSend').click();
    await page.locator('#nativeChatWorking').waitFor({ state: 'visible' });
    const missing = path.join(repo, 'brief.txt');
    fs.writeFileSync(missing, 'Temporary brief');
    await input.fill('@brief');
    await picker.getByRole('option', { name: 'brief.txt' }).click();
    await input.fill('Review the brief');
    await page.getByRole('button', { name: 'Queue message', exact: true }).click();
    await page.locator('[data-queue-id]').waitFor();
    fs.unlinkSync(missing);
    await page.locator('#nativeChatInput').fill('Rich response demo queued'); await page.getByRole('button', { name: 'Queue message', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-queue-id]').length === 2);
    await page.locator('#nativeChatStop').click();
    await page.getByRole('button', { name: 'Resume queue', exact: true }).waitFor();
    assert.equal((await page.evaluate(id => window.radial.nativeChatGet(id), id)).messages.filter(m => m.role === 'user').length, 2, 'Stop does not dispatch queued work');
    await page.getByRole('button', { name: 'Resume queue', exact: true }).click();
    await page.getByText(/Can’t find “brief.txt”/).waitFor({ timeout: 5000 });
    assert.equal(await page.getByRole('button', { name: 'Retry last message' }).isVisible(), false, 'the previous turn did not fail');
    await page.getByRole('button', { name: 'Remove queued message: Review the brief' }).click();
    await page.getByText(/Can’t find “brief.txt”/).waitFor({ state: 'hidden', timeout: 3000 });
    assert.equal((await page.evaluate(id => window.radial.nativeChatGet(id), id)).queuePaused, true);
    await page.getByRole('button', { name: 'Resume queue', exact: true }).click();
    await until('the queued message sent as the third', 30000, () => page.evaluate(async id => (await window.radial.nativeChatGet(id)).messages.filter(m => m.role === 'user').length === 3, id));
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('#nativeChatStop')!.hidden);
    await page.locator('#nativeChatInput').fill('Ask options'); await page.locator('#nativeChatSend').click();
    await page.getByRole('checkbox', { name: /Green/ }).waitFor();
    await page.locator('#nativeChatApproval').screenshot({ path: path.join(scratch, 'fluid-question-card.png') });
    await page.getByRole('checkbox', { name: /Green/ }).check(); await page.getByRole('checkbox', { name: /Blue/ }).check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('#nativeChatStop')!.hidden);
    await page.locator('#nativeChatInput').fill('/Perm'); await page.getByRole('option', { name: /^\/permissions/ }).click();
    await page.getByRole('menuitemradio', { name: 'Read only', exact: true }).click();
    assert.equal(await page.locator('#nativeChatPermissions').textContent(), 'Read only');
    await page.locator('#nativeChatInput').fill('Keep this unsent draft');
    await page.locator('#nativeChatForm input[type=file]').setInputFiles({ name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep this attached') });
    await page.locator('.chat-context-chip').waitFor();
    await page.locator('.native-chat-message.assistant').first().hover();
    await page.locator('.native-chat-message.assistant').first().getByRole('button', { name: 'Retry', exact: true }).click();
    await page.locator('#confirmOk').click();
    await until('the retry sent as the fifth message', 30000, () => page.evaluate(async id => (await window.radial.nativeChatGet(id)).messages.filter(m => m.role === 'user').length === 5, id));
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('#nativeChatStop')!.hidden && document.querySelector<HTMLTextAreaElement>('#nativeChatInput')!.value === 'Keep this unsent draft');
    assert.match((await page.locator('.chat-context-chip').textContent())!, /draft.txt/);
    await page.locator('[data-chat-view="terminal"]').click();
    await page.locator('#nativeChatPanel').waitFor({ state: 'hidden' });
    await page.locator('[data-chat-view="chat"]').click();
    await page.locator('#nativeChatPanel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#nativeChatInput').inputValue(), 'Keep this unsent draft');
    assert.match((await page.locator('.chat-context-chip').textContent())!, /draft.txt/);
    await page.screenshot({ path: path.join(scratch, 'chat-capabilities.png') });
    console.log('Chat capabilities screenshot:', path.join(scratch, 'chat-capabilities.png'));
    assert.deepEqual(errors, []);
  } finally { await app.close(); }
});

test('editor slash commands stay local and /clear leaves the old conversation intact', { timeout: 60000 }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-clear-'));
  const repo = path.join(scratch, 'site');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>Local test</h1>');
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: scratch, RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1' },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => window.RadialNativeChat?.enabled() && typeof openProjectPath === 'function');
    await page.evaluate(dir => openProjectPath(dir), repo);
    const input = page.locator('#nativeChatInput');
    const command = async (text: string) => { await input.fill(text); await input.press('Enter'); };
    const visibleId = () => page.evaluate(() => window.RadialNativeChat!.visibleId());
    const chats = () => page.evaluate(dir => window.radial.nativeChatList(dir), repo);
    const get = (id: string) => page.evaluate(id => window.radial.nativeChatGet(id), id);
    await input.waitFor();
    await command('/clear');
    assert.equal((await chats()).length, 0, 'no placeholder chat when already empty');
    await command('/help');
    const help = page.locator('dialog.chat-capabilities');
    await help.getByText('/clear', {exact: false}).first().waitFor();
    await help.getByRole('button', {name:'Done'}).click();
    await command('/model');
    await page.getByRole('menuitemradio', {name:'Codex',exact:true}).click();
    await page.getByRole('menuitemradio', {name:'Test Codex',exact:true}).click();
    await command('/effort');
    await page.getByRole('menuitemradio', {name:'High',exact:true}).click();
    await command('Show working indicator');
    await page.locator('#nativeChatWorking').waitFor();
    const original = (await visibleId())!;
    await command('Explain /clear in the docs');
    await page.locator('[data-queue-id]').waitFor();
    await input.fill('@index');
    await page.getByRole('option', {name:'index.html'}).click();
    await input.fill('/clear');
    await page.locator('#nativeChatContextPicker').getByRole('option', {name:/^\/clear/}).waitFor();
    await input.press('Enter');
    await page.waitForFunction(id => window.RadialNativeChat!.visibleId() !== id, original);
    const fresh = (await visibleId())!;
    const session = await get(fresh);
    assert.equal(session.engine, 'codex');
    assert.equal(session.model, 'fixture-codex');
    assert.equal(session.effort, 'high');
    assert.equal(session.threadId, null);
    assert.deepEqual(session.messages, []);
    assert.equal(await input.inputValue(), '');
    assert.ok(await input.evaluate(el => el === document.activeElement));
    assert.equal(await page.locator('.native-chat-message, .chat-context-chip, [data-queue-id]').count(), 0);
    assert.equal(await page.locator('#nativeChatExchange').isVisible(), false);
    const prior = await get(original);
    assert.equal(prior.state, 'working');
    assert.deepEqual(prior.queue?.map(item => item.text), ['Explain /clear in the docs']);
    assert.equal(prior.messages.filter(m => m.role === 'user').length, 1);
    await command('/clear');
    assert.equal(await visibleId(), fresh);
    assert.equal((await chats()).length, 2);
    await page.evaluate(id => window.RadialNativeChat!.select(id), original);
    await page.locator('.chat-context-chip').waitFor();
    assert.equal(await input.inputValue(), '');
    await input.fill('  /clear  ');
    await page.locator('#nativeChatSend').click();
    await page.waitForFunction(id => window.RadialNativeChat!.visibleId() !== id, original);
    assert.equal((await chats()).length, 3);
    assert.equal((await get(original)).queue?.length, 1);
    assert.deepEqual(errors, []);
  } finally { await app.close(); fs.rmSync(scratch, {recursive:true,force:true}); }
});

test('usage, project actions and editable branches stay in the chat editor', { timeout: 90000 }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-commands-'));
  const repo = path.join(scratch, 'site');
  fs.mkdirSync(repo);
  const file = path.join(repo, 'index.html');
  fs.writeFileSync(file, '<h1>Our studio</h1>\n');
  fs.writeFileSync(path.join(repo, 'styles.css'), 'h1 { margin: 24px; }\n');
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: scratch, RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1' },
  });
  try {
    const page = await app.firstWindow(), errors: string[] = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => window.RadialNativeChat?.enabled() && typeof openProjectPath === 'function');
    await page.evaluate(dir => openProjectPath(dir), repo);
    const input = page.locator('#nativeChatInput');
    const command = async (text: string) => { await input.fill(text); await input.press('Enter'); };
    const dialog = page.locator('dialog.chat-capabilities[open]');
    const done = async () => { await dialog.getByRole('button', { name: 'Done' }).click(); };
    const visibleId = () => page.evaluate(() => window.RadialNativeChat!.visibleId());
    await command('/model');
    await page.getByRole('menuitemradio', {name:'Codex',exact:true}).click();
    await page.getByRole('menuitemradio', {name:'Test Codex',exact:true}).click();
    await command('/usage');
    await dialog.getByText('75% left').waitFor();
    await dialog.getByText(/Resets /).waitFor();
    await dialog.getByText('No messages yet.').waitFor();
    await done();
    assert.equal(await visibleId(), null);
    await command('/plan');
    await page.locator('#nativeChatPermissions[data-mode=read-only]').waitFor();
    await command('Shorten the headline and tighten the spacing');
    await page.locator('.chat-turn-review').waitFor();
    const original = (await visibleId())!;
    await input.fill('/status');
    await input.press('Escape');
    await page.locator('#nativeChatSend').click();
    await dialog.getByText('90% left').waitFor();
    await dialog.getByText('Read only').waitFor();
    await dialog.getByText('800', { exact: true }).waitFor();
    await dialog.getByText('450 of 900 tokens').waitFor();
    await done();
    await command('/retry');
    await page.locator('#confirmCancel').click();
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { document.body.dataset.copied = text; },
    } }));
    await command('/copy');
    assert.match(await page.evaluate(() => document.body.dataset.copied || ''), /I shortened the headline/);
    await command('/rename');
    const name = page.getByRole('textbox', {name:'Rename chat', exact:true});
    await name.fill('Header review'); await name.press('Enter');
    await page.locator('#confirmModal').waitFor({state:'hidden'});
    await command('/undo');
    await dialog.getByRole('button', {name:'index.html'}).click();
    await page.locator('#confirmOk').click();
    await until('the selected edit undone', 5000, async () => fs.readFileSync(file, 'utf8') === '<h1>Our design studio</h1>\n');
    assert.equal(fs.readFileSync(path.join(repo, 'styles.css'), 'utf8'), 'h1 { margin: 24px; }\n');
    await input.fill('@index');
    await page.getByRole('option', {name:'index.html'}).click();
    await command('/context');
    await dialog.getByText('index.html').waitFor();
    await dialog.getByText('450 of 900 tokens').waitFor();
    await done();
    await command('/fork');
    await page.waitForFunction(id => window.RadialNativeChat!.visibleId() !== id, original);
    assert.equal(await input.inputValue(), '');
    await page.getByRole('button', {name:'Edit Conversation copy'}).click();
    const context = dialog.getByLabel('Conversation context');
    assert.match(await context.inputValue(), /Previous conversation.*Shorten the headline.*I shortened/s);
    assert.doesNotMatch(await context.inputValue(), /cat index|index.html/);
    await context.fill('Keep the shorter headline.');
    await dialog.getByRole('button', {name:'Save'}).click();
    assert.equal(await page.locator('.chat-context-chip').count(), 0);
    await page.getByRole('button', {name:'Remove Conversation copy'}).click();
    assert.equal(await input.inputValue(), '');
    await command('/resume');
    await dialog.getByRole('button', {name:/Header review/}).click();
    await page.locator('.chat-context-chip').waitFor();
    assert.equal(await visibleId(), original);
    await command('/compact');
    await page.waitForFunction(id => window.RadialNativeChat!.visibleId() !== id, original);
    await page.getByRole('button', {name:'Edit Conversation recap'}).click();
    assert.match(await context.inputValue(), /Conversation recap.*Original request.*I shortened/s);
    await dialog.getByRole('button', {name:'Save'}).click();
    const sessions = await page.evaluate(dir => window.radial.nativeChatList(dir), repo);
    assert.equal(sessions.length, 3);
    assert.ok(sessions.filter(c => c.id !== original).every(c => !c.threadId && !c.messageCount && c.permissionMode === 'read-only'));
    const prior = await page.evaluate(id => window.radial.nativeChatGet(id), original);
    assert.equal(prior.messages.filter(m => m.role === 'user').length, 1);
    await command('Try a different headline');
    await page.locator('.native-chat-message.user').waitFor();
    const branch = await page.evaluate(id => window.radial.nativeChatGet(id), (await visibleId())!);
    assert.equal(branch.messages[0].text, 'Try a different headline');
    assert.match(branch.messages[0].sourceText!, /Conversation recap.*New request:\nTry a different headline/s);
    assert.equal(branch.messages[0].visuals?.[0].conversation, true);
    await command('/diff');
    await page.locator('#publishMenu').waitFor();
    assert.deepEqual(errors, []);
  } finally { await app.close(); fs.rmSync(scratch, {recursive:true,force:true}); }
});
