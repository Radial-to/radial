import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityLabel, conversationDraft, HistoryCache, visibleGroups } from '../src/renderer/chat/history';
import type { ChatEvent, ChatMessage, ChatSummary } from '../src/shared/radialApi';

const idle = { home: false, state: 'idle' } as const;
function summary(id: string, revision = 1): ChatSummary {
  return { ...idle, id, repoDir: '/' + id, engine: 'codex', title: id, createdAt: 1, updatedAt: 1, revision, threadId: id, approval: null, messageCount: 1 };
}
const user = (id: string): ChatMessage => ({ id, role: 'user', text: id });
const reply = (id: string): ChatMessage => ({ id, role: 'assistant', text: id });
const edit = (id: string): ChatMessage => ({ id, role: 'tool', text: id, status: 'completed', changes: [{ path: id }] });

function update(revision: number, from: number, ...messages: ChatMessage[]): ChatEvent {
  return { ...summary('a', revision), state: 'working', messageCount: from + messages.length, messagePatch: { from, messages } };
}

test('streaming a reply only reads the unchanged history once and leaves saved snapshots alone', () => {
  const cache = new HistoryCache();
  const messages = Array.from({ length: 10000 }, (_, i) => (i % 2 ? reply : user)(String(i)));
  Object.freeze(messages);
  const saved = { ...summary('a'), messages };
  const first = update(2, 9999, reply('first'));
  const live = cache.applyPatch(saved, first)!;
  assert.equal(messages.at(-1)?.text, '9999');
  assert.equal(live.at(-1)?.text, 'first');
  Object.defineProperty(live, 0, { get() { throw new Error('copied the old turns again'); } });
  const working = { ...first, messages: live };
  cache.remember(working);
  const next = update(3, 9999, reply('second'));
  assert.equal(cache.applyPatch(working, next), live);
  assert.equal(live.at(-1)?.text, 'second');
  assert.equal(cache.applyPatch({ ...next, messages: live }, update(4, 10000)), live, 'metadata only');
});

test('a finished stream can be reused without a later turn changing its messages', () => {
  const cache = new HistoryCache();
  const saved = { ...summary('a'), messages: [user('question')] };
  const start = update(2, 1, edit('command'), reply('partial'));
  const live = cache.applyPatch(saved, start)!;
  const done = { ...update(3, 1, reply('complete')), state: 'idle' } as const;
  const final = cache.applyPatch({ ...start, messages: live }, done)!;
  assert.deepEqual(final, [user('question'), reply('complete')], 'a shorter replacement drops the previous tail');
  cache.remember({ ...done, messages: final });
  const reopened = cache.reuse(done)!;
  const next = cache.applyPatch(reopened, update(4, 2, user('another')))!;
  assert.equal(next.length, 3);
  assert.deepEqual(final, [user('question'), reply('complete')]);
});

test('a delayed snapshot cannot supply a stale prefix after a missed tool completion', () => {
  const cache = new HistoryCache();
  const stale = { ...summary('a'), messages: [{ ...edit('tool'), status: 'inProgress' }, reply('partial')] };
  // Revision 2 finished the tool. Revision 3 only includes the assistant row.
  const tail = update(3, 1, reply('complete'));
  assert.equal(cache.applyPatch(stale, tail), undefined);
  assert.equal(cache.applyPatch(stale, update(2, 3, reply('too far'))), undefined);
  const snapshot = update(4, 0, edit('tool'), reply('complete'));
  assert.deepEqual(cache.applyPatch(stale, snapshot), [edit('tool'), reply('complete')]);
  assert.deepEqual(cache.applyPatch(stale, update(5, 0)), []);
});

test('switching between two idle chats reuses messages but takes fresh preview metadata', () => {
  const cache = new HistoryCache();
  const messages = [user('first')];
  cache.remember({ ...summary('a'), messages });
  cache.remember({ ...summary('b'), messages: [user('second')] });
  const a = cache.reuse({ ...summary('a'), previewSelectedAt: 200 })!;
  assert.equal(a.messages, messages);
  assert.equal(a.previewSelectedAt, 200);
  cache.remember(a);
  cache.remember({ ...summary('c'), messages: [user('third')] });
  assert.equal(cache.reuse(summary('a'))?.messages, messages);
  assert.equal(cache.reuse(summary('b')), undefined);
  assert.deepEqual(cache.get('b'), summary('b'), 'the sidebar still has the older conversation');
  assert.deepEqual([...cache.values()].map(s => s.id), ['a', 'b', 'c']);
  cache.delete('a');
  assert.equal(cache.get('a'), undefined);
});

