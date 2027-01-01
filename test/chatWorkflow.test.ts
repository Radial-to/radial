import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NativeChatInput, NativeChatItem, NativeChatOptions, NativeChatTransport } from '../src/main/nativeChat';
import type { ChatFileDescription } from '../src/main/chat/resources';
import type { ChatAttachmentUpload } from '../src/shared/radialApi';
import type { Call, FakeTransport, SentParams, SentRequest } from './support/nativeChat';
import { tmpDir } from './support/tmp';
const fs = require('fs') as typeof import('fs'), os = require('os') as typeof import('os'), path = require('path') as typeof import('path');
const { NativeChat, itemMessage } = require('../src/main/nativeChat') as typeof import('../src/main/nativeChat');
/** A turn/start request, whose params carry the prompt. */
interface TurnRequest extends SentRequest { method: 'turn/start'; params: SentParams & { input: NativeChatInput[] } }
/** A prompt's text. */
type TextPart = Extract<NativeChatInput, { type: 'text' }>;
/** An image attached to a prompt. */
type ImagePart = Extract<NativeChatInput, { type: 'localImage' }>;
function fixture(initialize: () => Promise<void> = async () => {}) {
  const dir = tmpDir('radial-chat-workflow-'), calls: Call[] = [];
  const options: NativeChatOptions = { file: path.join(dir, 'chats.json'), context: () => '', emit() {}, transport: () => ({ initialize, close() {}, write: value => calls.push(value), request: async (method, params) => { calls.push({ method, params }); return method.startsWith('thread/') ? { thread: { id: 'thread' } } : { turn: { id: 'turn-' + calls.length } }; } }) as FakeTransport<'initialize' | 'close' | 'write'> as NativeChatTransport };
  const chat = new NativeChat(options); return { dir, calls, chat, options, cleanup() { chat.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 160));
for (const engine of ['codex', 'cursor'] as const) {
  test(`reattaching an empty ${engine} chat clears its parked state without starting a thread`, async () => {
    const f = fixture();
    try {
      const s = f.chat.create(f.dir, false, engine);
      if (engine === 'cursor') s.threadId = 'pending-cursor';
      f.chat.park(s);
      assert.ok(s.parkedAt);
      await f.chat.connect(s, true);
      assert.equal(s.parkedAt, undefined);
      assert.equal(s.threadId, engine === 'cursor' ? 'pending-cursor' : null);
      assert.ok(!f.calls.some(c => c.method?.startsWith('thread/')));
    } finally { f.cleanup(); }
  });
}
test('resuming a parked Codex conversation in Chat clears the parked marker without a terminal', async () => {
  const f = fixture();
  try {
    const s = f.chat.create(f.dir);
    await f.chat.connect(s);
    f.chat.park(s);
    assert.ok(s.parkedAt);
    await f.chat.send(s.id, 'Review the navigation');
    assert.equal(s.state, 'working');
    assert.equal(s.terminalId, null);
    assert.equal(s.parkedAt, undefined);
  } finally { f.cleanup(); }
});
for (const reason of ['startup failure', 'disconnect', 'Stop during startup', 'restart'] as const) {
  test(`the next Terminal prompt stays distinct after ${reason}`, async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const f = fixture(async () => {
      if (reason === 'startup failure') throw new Error('CLI unavailable');
      if (reason === 'Stop during startup') await pending;
    });
    let chat = f.chat;
    try {
      const { id } = chat.create(f.dir);
      const sending = chat.send(id, 'First');
      if (reason === 'Stop during startup') {
        await new Promise(resolve => setImmediate(resolve));
        await chat.stop(id);
        release();
      }
      await sending;
      if (reason === 'disconnect') chat.event(chat.get(id), { method: 'transport/error', params: { message: 'Disconnected' } });
      if (reason === 'restart') { chat.close(); chat = new NativeChat(f.options); await chat.restoring; }
      const s = chat.get(id);
      chat.event(s, { method: 'item/completed', params: { item: { type: 'userMessage', id: 'typed', content: [{ type: 'text', text: 'Typed in Terminal' }] } } });
      assert.deepEqual(s.messages.map(m => m.text), ['First', 'Typed in Terminal']);
      assert.equal(s.messages[0].cliId, undefined);
    } finally { if (chat !== f.chat) chat.close(); f.cleanup(); }
  });
}

