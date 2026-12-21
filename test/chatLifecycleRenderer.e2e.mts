import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { ChatEvent, ChatMessage, ChatResponse, ChatSession, ChatSummary, ChatView } from '../src/shared/radialApi.ts';

interface Fixture {
  calls: string[];
  restore(): void;
  accept(): void;
  reply(): void;
  reject(): void;
  finishStop(): void;
  publish(patch: Partial<ChatSession>): void;
  project(repoDir: string): void;
  select(id: string): Promise<void>;
}
declare const window: Window & { fixture: Fixture };

const first: ChatSession = {
  id: 'pricing', repoDir: '/studio', home: false, engine: 'codex', title: 'Studio site',
  createdAt: 1, updatedAt: 1, revision: 1, state: 'idle', threadId: 'studio-thread',
  viewMode: 'terminal', terminalId: 'studio-terminal', approval: null, messages: [],
};
const second: ChatSession = {
  ...first, id: 'other', repoDir: '/other', title: 'Other site', threadId: 'other-thread',
  viewMode: 'chat', terminalId: null,
};
const previous: ChatSession = {
  ...first, id: 'previous', title: 'Previous chat', threadId: 'previous-thread',
  viewMode: 'chat', terminalId: null, messages: [{ id: 'old', role: 'assistant', text: 'Previous conversation.' }],
};

