import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { ChatEngine } from '../src/shared/chatPermissions.ts';
import type { ChatSession, ChatView, PtyInfo, RadialApi } from '../src/shared/radialApi.ts';
import { launchApp } from './support/app.ts';

// What the app's window carries that this check reaches (src/renderer/globals.d.ts, types.d.ts).
/** The Home pseudo-tab (renderer.ts homeTab): its folder is known once main answers. */
interface HomeTab { repoDir: string | null }
/** The native chat panel (nativeChat.ts). */
interface NativeChatPanel { enabled(): boolean; createFor(tab: HomeTab, engine?: ChatEngine): Promise<void> }
interface AppWindow extends Window {
  /** termList(null) lists every project's terminals (terminal.list); RadialApi types only a folder. Drop this override once radialApi.ts widens termList to `repoDir?: string | null`. */
  radial: Omit<RadialApi, 'termList'> & { termList(repoDir: string | null): Promise<PtyInfo[]> };
  RadialNativeChat: NativeChatPanel;
  /** Set by this test: how many times a confirmation showed. */
  viewTestConfirmations: number;
}
declare const window: AppWindow;
declare const homeTab: HomeTab;
/** The state file test/fixtures/native-interactive.cjs keeps per session. */
interface FixtureState { engine: 'claude' | 'cursor'; args: string[]; sessionId: string; cwd: string; pid: number; status: 'idle' | 'busy'; draft: string; prompts: string[]; interrupts: number; outputs: string[]; processed: number }
/** A line of the fixture's commands file: print a reply, end the turn, or stream a long one. */
type FixtureCommand = { type: 'output'; text: string } | { type: 'finish' } | { type: 'stream'; seconds?: number; fps?: number; every?: number; size?: number };

