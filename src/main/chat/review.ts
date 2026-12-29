import fs from 'fs';
import path from 'path';
import { parsePatch } from 'diff';
import { within } from './resources';
import { applyRecord } from '../editHistory';
import type { FileEdit } from '../editHistory';
import type { ChatMessage } from '../../shared/radialApi';

// Never search for a near match or reset the project to a Git revision. Only
// replace the exact lines this tool wrote, at the positions in its patch.
export function reverseEdit(source: string, patch: string): string {
  if (!patch || patch.length > 512000 || source.includes('\0') || source.includes('\ufffd')) throw new Error('This change needs manual review.');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  if (eol === '\r\n' && /(^|[^\r])\n/.test(source)) throw new Error('This file has mixed line endings.');
  const parsed = parsePatch(patch.replaceAll('\r\n', '\n'));
  if (parsed.length !== 1 || !parsed[0].hunks.length || /^(?:new file mode|deleted file mode|rename (?:from|to)|(?:---|\+\+\+) \/dev\/null)/m.test(patch)) throw new Error('Only edits to existing files can be undone here.');
  const lines = source.split(eol);
  const out: string[] = [];
  let cursor = 0;
  for (const hunk of parsed[0].hunks) {
    const start = hunk.newStart - 1;
    const before: string[] = [], after: string[] = [];
    for (const line of hunk.lines) {
      if (![' ', '-', '+'].includes(line[0])) throw new Error('Review this patch manually.');
      if (line[0] !== '+') before.push(line.slice(1));
      if (line[0] !== '-') after.push(line.slice(1));
    }
    if (!after.length || !before.length || !hunk.lines.some(l => l.startsWith('+')) || start < cursor || after.length !== hunk.newLines || before.length !== hunk.oldLines) throw new Error('This patch needs more context to undo safely.');
    if (after.some((line, i) => lines[start + i] !== line)) throw new Error('These lines have changed since this edit. Your file was left alone.');
    for (; cursor < start; cursor++) out.push(lines[cursor]);
    for (const line of before) out.push(line);
    cursor += after.length;
  }
  return out.concat(lines.slice(cursor)).join(eol);
}

export function undoChatEdit(repoDir: string, message: ChatMessage, name: string): FileEdit {
  const changes = message.changes?.filter(c => c.path === name);
  if (message.role !== 'tool' || message.status !== 'completed' || changes?.length !== 1 || !changes[0].diff) throw new Error('No completed edit was found.');
  const file = path.resolve(repoDir, name), relFile = path.relative(repoDir, file);
  const root = fs.realpathSync(repoDir);
  if (!within(repoDir, file) || relFile.split(path.sep).some(part => part.startsWith('.') || part === 'node_modules' || part.includes(':')) ||
      !/\.(?:html?|css|scss|less|[cm]?[jt]sx?|mdx?|json|vue|astro|svelte|svg|txt|yaml|yml)$/i.test(name) ||
      fs.realpathSync(file) !== path.join(root, relFile)) throw new Error('Choose a source file inside this project.');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1_000_000) throw new Error('This file needs manual review.');
  const prevContent = fs.readFileSync(file, 'utf8');
  const newContent = reverseEdit(prevContent, changes[0].diff);
  if (newContent === prevContent || !applyRecord({ file, prev: prevContent, next: newContent }, 'redo')) throw new Error('The file changed. Review it again before undoing.');
  return { ok: true, file, relFile, prevContent, newContent };
}