async function openFixture(page: Page, renderer: string) {
  const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
  const dock = html.slice(html.indexOf('<section class="right-pane" id="rp-terminal">'), html.indexOf('<div id="terminals">'));
  const styles = ['styles.css', 'nativeChat.css', 'workspace.css', 'codex-ui.css', 'vendor/fluid/chat.css'];
  const scripts = ['icons.gen.js', 'chatPermissions.js', 'vendor/chat/content.js', 'chat/responses.js', 'chat/composer.js', 'vendor/fluid/chat.js', 'nativeChat.js'];
  await page.route('http://radial.test/**', async route => {
    const asset = new URL(route.request().url()).pathname;
    if (asset === '/chatPermissions.js') return route.fulfill({ path: 'out/shared/chatPermissions.js' });
    if (asset !== '/') return route.fulfill({ path: path.join(renderer, asset) });
    await route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><meta charset="UTF-8">${styles.map(file => `<link rel="stylesheet" href="${file}">`).join('')}
        <div class="right-dock" style="left:0;width:100%;height:100vh">${dock.replace('class="right-pane"', 'class="right-pane active"')}
          <div id="terminals" aria-label="Terminal fixture"></div></section></div>
        ${scripts.map(file => `<script src="${file}"></script>`).join('')}`,
    });
  });
  await page.addInitScript(({ first, second, previous }) => {
    type Globals = {
      RADIAL_ICONS: Record<string, string>;
      RadialNativeChat: {
        configure(hooks: Record<string, unknown>): Promise<void>;
        refresh(): Promise<void>;
        select(id: string): Promise<void>;
      };
    };
    const app = window as typeof window & Globals;
    const sessions: ChatSession[] = JSON.parse(sessionStorage.getItem('fixture-chats') || 'null') || [first, second, previous];
    const lookup = (id: string) => sessions.find(chat => chat.id === id)!;
    let repoDir = first.repoDir, active = first.id;
    let releaseHistory: () => void;
    const history = new Promise<void>(resolve => { releaseHistory = resolve; });
    let notify: (event: ChatEvent) => void;
    let sendReply: () => void, sendReject: () => void, accept: () => void, stopReply: () => void;
    let messageSequence = Number(sessionStorage.getItem('fixture-send-seq') || '1');
    const calls: string[] = [];
    const summary = ({ messages, ...chat }: ChatSession): ChatSummary => ({ ...chat, messageCount: messages.length });
    function publish(patch: Partial<ChatSession>, id = active) {
      const chat = lookup(id);
      Object.assign(chat, patch, { revision: chat.revision! + 1 });
      sessionStorage.setItem('fixture-chats', JSON.stringify(sessions));
      notify(structuredClone({ ...summary(chat), messagePatch: { from: 0, messages: chat.messages } }));
      return structuredClone(chat);
    }
    Object.assign(window, {
      radial: {
        nativeChatEnabled: async () => true,
        appIsDev: async () => false,
        onNativeChatEvent: (listener: typeof notify) => { notify = listener; },
        nativeChatList: async (dir?: string) => { if (dir) await history; return sessions.filter(chat => !dir || chat.repoDir === dir).map(summary); },
        nativeChatGet: async (id: string) => structuredClone(lookup(id)),
        nativeChatCreate: () => { calls.push('unexpected create'); throw new Error('Unexpected session creation'); },
        nativeChatView: async (id: string, viewMode: ChatView) => {
          calls.push(`view:${id}:${viewMode}`);
          return publish({ viewMode }, id);
        },
        nativeChatSend: (id: string, text: string, displayText: string, attachments: ChatMessage['attachments']) => {
          calls.push(`send:${id}:${text}`);
          sessionStorage.setItem('fixture-send-seq', String(++messageSequence));
          const message = { id: `user-${messageSequence}`, role: 'user' as const, text: displayText, sourceText: text, attachments };
          accept = () => publish({ messages: [...lookup(id).messages, message], state: 'working', turnId: null, error: '', recovery: '' }, id);
          return new Promise<ChatSession>((resolve, reject) => {
            sendReply = () => resolve(structuredClone(lookup(id)));
            sendReject = () => reject(new Error('Could not deliver the message.'));
          });
        },
        nativeChatQueue: async (id: string, text: string, displayText: string, attachments: NonNullable<ChatMessage['attachments']>) => {
          calls.push(`queue:${id}:${text}`);
          return publish({ queue: [{ id: 'queued', text, displayText, attachments }], queuePaused: false }, id);
        },
        nativeChatStop: (id: string) => {
          calls.push(`stop:${id}`);
          return new Promise<ChatSession>(resolve => { stopReply = () => resolve(publish({ state: 'idle', turnId: null, approval: null, queuePaused: true }, id)); });
        },
        nativeChatRespond: async (id: string, response: ChatResponse) => {
          calls.push(`respond:${id}:${response.decision || JSON.stringify(response.answers)}`);
          return publish({ state: 'working', approval: null }, id);
        },
        nativeChatAttach: async ({ name }: { name: string }) => ({ name, path: `/attachments/${name}`, size: 12, mime: 'text/plain' }),
      },
      fixture: {
        calls,
        restore: () => releaseHistory(),
        accept: () => accept(),
        reply: () => sendReply(),
        reject: () => sendReject(),
        finishStop: () => stopReply(),
        publish,
        project: (dir: string) => { repoDir = dir; active = sessions.find(chat => chat.repoDir === dir)!.id; void app.RadialNativeChat.refresh(); },
        select: (id: string) => app.RadialNativeChat.select(id),
      } satisfies Fixture,
    });
    window.addEventListener('DOMContentLoaded', () => {
      const icon = (name: string, size = 16) => (app.RADIAL_ICONS[name] || '').replace('<svg ', `<svg class="ic" width="${size}" height="${size}" `);
      void app.RadialNativeChat.configure({
        context: () => ({ repoDir, home: false, name: repoDir === first.repoDir ? 'Studio site' : 'Other site' }),
        renderRail: () => {}, selectPreview: () => {}, openTerminal: async () => true,
        openContext: async (chat: ChatSession) => { repoDir = chat.repoDir; active = chat.id; return true; },
        icon, providerLogo: () => '', radialLogo: () => '', canPreview: () => false, confirm: async () => true,
        openPreview: () => {}, reviewChanges: () => {},
      });
    });
  }, { first, second, previous });
  await page.goto('http://radial.test/');
}

const output = process.env.RADIAL_CHAT_SCREENSHOTS;
async function capture(page: Page, name: string) {
  if (output) await page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
}

const prompt = 'Change the pricing headline';
const permission: ChatSession['approval'] = {
  id: 'permission', method: 'item/fileChange/requestApproval', params: { reason: 'Update the heading in pricing.html' },
};
const tool: ChatMessage = {
  id: 'change', role: 'tool', name: 'File changes', text: 'pricing.html', status: 'inProgress',
  detail: 'Replaced the pricing heading in the page template. The section and surrounding layout stay in place.',
};
const response: ChatMessage = { id: 'answer', role: 'assistant', text: 'I found the pricing headline.' };
const answer = '**Pricing headline updated** to “Simple plans, clear pricing.”\n\nOpen the preview to see the new heading.';

async function publish(page: Page, patch: Partial<ChatSession>) {
  await page.evaluate(patch => window.fixture.publish(patch), patch);
}

async function startPage(browser: Browser, width: number, renderer = 'out/renderer') {
  const page = await browser.newPage({ viewport: { width, height: 720 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  await openFixture(page, renderer);
  return page;
}

function components(page: Page) {
  return {
    input: page.getByRole('textbox', { name: 'Message', exact: true }),
    log: page.getByRole('log'),
    working: page.locator('#nativeChatWorking'),
    status: page.locator('#nativeChatStatus'),
    chat: page.getByRole('button', { name: 'Chat', exact: true }),
    terminal: page.getByRole('button', { name: 'Terminal', exact: true }),
    stop: page.getByRole('button', { name: 'Stop', exact: true }),
  };
}

test('shipped Fluid Chat acknowledges delivery, follows work and keeps recovery in the original session', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.RADIAL_CHROMIUM_PATH });
  try {
    for (const width of [440, 290]) {
      const page = await startPage(browser, width);
      const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
      const { input, log, working, status, chat, terminal, stop } = components(page);
      await working.getByText('Opening conversation…', { exact: true }).waitFor();
      assert.equal(await page.getByText('What are we working on?').isVisible(), false);
      await page.evaluate(() => window.fixture.restore());
      await page.waitForFunction(() => document.querySelector('[data-chat-view="terminal"]')?.getAttribute('aria-pressed') === 'true');
      await chat.click();
      await page.getByText('What are we working on?').waitFor();
      assert.equal(await chat.innerText(), 'Chat');

      await input.fill(prompt);
      await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
      await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
      assert.equal(await log.getByText(prompt, { exact: true }).count(), 0);
      await input.press('Shift+Enter');
      assert.equal(await input.inputValue(), prompt + '\n');
      await input.press('Enter');
      await input.dispatchEvent('keydown', { key: 'Enter', repeat: true });
      await working.getByText('Sending…', { exact: true }).waitFor();
      assert.equal(await log.getByText(prompt, { exact: true }).count(), 1);
      assert.equal(await input.evaluate(el => el === document.activeElement), true);
      assert.equal(await stop.isVisible(), false);
      await capture(page, `after-${width}-sending`);

      await page.evaluate(() => window.fixture.accept());
      await working.getByText('Waiting for the agent…', { exact: true }).waitFor();
      assert.equal(await log.getByText(prompt, { exact: true }).count(), 1);
      await capture(page, `after-${width}-waiting`);
      await publish(page, { turnId: 'turn-1' });
      await page.evaluate(() => window.fixture.reply());
      await working.getByText('Working…', { exact: true }).waitFor();
      await capture(page, `after-${width}-working`);
      assert.equal(await working.locator('span').evaluate(el => getComputedStyle(el).animationName), 'none');
      const user: ChatMessage = { id: 'user-2', role: 'user', text: prompt };
      await publish(page, { messages: [user, tool], state: 'approval', approval: permission });
      await page.getByText('Waiting for your response', { exact: true }).waitFor();
      await capture(page, `after-${width}-permission`);
      await page.getByRole('button', { name: 'Allow once' }).click();
      await publish(page, { messages: [user, { ...tool, status: 'completed', changes: [{ path: 'pricing.html', diff: '' }] }, response] });
      await log.getByText(response.text).waitFor();
      await capture(page, `after-${width}-partial`);
      assert.equal(await log.getByRole('button', { name: 'Review changes' }).isVisible(), false, 'an answer alone has no change action');

      await publish(page, { state: 'approval', approval: {
        id: 'choice', method: 'item/tool/requestUserInput', params: { questions: [
          { id: 'style', question: 'Which headline style?', optionsOnly: true, options: [{ label: 'Concise' }, { label: 'Descriptive' }] },
        ] },
      } });
      await page.getByRole('radio', { name: 'Concise' }).click();
      await page.waitForFunction(() => window.fixture.calls.includes('respond:pricing:{"style":["Concise"]}'));

      await input.fill('Keep this before switching');
      await page.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Fixture note') });
      await page.getByText('notes.txt', { exact: true }).waitFor();
      await terminal.click();
      const updatedResponse = { ...response, text: response.text + ' I’m updating the page template.' };
      await publish(page, { messages: [user, { ...tool, status: 'completed', changes: [{ path: 'pricing.html', diff: '' }] }, updatedResponse] });
      await chat.click();
      await log.getByText(updatedResponse.text, { exact: true }).waitFor();
      assert.equal(await input.inputValue(), 'Keep this before switching');
      await page.getByText('notes.txt', { exact: true }).waitFor();
      assert.equal(await input.evaluate(el => el === document.activeElement), true);
      assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.startsWith('send:') || call.startsWith('unexpected')).length), 1);
      await publish(page, { messages: [user, { ...tool, status: 'completed', changes: [{ path: 'pricing.html', diff: '' }] }, { ...response, text: answer }], state: 'idle', turnId: null });
      await log.getByText('Pricing headline updated', { exact: true }).waitFor();
      await log.getByRole('button', { name: /^1 step/ }).click();
      await log.locator('.native-chat-tool summary').click();
      const review = log.getByRole('button', { name: 'Review changes' });
      await review.scrollIntoViewIfNeeded();
      assert.equal(await log.locator('.native-chat-tool pre').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      await capture(page, `after-${width}-complete`);
      assert.equal(await page.locator('#rp-terminal').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);

      await page.evaluate(() => window.fixture.select('previous'));
      assert.equal(await input.inputValue(), '');
      await log.getByText('Previous conversation.').waitFor();
      await page.evaluate(() => window.fixture.project('/other'));
      await page.waitForFunction(() => document.querySelector('#nativeChatToolbar')?.getAttribute('data-chat-id') === 'other');
      assert.equal(await input.inputValue(), '');
      await page.evaluate(() => window.fixture.select('pricing'));
      assert.equal(await input.inputValue(), 'Keep this before switching');
      await page.getByText('notes.txt', { exact: true }).waitFor();

      await input.fill('  Try another headline  ');
      await input.press('Enter');
      await working.getByText('Sending…', { exact: true }).waitFor();
      await page.waitForFunction(() => window.fixture.calls.includes('send:pricing:Try another headline'));
      await page.evaluate(() => window.fixture.reject());
      await status.getByText('Could not deliver the message.').waitFor();
      assert.equal(await input.inputValue(), '  Try another headline  ');
      await page.getByText('notes.txt', { exact: true }).waitFor();
      assert.equal(await stop.isVisible(), false);
      await capture(page, `after-${width}-send-failed`);

      await input.press('Enter');
      await page.waitForFunction(() => window.fixture.calls.filter(call => call === 'send:pricing:Try another headline').length === 2);
      await page.evaluate(() => window.fixture.accept());
      await publish(page, { turnId: 'turn-2' });
      await page.evaluate(() => window.fixture.reply());
      await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>('#nativeChatInput')!.readOnly);
      await input.fill('Queue this follow-up');
      await input.press('Enter');
      await page.getByText('Queued for after this response', { exact: true }).waitFor();
      await stop.click();
      await working.getByText('Stopping…', { exact: true }).waitFor();
      await page.evaluate(() => window.fixture.finishStop());
      await status.getByText('Response stopped', { exact: true }).waitFor();
      await page.getByText('Queued messages · paused', { exact: true }).waitFor();
      await capture(page, `after-${width}-stopped`);

      await publish(page, { state: 'error', error: 'Provider request ID', unsupportedRequest: 'fixture/unsupported' });
      const recovery = page.locator('#nativeChatRecovery');
      await recovery.getByText('This request needs Terminal.', { exact: false }).waitFor();
      assert.equal(await recovery.getByRole('button', { name: 'Retry last message' }).isVisible(), false);
      await recovery.getByRole('button', { name: 'Open Terminal' }).click();
      await chat.click();
      await publish(page, { engine: 'cursor', state: 'working', unsupportedRequest: null, error: '', nativeInputNotice: 'The CLI needs your input in Terminal.' });
      await page.locator('#nativeChatTerminalNotice').getByText('The CLI needs your input in Terminal.').waitFor();
      assert.equal(await working.isVisible(), false);
      await publish(page, { engine: 'codex', nativeInputNotice: '' });
      await publish(page, { state: 'idle', unsupportedRequest: null, error: '', recovery: 'Radial closed before this turn finished.' });
      await page.reload();
      await page.evaluate(() => window.fixture.restore());
      await recovery.getByText('Radial closed before this turn finished.').waitFor();
      assert.equal(await chat.getAttribute('aria-pressed'), 'true');
      assert.equal(await log.getByText('Pricing headline updated', { exact: true }).isVisible(), true);
      assert.deepEqual(await page.evaluate(() => window.fixture.calls.filter(call => call.startsWith('send:') || call.startsWith('unexpected'))), []);
      await recovery.getByRole('button', { name: 'Retry last message' }).click();
      await page.waitForFunction(() => window.fixture.calls.includes('send:pricing:Try another headline'));
      await page.evaluate(() => { window.fixture.accept(); window.fixture.reply(); });
      await working.getByText('Waiting for the agent…', { exact: true }).waitFor();

      const longText = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}. Notes on the pricing page and headline layout.`).join('\n\n');
      await publish(page, { turnId: 'turn-3', messages: [user, { ...response, text: longText }], state: 'working' });
      await log.getByText('Paragraph 30.', { exact: false }).waitFor();
      await log.evaluate(el => { el.scrollTop = 100; });
      const jump = page.getByRole('button', { name: 'Jump to latest' });
      await jump.waitFor();
      await publish(page, { messages: [user, { ...response, text: longText + '\n\nNew streamed paragraph.' }] });
      await log.getByText('New streamed paragraph.').waitFor();
      assert.equal(await log.evaluate(el => el.scrollTop), 100);
      await page.setViewportSize({ width: width === 440 ? 290 : 440, height: 720 });
      assert.equal(await page.locator('#rp-terminal').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      await jump.click();
      assert.ok(await log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 2));

      await publish(page, { state: 'idle', turnId: null });
      await input.fill('Keep the accepted prompt in history');
      await input.press('Enter');
      await page.waitForFunction(() => window.fixture.calls.includes('send:pricing:Keep the accepted prompt in history'));
      await page.evaluate(() => window.fixture.accept());
      await publish(page, { state: 'error', error: 'The provider could not start this turn.' });
      await page.evaluate(() => window.fixture.reply());
      await recovery.getByText('The provider could not start this turn.').waitFor();
      assert.equal(await log.getByText('Keep the accepted prompt in history', { exact: true }).count(), 1);
      assert.equal(await input.inputValue(), '');
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});
