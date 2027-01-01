import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebviewTag } from 'electron';
import type { ChatMessage, OpenProjectResult, RadialApi } from '../src/shared/radialApi.ts';
import type { ChatEngine } from '../src/shared/chatPermissions.ts';
import { launchApp } from './support/app.ts';

// The window's globals the test calls (renderer.ts and nativeChat.js), as far
// as it uses them.
/** A project tab: its terminals are absent until they're listed or one starts. */
interface ProjectTab { repoDir: string; webview: WebviewTag; terminals?: { _exited?: boolean }[] }
/** The tab the agent works in: a project tab, or Home (whose folder may not be known yet). */
interface AgentTab { repoDir: string | null }
declare function openProjectPath(dir: string): Promise<OpenProjectResult & { repoDir?: string }>;
declare function activeTab(): ProjectTab | null;
declare function agentTab(): AgentTab | null;
declare function setCanvasMode(mode: 'select'): void;
declare function askPinToDock(): void;
declare function askBackToFloating(): void;
declare let quickEdit: { sels: { selector: string }[]; images?: { abs: string }[] } | null;
declare let quickEditSending: boolean;
declare const window: Window & typeof globalThis & {
  radial: RadialApi;
  RadialNativeChat: { createFor(tab: AgentTab, engine?: ChatEngine): Promise<void> };
};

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

