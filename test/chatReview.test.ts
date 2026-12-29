import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reverseEdit, undoChatEdit } from '../src/main/chat/review';
import type { ChatMessage } from '../src/shared/radialApi';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './support/tmp';

const diff = '@@ -2 +2 @@\n-old\n+new\n';
test('undo touches only the reported hunks and preserves CRLF and the final newline', () => {
  assert.equal(reverseEdit('other\r\nnew\r\nstill here\r\n', diff), 'other\r\nold\r\nstill here\r\n');
  assert.equal(reverseEdit('other\nnew\nx\ny', diff + '@@ -4 +4 @@\n-a\n+y\n'), 'other\nold\nx\na');
  assert.throws(() => reverseEdit('new\nchanged\n', diff), /changed/);
  assert.throws(() => reverseEdit('new', '@@ -1 +0,0 @@\n-old\n'));
  assert.throws(() => reverseEdit('other\nnew', diff + '@@ -3 +3 @@\n-a\n+b\n'));
});

test('undo refuses unrelated references, linked files and work modified after the response', () => {
  const root = tmpDir('chat-review-'), dir = path.join(root, 'site');
  fs.mkdirSync(dir);
  const target = path.join(root, 'notes.md');
  fs.writeFileSync(target, 'other\nnew\n');
  fs.symlinkSync(target, path.join(dir, 'linked.md'));
  fs.writeFileSync(path.join(dir, 'index.html'), 'other\nchanged\n');
  const change = (name: string): ChatMessage => ({ role: 'tool', id: 'one', text: '', status: 'completed', changes: [{ path: name, diff }] });
  for (const name of ['../notes.md', 'linked.md', 'index.html']) assert.throws(() => undoChatEdit(dir, change(name), name));
  assert.throws(() => undoChatEdit(dir, change('style.css'), 'index.html'));
  assert.equal(fs.readFileSync(target,'utf8'), 'other\nnew\n');
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'),'utf8'), 'other\nchanged\n');
});
