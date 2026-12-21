import fs from 'node:fs';
import path from 'node:path';
import { applyDuplicate } from '../../src/main/editInsert';
import type { CliApi } from '../../src/main/cliServer';
import type { ElementPathLevel } from '../../src/shared/radialApi';

export interface Listed { route: string; file: string; path: ElementPathLevel[]; text: string; tag: string }

/**
 * Both transports drive the real structural writer on the path a real
 * selection sends. `last` is the edit just written, for the undo and redo checks.
 */
export function duplicateFixture(dir: string, pages?: Listed[]) {
  if (!pages) {
    fs.writeFileSync(path.join(dir, 'index.html'), '<main><article><p>Plan</p></article></main>');
    pages = [{ route: '/', file: 'index.html', text: 'Plan', tag: 'p', path: ['p', 'article', 'main'].map(tag => ({ tag, cls: [], id: null, cnt: 1, nth: 0, content: 'Plan' })) }];
  }
  const all = pages;
  const state: { last: { file: string; prev: string; next: string; exact?: true } | null } = { last: null };
  return {
    state,
    fields: async (_: string, route: string | null) => {
      const page = all.find(p => p.route === (route || '/'));
      if (!page) return { ok: false as const, code: 'not-found' as const, error: 'no such route' };
      return { ok: true as const, route: page.route, fields: [{ kind: 'text' as const, tag: page.tag, text: page.text, path: page.path }] };
    },
    duplicateElement: async (_: string, p: Parameters<CliApi['duplicateElement']>[1], route: string, at: number) => {
      const preferFile = all.find(x => x.route === route)!.file;
      const r = applyDuplicate(dir, { subject: { path: p.slice(at) }, inner: p.slice(0, at), preferFile });
      if (!r.ok) return r;
      state.last = { file: path.join(dir, r.relFile), prev: r.prevContent, next: r.newContent, exact: r.exact };
      const { prevContent, newContent, exact, ...slim } = r;
      return slim;
    },
  };
}