test('quick edits queue with their own page context while a chat waits for approval', { timeout: 60000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-quick-chat-'));
  const repo = path.join(root, 'site'); fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'index.html'), '<html><body><h1 id="hero">Marketing site</h1></body></html>');
  const image = path.join(repo, 'reference.png');
  fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64'));
  const app = await launchApp({ executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'), args: process.env.RADIAL_APP_PATH ? [] : ['.'], env: { ...process.env, RADIAL_USERDATA: path.join(root, 'profile'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1', RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs') } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(10000);
    const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    await page.waitForFunction(() => typeof openProjectPath === 'function');
    await page.evaluate(dir => openProjectPath(dir), repo);
    await page.waitForFunction(() => activeTab()?.webview && !activeTab()!.webview.isLoading() && /^http/.test(activeTab()!.webview.getURL()));
    await page.evaluate(async () => { await window.RadialNativeChat.createFor(agentTab()!, 'codex'); await window.RadialNativeChat.createFor(agentTab()!, 'codex'); });
    const id = (await page.locator('#nativeChatToolbar').getAttribute('data-chat-id'))!;
    await page.locator('#nativeChatInput').fill('Keep this separate unsent draft');
    await page.evaluate(() => { setCanvasMode('select'); askBackToFloating(); });
    const choose = async (pinned: boolean) => {
      await page.evaluate(() => activeTab()!.webview.send('radial:select-node', { selector: '#hero' }));
      // The docked input exists even before the preview sends its selection.
      await page.waitForFunction(() => quickEdit?.sels[0]?.selector.endsWith('#hero'));
      const input = page.locator(pinned ? '[data-tpa-input]' : '#qeInput'); await input.waitFor();
      return input;
    };
    for (const pinned of [false, true]) {
      if (pinned) await page.evaluate(() => askPinToDock());
      const input = await choose(pinned);
      await input.fill(pinned ? 'Make this blue' : 'Make this heading shorter');
      const target = page.locator(pinned ? '[data-tpa-model]' : '#qeModel');
      assert.equal(await target.inputValue(), 'term:native:' + id, 'defaults to the selected native chat');
      await page.evaluate(image => { quickEdit!.images = [{ abs: image }]; }, image);
      await input.press('Enter');
      await page.waitForFunction(() => !quickEditSending);
      await page.waitForFunction(() => !quickEdit);
      const session = await page.evaluate(id => window.radial.nativeChatGet(id), id);
      const message = session.messages.filter(m => m.role === 'user').at(-1) as ChatMessage & { sourceText: string };
      assert.match(message.sourceText, /#hero/); assert.match(message.sourceText, /Marketing site/); assert.ok(message.sourceText.includes(image));
      assert.equal(await page.locator('#nativeChatInput').inputValue(), 'Keep this separate unsent draft');
      assert.equal(await page.evaluate(async dir => (await window.radial.nativeChatList(dir)).length, repo), 2, 'no extra conversation created');
      assert.equal(await page.evaluate(() => (activeTab()!.terminals || []).filter(t => !t._exited).length), 0, 'no unrelated terminal launched');
      const accept = page.locator('#nativeChatApproval [data-decision="accept"]');
      await accept.waitFor();
      const followUp = await choose(pinned);
      const request = 'Keep this on one line on mobile';
      await followUp.fill(request);
      await page.evaluate(image => { quickEdit!.images = [{ abs: image }]; }, image);
      await followUp.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
      assert.equal(await page.evaluate(() => quickEditSending), false, 'IME confirmation is not a submission');
      await followUp.press('Enter');
      await page.waitForFunction(() => !quickEdit && !quickEditSending);
      const row = page.locator('[data-queue-id]');
      await row.waitFor();
      assert.equal((await row.innerText()).trim(), request);
      const waiting = await page.evaluate(id => window.radial.nativeChatGet(id), id);
      assert.equal(waiting.state, 'approval');
      assert.equal(waiting.queue?.length, 1);
      assert.equal(waiting.messages.filter(m => m.role === 'user').length, pinned ? 3 : 1);
      assert.match(waiting.queue![0].text, /#hero/);
      assert.ok(waiting.queue![0].text.includes(image));
      assert.equal(await page.locator('#nativeChatInput').inputValue(), 'Keep this separate unsent draft');
      if (!pinned) {
        // A full queue must leave the next selection available to retry.
        const extra = await page.evaluate(async id => {
          let session = await window.radial.nativeChatGet(id);
          for (let i = 0; i < 4; i++) session = await window.radial.nativeChatQueue(id, 'Later ' + i);
          return session.queue!.slice(1).map(item => item.id);
        }, id);
        const blocked = await choose(false);
        assert.equal(await target.inputValue(), 'term:native:' + id);
        await blocked.fill('Keep this request');
        await blocked.press('Enter');
        await page.locator('#toast').filter({ hasText: 'You can queue up to 5 messages' }).waitFor();
        const after = await page.evaluate(id => window.radial.nativeChatGet(id), id);
        assert.deepEqual(after.queue!.map(item => item.id), [waiting.queue![0].id, ...extra]);
        assert.equal(await blocked.inputValue(), 'Keep this request');
        assert.match(await page.evaluate(() => quickEdit!.sels[0].selector), /#hero$/);
        await blocked.press('Escape');
        await page.evaluate(async ({ id, extra }) => {
          for (const item of extra) await window.radial.nativeChatRemoveQueued(id, item);
        }, { id, extra });
      }
      await accept.click();
      await until('the queued selection to reach the same chat', 10000, () => page.evaluate(async id => {
        const session = await window.radial.nativeChatGet(id);
        return session.state === 'approval' && !session.queue?.length && session.messages.filter(m => m.role === 'user').at(-1);
      }, id).then(message => message && message.sourceText === waiting.queue![0].text));
      await row.waitFor({ state: 'hidden' });
      await accept.click();
      await until('the chat to finish its turn', 10000, () => page.evaluate(async id => !['working', 'approval'].includes((await window.radial.nativeChatGet(id)).state), id));
    }
    const lastMessage = page.locator('.native-chat-message.user').last();
    assert.deepEqual(await lastMessage.locator('.chat-visual').allTextContents(), ['Marketing site', 'reference.png']);
    // Switching back to floating already reselects the last element. A
    // second reply can replace the textarea between focus and text input.
    await page.evaluate(() => askBackToFloating());
    const staged = page.locator('#qeInput'); await staged.fill('Stage this visual change');
    await staged.press('Meta+Enter');
    // Moving focus can dismiss the floating input before the chat IPC finishes.
    await page.waitForFunction(() => !quickEdit && document.querySelector<HTMLTextAreaElement>('#nativeChatInput')!.value.includes('Stage this visual change'));
    const draft = await page.locator('#nativeChatInput').inputValue();
    assert.match(draft, /Keep this separate unsent draft/); assert.match(draft, /Stage this visual change/); assert.doesNotMatch(draft, /#hero|Rendered HTML/);
    const form = page.locator('#nativeChatForm');
    await form.getByRole('button', { name: 'Remove Marketing site' }).click();
    assert.equal(await page.locator('#nativeChatInput').inputValue(), draft);
    assert.equal(await form.locator('.chat-visual').count(), 0);
    assert.equal((await page.evaluate(id => window.radial.nativeChatGet(id), id)).messages.filter(m => m.role === 'user').length, 4, 'two requests per selection, staging does not submit');
    const input = page.locator('#nativeChatInput');
    await input.fill('');
    await lastMessage.getByRole('button', { name: 'Edit and resend' }).click();
    assert.equal(await input.inputValue(), 'Keep this on one line on mobile');
    assert.deepEqual(await form.locator('.chat-visual > span').allTextContents(), ['Marketing site', 'reference.png']);
    await form.getByRole('button', { name: 'Remove reference.png' }).click();
    await input.fill('Only change this heading');
    await input.press('Enter');
    await page.locator('#nativeChatApproval [data-decision="accept"]').waitFor();
    const edited = (await page.evaluate(id => window.radial.nativeChatGet(id), id)).messages.filter(m => m.role === 'user').at(-1)!;
    assert.equal(edited.text, 'Only change this heading');
    assert.match(edited.sourceText!, /#hero/);
    assert.ok(!edited.sourceText!.includes(image));
    assert.equal(await form.locator('.chat-visual').count(), 0);
    const queued = await choose(false);
    await queued.fill('Change the line height');
    await queued.press('Enter');
    await page.locator('[data-queue-id]').press('Enter');
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('#nativeChatInput')!.value === 'Change the line height');
    assert.equal(await form.locator('.chat-visual > span').textContent(), 'Marketing site');
    await input.fill('Use a shorter line height');
    await input.press('Enter');
    await page.locator('[data-queue-id]').waitFor();
    const next = (await page.evaluate(id => window.radial.nativeChatGet(id), id)).queue![0];
    assert.equal(next.displayText, 'Use a shorter line height');
    assert.match(next.text, /#hero/);
    assert.equal(next.visuals?.[0].label, 'Marketing site');
    assert.deepEqual(errors, []);
  } finally { await app.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