test('queued follow-ups run only after successful completion, pause on Stop, and survive restart paused', async () => {
  const f = fixture();
  try {
    const s = f.chat.create(f.dir); await f.chat.send(s.id, 'First');
    f.chat.enqueue(s.id, 'Second'); f.chat.enqueue(s.id, 'Third');
    assert.equal(s.messages.length, 1);
    f.chat.event(s, { method: 'turn/completed', params: { turn: { id: s.turnId, status: 'completed' } } });
    await tick(); assert.deepEqual(s.messages.filter(m => m.role === 'user').map(m => m.text), ['First', 'Second']);
    await f.chat.stop(s.id); await tick(); assert.equal(s.messages.length, 2); assert.equal(s.queue!.length, 1); // Third is still queued
    f.chat.close(); const loaded = new NativeChat(f.options); const resumed = loaded.get(s.id);
    assert.equal(resumed.queuePaused, true); assert.equal(resumed.queue![0].text, 'Third'); await tick(); assert.equal(resumed.messages.length, 2);
    loaded.resumeQueue(s.id); await tick(); assert.equal(resumed.messages.at(-1)!.text, 'Third'); loaded.close();
  } finally { f.cleanup(); }
});
function queueTick(t: import('node:test').TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return async () => {
    t.mock.timers.tick(100);
    await new Promise(resolve => setImmediate(resolve));
  };
}

for (const failure of ['transport', 'terminal'] as const) test(`retry after a ${failure} exit leaves earlier follow-ups paused until Resume`, async t => {
  const dispatch = queueTick(t);
  const f = fixture();
  try {
    const s = f.chat.create(f.dir);
    await f.chat.send(s.id, 'First');
    f.chat.enqueue(s.id, 'Only after review');
    if (failure === 'terminal') {
      s.nativeTerminal = true;
      s.terminalId = 'test-terminal';
      f.chat.terminalExited(s.terminalId);
    } else f.chat.event(s, { method: 'transport/error', params: { message: 'CLI stopped' } });
    assert.equal(s.state, 'error');
    await f.chat.send(s.id, 'Retry');
    f.chat.event(s, { method: 'turn/completed', params: { turn: { id: s.turnId, status: 'completed' } } });
    await dispatch();
    assert.deepEqual(s.messages.map(m => m.text), ['First', 'Retry']);
    assert.equal(s.queuePaused, true);
    f.chat.resumeQueue(s.id);
    await dispatch();
    assert.deepEqual(s.messages.map(m => m.text), ['First', 'Retry', 'Only after review']);
  } finally { f.cleanup(); }
});

test('Resume after reopening a failed chat sends only the queued follow-up', async t => {
  const dispatch = queueTick(t);
  const f = fixture();
  try {
    const s = f.chat.create(f.dir);
    await f.chat.send(s.id, 'First');
    f.chat.enqueue(s.id, 'Next');
    f.chat.event(s, { method: 'turn/completed', params: { turn: { id: s.turnId, status: 'failed', error: { message: 'Failed turn' } } } });
    f.chat.close();
    const reopened = new NativeChat(f.options);
    try {
      const saved = reopened.get(s.id);
      assert.equal(saved.queuePaused, true);
      assert.equal(saved.error, 'Failed turn');
      const send = t.mock.method(reopened, 'send');
      reopened.resumeQueue(s.id);
      await dispatch();
      // The timer starts the send, but it may still be waiting for chat restore.
      assert.equal(send.mock.callCount(), 1);
      await send.mock.calls[0].result;
      const turns = f.calls.filter((c): c is TurnRequest => c.method === 'turn/start');
      assert.deepEqual(turns.map(turn => turn.params.input.find(part => part.type === 'text')?.text), ['First', 'Next']);
      assert.deepEqual(saved.messages.map(m => m.text), ['First', 'Next']);
      assert.equal(saved.error, '');
      assert.equal(saved.queue?.length, 0);
    } finally { reopened.close(); }
  } finally { f.cleanup(); }
});