for (const { trust, savedChat, cancel, staged = false } of [
  { trust: true, savedChat: false, cancel: false },
  { trust: true, savedChat: true, cancel: false },
  { trust: true, savedChat: true, cancel: false, staged: true },
  { trust: false, savedChat: true, cancel: false },
  { trust: false, savedChat: true, cancel: true },
]) test(`agent start in ${savedChat ? 'saved Chat view' : 'a fresh project'} handles ${staged ? 'folder trust after staging' : trust ? 'folder trust in Chat' : cancel ? 'cancel during startup' : 'cold startup without a question'}`, {
  timeout: 90000, skip: process.platform === 'win32',
}, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'radial-handoff-')));
  const project = path.join(dir, 'Studio'), bin = path.join(dir, 'bin'), profile = path.join(dir, 'profile');
  for (const folder of [project, bin, profile]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(profile, 'radial-store.json'), JSON.stringify({ projectsDir: dir, recents: [], session: { open: [], active: null } }));
  fs.writeFileSync(path.join(project, 'index.html'), '<title>Studio</title><h1>Studio</h1>');
  const fixture = path.resolve('test/fixtures/native-interactive.cjs');
  fs.symlinkSync(fixture, path.join(bin, 'claude'));
  const env = {
    ...process.env, HOME: dir, PATH: bin + path.delimiter + process.env.PATH, RADIAL_URL: '', RADIAL_CLI_SOCK: '',
    RADIAL_USERDATA: profile, CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CURSOR_CONFIG_DIR: path.join(dir, 'cursor'),
    RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLAUDE: fixture, RADIAL_CHAT_TEST_CURSOR: fixture,
    RADIAL_CHAT_TEST_CLI: path.resolve('test/fixtures/codex-shared.cjs'), RADIAL_NATIVE_FIXTURE_TRUST: trust ? '1' : '0',
    RADIAL_NATIVE_FIXTURE_SPLIT: staged ? '1' : '', RADIAL_NATIVE_FIXTURE_WAIT: cancel ? '1' : '0',
    RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1',
  };
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'], env,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await page.waitForFunction(() => window.RadialNativeChat?.enabled() && typeof homeTab !== 'undefined' && homeTab.repoDir);
    await page.locator('#appSplash').waitFor({ state: 'hidden' });
    if (savedChat) await page.evaluate(() => localStorage.setItem('radial.chatView.project', 'chat'));
    const agent = (...args: string[]) => promisify(execFile)('/bin/sh', [
      path.resolve('bin/radial'), 'agent', ...args,
    ], { env, timeout: 45000 });
    const command = agent('start', project, ...(staged ? ['My draft'] : ['Fix the hero', '--submit']), '--engine', 'claude', '--json');
    if (cancel) {
      await page.locator('.native-chat-message.user').filter({ hasText: 'Fix the hero' }).waitFor();
      await page.locator('#nativeChatStop').click();
    }
    const { stdout } = await command;
    const handle = JSON.parse(stdout).id;
    if (staged) assert.match(handle, /^native:/);
    const start = JSON.parse(staged ? (await agent('send', handle, 'Fix the hero', '--json')).stdout : stdout);
    assert.equal(!!start.waiting, trust, 'only a real question reports waiting');
    assert.equal(start.landed, !trust && !cancel);
    const chats = await page.evaluate(dir => window.radial.nativeChatList(dir), project);
    assert.equal(chats.length, 1);
    const [chat] = chats;
    const chatButton = page.locator('[data-chat-view=chat]');
    assert.equal(await chatButton.getAttribute('aria-pressed'), String(savedChat));
    if (trust) {
      assert.ok(chat.nativeQuestion);
      assert.ok(chat.nativePendingPrompt, 'Chat owns the pending task before switching views');
      if (!savedChat) await chatButton.click();
      if (savedChat) {
        const queued = await agent('send', handle, 'Review the layout');
        assert.match(queued.stdout, /Queued in Chat/);
        const hint = queued.stdout.match(/\x60radial agent question ([^\x60]+)\x60/);
        assert.ok(hint, queued.stdout);
        const question = JSON.parse((await agent('question', hint[1], '--json')).stdout);
        assert.equal(question.asking, true);
        assert.equal(question.id, chat.terminalId);
        assert.equal(start.id, chat.terminalId);
        if (staged) assert.equal(await page.locator('#nativeChatInput').inputValue(), 'My draft');
        const stillWaiting = await page.evaluate(id => window.radial.nativeChatGet(id), chat.id);
        assert.ok(stillWaiting.nativeQuestion);
        assert.deepEqual(stillWaiting.queue?.map(m => m.text), ['Review the layout']);
      }
      await page.locator('#nativeChatApproval').getByRole('button', { name: 'Yes, I trust this folder' }).click();
    }
    if (cancel) {
      assert.equal(chat.nativePendingPrompt, null);
      assert.equal(chat.state, 'idle');
      return;
    }
    await page.locator('.native-chat-message.assistant').filter({ hasText: 'Response in progress 1' }).waitFor();
    const state: FixtureState = JSON.parse(fs.readFileSync(path.join(profile, 'native-fixture', chat.threadId + '.state.json'), 'utf8'));
    assert.deepEqual(state.prompts, ['Fix the hero']);
    assert.deepEqual(fs.readdirSync(path.join(profile, 'native-fixture')).filter(name => name.endsWith('.state.json')),
      [chat.threadId + '.state.json'], 'the task starts exactly one CLI even when it asks for trust');
    assert.equal(await page.locator('#nativeChatTerminalNotice').isVisible(), false);
    if (savedChat && !trust) {
      const followUp = async (text: string, ...flags: string[]) => {
        const { stdout } = await promisify(execFile)('/bin/sh', [
          path.resolve('bin/radial'), 'agent', 'send', start.id, text, ...flags, '--json',
        ], { env, timeout: 15000 });
        return JSON.parse(stdout);
      };
      const draft = page.locator('#nativeChatInput');
      await draft.fill('My own draft');
      assert.equal((await followUp('Check the footer', '--no-submit')).landed, true);
      const staged = 'My own draft\n\nCheck the footer';
      assert.equal(await draft.inputValue(), staged);
      const queued = await followUp('Check the logo');
      assert.equal(queued.queued, true);
      assert.equal(queued.landed, false);
      const finish = () => fs.appendFileSync(path.join(profile, 'native-fixture', chat.threadId + '.commands.jsonl'), '{"type":"finish"}\n');
      finish();
      await page.locator('.native-chat-message.assistant').filter({ hasText: 'Response in progress 2' }).waitFor();
      finish();
      await page.locator('#nativeChatStop').waitFor({ state: 'hidden' });
      assert.equal((await followUp('Check the nav')).landed, true);
      await page.locator('.native-chat-message.assistant').filter({ hasText: 'Response in progress 3' }).waitFor();
      const after: FixtureState = JSON.parse(fs.readFileSync(path.join(profile, 'native-fixture', chat.threadId + '.state.json'), 'utf8'));
      assert.deepEqual(after.prompts, ['Fix the hero', 'Check the logo', 'Check the nav']);
      assert.equal(await draft.inputValue(), staged);
      assert.equal(await chatButton.getAttribute('aria-pressed'), 'true');
    }
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