test('a background change invalidates history and a late fetch cannot put the old version back', () => {
  const cache = new HistoryCache();
  const old = { ...summary('a'), messages: [user('old')] };
  cache.remember(old);
  assert.equal(cache.reuse({ ...summary('a'), messageCount: 2 }), undefined);
  assert.equal(cache.reuse({ ...summary('a'), state: 'working' }), undefined);
  assert.equal(cache.reuse(summary('a', 2)), undefined);
  cache.remember(summary('a', 2));
  cache.remember(old);
  assert.equal(cache.get('a')?.revision, 2);
  assert.equal(cache.reuse(summary('a')), undefined);
  assert.equal(cache.reuse(summary('a', 2)), undefined);
  cache.remember({ ...summary('a', 2), messages: [reply('new')] });
  assert.equal(cache.reuse(summary('a', 2))?.messages[0].text, 'new');
});

test('painting the latest page skips old turns and expands back to the reading anchor', () => {
  const messages = Array.from({ length: 10000 }, (_, i) => (i % 2 ? reply : user)(String(i)));
  Object.defineProperty(messages, 0, { get() { throw new Error('visited the beginning of history'); } });
  const last = visibleGroups(messages, idle, 40);
  assert.equal(last.groups.length, 40);
  assert.equal(last.groups[0].key, '9960');
  assert.equal(last.earlier, true);
  const expanded = visibleGroups(messages, idle, 40, '9913');
  assert.equal(expanded.groups.length, 87);
  assert.equal(expanded.groups[0].key, '9913');
  assert.equal(expanded.groups.at(-1)?.key, '9999');
});

test('paging preserves entire tool runs and pairs each review with its own prompt', () => {
  const a = user('a'), b = user('b'), one = edit('one'), two = edit('two'), three = edit('three');
  const messages = [a, one, two, reply('answer'), b, three];
  const page = visibleGroups(messages, idle, 2, 'tools:one');
  assert.deepEqual(page.groups.map(g => g.key), ['tools:one', 'answer', 'review:one', 'b', 'tools:three', 'review:three']);
  assert.deepEqual(page.groups[0].tools, [one, two]);
  assert.deepEqual(page.groups[2].edits, [one, two]);
  assert.equal(page.groups[2].user, a);
  assert.deepEqual(page.groups[5].edits, [three]);
  assert.equal(page.groups[5].user, b);
  assert.equal(visibleGroups(messages, idle, 1, 'review:one').groups[0].key, 'review:one');
  assert.equal(visibleGroups(messages, idle, 1, 'missing').groups[0].key, 'review:three');
  assert.equal(visibleGroups(messages, { ...idle, state: 'working' }, 1).groups[0].key, 'tools:three');
  const home = visibleGroups(messages, { ...idle, home: true }, 40);
  assert.equal(home.groups.some(group => group.edits), false);
  assert.equal(home.earlier, false);
});

test('activity describes a known step without exposing paths, arguments or guessed results', () => {
  const command = (text: string): ChatMessage => ({ id: 'run', role: 'tool', name: 'Terminal', text, status: 'completed' });
  assert.equal(activityLabel([command("/bin/zsh -lc 'cat src/index.html'")]), 'Read index.html');
  assert.equal(activityLabel([command('rg private-query .')]), 'Searched files');
  assert.equal(activityLabel([command('git status --short')]), 'Checked changes');
  assert.equal(activityLabel([command('cat index.html && npm test')]), 'Ran a command');
  assert.equal(activityLabel([{ ...command('npm test'), status: 'failed' }]), 'Ran a command');
  assert.equal(activityLabel([{ ...command(JSON.stringify({ file_path: 'C:\\site\\hero.tsx' })), name: 'Edit' }]), 'Edited hero.tsx');
  assert.equal(activityLabel([command('ls'), { ...command('npm test -- --run'), status: 'inProgress' }]), 'Running tests');
  assert.equal(activityLabel([command('ls'), edit('src/file.ts'), edit('src/file.ts')]), 'Ran 1 command, edited 1 file');
});

test('fork and compact carry only visible conversation text within composer limits', () => {
  const source = [{ ...user('Keep the header'), sourceText: 'private context' }, edit('tool output'), reply('progress'), reply('Done'), user('Check mobile'), reply('Fits')];
  const display = (m: ChatMessage) => m.text;
  const fork = conversationDraft(source, display, false), compact = conversationDraft(source, display, true);
  assert.match(fork, /Keep the header.*progress.*Done.*Check mobile.*Fits/s);
  assert.match(compact, /Keep the header.*Done.*Check mobile.*Fits/s);
  assert.doesNotMatch(compact, /progress/);
  assert.doesNotMatch(fork + compact, /private context|tool output/);
  assert.equal(conversationDraft([edit('tool')], display, true), '');
  const long = [user('first'), reply('a'.repeat(220000)), user('last')];
  assert.ok(conversationDraft(long, display, true).length < 6500);
  const truncated = conversationDraft(long, display, false);
  assert.ok(truncated.length < 161000);
  assert.match(truncated, /truncated.*last/s);
});
