import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchApp } from './support/app.ts';

declare function openProjectPath(dir: string): Promise<unknown>;
declare function agentTab(): { repoDir: string };
declare const window: Window & typeof globalThis & {
  RadialNativeChat: { createFor(tab: { repoDir: string }, engine: 'codex'): Promise<unknown>; select(id: string): Promise<void> };
};

test('local changes are reviewable in the answer and a reader can leave and return mid-stream', { timeout: 45000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-chat-reading-'));
  const repo = path.join(root, 'site'), resume = path.join(root, 'continue');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'index.html'), '<h1>Our studio</h1>');
  fs.writeFileSync(path.join(repo, 'styles.css'), 'h1 { margin: 24px; }');
  fs.writeFileSync(path.join(repo, 'unrelated.txt'), 'Separate local work');
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: path.join(root, 'profile'), RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0',
      RADIAL_DAEMON_EPHEMERAL: '1', RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CONTINUE: resume,
      RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs') },
  });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => typeof openProjectPath === 'function');
    await page.evaluate(() => localStorage.setItem('radial.chatView.project', 'chat'));
    await page.evaluate(dir => openProjectPath(dir), repo);
    await page.evaluate(() => window.RadialNativeChat.createFor(agentTab(), 'codex'));
    const input = page.locator('#nativeChatInput');
    await input.fill('Shorten the headline and tighten the spacing');
    await input.press('Enter');
    const review = page.locator('.chat-turn-review');
    await review.getByText('2 files changed').waitFor();
    assert.deepEqual(await review.locator('summary').allTextContents(), ['index.html', 'styles.css']);
    assert.equal(await review.locator('.radial-diff-view').count(), 0, 'no diffs built before opening a file');
    await review.locator('summary').filter({ hasText: 'styles.css' }).click();
    await review.getByRole('region', { name: 'Changes in styles.css' }).waitFor();
    const diff = await review.locator('.radial-diff-content').elementHandle();
    await review.locator('summary').filter({ hasText: 'styles.css' }).click();
    const original = await page.locator('.native-chat-message.assistant strong').elementHandle();
    const id = await page.locator('#nativeChatToolbar').getAttribute('data-chat-id');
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
    fs.writeFileSync(resume, 'continue');
    await page.locator('#nativeChatStop').waitFor({ state: 'hidden' });
    assert.equal(await log.getByText('Another paragraph.', { exact: true }).count(), 20);
    assert.ok(Math.abs(await log.evaluate(el => el.scrollTop) - top) < 2);
    assert.equal(await review.count(), 1, 'a response without edits does not inherit previous changes');
    await page.evaluate(() => window.RadialNativeChat.createFor(agentTab(), 'codex'));
    assert.equal(await review.count(), 0);
    await page.evaluate(id => window.RadialNativeChat.select(id!), id);
    await latest.waitFor();
    assert.ok(Math.abs(await log.evaluate(el => el.scrollTop) - top) < 2, 'reopening restores the reader’s position');
    await latest.click();
    await latest.waitFor({ state: 'hidden' });
    assert.ok(await log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 4));
    assert.equal(await input.inputValue(), 'This draft stays here');
    assert.deepEqual(errors, []);
  } finally { await app.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
