import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HistoryCache, visibleGroups } from '../src/renderer/chat/history';
import type { ChatMessage, ChatSummary } from '../src/shared/radialApi';

const idle = { home: false, state: 'idle' } as const;
function summary(id: string, revision = 1): ChatSummary {
  return { ...idle, id, repoDir: '/' + id, engine: 'codex', title: id, createdAt: 1, updatedAt: 1, revision, threadId: id, approval: null, messageCount: 1 };
}
const user = (id: string): ChatMessage => ({ id, role: 'user', text: id });
const reply = (id: string): ChatMessage => ({ id, role: 'assistant', text: id });
const edit = (id: string): ChatMessage => ({ id, role: 'tool', text: id, status: 'completed', changes: [{ path: id }] });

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
