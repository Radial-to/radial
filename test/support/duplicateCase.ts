import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tmpDir } from './tmp';
import { domPath } from './domPath';
import type { Case } from '../fixtures/duplicateCases';
import type { ElementPathLevel } from '../../src/shared/radialApi';

export const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 12);

/** Write a case's files into a fresh project and describe the selection a real click would send. */
export function materialize(c: Case, prefix = 'dup-') {
  const dir = tmpDir(prefix);
  for (const [rel, text] of Object.entries(c.files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const full = domPath(c.rendered, c.pick.tag, c.pick.index ?? 0);
  const at = c.pick.ancestor ? full.findIndex(l => l.tag === c.pick.ancestor) : 0;
  return { dir, full, at, subject: { path: full.slice(at) }, inner: full.slice(0, at) as ElementPathLevel[] };
}
export const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel));
export const snapshotAll = (dir: string, c: Case) => Object.fromEntries(Object.keys(c.files).map(rel => [rel, sha(read(dir, rel))]));

/** The cases that run through the CLI and MCP as well: the same resolver must give the same answer. */
export const PARITY = [
  'html: literal list', 'astro: full page with <head>, layout component and &amp;', 'astro: field inside the card, --tag article',
  'next: the second literal tier, a field and --tag', 'shared: literal on /a and /b, picked on /b', 'layout: Astro nav link, a layout used by 3 pages, with props and children', 'layout: Next nav item in app/layout.tsx, a layout over 3 pages', 'layout: Astro layout rendered inside a map on one page', 'shared: Footer used once by 3 pages, two pass props', 'shared: Footer rendered from a map on one page', 'instance: Card written 3 times, the root of the second selected', 'html: Vue v-else twice', 'astro shared: the globlist reproduction', 'shared: a computed import() in a page',
  'next: the .map() rendered tier', 'html: href="#x" inside the item', 'shared: /b renders it from a .map()', 'html: parse error before the item in its parent',
];