test('Resume rechecks missing files and keeps the rest of the queue in order', async t => {
  const dispatch = queueTick(t);
  const f = fixture();
  try {
    const s = f.chat.create(f.dir);
    const file = path.join(f.dir, 'notes.txt');
    fs.writeFileSync(file, 'Notes');
    f.chat.enqueue(s.id, 'Review notes', 'Review notes', [{ path: file }]);
    f.chat.enqueue(s.id, 'Next');
    fs.unlinkSync(file);
    await dispatch();
    assert.equal(s.queuePaused, true);
    assert.ok(!s.error, 'a missing attachment is not a failed provider turn');
    assert.equal(s.queueError?.id, s.queue?.[0].id);
    assert.match(s.queueError!.message, /notes\.txt/);
    assert.deepEqual(s.queue?.map(item => item.text), ['Review notes', 'Next']);
    f.chat.resumeQueue(s.id);
    await dispatch();
    assert.equal(s.queuePaused, true, 'still missing, offer Resume again');
    assert.equal(f.calls.length, 0);
    fs.writeFileSync(file, 'Restored');
    f.chat.resumeQueue(s.id);
    await dispatch();
    assert.deepEqual(s.messages.map(m => m.text), ['Review notes']);
    assert.equal(s.queueError, undefined);
    assert.equal(s.messages[0].attachments?.[0].name, 'notes.txt');
    assert.deepEqual(s.queue?.map(item => item.text), ['Next']);
  } finally { f.cleanup(); }
});

test('a failed local startup preserves the accepted prompt and pauses later work', async () => {
  let fail!: (reason: Error) => void;
  const f = fixture(() => new Promise<void>((_, reject) => { fail = reject; }));
  try {
    const s = f.chat.create(f.dir);
    const submit = (text: string) => f.chat.send(s.id, text, text, [], 'composer');
    await submit('Adjust spacing');
    await submit('Check narrow windows');
    assert.equal(s.state, 'working');
    fail(new Error('Agent failed to start'));
    await tick();
    assert.equal(s.state, 'error');
    assert.equal(s.error, 'Agent failed to start');
    assert.equal(s.queuePaused, true);
    assert.deepEqual(s.messages.map(m => m.text), ['Adjust spacing']);
    assert.deepEqual(s.queue?.map(m => m.text), ['Check narrow windows']);
    assert.equal(f.calls.length, 0);
  } finally { f.cleanup(); }
});
test('quick edits queue during startup and keep their place between turns', async () => {
  const f = fixture();
  try {
    const s = f.chat.create(f.dir);
    const quick = (text: string) => f.chat.send(s.id, 'Selected #hero\n' + text, text, [], 'queueIfBusy');
    const [direct, queued] = await Promise.all([quick('First'), quick('Second')]);
    assert.equal(queued.queued, true);
    assert.equal(direct.queued, undefined, 'a queued receipt belongs only to that request');
    assert.deepEqual(s.messages.map(m => m.text), ['First']);
    assert.deepEqual(s.queue?.map(m => m.displayText), ['Second']);
    await assert.rejects(f.chat.send(s.id, 'Direct send'), /Wait for this turn/);
    f.chat.event(s, { method: 'turn/completed', params: { turn: { id: s.turnId, status: 'completed' } } });
    await quick('Third');
    assert.deepEqual(s.queue?.map(m => m.displayText), ['Second', 'Third']);
    await tick();
    assert.deepEqual(s.messages.map(m => m.sourceText), ['Selected #hero\nFirst', 'Selected #hero\nSecond']);
    f.chat.event(s, { method: 'turn/completed', params: { turn: { id: s.turnId, status: 'failed' } } });
    assert.equal(s.queuePaused, true, 'failure without an error message pauses the queue');
    assert.equal((await quick('New request')).queued, undefined, 'a paused queue does not make an immediate send queued');
    await quick('Fourth');
    assert.equal(s.queuePaused, true, 'adding to a paused queue does not release earlier work');
    assert.deepEqual(s.queue?.map(m => m.displayText), ['Third', 'Fourth']);
    f.chat.event(s, { method: 'turn/completed', params: { turn: { id: s.turnId, status: 'completed' } } });
    await tick();
    assert.equal(s.messages.length, 3);
  } finally { f.cleanup(); }
});
test('attachments reach the provider and display metadata without storing base64 in history', async () => {
  const f = fixture();
  try {
    const s = f.chat.create(f.dir), attachment = f.chat.resources.import({ name: 'reference.png', bytes: [1,2,3] });
    await f.chat.send(s.id, 'Review', 'Review', [attachment]);
    const start = f.calls.find((c): c is TurnRequest => c.method === 'turn/start')!; // send started the turn
    assert.equal(start.params.input[1].type, 'localImage'); assert.equal((start.params.input[1] as ImagePart).path, fs.realpathSync(attachment.path));
    assert.match((start.params.input[0] as TextPart).text, /Attached files/); assert.equal(s.messages[0].text, 'Review'); assert.equal((s.messages[0].attachments![0] as ChatFileDescription).src, undefined); // the prompt's text comes first; the stored attachment, read as describe() answers one, has no image data
  } finally { f.cleanup(); }
});
test('structured questions preserve multiple choices and validate missing answers', async () => {
  const f = fixture();
  try {
    const s = f.chat.create(f.dir); await f.chat.send(s.id, 'Ask');
    f.chat.requestFromCli(s, { id: 'q', method: 'item/tool/requestUserInput', params: { questions: [{ id: 'colors', multiSelect: true }] } });
    assert.throws(() => f.chat.respond(s.id, { requestId: 'q', answers: {} }), /Answer each/);
    f.chat.respond(s.id, { requestId: 'q', answers: { colors: ['Green','Blue'] } });
    assert.deepEqual(f.calls.at(-1)!.result!.answers!.colors.answers, ['Green','Blue']); // respond just wrote the answers
  } finally { f.cleanup(); }
});
test('unrecognized activity stays visible, private reasoning stays excluded, and interrupted sessions explain recovery', async () => {
  assert.equal(itemMessage({ id: 'custom', type: 'customTool', data: { status: 'done' } } as NativeChatItem)!.name, 'custom Tool'); // an item of a type Radial doesn't know, with fields of its own; itemMessage shows it as activity
  assert.equal(itemMessage({ id: 'reasoning', type: 'reasoning', text: 'hidden' }), null);
  const f = fixture();
  try { const s = f.chat.create(f.dir); await f.chat.send(s.id, 'Work'); f.chat.close(); const loaded = new NativeChat(f.options); assert.match(loaded.get(s.id).recovery!, /closed before/); loaded.close(); } finally { f.cleanup(); } // loading a chat closed mid-turn sets recovery
});