for (const engine of ['claude', 'cursor'] satisfies ChatEngine[]) test(`${engine}: Chat/Terminal switches preserve the live CLI, output and both drafts; only Stop interrupts`, { timeout: 90000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `radial-${engine}-views-`));
  fs.writeFileSync(path.join(dir, 'radial-store.json'), JSON.stringify({ projectsDir: dir, recents: [], session: { open: [], active: null } }));
  const fixture = path.resolve('test/fixtures/native-interactive.cjs');
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CURSOR_CONFIG_DIR: path.join(dir, 'cursor'), RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLAUDE: fixture, RADIAL_CHAT_TEST_CURSOR: fixture, RADIAL_NATIVE_FIXTURE_TRUST: '1', RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1' },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await page.waitForFunction(() => window.RadialNativeChat?.enabled() && typeof homeTab !== 'undefined' && homeTab.repoDir);
    await page.evaluate(engine => window.RadialNativeChat.createFor(homeTab, engine), engine);
    const id = (await page.locator('#nativeChatToolbar').getAttribute('data-chat-id'))!;
    const session = () => page.evaluate(id => window.radial.nativeChatGet(id), id);
    async function waitForSession(predicate: (session: ChatSession) => boolean | undefined) {
      const deadline = Date.now() + 15000;
      let current: ChatSession | undefined;
      while (Date.now() < deadline) { current = await session(); if (predicate(current)) return current; await delay(50); }
      assert.fail('Native session did not reach expected state: ' + JSON.stringify(current));
    }
    await page.locator('#nativeChatInput').fill('Start the native response');
    await page.locator('#nativeChatSend').click();
    if (engine === 'claude') {
      const question = page.locator('#nativeChatApproval');
      await question.getByText(/Accessing workspace/).waitFor();
      assert.equal(await page.locator('#nativeChatWorking').isVisible(), false);
      assert.equal(await page.locator('#nativeChatTerminalNotice').isVisible(), false);
      assert.equal(await page.locator('.native-chat-message.assistant').count(), 0);
      await question.getByRole('button', { name: 'Yes, I trust this folder' }).click();
      await question.waitFor({ state: 'hidden' });
    }
    await page.locator('.native-chat-message.assistant').filter({ hasText: 'Response in progress 1' }).waitFor();
    const initial = await session();
    assert.ok(initial.terminalId, 'Chat starts the real native PTY before switching views');
    const fixtureState = (): FixtureState => JSON.parse(fs.readFileSync(path.join(dir, 'native-fixture', initial.threadId + '.state.json'), 'utf8'));
    assert.equal(fixtureState().prompts.length, 1);
    assert.equal(initial.terminalHasInput, false);
    const command = (value: FixtureCommand) => fs.appendFileSync(path.join(dir, 'native-fixture', initial.threadId + '.commands.jsonl'), JSON.stringify(value) + '\n');
    // Observe any confirmation, including a modal that briefly opens and closes.
    await page.evaluate(() => {
      window.viewTestConfirmations = 0;
      const modal = document.querySelector('#confirmModal')!;
      new MutationObserver(() => { if (modal.getBoundingClientRect().height && getComputedStyle(modal).visibility !== 'hidden') window.viewTestConfirmations++; }).observe(modal, { attributes: true });
    });
    async function view(mode: ChatView) {
      await page.locator(`[data-chat-view="${mode}"]`).click();
      await page.waitForFunction(mode => {
        const button = document.querySelector<HTMLButtonElement>(`[data-chat-view="${mode}"]`)!;
        return button.getAttribute('aria-pressed') === 'true' && !button.disabled;
      }, mode);
      assert.equal(await page.locator('#confirmModal').isVisible(), false);
      const current = await session();
      assert.equal(current.threadId, initial.threadId);
      assert.equal(current.terminalId, initial.terminalId);
      return current;
    }
    const running = await session();
    const pid = fixtureState().pid;
    assert.equal(running.state, 'working');
    assert.ok(running.turnId);
    await page.locator('#nativeChatInput').fill('Unsent GUI draft');
    await view('terminal');
    await page.evaluate(terminalId => window.radial.termInput(terminalId, 'Unsent native draft'), initial.terminalId);
    await waitForSession(current => current.terminalHasInput);
    for (let iteration = 1; iteration <= 3; iteration++) {
      command({ type: 'output', text: `Continued output ${iteration}` });
      await waitForSession(current => current.messages.some(message => message.role === 'assistant' && message.text.includes(`Continued output ${iteration}`)));
      const current = await view('chat');
      assert.equal(current.state, 'working');
      assert.equal(current.turnId, running.turnId);
      assert.equal(await page.locator('#nativeChatInput').inputValue(), 'Unsent GUI draft');
      await page.locator('.native-chat-message.assistant').filter({ hasText: `Continued output ${iteration}` }).waitFor();
      assert.equal(fixtureState().pid, pid);
      assert.equal(fixtureState().interrupts, 0, 'changing views must never send a native interrupt');
      assert.equal(fixtureState().draft, 'Unsent native draft');
      await view('terminal');
    }
    command({ type: 'finish' });
    await waitForSession(current => current.state === 'idle');
    // Submit the retained native input: its appearance in Chat proves the actual
    // CLI draft survived, beyond Radial merely retaining a boolean flag.
    await page.evaluate(terminalId => window.radial.termInput(terminalId, '\r'), initial.terminalId);
    await waitForSession(current => current.messages.some(message => message.role === 'user' && message.text === 'Unsent native draft'));
    await view('chat');
    await page.locator('.native-chat-message.assistant').filter({ hasText: 'Response in progress 2' }).waitFor();
    assert.equal(await page.locator('#nativeChatInput').inputValue(), 'Unsent GUI draft');
    assert.equal(fixtureState().prompts.length, 2);
    assert.ok(fixtureState().prompts[0].startsWith('Start the native response'));
    assert.equal(fixtureState().prompts[1], 'Unsent native draft');
    assert.equal(fixtureState().interrupts, 0);
    await page.locator('#nativeChatStop').click();
    await waitForSession(current => current.state === 'idle');
    assert.equal(fixtureState().interrupts, 1, 'only explicit Stop interrupts the native turn');
    assert.equal(fixtureState().pid, pid, 'Stop leaves the interactive CLI alive');
    const stopped = await session();
    assert.equal(stopped.threadId, initial.threadId);
    assert.equal(stopped.terminalId, initial.terminalId);
    const terminals = await page.evaluate(() => window.radial.termList(null));
    assert.equal(terminals.find(terminal => terminal.id === initial.terminalId)?.alive, true);
    assert.equal(await page.evaluate(() => window.viewTestConfirmations), 0);

    // A real Terminal draft must stay put. A Chat-only user can continue
    // without typing into that CLI, losing either draft or resending anything.
    await view('terminal');
    await page.evaluate(terminalId => window.radial.termInput(terminalId, 'Keep my terminal note'), initial.terminalId);
    await waitForSession(current => current.terminalHasInput);
    await view('chat');
    await page.locator('#nativeChatTerminalNotice').getByRole('button', { name: 'New chat' }).click();
    await page.waitForFunction(id => document.getElementById('nativeChatToolbar')!.dataset.chatId !== id, id);
    assert.equal(await page.locator('#nativeChatInput').inputValue(), 'Unsent GUI draft');
    assert.equal(await page.locator('#nativeChatTerminalNotice').isVisible(), false);
    assert.equal(await page.locator('.native-chat-message').count(), 0);
    assert.equal((await session()).terminalHasInput, true);
    assert.equal(fixtureState().draft, 'Keep my terminal note');
    assert.equal(fixtureState().prompts.length, 2);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Chat can cancel an unsent request behind a Terminal draft and continue without replay', { timeout: 45000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-waiting-draft-'));
  fs.writeFileSync(path.join(dir, 'radial-store.json'), JSON.stringify({ projectsDir: dir, recents: [], session: { open: [], active: null } }));
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: dir, CURSOR_CONFIG_DIR: path.join(dir, 'cursor'),
      RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CURSOR: path.resolve('test/fixtures/native-interactive.cjs'),
      RADIAL_NATIVE_FIXTURE_WAIT: '1', RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1' },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    await page.waitForFunction(() => window.RadialNativeChat?.enabled() && typeof homeTab !== 'undefined' && homeTab.repoDir);
    await page.evaluate(() => window.RadialNativeChat.createFor(homeTab, 'cursor'));
    const id = (await page.locator('#nativeChatToolbar').getAttribute('data-chat-id'))!;
    const input = page.locator('#nativeChatInput');
    await input.fill('Waiting for startup');
    await page.locator('#nativeChatSend').click();
    async function until(predicate: (chat: ChatSession) => boolean) {
      const deadline = Date.now() + 12000;
      do {
        const chat = await page.evaluate(id => window.radial.nativeChatGet(id), id);
        if (predicate(chat)) return chat;
        await delay(50);
      } while (Date.now() < deadline);
      assert.fail('The expected native session state did not arrive');
    }
    const source = await until(chat => !!chat.terminalId && !!chat.nativePendingPrompt);
    const stateFile = path.join(dir, 'native-fixture', source.threadId + '.state.json');
    await until(() => fs.existsSync(stateFile));
    await input.fill('Separate follow-up');
    await page.locator('[data-chat-view=terminal]').click();
    await page.locator('[data-chat-view=terminal][aria-pressed=true]:enabled').waitFor();
    await page.evaluate(terminal => window.radial.termInput(terminal, 'Keep my draft'), source.terminalId!);
    await until(chat => !!chat.terminalHasInput);
    await page.locator('[data-chat-view=chat]').click();
    const notice = page.locator('#nativeChatTerminalNotice');
    await notice.getByRole('button', { name: 'Cancel pending send' }).waitFor();
    assert.equal(await page.locator('#nativeChatWorking').isVisible(), false);
    assert.equal(await page.locator('#nativeChatSend').isDisabled(), true);
    assert.equal(await page.locator('#nativeChatStop').isVisible(), false);
    await notice.getByRole('button', { name: 'Cancel pending send' }).click();
    await notice.getByRole('button', { name: 'New chat' }).click();
    await page.locator('#nativeChatExchange').getByRole('button', { name: 'Add last request' }).click();
    assert.equal(await input.inputValue(), 'Previous request: Waiting for startup\n\nSeparate follow-up');
    const original = await page.evaluate(id => window.radial.nativeChatGet(id), id);
    assert.equal(original.nativePendingPrompt, null);
    assert.equal(original.terminalHasInput, true);
    const state: FixtureState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.draft, 'Keep my draft');
    assert.equal(state.interrupts, 0);
    assert.deepEqual(state.prompts, []);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Claude usage reads the session report while busy and /plan preserves the running CLI', { timeout: 45000, skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radial-claude-usage-'));
  fs.writeFileSync(path.join(dir, 'radial-store.json'), JSON.stringify({ projectsDir: dir, recents: [], session: { open: [], active: null } }));
  const app = await launchApp({
    executablePath: process.env.RADIAL_APP_PATH || path.resolve('node_modules/.bin/electron'),
    args: process.env.RADIAL_APP_PATH ? [] : ['.'],
    env: { ...process.env, RADIAL_USERDATA: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
      RADIAL_CHAT_EXPERIMENT: '1', RADIAL_CHAT_TEST_CLAUDE: path.resolve('test/fixtures/native-interactive.cjs'),
      RADIAL_NATIVE_FIXTURE_USAGE: '1', RADIAL_OPEN: ' ', RADIAL_AUTO_RELOAD: '0', RADIAL_DAEMON_EPHEMERAL: '1' },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    await page.waitForFunction(() => window.RadialNativeChat?.enabled() && typeof homeTab !== 'undefined' && homeTab.repoDir);
    await page.evaluate(() => window.RadialNativeChat.createFor(homeTab, 'claude'));
    const input = page.locator('#nativeChatInput');
    const id = (await page.locator('#nativeChatToolbar').getAttribute('data-chat-id'))!;
    const submit = async (text: string) => { await input.fill(text); await input.press('Enter'); };
    await submit('Review the page');
    await page.locator('.native-chat-message.assistant').filter({hasText:'Response in progress 1'}).waitFor();
    await submit('/usage');
    const usage = page.getByRole('dialog', {name:'Usage'});
    await usage.getByText('80% left').waitFor();
    await usage.getByText('200 of 800 tokens').waitFor();
    await usage.getByText('Estimated API cost').waitFor();
    await usage.getByRole('button', {name:'Done'}).click();
    await submit('/plan');
    await page.locator('#confirmOk').click();
    await page.locator('#nativeChatPermissions[data-mode=plan]').waitFor();
    await page.getByRole('button', {name:'Edit Conversation recap'}).waitFor();
    const original = await page.evaluate(id => window.radial.nativeChatGet(id), id);
    assert.equal(original.state, 'working');
    assert.equal(original.queue?.length || 0, 0);
    const state: FixtureState = JSON.parse(fs.readFileSync(path.join(dir, 'native-fixture', original.threadId + '.state.json'), 'utf8'));
    assert.deepEqual(state.prompts, ['Review the page']);
    assert.equal(state.interrupts, 0);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
