import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { claudeInput, claudeUsage, codexUsage } from '../src/main/chat/usage';
import { NativeChat } from '../src/main/nativeChat';
import type { NativeChatTransport } from '../src/main/nativeChat';
import { tmpDir } from './support/tmp';

test('Codex separates thread totals, last context and unexpired account windows', () => {
  const usage = codexUsage({ total: { totalTokens: 3000, inputTokens: 2800, cachedInputTokens: 1000, outputTokens: 200 },
    last: { totalTokens: 560 }, modelContextWindow: 10000 }, {
    rateLimits: { primary: { usedPercent: 70 } },
    rateLimitsByLimitId: { codex: { primary: { usedPercent: 0, windowDurationMins: 300 }, secondary: { usedPercent: 10, resetsAt: 1 } } },
  });
  assert.deepEqual(usage, { input: 2800, output: 200, total: 3000, cached: 1000, context: 560, capacity: 10000,
    limits: [{ percent: 0, minutes: 300, resetsAt: undefined }] });
  const missing = codexUsage({ last: { totalTokens: null } }, { rateLimits: { primary: { usedPercent: -1 }, secondary: { usedPercent: '40' } } });
  assert.equal(missing.context, undefined);
  assert.deepEqual(missing.limits, []);
});

test('account lookup never opens a thread and a failed lookup keeps local counts', async t => {
  const dir = tmpDir('radial-chat-usage-');
  const calls: string[] = [];
  const transport = { async initialize() { calls.push('initialize'); }, async request(method: string) { calls.push(method); throw new Error('offline'); },
    close() { calls.push('close'); } } as unknown as NativeChatTransport;
  const chat = new NativeChat({ file: path.join(dir, 'chats.json'), context: () => '', emit() {}, transport: () => transport });
  t.after(() => { chat.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const source = chat.create(dir);
  chat.event(source, { method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { totalTokens: 300 } } } });
  assert.equal((await chat.usage(dir, 'codex', source.id, false)).context, 300);
  await assert.rejects(chat.usage(dir, 'claude', source.id), /changed/);
  assert.deepEqual(calls, []);
  assert.equal((await chat.usage(dir, 'codex', source.id)).context, 300);
  assert.deepEqual(calls, ['initialize', 'account/rateLimits/read', 'close']);
  assert.equal(source.threadId, null);
  assert.equal(source.messages.length, 0);
});

test('Claude status reports keep only numbers for the matching session and omit expired limits', t => {
  const dir = tmpDir('radial-chat-status-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const helper = path.join(dir, 'observe.cjs');
  fs.copyFileSync(path.resolve('src/main/chat/observe.cjs'), helper);
  const session = '12345678-1234-1234-1234-123456789abc';
  const reset = Math.ceil(Date.now() / 1000) + 600;
  const input = JSON.stringify({ session_id: session, workspace: 'private', context_window: { total_input_tokens: 1000, context_window_size: 20000 },
    cost: { total_cost_usd: 0.12 }, rate_limits: { five_hour: { used_percentage: 15.5, resets_at: reset, extra: 'private' },
    seven_day: { used_percentage: 10, resets_at: 1 } } });
  assert.equal(execFileSync(process.execPath, [helper, '--usage'], { input, encoding: 'utf8' }), 'Context 5%');
  const data = fs.readFileSync(path.join(dir, 'usage.json'), 'utf8');
  assert.doesNotMatch(data, /private/);
  assert.deepEqual(claudeUsage(JSON.parse(data), 'another', 300), { limits: [], context: 300 });
  const usage = claudeUsage(JSON.parse(data), session);
  assert.equal(usage.cost, 0.12);
  assert.equal(usage.context, 1000);
  assert.deepEqual(usage.limits, [{ percent: 15.5, minutes: 300, resetsAt: reset }]);
  assert.equal(claudeInput({ input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 20 }), 35);
});