test('PDFs stay file context while images are sent through the image channel', async () => {
  const f = fixture();
  try {
    const s = f.chat.create(f.dir), pdf = f.chat.resources.import({ name: 'reference.pdf', bytes: Buffer.from('%PDF') }), image = f.chat.resources.import({ name: 'reference.png', bytes: [1,2,3] });
    await f.chat.send(s.id, 'Review files', 'Review files', [pdf, image]);
    const input = f.calls.find((c): c is TurnRequest => c.method === 'turn/start')!.params.input; // send started the turn
    assert.deepEqual(input.filter((part): part is ImagePart => part.type === 'localImage').map(part => part.path), [fs.realpathSync(image.path)]);
    assert.match((input[0] as TextPart).text, /reference.pdf/); // the prompt's text comes first
    assert.equal(s.messages[0].attachments![0].mime, 'application/pdf');
    assert.equal((s.messages[0].attachments![0] as Partial<ChatAttachmentUpload>).bytes, undefined); // the stored attachment, read as an upload, kept no bytes
  } finally { f.cleanup(); }
});
test('queue reorder preserves entries and paused state, rejects stale orders, and dispatches the new first item', async () => {
  const f = fixture();
  try {
    const s = f.chat.create(f.dir); await f.chat.send(s.id, 'First');
    f.chat.enqueue(s.id, 'Second'); f.chat.enqueue(s.id, 'Third'); f.chat.enqueue(s.id, 'Fourth');
    const [second, third, fourth] = s.queue!; // enqueue made the queue
    await f.chat.stop(s.id);
    f.chat.reorderQueue(s.id, [fourth.id, second.id, third.id]);
    assert.equal(s.queuePaused, true);
    assert.deepEqual(s.queue!.map(item => item.text), ['Fourth', 'Second', 'Third']);
    assert.throws(() => f.chat.reorderQueue(s.id, [fourth.id, second.id, second.id]), /queue changed/);
    assert.throws(() => f.chat.reorderQueue(s.id, [second.id]), /queue changed/);
    assert.deepEqual(s.queue!.map(item => item.id), [fourth.id, second.id, third.id]);
    f.chat.resumeQueue(s.id); await tick();
    assert.equal(s.messages.filter(item => item.role === 'user').at(-1)!.text, 'Fourth');
    assert.throws(() => f.chat.reorderQueue(s.id, [fourth.id, second.id, third.id]), /queue changed/);
    assert.throws(() => f.chat.removeQueued(s.id, fourth.id), /already left/);
    assert.deepEqual(s.queue!.map(item => item.text), ['Second', 'Third']);
  } finally { f.cleanup(); }
});
