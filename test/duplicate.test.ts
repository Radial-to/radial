import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyDuplicate } from '../src/main/editInsert';
import { applyRecord } from '../src/main/editHistory';
import { applyTextEdit } from '../src/main/editEngine';
import { tmpDir } from './support/tmp';
import { materialize, read, sha, snapshotAll } from './support/duplicateCase';
import { CASES } from './fixtures/duplicateCases';
import { LIMITS, MESSAGES, clock } from '../src/main/literalSource';
import { duplicateRequest, sharedNotice as notice } from '../src/shared/duplicateRequest';

// The case table. DUPLICATE_TABLE=<file> writes it out for review.
const rows: Record<string, unknown>[] = [];
after(() => { if (process.env.DUPLICATE_TABLE) fs.writeFileSync(process.env.DUPLICATE_TABLE, JSON.stringify(rows, null, 1)); });

for (const c of CASES) {
  test(`case: ${c.name}`, () => {
    const { dir, subject, inner } = materialize(c);
    const before = snapshotAll(dir, c);
    const result = applyDuplicate(dir, { subject, inner, preferFile: c.route });
    const row: Record<string, unknown> = { case: c.name, expected: c.expect, actual: result.ok ? 'ok' : result.reason, before: before[c.file || c.route] };
    rows.push(row);
    if (c.expect !== 'ok') {
      assert(!result.ok, `${c.name}: wrote ${result.ok && result.relFile}`);
      assert.equal(result.reason, c.expect, c.name);
      assert.equal(result.message, result.instance ? result.instance.message : result.detail ? `${MESSAGES[c.expect]} (${result.detail})` : MESSAGES[c.expect]);
      if (c.instance) assert.deepEqual({ count: result.instance?.count, component: result.instance?.component, pageLine: result.instance?.pageLine, root: result.instance?.root }, { pageLine: undefined, ...c.instance }, `${c.name}: the instance`);
      else assert.equal(result.instance, undefined, `${c.name}: not a repeated component`);
      if (c.detail) assert.match(result.detail ?? '', typeof c.detail === 'string' ? new RegExp(c.detail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : c.detail, `${c.name}: detail`);
      if (c.generated !== undefined) assert.equal(!!result.generated || result.reason === 'data', c.generated, `${c.name}: generated`);
      assert.deepEqual(snapshotAll(dir, c), before, 'a refusal leaves every file byte-identical');
      Object.assign(row, { after: before[c.file || c.route], undo: '-', redo: '-', reason: result.reason, detail: result.detail ?? '', generated: !!result.generated || result.reason === 'data' });
      return;
    }
    assert(result.ok, `${c.name}: ${!result.ok && result.reason}`);
    assert.equal(result.relFile, c.file);
    if (c.pageCount !== undefined) assert.equal(result.pageCount, c.pageCount, `${c.name}: the pages that show the copy`);
    assert.equal(result.pageCount != null, result.relFile !== c.route, `${c.name}: a copy in another file than the page says where it shows`);
    if (c.component) assert.equal(result.component, c.component);
    assert.deepEqual(result.dynamicRoutes ?? [], c.dynamicRoutes ?? [], `${c.name}: the routes that make several pages`);
    if (c.notice) assert.equal(notice(result), c.notice);
    const prev = read(dir, c.file!).toString();
    assert.equal(prev, result.newContent);
    assert.equal(result.newContent.slice(result.start, result.end), c.item);
    const gap = result.newContent.length - result.prevContent.length - (result.end - result.start);
    assert.match(result.newContent.slice(result.start - gap, result.start), /^(?:\r?\n)?[ \t]*$/);
    assert.equal(result.newContent.slice(0, result.start - gap) + result.newContent.slice(result.end), result.prevContent, 'only the copy was added');
    for (const [rel, h] of Object.entries(before)) if (rel !== c.file) assert.equal(sha(read(dir, rel)), h, `${rel} untouched`);
    const file = path.join(dir, c.file!);
    const record = { file, prev: result.prevContent, next: result.newContent, exact: result.exact };
    const after = sha(read(dir, c.file!));
    assert(applyRecord(record, 'undo'));
    const undo = sha(read(dir, c.file!));
    assert.equal(undo, before[c.file!], 'undo restores the file byte for byte');
    assert(applyRecord(record, 'redo'));
    const redo = sha(read(dir, c.file!));
    assert.equal(redo, after);
    Object.assign(row, { after, undo, redo, range: `${result.relFile}:${result.line} [${result.start},${result.end})` });
  });
}

const level = (tag: string, nth = 0, cnt = 1) => ({ tag, nth, cnt, id: null, cls: [] });

test('each refusal has its own message', () => {
  assert.equal(new Set(Object.values(MESSAGES)).size, 6);
  assert.match(MESSAGES.data, /comes from data, so the agent will add the record|data or a loop, so the agent will add the record/);
});

test('an LF line in a mixed file gets LF, a CRLF line CRLF; both undo byte for byte', () => {
  for (const [src, first] of [['<main>\r\n<ul>\n  <li>A</li>\n  <li>B</li>\n</ul>\r\n</main>', '\n  '], ['<main>\n<ul>\r\n  <li>A</li>\r\n  <li>B</li>\r\n</ul>\n</main>', '\r\n  ']] as const) {
    const dir = tmpDir('eol-');
    const file = path.join(dir, 'index.html');
    fs.writeFileSync(file, src);
    const r = applyDuplicate(dir, { subject: { path: [level('li', 0, 2), level('ul'), level('main')] } });
    assert(r.ok);
    assert.equal(r.newContent, src.replace('<li>A</li>', `<li>A</li>${first}<li>A</li>`));
    assert(applyRecord({ file, prev: r.prevContent, next: r.newContent, exact: r.exact }, 'undo'));
    assert.deepEqual(fs.readFileSync(file), Buffer.from(src));
  }
});

test('mixed endings: the original keeps its bytes, each copied line its own ending, the separator the original\'s', () => {
  const card = '<li>\r\n    A\n  </li>';
  const cases: Array<[string, string]> = [
    [`<main>\n<ul>\r\n  ${card}\n  <li>B</li>\r\n</ul>\n</main>`, '\n'],      // the line before ends CRLF, the original's own ends LF
    [`<main>\r\n<ul>\n  ${card}\r\n  <li>B</li>\n</ul>\r\n</main>`, '\r\n'], // the line before ends LF, the original's own ends CRLF
    [`<ul>\n  <li>A</li>\r\n  <li>B</li>\r\n</ul>`, '\r\n'],
    [`<ul>\r\n  <li>A</li><li>B</li></ul>`, '\r\n'],                                 // no line ending after it: the line before decides
  ];
  for (const [src, eol] of cases) {
    const dir = tmpDir('mixed-eol-');
    const file = path.join(dir, 'index.html');
    fs.writeFileSync(file, src);
    const first = src.includes(card) ? card : '<li>A</li>';
    const r = applyDuplicate(dir, { subject: { path: [level('li', 0, 2), level('ul'), ...(src.startsWith('<main>') ? [level('main')] : [])] } });
    assert(r.ok, src);
    assert.equal(r.newContent, src.replace(first, `${first}${eol}  ${first}`), 'the original is byte for byte where it was; the copy follows it');
    assert(applyRecord({ file, prev: r.prevContent, next: r.newContent, exact: r.exact }, 'undo'));
    assert.deepEqual(fs.readFileSync(file), Buffer.from(src));
    assert(applyRecord({ file, prev: r.prevContent, next: r.newContent, exact: r.exact }, 'redo'));
    assert.deepEqual(fs.readFileSync(file), Buffer.from(r.newContent));
  }
});

test('select the second of identical siblings: the copy lands right after it', () => {
  const dir = tmpDir('twins-');
  const file = path.join(dir, 'index.html');
  const src = '<ul>\n  <li>Plan</li>\n  <li>Plan</li>\n  <li>Plan</li>\n</ul>';
  fs.writeFileSync(file, src);
  const r = applyDuplicate(dir, { subject: { path: [{ ...level('li', 1, 3), content: 'Plan' }, level('ul')] } });
  assert(r.ok);
  assert.equal(r.start, src.indexOf('<li>', src.indexOf('<li>') + 1) + '<li>Plan</li>\n  '.length);
  assert.equal(r.newContent, src.replace('<li>Plan</li>\n  <li>Plan</li>\n  <li>Plan</li>', '<li>Plan</li>\n  <li>Plan</li>\n  <li>Plan</li>\n  <li>Plan</li>'));
});

test('a swapped occupant of the captured slot is refused, not copied', () => {
  const dir = tmpDir('swap-');
  const file = path.join(dir, 'index.html');
  const subject = { path: [{ ...level('p', 0, 2), own: 'June', content: 'June' }, level('main')] };
  const swapped = '<main><p>Finn</p><p>June</p></main>';
  fs.writeFileSync(file, swapped);
  const r = applyDuplicate(dir, { subject });
  assert(!r.ok);
  assert.equal(fs.readFileSync(file, 'utf8'), swapped);
});

test('bytes: an external save is stale, a Windows-1252 page is refused, both stay byte-identical', () => {
  const dir = tmpDir('bytes-');
  const file = path.join(dir, 'page.html');
  const subject = { path: [{ ...level('p', 0, 2), own: 'June', content: 'June' }, level('main')] };
  const src = '<main><p>June</p><p>Finn</p></main>';
  fs.writeFileSync(file, src);
  assert(applyDuplicate(dir, { subject }).ok);
  fs.writeFileSync(file, src);
  const bytes = Buffer.from(src + '<footer>Café</footer>', 'latin1');
  fs.writeFileSync(file, bytes);
  const r = applyDuplicate(dir, { subject });
  assert(!r.ok && r.reason === 'encoding');
  assert.deepEqual(fs.readFileSync(file), bytes);
  // same size, same mtime, other content: the cached parse is only a hint
  fs.writeFileSync(file, src);
  const st = fs.statSync(file);
  applyDuplicate(path.dirname(file), { subject: { path: [level('p', 5, 9), level('main')] } }); // prime the cache
  fs.writeFileSync(file, src.replace('June', 'Jule'));
  fs.utimesSync(file, st.atime, st.mtime);
  const stale = applyDuplicate(dir, { subject });
  assert(!stale.ok);
  assert.equal(fs.readFileSync(file, 'utf8'), src.replace('June', 'Jule'));
});

test('the copy takes the next edit: text, link and image edits land on it only', () => {
  const dir = tmpDir('attributes-');
  const file = path.join(dir, 'index.html');
  const card = '<article><h2>Zoë 🌱</h2><a href="/team"><img src="/photo.jpg"></a></article>';
  fs.writeFileSync(file, `<main>${card}</main>`);
  assert(applyDuplicate(dir, { subject: { path: [level('article', 0, 1), level('main')] } }).ok);
  const link = [level('a'), level('article', 1, 2), level('main')];
  assert(applyTextEdit(dir, { originalText: '/team', newText: '/news', context: { path: link, attribute: 'href' } }).ok);
  assert(applyTextEdit(dir, { originalText: '/photo.jpg', newText: '/news.jpg', context: { path: [level('img'), ...link], attribute: 'src' } }).ok);
  assert(applyTextEdit(dir, { originalText: 'Zoë 🌱', newText: 'Leo', context: { path: [level('h2'), level('article', 1, 2), level('main')] } }).ok);
  assert.equal(fs.readFileSync(file, 'utf8'), `<main>${card}<article><h2>Leo</h2><a href="/news"><img src="/news.jpg"></a></article></main>`);
});

test('a staged request matches the reason: data and loops ask for a record, never a copy, and every one names the detail', () => {
  for (const c of CASES) {
    if (c.expect === 'ok') continue;
    const { dir, subject, inner } = materialize(c);
    const r = applyDuplicate(dir, { subject, inner, preferFile: c.route });
    assert(!r.ok);
    const text = duplicateRequest('main > ul > li', r.reason, !!r.generated, r.detail || '', r.instance);
    if (r.instance) {
      assert(text.includes(`<${r.instance.component}>`), c.name);
      assert(text.includes(r.instance.page), `${c.name}: names the page file`);
      if (r.instance.pageLine) assert(text.includes(`${r.instance.page}:${r.instance.pageLine}`), `${c.name}: names the instance`);
      if (r.instance.root) assert.match(text, /Add one more <\w+> right after the selected one, copying its props/, c.name);
      else assert.match(text, /a change inside it shows in every instance/, c.name);
      assert.doesNotMatch(text, /insert a copy|Add one more record/, c.name);
    } else if (r.reason === 'data' || r.generated) {
      assert.match(text, /Add one more record or item/, c.name);
      assert.doesNotMatch(text, /insert a copy/, c.name);
    } else assert.match(text, /insert a copy immediately after it/, c.name);
    if (r.detail && !r.instance) assert(text.includes(r.detail), `${c.name}: the request names the detail`);
  }
  assert.match(duplicateRequest('x', 'data', false, 'rendered by plans.map in app/b/page.tsx:12'), /rendered by plans\.map in app\/b\/page\.tsx:12/);
});

test('a search for references that is too big or too slow refuses as ambiguous, writing nothing', () => {
  const c = CASES.find(x => x.name === 'shared: literal on /a and /b, picked on /a')!;
  const run = () => { const m = materialize(c, 'limits-'); const before = snapshotAll(m.dir, c); return { m, before, r: applyDuplicate(m.dir, { subject: m.subject, inner: m.inner, preferFile: c.route }) }; };
  assert(run().r.ok);
  const was = { ...LIMITS };
  try {
    LIMITS.files = 2;
    let { m, before, r } = run();
    assert(!r.ok && r.reason === 'ambiguous' && /too many files/.test(r.detail ?? ''), JSON.stringify(r));
    assert.deepEqual(snapshotAll(m.dir, c), before);
    Object.assign(LIMITS, was, { ms: -1 });
    ({ m, before, r } = run());
    assert(!r.ok && r.reason === 'ambiguous' && /took too long/.test(r.detail ?? ''), JSON.stringify(r));
    assert.deepEqual(snapshotAll(m.dir, c), before);
  } finally { Object.assign(LIMITS, was); }
});

test('the notice never claims a total it cannot count', () => {
  assert.equal(notice({ pageCount: 3, component: 'Footer' }), 'Added to Footer, so it shows on all 3 pages that use it.');
  assert.equal(notice({ pageCount: 1, component: 'Footer', dynamicRoutes: ['a/[x].astro'] }), 'Added to Footer, so it shows on 1 page and on every page made by a/[x].astro.');
  assert.equal(notice({ pageCount: 0, layout: true, dynamicRoutes: ['a/[x].astro', 'b/[y].astro'] }), 'Added to the layout, so it shows on every page made by a/[x].astro and b/[y].astro.');
});

test('a cap or the time limit is final: at every point the search can give up, nothing is written and nothing is retried', () => {
  const base = CASES.find(x => x.name === 'shared: a glob in a non-page module')!;
  const extra: Record<string, string> = {};
  for (let i = 0; i < 25; i++) extra[`lib/unrelated${i}.ts`] = `export const g${i} = import.meta.glob('../content/${i}/*.md');\n`;
  const c = { ...base, files: { ...base.files, ...extra } };
  const was = { ...LIMITS };
  const realNow = clock.now;
  try {
    let calls = 0;
    clock.now = () => ++calls;
    const outcomes = new Set<string>();
    for (let budget = 1; budget <= 6000; budget += budget < 60 ? 1 : budget < 1200 ? 23 : 400) {
      LIMITS.ms = budget; calls = 0;
      const m = materialize(c, 'final-');
      const before = snapshotAll(m.dir, c);
      const r = applyDuplicate(m.dir, { subject: m.subject, inner: m.inner, preferFile: c.route });
      assert(!r.ok, `a budget of ${budget} ticks wrote ${r.ok && r.relFile}`);
      assert.equal(r.reason, 'ambiguous');
      outcomes.add(/took too long/.test(r.detail ?? '') ? 'timeout' : 'proved');
      assert.deepEqual(snapshotAll(m.dir, c), before);
    }
    assert(outcomes.has('timeout') && outcomes.has('proved'), `the sweep covered both: ${[...outcomes]}`);
  } finally { Object.assign(LIMITS, was); clock.now = realNow; }
});

test('a component written several times says so in plain words, and names the file', () => {
  const c = CASES.find(x => x.name === 'instance: Card written 3 times, the root of the second selected')!;
  const m = materialize(c, 'instance-');
  const r = applyDuplicate(m.dir, { subject: m.subject, inner: m.inner, preferFile: c.route });
  assert(!r.ok && r.reason === 'ambiguous');
  assert.equal(r.message, "This is part of Card, which appears 3 times on this page (app/page.tsx), so Radial can't add it here by itself.");
  assert.equal(r.instance?.file, 'components/Card.tsx');
  assert.match(duplicateRequest('x', r.reason, false, '', r.instance), /root of one <Card> \(the instance at app\/page\.tsx:6\)/);
});
