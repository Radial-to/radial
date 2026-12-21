// Case table for Duplicate: a small real page per case (source files plus the
// DOM it renders to), the element picked in that DOM, and what must happen.
import type { RefusalReason } from '../../src/main/literalSource';

export interface Case {
  name: string;
  /** Source files by repo-relative path. */
  files: Record<string, string>;
  /** The page file the preview route maps to. */
  route: string;
  /** The page as rendered, as the overlay sees it. */
  rendered: string;
  /** The `index`th element of that tag, or the ancestor named by `tag`. */
  pick: { tag: string; index?: number; ancestor?: string };
  expect: 'ok' | RefusalReason;
  /** For refusals: what the detail must mention (a file and line, the construct). */
  detail?: string | RegExp;
  /** For ok cases: the copy went into a shared file used by this many pages. */
  pageCount?: number;
  /** For ok cases: the shared component's name. */
  component?: string;
  /** For ok cases: routes that make several pages (named, never counted), and the notice the copy gets. */
  dynamicRoutes?: string[];
  notice?: string;
  /** For refusals: the page writes the component more than once. */
  instance?: { count: number; component: string; pageLine?: number; root: boolean };
  /** For refusals: the item is generated (a loop, a record): a staged request asks for a record, never a copy. */
  generated?: boolean;
  /** For ok cases: the source file that changes and the markup copied. */
  file?: string;
  item?: string;
}

const html = (body: string, head = '') => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
const page = (body: string, expect: Case['expect'], pick: Case['pick'], extra: Partial<Case> = {}): Omit<Case, 'name'> =>
  ({ files: { 'index.html': html(body) }, route: 'index.html', rendered: html(body), pick, expect, file: 'index.html', ...extra });

// Every attribute that names, or is, an ID: a copy of the item duplicates it.
export const REFERENCES = ['id="x"', 'name="plan"', 'for="x"', 'aria-describedby="x"', 'aria-labelledby="x"', 'aria-controls="x"', 'aria-owns="x"',
  'aria-activedescendant="x"', 'aria-errormessage="x"', 'aria-details="x"', 'aria-flowto="x"', 'popovertarget="x"', 'commandfor="x"', 'list="x"',
  'headers="x"', 'itemref="x"', 'form="x"', 'usemap="#map"', 'href="#x"', 'href="&#035;cove"', 'href="&#00035;fern"', 'href="&#x23;fern"', 'fill="url(#g)"'];

const list = (extra: string) => `<ul>\n  <li>One</li>\n  <li${extra}>Two</li>\n</ul>\n`;
const longText = 'word '.repeat(400).trim();
const astroLayout = (slot = '<slot />') => `---\nconst { title } = Astro.props;\n---\n<html lang="en"><head><title>{title}</title></head><body><div class="shell"><header><a href="/">Home</a></header>${slot}</div></body></html>`;
const astroPage = `---\nimport Base from '../layouts/Base.astro';\nconst title = "Team & Co";\n---\n<Base title="Team">\n  <main class="wrap">\n    <section class="team">\n      <article class="card"><h3>Ana &amp; Bo</h3><p>Lead é</p></article>\n      <article class="card"><h3>Cy</h3><p>Dev</p></article>\n    </section>\n  </main>\n</Base>\n`;
const astroRendered = html('<div class="shell"><header><a href="/">Home</a></header><main class="wrap"><section class="team"><article class="card"><h3>Ana &amp; Bo</h3><p>Lead é</p></article><article class="card"><h3>Cy</h3><p>Dev</p></article></section></main></div>');
const next = (items: string, tail = '') => `import Header from '@/components/Header';
import styles from './page.module.css';

export default async function Page() {
  const plans = [{ id: 1, name: 'Team' }];
  const year = new Date().getFullYear();
  return (
    <>
      <Header />
      <main className={styles.main}>
        {/* the tiers */}
        <section className="tiers">
${items}${tail}
        </section>
      </main>
    </>
  );
}
`;
const nextFiles = (page: string): Record<string, string> => ({
  'tsconfig.json': '{\n  // paths\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"] }, },\n}\n',
  'app/page.tsx': page,
  'components/Header.tsx': `export default function Header() {\n  return <header><nav><ul>\n    <li>Home</li>\n    <li>Docs</li>\n  </ul></nav></header>\n}\n`,
});
const nextRendered = (tiers: number) => html(`<header><nav><ul><li>Home</li><li>Docs</li></ul></nav></header><main class="main"><section class="tiers">${
  Array.from({ length: tiers }, (_, i) => `<article class="tier"><h3>${['Free', 'Pro', 'Team', 'Org'][i]}</h3><p>$${i}</p></article>`).join('')}</section></main>`);
const tiers = `          <article className="tier"><h3>Free</h3><p>$0</p></article>\n          <article className="tier"><h3>Pro</h3><p>$9</p></article>`;
const mapped = `\n          {plans.map(p => <article className="tier" key={p.id}><h3>{p.name}</h3></article>)}`;
const cards = (body: string) => `export default function Cards() {\n  return <section className="cards">\n    ${body}\n  </section>\n}\n`;
const shared = (a: string, b: string): Record<string, string> => ({
  'a.tsx': `import Cards from './Cards';\nexport default function A() { return <main>${a}</main> }\n`,
  'b.tsx': `import Cards from './Cards';\nexport default function B() { return <main>${b}</main> }\n`,
  'Cards.tsx': cards('<article>Plan</article>\n    <article>Team</article>'),
});
const sharedRendered = html('<main><section class="cards"><article>Plan</article><article>Team</article></section></main>');

export const CASES: Case[] = [
  // ── HTML ──
  { name: 'html: literal list', ...page(list(''), 'ok', { tag: 'li', index: 1 }, { item: '<li>Two</li>' }) },
  { name: 'html: custom elements', ...page('<team-grid>\n  <team-card><b>Ana</b></team-card>\n  <team-card><b>Bo</b></team-card>\n</team-grid>', 'ok', { tag: 'team-card', index: 1 }, { item: '<team-card><b>Bo</b></team-card>' }) },
  { name: 'html: more than 1,024 characters of text', ...page(`<ul>\n  <li>${longText}</li>\n  <li>B</li>\n</ul>`, 'ok', { tag: 'li' }, { item: `<li>${longText}</li>` }) },
  { name: 'html: "{{" in a script elsewhere', ...page(`<script>var t = "{{x}}";</script><ul><li>A</li></ul>`, 'ok', { tag: 'li' }, { item: '<li>A</li>' }) },
  { name: 'html: entity in text', ...page('<ul>\n  <li>Fish &amp; chips</li>\n</ul>', 'ok', { tag: 'li' }, { item: '<li>Fish &amp; chips</li>' }) },
  { name: 'html: id inside an aria-label value is not an id', ...page('<section><article aria-label="Plant id label">Plan</article></section>', 'ok', { tag: 'article' }, { item: '<article aria-label="Plant id label">Plan</article>' }) },
  { name: 'html: bare # link', ...page('<ul><li><a href="#">Top</a></li></ul>', 'ok', { tag: 'li' }, { item: '<li><a href="#">Top</a></li>' }) },
  { name: 'html: parse error elsewhere (<div/> in the footer)', ...page('<main><ul><li>A</li></ul></main><footer><div/></footer>', 'ok', { tag: 'li' }, { item: '<li>A</li>' }) },
  { name: 'html: parse error before the item in its parent', ...page('<ul><div/><li>A</li></ul>', 'ambiguous', { tag: 'li' }) },
  { name: 'html: Knockout foreach on an ancestor', ...page('<ul data-bind="foreach: plans"><li>Plan</li></ul>', 'template', { tag: 'li' }) },
  { name: 'html: Angular *ngFor on an ancestor', ...page('<div *ngFor="let s of sections"><ul><li>Plan</li></ul></div>', 'template', { tag: 'li' }) },
  { name: 'html: Vue v-else twice', ...page('<ul><li v-if="a">A</li><li v-else>B</li><li v-else>C</li></ul>', 'template', { tag: 'li', index: 1 }) },
  { name: 'html: Vue v-if on an ancestor', ...page('<div v-if="ok"><p>Plan</p></div>', 'template', { tag: 'p' }) },
  { name: 'html: Handlebars in the item', ...page('<ul><li>{{ name }}</li></ul>', 'template', { tag: 'li' }) },
  { name: 'html: Handlebars block around the item', ...page('<ul>{{#each plans}}<li>A</li>{{/each}}</ul>', 'template', { tag: 'li' }) },
  { name: 'html: Liquid block around the item', ...page('<ul>{% for p in plans %}<li>A</li>{% endfor %}</ul>', 'template', { tag: 'li' }) },
  { name: 'html: EJS around the item', ...page('<ul><% plans.forEach(p => { %><li>A</li><% }) %></ul>', 'template', { tag: 'li' }) },
  { name: 'html: PHP around the item', ...page('<ul><?php foreach ($plans as $p) { ?><li>A</li><?php } ?></ul>', 'template', { tag: 'li' }) },
  ...REFERENCES.map((attr): Case => ({ name: `html: ${attr} inside the item`, ...page(`<section><article><div><a ${attr}>Plan</a></div></article></section>`, 'identity', { tag: 'article' }) })),
  { name: 'html: the item itself has an id', ...page('<ul><li id="a">A</li></ul>', 'identity', { tag: 'li' }) },
  { name: 'html: <script> inside the item', ...page('<ul><li>A<script>1</script></li></ul>', 'template', { tag: 'li' }) },
  // ── Astro ──
  { name: 'astro: full page with <head>, layout component and &amp;', files: { 'src/pages/index.astro': astroPage, 'src/layouts/Base.astro': astroLayout() },
    route: 'src/pages/index.astro', rendered: astroRendered, pick: { tag: 'article', index: 0 }, expect: 'ok', file: 'src/pages/index.astro',
    item: '<article class="card"><h3>Ana &amp; Bo</h3><p>Lead é</p></article>' },
  { name: 'astro: field inside the card, --tag article', files: { 'src/pages/index.astro': astroPage, 'src/layouts/Base.astro': astroLayout() },
    route: 'src/pages/index.astro', rendered: astroRendered, pick: { tag: 'h3', index: 1, ancestor: 'article' }, expect: 'ok', file: 'src/pages/index.astro',
    item: '<article class="card"><h3>Cy</h3><p>Dev</p></article>' },
  { name: 'astro: page that holds <html> and <head> itself', files: { 'src/pages/index.astro': `<html lang="en">\n<head><title>T</title></head>\n<body>\n  <ul>\n    <li>One</li>\n    <li>Two</li>\n  </ul>\n</body>\n</html>\n` },
    route: 'src/pages/index.astro', rendered: html('<ul><li>One</li><li>Two</li></ul>'), pick: { tag: 'li', index: 1 }, expect: 'ok', file: 'src/pages/index.astro', item: '<li>Two</li>' },
  { name: 'astro: layout component that is not in the project', files: { 'src/pages/index.astro': `<Section><article>Plan</article></Section>\n` },
    route: 'src/pages/index.astro', rendered: html('<section><article>Plan</article></section>'), pick: { tag: 'article' }, expect: 'template' },
  { name: 'astro: layout slot inside a conditional', files: { 'src/pages/index.astro': astroPage, 'src/layouts/Base.astro': astroLayout('{show && <slot />}') },
    route: 'src/pages/index.astro', rendered: astroRendered, pick: { tag: 'article', index: 0 }, expect: 'template' },
  { name: 'astro: layout whose elements differ from the DOM', files: { 'src/pages/index.astro': astroPage, 'src/layouts/Base.astro': astroLayout().replace('<div class="shell">', '<div class="shell"><div class="extra">').replace('</div></body>', '</div></div></body>') },
    route: 'src/pages/index.astro', rendered: astroRendered, pick: { tag: 'article', index: 0 }, expect: 'ambiguous' },
  { name: 'astro: one-record .map() around a nested item', files: { 'src/pages/index.astro': `---\nconst plants = [{ name: 'Fern' }];\n---\n<main>{plants.map(({ name }) => <section><h2>{name}</h2><article>Care</article></section>)}</main>\n` },
    route: 'src/pages/index.astro', rendered: html('<main><section><h2>Fern</h2><article>Care</article></section></main>'), pick: { tag: 'article' }, expect: 'data' },
  { name: 'astro: static item before a sibling .map()', files: { 'src/pages/index.astro': `---\nconst more = ['x', 'y'];\n---\n<ul>\n  <li>Static</li>\n  {more.map(m => <li>{m}</li>)}\n</ul>\n` },
    route: 'src/pages/index.astro', rendered: html('<ul><li>Static</li><li>x</li><li>y</li></ul>'), pick: { tag: 'li', index: 0 }, expect: 'ok', file: 'src/pages/index.astro', item: '<li>Static</li>' },
  { name: 'astro: static item after a sibling .map()', files: { 'src/pages/index.astro': `---\nconst more = ['x', 'y'];\n---\n<ul>\n  {more.map(m => <li>{m}</li>)}\n  <li>Static</li>\n</ul>\n` },
    route: 'src/pages/index.astro', rendered: html('<ul><li>x</li><li>y</li><li>Static</li></ul>'), pick: { tag: 'li', index: 2 }, expect: 'ambiguous' },
  { name: 'astro: the mapped item itself', files: { 'src/pages/index.astro': `---\nconst more = ['x', 'y'];\n---\n<ul>\n  <li>Static</li>\n  {more.map(m => <li>x</li>)}\n</ul>\n` },
    route: 'src/pages/index.astro', rendered: html('<ul><li>Static</li><li>x</li><li>x</li></ul>'), pick: { tag: 'li', index: 2 }, expect: 'data' },
  { name: 'astro: set:html on an ancestor', files: { 'src/pages/index.astro': `<div set:html={raw}><ul><li>A</li></ul></div>\n` },
    route: 'src/pages/index.astro', rendered: html('<div><ul><li>A</li></ul></div>'), pick: { tag: 'li' }, expect: 'template' },
  { name: 'astro: unrelated .map() in the frontmatter', files: { 'src/pages/index.astro': `---\nconst people = ["June", "Finn"].map(s => s.trim());\n---\n<ul><li>Plan</li></ul>\n` },
    route: 'src/pages/index.astro', rendered: html('<ul><li>Plan</li></ul>'), pick: { tag: 'li' }, expect: 'ok', file: 'src/pages/index.astro', item: '<li>Plan</li>' },
  // ── JSX and TSX: Next app-router page ──
  { name: 'next: page with Header, @/ alias, className={…}, comment, fragment root, sibling .map()', files: nextFiles(next(tiers, mapped)),
    route: 'app/page.tsx', rendered: nextRendered(3), pick: { tag: 'article', index: 0 }, expect: 'ok', file: 'app/page.tsx', item: '<article className="tier"><h3>Free</h3><p>$0</p></article>' },
  { name: 'next: the second literal tier, a field and --tag', files: nextFiles(next(tiers, mapped)),
    route: 'app/page.tsx', rendered: nextRendered(3), pick: { tag: 'h3', index: 1, ancestor: 'article' }, expect: 'ok', file: 'app/page.tsx', item: '<article className="tier"><h3>Pro</h3><p>$9</p></article>' },
  { name: 'next: the .map() rendered tier', files: nextFiles(next(tiers, mapped)),
    route: 'app/page.tsx', rendered: nextRendered(3), pick: { tag: 'article', index: 2 }, expect: 'data' },
  { name: 'next: an item inside a component the page imports with an alias', files: nextFiles(next(tiers, mapped)),
    route: 'app/page.tsx', rendered: nextRendered(3), pick: { tag: 'li', index: 1 }, expect: 'ok', file: 'components/Header.tsx', item: '<li>Docs</li>' },
  { name: 'next: sibling expression before the item', files: nextFiles(next(mapped.trimStart().replace(/^/, '          ') + '\n' + tiers)),
    route: 'app/page.tsx', rendered: nextRendered(3), pick: { tag: 'article', index: 1 }, expect: 'ambiguous' },
  { name: 'next: an early return makes the markup conditional', files: nextFiles(next(tiers).replace('  return (', '  if (!plans) return <p>Empty</p>;\n  return (')),
    route: 'app/page.tsx', rendered: nextRendered(2), pick: { tag: 'article', index: 0 }, expect: 'data' },
  { name: 'tsx: ternary around a list', files: { 'page.tsx': 'export default () => show ? <ul><li>Plan</li></ul> : null\n' },
    route: 'page.tsx', rendered: html('<ul><li>Plan</li></ul>'), pick: { tag: 'li' }, expect: 'data' },
  { name: 'tsx: && guard around a list', files: { 'page.tsx': 'export default () => <main>{show && <ul><li>Plan</li></ul>}</main>\n' },
    route: 'page.tsx', rendered: html('<main><ul><li>Plan</li></ul></main>'), pick: { tag: 'li' }, expect: 'data' },
  { name: 'tsx: component instance rendering a native <section>', files: { 'page.tsx': 'export default () => <main><Section><p>Plan</p></Section></main>\n' },
    route: 'page.tsx', rendered: html('<main><section><p>Plan</p></section></main>'), pick: { tag: 'p' }, expect: 'template' },
  { name: 'tsx: a props-fed component inside the item', files: { 'page.tsx': 'export default () => <ul><li><Card title="A" /></li></ul>\n' },
    route: 'page.tsx', rendered: html('<ul><li><div>A</div></li></ul>'), pick: { tag: 'li' }, expect: 'template' },
  { name: 'tsx: expression text in the item', files: { 'page.tsx': 'export default () => <ul><li>{props.title}</li></ul>\n' },
    route: 'page.tsx', rendered: html('<ul><li>A</li></ul>'), pick: { tag: 'li' }, expect: 'data' },
  { name: 'tsx: root element of the component', files: { 'page.tsx': 'export default () => <ul><li>Plan</li></ul>\n' },
    route: 'page.tsx', rendered: html('<ul><li>Plan</li></ul>'), pick: { tag: 'ul' }, expect: 'ambiguous' },
  { name: 'tsx: key on the item', files: { 'page.tsx': 'export default () => <ul><li key="a">A</li></ul>\n' },
    route: 'page.tsx', rendered: html('<ul><li>A</li></ul>'), pick: { tag: 'li' }, expect: 'identity' },
  { name: 'tsx: htmlFor inside the item', files: { 'page.tsx': 'export default () => <ul><li><label htmlFor="x">A</label></li></ul>\n' },
    route: 'page.tsx', rendered: html('<ul><li><label for="x">A</label></li></ul>'), pick: { tag: 'li' }, expect: 'identity' },
  { name: 'tsx: dangerouslySetInnerHTML inside the item', files: { 'page.tsx': 'export default () => <ul><li><div dangerouslySetInnerHTML={{ __html: x }} /></li></ul>\n' },
    route: 'page.tsx', rendered: html('<ul><li><div></div></li></ul>'), pick: { tag: 'li' }, expect: 'template' },
  { name: 'jsx: &amp; and string expression text', files: { 'page.jsx': 'export default function Page() {\n  return <ul>\n    <li>Fish &amp; chips{" "}</li>\n  </ul>\n}\n' },
    route: 'page.jsx', rendered: html('<ul><li>Fish &amp; chips </li></ul>'), pick: { tag: 'li' }, expect: 'ok', file: 'page.jsx', item: '<li>Fish &amp; chips{" "}</li>' },
  { name: 'jsx: unrelated .map() above literal cards', files: { 'page.jsx': 'const people = ["June", "Finn"].map(s => s.trim());\nexport default () => <ul><li>Plan</li></ul>\n' },
    route: 'page.jsx', rendered: html('<ul><li>Plan</li></ul>'), pick: { tag: 'li' }, expect: 'ok', file: 'page.jsx', item: '<li>Plan</li>' },
  // ── a component shared by two routes ──
  { name: 'shared: literal on /a and /b, picked on /a', files: shared('<Cards />', '<Cards />'), route: 'a.tsx', rendered: sharedRendered, pick: { tag: 'article', index: 1 }, expect: 'ok', file: 'Cards.tsx', item: '<article>Team</article>' },
  { name: 'shared: literal on /a and /b, picked on /b', files: shared('<Cards />', '<Cards />'), route: 'b.tsx', rendered: sharedRendered, pick: { tag: 'article', index: 0 }, expect: 'ok', file: 'Cards.tsx', item: '<article>Plan</article>' },
  { name: 'shared: /b renders it from a .map()', files: shared('<Cards />', '{plans.map(p => <Cards />)}'), route: 'a.tsx', rendered: sharedRendered, pick: { tag: 'article' }, expect: 'data' },
  { name: 'shared: /b renders it behind a conditional', files: shared('<Cards />', '{show && <Cards />}'), route: 'a.tsx', rendered: sharedRendered, pick: { tag: 'article' }, expect: 'data' },
  { name: 'shared: /b passes props', files: shared('<Cards />', '<Cards plan="b" />'), route: 'a.tsx', rendered: sharedRendered, pick: { tag: 'article' }, expect: 'ok', file: 'Cards.tsx', item: '<article>Plan</article>', pageCount: 2, component: 'Cards' },
  { name: 'shared: /b passes children', files: shared('<Cards />', '<Cards><p>x</p></Cards>'), route: 'a.tsx', rendered: sharedRendered, pick: { tag: 'article' }, expect: 'ok', file: 'Cards.tsx', item: '<article>Plan</article>', pageCount: 2, component: 'Cards' },
  { name: 'shared: /b renders it twice', files: shared('<Cards />', '<Cards /><Cards />'), route: 'a.tsx', rendered: sharedRendered, pick: { tag: 'article' }, expect: 'ambiguous', detail: 'b.tsx renders Cards 2 times', instance: { count: 2, component: 'Cards', root: false } },
  { name: 'shared: the route does not render the component', files: { ...shared('<Cards />', '<Cards />'), 'c.tsx': 'export default () => <main>None</main>\n' }, route: 'c.tsx', rendered: sharedRendered, pick: { tag: 'article' }, expect: 'ambiguous' },
  { name: 'shared: nobody renders it', files: { 'Cards.tsx': cards('<article>Plan</article>\n    <article>Team</article>'), 'c.tsx': 'export default () => <main>None</main>\n' }, route: 'c.tsx', rendered: sharedRendered, pick: { tag: 'article' }, expect: 'ambiguous' },
];

// ── attribute policy ──
// State, styling and event attributes are fine anywhere. Anything that repeats, conditionally renders or
// replaces content refuses on the item, its subtree or an ancestor. What must stay unique refuses on the item or subtree.
export const ALLOWED_ATTRS = ['x-data="{ open: false }"', 'x-init="go()"', 'x-show="open"', 'x-cloak', 'x-transition', 'x-transition:enter="a"', ':class="c"', ':style="s"', '@click="go"',
  'x-on:click="go"', 'v-show="a"', 'v-on:click="go"', 'v-bind:class="c"', '(click)="go()"', '[class]="c"', '[style]="s"', '[ngClass]="c"', 'data-bind="click: go, css: { a: b }"'];
export const REPLACING_ATTRS = ['x-for="p in plans"', 'x-if="a"', 'x-html="h"', 'x-text="t"', 'v-for="p in plans"', 'v-if="a"', 'v-else', 'v-else-if="b"', 'v-html="h"', 'v-text="t"',
  'ng-repeat="p in plans"', '*ngFor="let p of plans"', '*ngIf="a"', 'ng-if="a"', 'ng-switch="x"', '[innerHTML]="h"', 'set:html="h"', 'set:text="t"',
  'data-bind="foreach: plans"', 'data-bind="if: a"', 'data-bind="ifnot: a"', 'data-bind="with: p"', `data-bind="template: 't'"`, `data-bind="component: 'c'"`, 'data-bind="html: h"', 'data-bind="text: t"',
  'data-bind="click: go, foreach: plans"'];
export const LOOPING_ATTRS = new Set(['x-for="p in plans"', 'v-for="p in plans"', 'ng-repeat="p in plans"', '*ngFor="let p of plans"', 'data-bind="foreach: plans"', 'data-bind="click: go, foreach: plans"']);
export const REQUEST_ATTRS = ['hx-get="/a"', 'hx-post="/a"', 'hx-put="/a"', 'hx-patch="/a"', 'hx-delete="/a"'];
export const UNIQUE_ATTRS = ['x-ref="a"', `x-id="['t']"`, 'ref="a"', '#ref', ':id="x"', ':key="k"', '[id]="x"', 'v-bind:for="x"', '[attr.for]="x"', ':name="n"', 'x-bind:id="x"'];
const around = (attr: string) => ({
  item: `<ul><li ${attr}>Plan</li></ul>`,
  subtree: `<ul><li><span ${attr}>Plan</span></li></ul>`,
  ancestor: `<div ${attr}><ul><li>Plan</li></ul></div>`,
});
const policy: Case[] = [];
for (const attr of ALLOWED_ATTRS) {
  policy.push({ name: `html: ${attr} on the item is allowed`, ...page(around(attr).item, 'ok', { tag: 'li' }, { item: `<li ${attr}>Plan</li>` }) });
  policy.push({ name: `html: ${attr} on an ancestor is allowed`, ...page(around(attr).ancestor, 'ok', { tag: 'li' }, { item: '<li>Plan</li>' }) });
}
for (const attr of REPLACING_ATTRS) for (const where of ['item', 'subtree', 'ancestor'] as const) {
  policy.push({ name: `html: ${attr} on the ${where} is refused`, ...page(around(attr)[where], 'template', { tag: 'li' }, { detail: attr.split('=')[0].replace(/^(data-bind)$/, '$1'), generated: LOOPING_ATTRS.has(attr) }) });
}
for (const attr of REQUEST_ATTRS) {
  policy.push({ name: `html: ${attr} on the item is refused`, ...page(around(attr).item, 'template', { tag: 'li' }, { detail: attr.split('=')[0] }) });
  policy.push({ name: `html: ${attr} on an ancestor is refused`, ...page(around(attr).ancestor, 'template', { tag: 'li' }, { detail: attr.split('=')[0] }) });
}
policy.push({ name: 'html: hx-get in the item\'s subtree is allowed', ...page(around('hx-get="/a"').subtree, 'ok', { tag: 'li' }, { item: '<li><span hx-get="/a">Plan</span></li>' }) });
for (const attr of UNIQUE_ATTRS) for (const where of ['item', 'subtree'] as const) {
  policy.push({ name: `html: ${attr} on the ${where} is refused`, ...page(around(attr)[where], 'identity', { tag: 'li' }, { detail: attr.split('=')[0] }) });
}
// A browser doesn't render a <template>'s content, so a page that shows it was filled in by script.
policy.push({ name: 'html: a <template> element is the item', ...page('<ul><li>A</li><template><li>Plan</li></template></ul>', 'template', { tag: 'template' }, { rendered: html('<ul><li>A</li><template></template></ul>') }) });
policy.push({ name: 'html: a <template> element inside the item', ...page('<ul><li><template>x</template>Plan</li></ul>', 'template', { tag: 'li' }) });
policy.push({ name: 'html: a <template> element around the item', ...page('<div><template><ul><li>Plan</li></ul></template></div>', 'template', { tag: 'li' }, { rendered: html('<div><ul><li>Plan</li></ul></div>') }) });
policy.push({ name: 'html: {{#each}} is a loop', ...page('<ul>{{#each plans}}<li>A</li>{{/each}}</ul>', 'template', { tag: 'li' }, { generated: true }) });
policy.push({ name: 'html: {{ name }} alone is not a loop', ...page('<ul><li>{{ name }}</li></ul>', 'template', { tag: 'li' }, { generated: false }) });
policy.push({ name: 'astro: set:html on the item', files: { 'src/pages/index.astro': '<ul><li set:html={raw}></li></ul>\n' }, route: 'src/pages/index.astro', rendered: html('<ul><li>A</li></ul>'), pick: { tag: 'li' }, expect: 'template' });
for (const [where, body] of [['the item', '<ul><li dangerouslySetInnerHTML={{ __html: x }} /></ul>'], ['its subtree', '<ul><li><p dangerouslySetInnerHTML={{ __html: x }} /></li></ul>'], ['an ancestor', '<div dangerouslySetInnerHTML={{ __html: x }}><ul><li>A</li></ul></div>']] as const) {
  policy.push({ name: `tsx: dangerouslySetInnerHTML on ${where}`, files: { 'page.tsx': `export default () => ${body}\n` }, route: 'page.tsx', rendered: html(where === 'the item' ? '<ul><li></li></ul>' : where === 'its subtree' ? '<ul><li><p></p></li></ul>' : '<div><ul><li>A</li></ul></div>'), pick: { tag: 'li' }, expect: 'template' });
}

// ── a component shared by two routes, with the second file written as every way a project does it ──
const cardsFile = cards('<article>Plan</article>\n    <article>Team</article>');
const aPage = `import Cards from '../../components/Cards';\nexport default function A() { return <main><Cards /></main> }\n`;
const sharedWith = (second: Record<string, string>, extra: Record<string, string> = {}): Record<string, string> =>
  ({ 'components/Cards.tsx': cardsFile, 'app/a/page.tsx': aPage, ...extra, ...second });
const mapped3 = (name: string, imports: string, ext = 'tsx') => ({ [`app/b/page.${ext}`]: `${imports}\nexport default function B() {\n  const plans = ['x', 'y', 'z'];\n  return <main>{plans.map(p => <${name} key={p} />)}</main>\n}\n` });
const sharedCase = (name: string, files: Record<string, string>, expect: Case['expect'], extra: Partial<Case> = {}): Case =>
  ({ name: `shared: ${name}`, files, route: 'app/a/page.tsx', rendered: sharedRendered, pick: { tag: 'article', index: 1 }, expect, ...(expect === 'ok' ? { file: 'components/Cards.tsx', item: '<article>Team</article>' } : {}), ...extra });
const MAPPED = /plans\.map in app\/b\/page\.\w+:\d+/;
const shares: Case[] = [
  sharedCase('a .js page maps it', sharedWith(mapped3('Cards', `import Cards from '../../components/Cards';`, 'js')), 'data', { detail: MAPPED }),
  sharedCase('a barrel re-exports it and the page maps it', sharedWith(mapped3('Cards', `import { Cards } from '../../components';`), { 'components/index.ts': `export { default as Cards } from './Cards';\n` }), 'data', { detail: MAPPED }),
  sharedCase('a two-level barrel', sharedWith(mapped3('Cards', `import { Cards } from '../../components';`), { 'components/index.ts': `export * from './ui';\n`, 'components/ui/index.ts': `export { default as Cards } from '../Cards';\n` }), 'data', { detail: MAPPED }),
  sharedCase('next/dynamic', sharedWith(mapped3('Cards', `import dynamic from 'next/dynamic';\nconst Cards = dynamic(() => import('../../components/Cards'));`)), 'data', { detail: MAPPED }),
  sharedCase('React.lazy', sharedWith(mapped3('Cards', `import React from 'react';\nconst Cards = React.lazy(() => import('../../components/Cards'));`)), 'data', { detail: MAPPED }),
  sharedCase('lazy()', sharedWith(mapped3('Cards', `import { lazy } from 'react';\nconst Cards = lazy(() => import('../../components/Cards'));`)), 'data', { detail: MAPPED }),
  sharedCase('an .mdx page imports it', sharedWith({ 'app/b/page.mdx': `import Cards from '../../components/Cards'\n\n# Plans\n\n<Cards />\n` }), 'ambiguous', { detail: 'app/b/page.mdx' }),
  sharedCase('a .md file mentions the import', sharedWith({ 'docs/b.md': `Use \`import Cards from '../components/Cards'\`.\n` }), 'ambiguous', { detail: 'docs/b.md' }),
  sharedCase('a .vue file imports it', sharedWith({ 'src/B.vue': `<script setup>\nimport Cards from '../components/Cards'\n</script>\n<template><Cards v-for="p in 3" /></template>\n` }), 'ambiguous', { detail: 'src/B.vue' }),
  sharedCase('a re-export wrapper', sharedWith(mapped3('Cards', `import Cards from '../../components/Wrapper';`), { 'components/Wrapper.tsx': `export { default } from './Cards';\n` }), 'data', { detail: MAPPED }),
  sharedCase('a wrapper that imports and exports it', sharedWith(mapped3('Cards', `import Cards from '../../components/Wrapper';`), { 'components/Wrapper.tsx': `import Cards from './Cards';\nexport default Cards;\n` }), 'data', { detail: MAPPED }),
  sharedCase('an import in a different case', sharedWith(mapped3('Cards', `import Cards from '../../components/cards';`)), 'data', { detail: MAPPED }),
  sharedCase('an import with its extension', sharedWith(mapped3('Cards', `import Cards from '../../components/Cards.tsx';`)), 'data', { detail: MAPPED }),
  sharedCase('an import through a .js specifier', sharedWith(mapped3('Cards', `import Cards from '../../components/Cards.js';`)), 'data', { detail: MAPPED }),
  sharedCase('an import through a tsconfig path', sharedWith(mapped3('Cards', `import Cards from '@/components/Cards';`), { 'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }\n' }), 'data', { detail: MAPPED }),
  sharedCase('an importer that does not parse', sharedWith({ 'app/b/page.tsx': `import Cards from '../../components/Cards';\nexport default function B( { return <main><Cards /></main>\n` }), 'ambiguous', { detail: 'app/b/page.tsx' }),
  sharedCase('a namespace import', sharedWith({ 'app/b/page.tsx': `import * as UI from '../../components/Cards';\nexport default () => <main><UI.default /></main>\n` }), 'ambiguous', { detail: 'app/b/page.tsx' }),
  sharedCase('an import() that is awaited', sharedWith({ 'app/b/page.tsx': `export default async function B() {\n  const { default: Cards } = await import('../../components/Cards');\n  return <main><Cards /></main>\n}\n` }), 'ambiguous', { detail: 'app/b/page.tsx' }),
  sharedCase('a require()', sharedWith({ 'app/b/page.js': `const Cards = require('../../components/Cards').default;\nmodule.exports = () => <main><Cards /></main>\n` }), 'ambiguous', { detail: 'app/b/page.js' }),
  sharedCase('an import() with a template path', sharedWith({ 'app/b/page.tsx': 'export default async function B({ n }) {\n  const m = await import(`../../components/${n}`);\n  return <main>{m.default}</main>\n}\n' }), 'ambiguous', { detail: 'app/b/page.tsx' }),
  sharedCase('a file too large to read imports it', sharedWith({ 'app/b/big.js': `import Cards from '../../components/Cards';\n${'// padding\n'.repeat(220_000)}` }), 'ambiguous', { detail: 'app/b/big.js' }),
  sharedCase('passed as a value', sharedWith({ 'app/b/page.tsx': `import Cards from '../../components/Cards';\nconst slots = { cards: Cards };\nexport default () => <main>{slots.cards && null}</main>\n` }), 'ambiguous', { detail: 'app/b/page.tsx' }),
  sharedCase('through a barrel, literal on both pages', sharedWith({ 'app/b/page.tsx': `import { Cards } from '../../components';\nexport default () => <main><Cards /></main>\n` }, { 'components/index.ts': `export { default as Cards } from './Cards';\n` }), 'ok'),
  sharedCase('through next/dynamic, literal on both pages', sharedWith({ 'app/b/page.tsx': `import dynamic from 'next/dynamic';\nconst Cards = dynamic(() => import('../../components/Cards'));\nexport default () => <main><Cards /></main>\n` }), 'ok'),
  sharedCase('a test file that maps it is not a page', sharedWith(mapped3('Cards', `import Cards from '../../components/Cards';`, 'test.tsx')), 'ok'),
  sharedCase('a page in a folder named test maps it', sharedWith({ 'app/test/page.tsx': mapped3('Cards', `import Cards from '../../components/Cards';`)['app/b/page.tsx'] }), 'data', { detail: /plans\.map in app\/test\/page\.tsx:\d+/ }),
  sharedCase('the route is a wrapper that re-exports it', { 'components/Cards.tsx': cardsFile, 'app/a/page.tsx': `export { default } from '../../components/Cards';\n` }, 'ok', { rendered: html('<section class="cards"><article>Plan</article><article>Team</article></section>') }),
  sharedCase('the layout renders it once', { 'components/Cards.tsx': cardsFile, 'app/layout.tsx': `import Cards from '../components/Cards';\nexport default function Layout({ children }) { return <body><Cards />{children}</body> }\n`, 'app/a/page.tsx': `export default () => <main>None</main>\n` }, 'ok', { rendered: html('<body><section class="cards"><article>Plan</article><article>Team</article></section><main>None</main></body>') }),
];

// ── helper components in the page file ──
const helperPage = (rest: string, header = 'function Header() {\n  return <header><nav><ul>\n    <li>Home</li>\n    <li>Docs</li>\n  </ul></nav></header>\n}\n') => `${header}${rest}`;
const helperRendered = html('<main><header><nav><ul><li>Home</li><li>Docs</li></ul></nav></header><p>x</p></main>');
const helper = (name: string, files: Record<string, string>, expect: Case['expect'], extra: Partial<Case> = {}): Case =>
  ({ name: `helper: ${name}`, files, route: 'page.tsx', rendered: helperRendered, pick: { tag: 'li', index: 1 }, expect, ...(expect === 'ok' ? { file: 'page.tsx', item: '<li>Docs</li>' } : {}), ...extra });
const helpers: Case[] = [
  helper('rendered once, literally', { 'page.tsx': helperPage('export default function Page() {\n  return <main><Header /><p>x</p></main>\n}\n') }, 'ok'),
  helper('rendered with props', { 'page.tsx': helperPage('export default function Page() {\n  return <main><Header a="1" /><p>x</p></main>\n}\n') }, 'ok'),
  helper('rendered from a .map()', { 'page.tsx': helperPage('export default function Page() {\n  return <main>{[1].map(n => <Header />)}<p>x</p></main>\n}\n') }, 'data', { detail: /\[1\]\.map in page\.tsx:\d+/ }),
  helper('rendered behind a conditional', { 'page.tsx': helperPage('export default function Page() {\n  return <main>{show && <Header />}<p>x</p></main>\n}\n') }, 'data', { detail: /conditionally in page\.tsx:\d+/ }),
  helper('rendered twice', { 'page.tsx': helperPage('export default function Page() {\n  return <main><Header /><Header /><p>x</p></main>\n}\n') }, 'ambiguous', { detail: 'page.tsx renders Header 2 times', instance: { count: 2, component: 'Header', root: false, pageLine: 8 } }),
  helper('passed around as a value', { 'page.tsx': helperPage('const Alias = Header;\nexport default function Page() {\n  return <main><Header /><p>x</p></main>\n}\n') }, 'ambiguous', { detail: 'page.tsx' }),
  helper('never rendered', { 'page.tsx': helperPage('export default function Page() {\n  return <main><p>x</p></main>\n}\n') }, 'ambiguous'),
  helper('wrapped in a component with children', { 'page.tsx': helperPage('export default function Page() {\n  return <main><Frame><Header /></Frame><p>x</p></main>\n}\n') }, 'template', { detail: '<Frame>' }),
  helper('exported, and another file maps it', { 'page.tsx': helperPage('export default function Page() {\n  return <main><Header /><p>x</p></main>\n}\n', 'export function Header() {\n  return <header><nav><ul>\n    <li>Home</li>\n    <li>Docs</li>\n  </ul></nav></header>\n}\n'),
    'other.tsx': `import { Header } from './page';\nexport default () => <main>{[1, 2].map(n => <Header />)}</main>\n` }, 'data', { detail: /\[1, 2\]\.map in other\.tsx:\d+/ }),
  helper('exported, and another file renders it once', { 'page.tsx': helperPage('export default function Page() {\n  return <main><Header /><p>x</p></main>\n}\n', 'export function Header() {\n  return <header><nav><ul>\n    <li>Home</li>\n    <li>Docs</li>\n  </ul></nav></header>\n}\n'),
    'other.tsx': `import { Header } from './page';\nexport default () => <main><Header /></main>\n` }, 'ok'),
  helper('an arrow component', { 'page.tsx': helperPage('export default function Page() {\n  return <main><Header /><p>x</p></main>\n}\n', 'const Header = () => (\n  <header><nav><ul>\n    <li>Home</li>\n    <li>Docs</li>\n  </ul></nav></header>\n);\n') }, 'ok'),
];

// ── data is data: an item an expression renders is never reported stale ──
const dataNotStale: Case[] = [
  { name: 'data: Astro .map() beside an unrelated literal list', files: { 'src/pages/index.astro': `---\nconst plans = [{ name: 'Pro' }];\n---\n<header><ul><li>Home</li></ul></header>\n<main>\n  <ul>\n    {plans.map(p => <li>{p.name}</li>)}\n  </ul>\n</main>\n` },
    route: 'src/pages/index.astro', rendered: html('<header><ul><li>Home</li></ul></header><main><ul><li>Pro</li></ul></main>'), pick: { tag: 'li', index: 1 }, expect: 'data', detail: /plans\.map in src\/pages\/index\.astro:\d+/, generated: true },
  { name: 'data: Next && beside an unrelated literal list', files: { 'page.tsx': `export default function Page() {\n  return <><header><ul><li>Home</li></ul></header><main><ul>{show && <li>Pro</li>}</ul></main></>\n}\n` },
    route: 'page.tsx', rendered: html('<header><ul><li>Home</li></ul></header><main><ul><li>Pro</li></ul></main>'), pick: { tag: 'li', index: 1 }, expect: 'data', detail: /conditionally in page\.tsx:\d+/, generated: true },
  { name: 'data: Next ternary beside an unrelated literal list', files: { 'page.tsx': `export default function Page() {\n  return <><header><ul><li>Home</li></ul></header><main><ul>{show ? <li>Pro</li> : <li>Free</li>}</ul></main></>\n}\n` },
    route: 'page.tsx', rendered: html('<header><ul><li>Home</li></ul></header><main><ul><li>Pro</li></ul></main>'), pick: { tag: 'li', index: 1 }, expect: 'data', detail: /conditionally in page\.tsx:\d+/, generated: true },
  { name: 'stale: the text changed on disk, structure the same', ...page('<ul><li>One</li></ul>', 'stale', { tag: 'li' }, { rendered: html('<ul><li>Changed</li></ul>') }) },
];

// ── Astro: a component shared by two routes ──
const sharedAstro = `<ul>\n  <li>One</li>\n  <li>Two</li>\n</ul>\n`;
const astroPageWith = (name: string, use: string, imp = `import ${name} from '../components/Shared.astro';`) => `---\n${imp}\nconst plans = ['x', 'y'];\nconst show = true;\n---\n<main>\n  ${use}\n</main>\n`;
const astroShared = (name: string, bUse: string, bImport?: string): Record<string, string> => ({
  'src/components/Shared.astro': sharedAstro,
  'src/pages/a.astro': astroPageWith(name, `<${name} />`),
  'src/pages/b.astro': astroPageWith(name, bUse, bImport),
});
const astroSharedCase = (name: string, files: Record<string, string>, expect: Case['expect'], extra: Partial<Case> = {}): Case =>
  ({ name: `astro shared: ${name}`, files, route: 'src/pages/a.astro', rendered: html('<main><ul><li>One</li><li>Two</li></ul></main>'), pick: { tag: 'li', index: 1 }, expect, ...(expect === 'ok' ? { file: 'src/components/Shared.astro', item: '<li>Two</li>' } : {}), ...extra });
const astroShares: Case[] = [
  astroSharedCase('literal on /a and /b, import named like the file', astroShared('Shared', '<Shared />'), 'ok'),
  astroSharedCase('literal on /a and /b, renamed import', astroShared('Cards', '<Cards />'), 'ok'),
  astroSharedCase('used in a .map()', astroShared('Shared', '{plans.map(p => <Shared />)}'), 'data', { detail: /plans\.map in src\/pages\/b\.astro:\d+/ }),
  astroSharedCase('used conditionally', astroShared('Shared', '{show && <Shared />}'), 'data', { detail: /conditionally in src\/pages\/b\.astro:\d+/ }),
  astroSharedCase('used with props', astroShared('Shared', '<Shared title="x" />'), 'ok', { pageCount: 2, component: 'Shared' }),
  astroSharedCase('used with a slot', astroShared('Shared', '<Shared><p>x</p></Shared>'), 'ok', { pageCount: 2, component: 'Shared' }),
  astroSharedCase('used twice', astroShared('Shared', '<Shared /><Shared />'), 'ambiguous', { detail: 'src/pages/b.astro renders Shared 2 times', instance: { count: 2, component: 'Shared', root: false } }),
  astroSharedCase('used as a value in the frontmatter', { ...astroShared('Shared', '<Shared />'), 'src/pages/b.astro': astroPageWith('Shared', '<Shared />', `import Shared from '../components/Shared.astro';\nconst all = [Shared];`) }, 'ambiguous', { detail: 'src/pages/b.astro' }),
  astroSharedCase('the route does not render it', { ...astroShared('Shared', '<Shared />'), 'src/pages/a.astro': '<main><p>None</p></main>\n' }, 'ambiguous'),
];

// ── glob and computed loads ──
const onlyA = (extra: Record<string, string>): Record<string, string> => ({ 'src/components/Shared.astro': sharedAstro, 'src/pages/a.astro': astroPageWith('Shared', '<Shared />'), ...extra });
const globPage = (call: string) => `---\nconst mods = ${call};\n---\n<main><p>x</p></main>\n`;
const GLOBBED = (kind: string, file: string) => new RegExp(`Shared is loaded by ${kind.replace(/\./g, '\\.')} in ${file.replace(/\./g, '\\.')}:\\d+, so Radial can't tell how many times it shows`);
const jsxOnlyA = (extra: Record<string, string>) => sharedWith({}, extra);
const globs: Case[] = [
  astroSharedCase('import.meta.glob', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('../components/*.astro')`) }), 'ambiguous', { detail: GLOBBED('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('import.meta.glob, eager with options', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('../components/*.astro', { eager: true, import: 'default', query: '?raw' })`) }), 'ambiguous', { detail: GLOBBED('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('import.meta.globEager', onlyA({ 'src/pages/g.astro': globPage(`import.meta.globEager('../components/*.astro')`) }), 'ambiguous', { detail: GLOBBED('import.meta.globEager', 'src/pages/g.astro') }),
  astroSharedCase('Astro.glob', onlyA({ 'src/pages/g.astro': globPage(`await Astro.glob('../components/*.astro')`) }), 'ambiguous', { detail: GLOBBED('Astro.glob', 'src/pages/g.astro') }),
  astroSharedCase('a glob with an array of patterns', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob(['../layouts/*.astro', '../components/**/*.astro'])`) }), 'ambiguous', { detail: GLOBBED('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('a glob with a brace pattern', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('../{components,layouts}/*.astro')`) }), 'ambiguous', { detail: GLOBBED('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('a glob that excludes the component', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob(['../components/*.astro', '!../components/Shared.astro'])`) }), 'ok'),
  astroSharedCase('a glob that excludes other files only', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob(['../components/*.astro', '!../components/Other.astro'])`) }), 'ambiguous', { detail: GLOBBED('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('a root-relative glob', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('/src/components/*.astro')`) }), 'ambiguous', { detail: GLOBBED('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('a glob in the same folder as another folder', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('../other/*.astro')`) }), 'ok'),
  astroSharedCase('a glob that only matches .md content', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('../content/*.md')`), 'src/content/post.md': '# Hi\n' }), 'ok'),
  astroSharedCase('a glob that only matches .json content', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('../data/*.json')`), 'src/data/a.json': '{}\n' }), 'ok'),
  astroSharedCase('a glob with a variable pattern', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob(pattern)`) }), 'ambiguous', { detail: /src\/pages\/g\.astro:\d+ loads modules with a computed path/ }),
  astroSharedCase('the globlist reproduction', onlyA({ 'src/pages/globlist.astro': `---\nconst rows = [1, 2, 3];\nconst mods = import.meta.glob('../components/*.astro');\n---\n<main>{rows.map(r => <p>{Object.keys(mods).length}</p>)}</main>\n` }), 'ambiguous', { detail: GLOBBED('import.meta.glob', 'src/pages/globlist.astro') }),
  sharedCase('a Vite glob in a JSX file', jsxOnlyA({ 'app/b/page.tsx': `const mods = import.meta.glob('../../components/*.tsx');\nexport default () => <main>{Object.keys(mods).length}</main>\n` }), 'ambiguous', { detail: /Cards is loaded by import\.meta\.glob in app\/b\/page\.tsx:1/ }),
  sharedCase('an eager Vite glob in a JSX file', jsxOnlyA({ 'app/b/page.tsx': `const mods = import.meta.glob<{ default: unknown }>('../../components/*.tsx', { eager: true });\nexport default () => <main>{Object.keys(mods).length}</main>\n` }), 'ambiguous', { detail: /Cards is loaded by import\.meta\.glob in app\/b\/page\.tsx:1/ }),
  sharedCase('a glob in a non-page module', jsxOnlyA({ 'lib/registry.ts': `export const all = import.meta.glob(['../components/*.tsx']);\n` }), 'ambiguous', { detail: /Cards is loaded by import\.meta\.glob in lib\/registry\.ts:1/ }),
  sharedCase('require.context', jsxOnlyA({ 'app/b/page.js': `const ctx = require.context('../../components', true, /\\.tsx$/);\nmodule.exports = () => ctx.keys().length\n` }), 'ambiguous', { detail: /Cards is loaded by require\.context in app\/b\/page\.js:1/ }),
  sharedCase('require.context that does not recurse into the folder', jsxOnlyA({ 'app/b/page.js': `const ctx = require.context('../..', false, /\\.tsx$/);\nmodule.exports = () => ctx.keys().length\n` }), 'ok'),
  sharedCase('require.context whose pattern misses it', jsxOnlyA({ 'app/b/page.js': `const ctx = require.context('../../components', true, /\\.vue$/);\nmodule.exports = () => ctx.keys().length\n` }), 'ok'),
  // computed loads
  sharedCase('a computed import() in a page', jsxOnlyA({ 'app/b/page.tsx': `export default async function B({ name }) {\n  const m = await import(name);\n  return <main>{m.default}</main>\n}\n` }), 'ambiguous', { detail: /app\/b\/page\.tsx:2 loads modules with a computed path/ }),
  sharedCase('a computed require() in a page', jsxOnlyA({ 'app/b/page.js': `module.exports = ({ name }) => require(name)\n` }), 'ambiguous', { detail: /app\/b\/page\.js:1 loads modules with a computed path/ }),
  sharedCase('an import() with a concatenated path', jsxOnlyA({ 'app/b/page.tsx': `export default async function B({ n }) { const m = await import('../x/' + n); return <main>{m.default}</main> }\n` }), 'ambiguous', { detail: /app\/b\/page\.tsx:1 loads modules with a computed path/ }),
  sharedCase('an import() whose template starts with a variable', jsxOnlyA({ 'app/b/page.tsx': 'export default async function B({ n }) { const m = await import(`${n}/x`); return <main>{m.default}</main> }\n' }), 'ambiguous', { detail: /app\/b\/page\.tsx:1 loads modules with a computed path/ }),
  sharedCase('a computed import() in a lib module', jsxOnlyA({ 'lib/load.ts': `export const load = (n: string) => import(n);\n` }), 'ambiguous', { detail: /lib\/load\.ts:1 loads modules with a computed path/ }),
  sharedCase('a computed import() in astro.config.mjs', jsxOnlyA({ 'astro.config.mjs': `export default { integrations: [await import(process.env.X)] };\n` }), 'ok'),
  sharedCase('a computed import() in vite.config.ts', jsxOnlyA({ 'vite.config.ts': `export default async () => (await import(process.env.X)).default;\n` }), 'ok'),
  sharedCase('a computed import() in a script', jsxOnlyA({ 'scripts/build.mjs': `const m = await import(process.argv[2]);\n` }), 'ok'),
  sharedCase('a computed import() in a test', jsxOnlyA({ 'app/b/page.test.tsx': `test('x', async () => { await import(name) })\n` }), 'ok'),
  sharedCase('a computed import() in tests/', jsxOnlyA({ 'tests/load.ts': `export const l = (n: string) => require(n);\n` }), 'ok'),
  sharedCase('a computed import() in __tests__', jsxOnlyA({ 'lib/__tests__/load.ts': `export const l = (n: string) => import(n);\n` }), 'ok'),
  sharedCase('a glob in a script', jsxOnlyA({ 'scripts/list.mjs': `const m = import.meta.glob('../components/*.tsx');\n` }), 'ok'),
  sharedCase('a computed import() in a node_modules file', jsxOnlyA({ 'node_modules/x/index.js': `module.exports = n => require(n);\n` }), 'ok'),
  astroSharedCase('a computed import() in an Astro page', onlyA({ 'src/pages/g.astro': `---\nconst m = await import(Astro.url.pathname);\n---\n<main><p>x</p></main>\n` }), 'ambiguous', { detail: /src\/pages\/g\.astro:2 loads modules with a computed path/ }),
  astroSharedCase('a computed import() in astro.config.mjs', onlyA({ 'astro.config.mjs': `export default { x: await import(process.env.X) };\n` }), 'ok'),
  sharedCase('a literal import() does not count as computed', jsxOnlyA({ 'app/b/page.tsx': `export default async function B() { const m = await import('../../lib/x'); return <main>{String(m)}</main> }\n`, 'lib/x.ts': 'export default 1;\n' }), 'ok'),
  sharedCase('an import() with a template and a static prefix', jsxOnlyA({ 'app/b/page.tsx': 'export default async function B({ n }) { const m = await import(`../../lib/${n}`); return <main>{m.default}</main> }\n', 'lib/x.ts': 'export default 1;\n' }), 'ok'),
];
// ── a page count that can't be too small ──
const pageCounts: Case[] = [
  astroSharedCase('used by three pages', { ...astroShared('Shared', '<Shared />'), 'src/pages/c.astro': astroPageWith('Shared', '<Shared />') }, 'ok', { pageCount: 3, component: 'Shared' }),
  astroSharedCase('used by three pages, one of them also rendered by a fourth', { ...astroShared('Shared', '<Shared />'), 'src/pages/c.astro': astroPageWith('Shared', '<Shared />'), 'src/pages/d.astro': `---\nimport C from './c.astro';\n---\n<main><C /></main>\n` }, 'ok', { pageCount: 4, component: 'Shared' }),
];

// ── a layout's own markup: a nav link, a footer column ──
const NAV = `<li><a href="/">Home</a></li>\n  <li><a href="/about">About</a></li>`;
const layoutAstro = (extra = '', slot = '<slot />') => `---\nconst { title } = Astro.props;\n---\n<html lang="en"><head><title>{title}</title></head><body><nav><ul>\n  ${NAV}\n</ul></nav>${extra}<main>${slot}</main></body></html>\n`;
const layoutPage = (body: string, imp = `import Layout from '../layouts/Layout.astro';`, name = 'Layout') =>
  `---\n${imp}\nconst plans = ['x', 'y'];\nconst show = true;\n---\n${body.replace(/Layout/g, name)}\n`;
const useLayout = (inner = '<h1>One</h1>') => `<Layout title="Page">\n  ${inner}\n</Layout>`;
const layoutFiles = (third: string, extra: Record<string, string> = {}): Record<string, string> => ({
  'src/layouts/Layout.astro': layoutAstro(),
  'src/pages/p1.astro': layoutPage(useLayout()),
  'src/pages/p2.astro': layoutPage(useLayout('<h1>Two</h1>')),
  'src/pages/p3.astro': third,
  ...extra,
});
const layoutRendered = html('<nav><ul><li><a href="/">Home</a></li><li><a href="/about">About</a></li></ul></nav><main><h1>One</h1></main>');
const layoutCase = (name: string, files: Record<string, string>, expect: Case['expect'], extra: Partial<Case> = {}): Case =>
  ({ name: `layout: ${name}`, files, route: 'src/pages/p1.astro', rendered: layoutRendered, pick: { tag: 'li', index: 1 }, expect,
    ...(expect === 'ok' ? { file: 'src/layouts/Layout.astro', item: '<li><a href="/about">About</a></li>' } : {}), ...extra });
const nextLayout = (nav = '<li>Home</li>\n          <li>Docs</li>') => `export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n      <body>\n        <nav><ul>\n          ${nav}\n        </ul></nav>\n        {children}\n      </body>\n    </html>\n  )\n}\n`;
const nextPage = (name: string) => `export default function ${name}() { return <main>${name}</main> }\n`;
const nextLayoutRendered = html('<nav><ul><li>Home</li><li>Docs</li></ul></nav><main>About</main>');
const nextLayoutCase = (name: string, files: Record<string, string>, route: string, expect: Case['expect'], extra: Partial<Case> = {}): Case =>
  ({ name: `layout: ${name}`, files, route, rendered: nextLayoutRendered, pick: { tag: 'li', index: 1 }, expect, ...(expect === 'ok' ? { item: '<li>Docs</li>' } : {}), ...extra });
const shell = `export default function Shell({ title, children }) {\n  return <div>\n    <nav><ul>\n      <li>Home</li>\n      <li>Docs</li>\n    </ul></nav>\n    {children}\n  </div>\n}\n`;
const shellRendered = html('<div><nav><ul><li>Home</li><li>Docs</li></ul></nav><p>A</p></div>');
const shellCase = (name: string, b: string, expect: Case['expect'], extra: Partial<Case> = {}): Case =>
  ({ name: `layout: ${name}`, files: { 'components/Shell.tsx': shell, 'a.tsx': `import Shell from './components/Shell';\nexport default () => <Shell title="a"><p>A</p></Shell>\n`, 'b.tsx': b }, route: 'a.tsx', rendered: shellRendered,
    pick: { tag: 'li', index: 1 }, expect, ...(expect === 'ok' ? { file: 'components/Shell.tsx', item: '<li>Docs</li>' } : {}), ...extra });
const fallbackRendered = html('<nav><ul><li><a href="/">Home</a></li><li><a href="/about">About</a></li></ul></nav><main><ul><li>One</li><li>Two</li></ul></main>');
const layouts: Case[] = [
  layoutCase('Astro nav link, a layout used by 3 pages, with props and children', layoutFiles(layoutPage(useLayout('<h1>Three</h1>'))), 'ok', { pageCount: 3 }),
  layoutCase('Astro nav link, picked on the third page', layoutFiles(layoutPage(useLayout('<h1>Three</h1>'))), 'ok', { pageCount: 3, route: 'src/pages/p3.astro' }),
  layoutCase('Astro layout rendered inside a map on one page', layoutFiles(layoutPage('{plans.map(p => <Layout><h1>x</h1></Layout>)}')), 'data', { detail: /plans\.map in src\/pages\/p3\.astro:\d+/, generated: true }),
  layoutCase('Astro layout rendered behind a conditional on one page', layoutFiles(layoutPage('{show && <Layout><h1>x</h1></Layout>}')), 'data', { detail: /conditionally in src\/pages\/p3\.astro:\d+/ }),
  layoutCase('Astro layout rendered twice on one page', layoutFiles(layoutPage(`${useLayout()}\n${useLayout()}`)), 'ambiguous', { detail: 'src/pages/p3.astro renders Layout 2 times', instance: { count: 2, component: 'Layout', root: false } }),
  layoutCase('Astro layout imported through a barrel', layoutFiles(layoutPage(useLayout('<h1>Three</h1>'), `import { Layout } from '../layouts';`), { 'src/layouts/index.ts': `export { default as Layout } from './Layout.astro';\n` }), 'ok', { pageCount: 3 }),
  layoutCase('Astro layout imported through a barrel and mapped', layoutFiles(layoutPage('{plans.map(p => <Layout><h1>x</h1></Layout>)}', `import { Layout } from '../layouts';`), { 'src/layouts/index.ts': `export { default as Layout } from './Layout.astro';\n` }), 'data', { detail: /plans\.map in src\/pages\/p3\.astro:\d+/ }),
  layoutCase('Astro layout imported by an .mdx page', layoutFiles(layoutPage(useLayout()), { 'src/pages/p4.mdx': `import Layout from '../layouts/Layout.astro'\n\n<Layout>Hi</Layout>\n` }), 'ambiguous', { detail: 'src/pages/p4.mdx' }),
  layoutCase('Astro layout nested in a layout', { ...layoutFiles(layoutPage(useLayout())), 'src/layouts/Doc.astro': `---\nimport Layout from './Layout.astro';\n---\n<Layout><article><slot /></article></Layout>\n`,
    'src/pages/p3.astro': `---\nimport Doc from '../layouts/Doc.astro';\n---\n<Doc><h1>Three</h1></Doc>\n` }, 'ok', { pageCount: 3 }),
  layoutCase('Astro layout with a named slot, the item outside it', layoutFiles(layoutPage(`<Layout title="Page"><h1>Three</h1><p slot="aside">Side</p></Layout>`), { 'src/layouts/Layout.astro': layoutAstro(`<aside><slot name="aside" /></aside>`) }), 'ok', { pageCount: 3 }),
  layoutCase('Astro layout with a slot fallback: the item inside it, and another page passes children', { ...layoutFiles(layoutPage(useLayout('<h1>Three</h1>')), { 'src/layouts/Layout.astro': layoutAstro('', `<slot><ul><li>One</li><li>Two</li></ul></slot>`) }), 'src/pages/p1.astro': layoutPage('<Layout />'), 'src/pages/p2.astro': layoutPage('<Layout />') }, 'data',
    { rendered: fallbackRendered, pick: { tag: 'li', index: 3 }, detail: 'props or children' }),
  layoutCase('Astro layout with a slot fallback: the item inside it, and no page passes children', { ...layoutFiles(layoutPage('<Layout />'), { 'src/layouts/Layout.astro': layoutAstro('', `<slot><ul><li>One</li><li>Two</li></ul></slot>`) }), 'src/pages/p1.astro': layoutPage('<Layout />'), 'src/pages/p2.astro': layoutPage('<Layout />') }, 'ok',
    { rendered: fallbackRendered, pick: { tag: 'li', index: 3 }, file: 'src/layouts/Layout.astro', item: '<li>Two</li>', pageCount: 3 }),
  layoutCase('Astro layout with a directive on the item', layoutFiles(layoutPage(useLayout()), { 'src/layouts/Layout.astro': layoutAstro().replace('<li><a href="/about">', '<li v-if="x"><a href="/about">') }), 'template'),
  layoutCase('Astro layout with an id on the item', layoutFiles(layoutPage(useLayout()), { 'src/layouts/Layout.astro': layoutAstro().replace('<li><a href="/about">', '<li id="about"><a href="/about">') }), 'identity'),
  nextLayoutCase('Next nav item in app/layout.tsx, a layout over 3 pages', { 'app/layout.tsx': nextLayout(), 'app/page.tsx': nextPage('Home'), 'app/about/page.tsx': nextPage('About'), 'app/blog/page.tsx': nextPage('Blog'), 'app/@modal/page.tsx': nextPage('Modal') }, 'app/about/page.tsx', 'ok', { file: 'app/layout.tsx', pageCount: 3 }),
  nextLayoutCase('Next nav item in a nested layout.tsx, 2 pages beneath it', { 'app/layout.tsx': nextLayout('<li>Other</li>').replace(/<html[\s\S]*<\/html>/, '<html><body>{children}</body></html>'), 'app/page.tsx': nextPage('Home'), 'app/dash/layout.tsx': `export default function Dash({ children }) {\n  return <section>\n    <nav><ul>\n      <li>Home</li>\n      <li>Docs</li>\n    </ul></nav>\n    {children}\n  </section>\n}\n`,
    'app/dash/page.tsx': nextPage('Dash'), 'app/dash/settings/page.tsx': nextPage('Settings') }, 'app/dash/page.tsx', 'ok', { file: 'app/dash/layout.tsx', pageCount: 2, rendered: html('<section><nav><ul><li>Home</li><li>Docs</li></ul></nav><main>Dash</main></section>') }),
  nextLayoutCase('Next nav item in a nested layout.tsx, picked on a page outside it', { 'app/layout.tsx': nextLayout('<li>Other</li>').replace(/<html[\s\S]*<\/html>/, '<html><body>{children}</body></html>'), 'app/page.tsx': nextPage('Home'), 'app/dash/layout.tsx': `export default function Dash({ children }) {\n  return <section>\n    <nav><ul>\n      <li>Home</li>\n      <li>Docs</li>\n    </ul></nav>\n    {children}\n  </section>\n}\n`, 'app/dash/page.tsx': nextPage('Dash') },
    'app/page.tsx', 'ambiguous', { rendered: html('<section><nav><ul><li>Home</li><li>Docs</li></ul></nav><main>Home</main></section>') }),
  nextLayoutCase('Next nav item mapped in app/layout.tsx', { 'app/layout.tsx': nextLayout('{links.map(l => <li>{l}</li>)}'), 'app/page.tsx': nextPage('Home') }, 'app/page.tsx', 'data'),
  shellCase('a React layout component, used by 2 pages with props and children', `import Shell from './components/Shell';\nexport default () => <Shell title="b"><p>B</p></Shell>\n`, 'ok', { pageCount: 2 }),
  shellCase('a React layout component rendered in a map on one page', `import Shell from './components/Shell';\nexport default () => <>{[1, 2].map(n => <Shell><p>B</p></Shell>)}</>\n`, 'data', { detail: /\[1, 2\]\.map in b\.tsx:\d+/ }),
];
// ── v8: aliases, glob call forms, template prefixes, more file types, dynamic routes ──
const viteConfig = (alias: string, file = 'astro.config.mjs') => ({ [file]: `import { defineConfig } from 'astro/config';\nexport default defineConfig({\n  vite: { resolve: { alias: { ${alias} } } },\n});\n` });
const GLOB = (kind = 'import\\.meta\\.glob') => (file: string) => new RegExp(`Shared is loaded by ${kind} in ${file.replace(/\./g, '\\.')}:\\d+`);
const globCard = GLOBBED;
const aliasCases: Case[] = [
  astroSharedCase('a Vite alias in astro.config.mjs, glob through it', onlyA({ ...viteConfig(`'@components': '/src/components'`), 'src/pages/g.astro': globPage(`import.meta.glob('@components/*.astro')`) }), 'ambiguous', { detail: globCard('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('a Vite alias in vite.config.ts, glob through it', onlyA({ ...viteConfig(`'@comp': './src/components'`, 'vite.config.ts'), 'src/pages/g.astro': globPage(`import.meta.glob('@comp/*.astro')`) }), 'ambiguous', { detail: globCard('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('a Vite alias array with find and replacement', onlyA({ 'vite.config.mjs': `export default { resolve: { alias: [{ find: '@x', replacement: '/src/components' }] } };\n`, 'src/pages/g.astro': globPage(`import.meta.glob('@x/*.astro')`) }), 'ambiguous', { detail: globCard('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('a # subpath import in package.json, glob through it', onlyA({ 'package.json': '{ "name": "x", "imports": { "#comp/*": "./src/components/*" } }\n', 'src/pages/g.astro': globPage(`import.meta.glob('#comp/*.astro')`) }), 'ambiguous', { detail: globCard('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('tsconfig paths still resolve a glob', onlyA({ 'tsconfig.json': '{ "compilerOptions": { "paths": { "@c/*": ["./src/components/*"] } } }\n', 'src/pages/g.astro': globPage(`import.meta.glob('@c/*.astro')`) }), 'ambiguous', { detail: globCard('import.meta.glob', 'src/pages/g.astro') }),
  astroSharedCase('a glob prefix nothing defines', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('@nowhere/*.astro')`) }), 'ambiguous', { detail: /src\/pages\/g\.astro:2 loads files with a pattern Radial can't resolve \(@nowhere\/\*\.astro\)/ }),
  astroSharedCase('a glob through an alias written with a computed path', onlyA({ 'astro.config.mjs': `import path from 'node:path';\nexport default { vite: { resolve: { alias: { '@components': path.resolve(process.cwd(), 'src/components') } } } };\n`, 'src/pages/g.astro': globPage(`import.meta.glob('@components/*.astro')`) }), 'ambiguous', { detail: /src\/pages\/g\.astro:2 loads files with a pattern Radial can't resolve/ }),
  astroSharedCase('a bare glob prefix (no dot, no slash)', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob('components/*.astro')`) }), 'ambiguous', { detail: /can't resolve \(components\/\*\.astro\)/ }),
  astroSharedCase('a glob with an unresolvable prefix that only excludes', onlyA({ 'src/pages/g.astro': globPage(`import.meta.glob(['../content/*.md', '!@nowhere/*.astro'])`), 'src/content/a.md': '# a\n' }), 'ok'),
  // plain imports through an alias
  astroSharedCase('imported once through a Vite alias', { ...astroShared('Shared', '<Shared />', `import Shared from '@components/Shared.astro';`), ...viteConfig(`'@components': '/src/components'`) }, 'ok', { pageCount: 2, component: 'Shared' }),
  astroSharedCase('imported in a map through a Vite alias', { ...astroShared('Shared', '{plans.map(p => <Shared />)}', `import Shared from '@components/Shared.astro';`), ...viteConfig(`'@components': '/src/components'`) }, 'data', { detail: /plans\.map in src\/pages\/b\.astro:\d+/ }),
  astroSharedCase('imported in a map through an alias in vite.config.ts', { ...astroShared('Shared', '{plans.map(p => <Shared />)}', `import Shared from '@c/Shared';`), ...viteConfig(`'@c': './src/components'`, 'vite.config.ts') }, 'data', { detail: /plans\.map in src\/pages\/b\.astro:\d+/ }),
  astroSharedCase('imported in a map through a # import', { ...astroShared('Shared', '{plans.map(p => <Shared />)}', `import Shared from '#ui/Shared.astro';`), 'package.json': '{ "imports": { "#ui/*": "./src/components/*" } }\n' }, 'data', { detail: /plans\.map in src\/pages\/b\.astro:\d+/ }),
  astroSharedCase('imported once through an alias nothing defines', astroShared('Shared', '<Shared />', `import Shared from '@ghost/ui/Shared.astro';`), 'ok', { pageCount: 2, component: 'Shared' }),
  astroSharedCase('imported in a map through an alias nothing defines', astroShared('Shared', '{plans.map(p => <Shared />)}', `import Shared from '@ghost/ui/Shared.astro';`), 'data', { detail: /plans\.map in src\/pages\/b\.astro:\d+/ }),
  astroSharedCase('imported in a map through an alias nothing defines, in another case without the extension', astroShared('Shared', '{show && <Shared />}', `import Shared from '@ghost/ui/shared';`), 'data', { detail: /conditionally in src\/pages\/b\.astro:\d+/ }),
  astroSharedCase('an installed package of the same name is not the component', { ...astroShared('Shared', '{plans.map(p => <Shared />)}', `import Shared from 'shared';`), 'node_modules/shared/index.js': 'export default 1;\n' }, 'ok', { pageCount: 1, component: 'Shared' }),
  astroSharedCase('a declared dependency of the same name is not the component', { ...astroShared('Shared', '{plans.map(p => <Shared />)}', `import Shared from 'shared';`), 'package.json': '{ "dependencies": { "shared": "1.0.0" } }\n' }, 'ok', { pageCount: 1, component: 'Shared' }),
  astroSharedCase('a require through an alias nothing defines, in a map', { ...astroShared('Shared', '<Shared />'), 'src/lib/loader.js': `const S = require('@ghost/Shared.astro');\nexport const all = [1, 2].map(() => S);\n` }, 'ambiguous', { detail: /src\/lib\/loader\.js/ }),
];
const meta = (body: string) => jsxOnlyA({ 'app/b/page.tsx': `${body}\nexport default () => <main>{Object.keys(g).length}</main>\n` });
const CARDS_GLOB = /Cards is loaded by import\.meta\.glob in app\/b\/page\.tsx:\d+/;
const COMPUTED = (file: string) => new RegExp(`${file.replace(/\./g, '\\.')}:\\d+ loads modules with a computed path`);
const forms: Case[] = [
  sharedCase('glob split over lines', meta(`const g = import.meta\n  .glob('../../components/*.tsx');`), 'ambiguous', { detail: CARDS_GLOB }),
  sharedCase('glob with optional chaining', meta(`const g = import.meta?.glob('../../components/*.tsx');`), 'ambiguous', { detail: CARDS_GLOB }),
  sharedCase('glob through an index with single quotes', meta(`const g = import.meta['glob']('../../components/*.tsx');`), 'ambiguous', { detail: CARDS_GLOB }),
  sharedCase('glob through an index with double quotes', meta(`const g = import.meta["globEager"]("../../components/*.tsx");`), 'ambiguous', { detail: /Cards is loaded by import\.meta\.globEager/ }),
  sharedCase('glob with a comment between the parts', meta(`const g = import.meta /* x */ . // y\n  glob /* z */ ('../../components/*.tsx');`), 'ambiguous', { detail: CARDS_GLOB }),
  sharedCase('glob after import.meta is put in a variable', meta(`const m = import.meta;\nconst g = m.glob('../../components/*.tsx');`), 'ambiguous', { detail: COMPUTED('app/b/page.tsx') }),
  sharedCase('import.meta passed to a function', meta(`const g = Object.keys(helper(import.meta));`), 'ambiguous', { detail: COMPUTED('app/b/page.tsx') }),
  sharedCase('import.meta spread', meta(`const g = { ...import.meta };`), 'ambiguous', { detail: COMPUTED('app/b/page.tsx') }),
  sharedCase('import.meta indexed by a computed key', meta(`const k = 'glob'; const g = import.meta[k]('../../components/*.tsx');`), 'ambiguous', { detail: COMPUTED('app/b/page.tsx') }),
  sharedCase('glob referenced without a call', meta(`const f = import.meta.glob; const g = f('../../components/*.tsx');`), 'ambiguous', { detail: COMPUTED('app/b/page.tsx') }),
  sharedCase('import.meta.env is safe', meta(`const g = { a: import.meta.env.MODE, b: import.meta.url, c: import.meta.hot, d: import.meta.dirname, e: import.meta.filename, f: import.meta?.env, h: import.meta['env'] };`), 'ok'),
  sharedCase('a glob that is a variable', meta(`const p = '../../components/*.tsx'; const g = import.meta.glob(p);`), 'ambiguous', { detail: COMPUTED('app/b/page.tsx') }),
  sharedCase('Astro.glob split over lines', jsxOnlyA({ 'app/b/page.tsx': `const g = Astro\n  .glob('../../components/*.tsx');\nexport default () => <main />\n` }), 'ambiguous', { detail: /Cards is loaded by Astro\.glob/ }),
  // template prefixes
  sharedCase('a template that starts with ../../ and a variable', jsxOnlyA({ 'app/b/page.tsx': 'export default async function B({ n }) { const m = await import(`../../${n}/Cards`); return <main>{m.default}</main> }\n' }), 'ambiguous', { detail: COMPUTED('app/b/page.tsx') }),
  sharedCase('a template that starts with ./ and a variable', jsxOnlyA({ 'app/b/page.tsx': 'export default async function B({ n }) { const m = await import(`./${n}`); return <main>{m.default}</main> }\n' }), 'ambiguous', { detail: COMPUTED('app/b/page.tsx') }),
  sharedCase('a template that starts with part of a folder name', jsxOnlyA({ 'app/b/page.tsx': 'export default async function B({ n }) { const m = await import(`../../comp${n}/Cards`); return <main>{m.default}</main> }\n' }), 'ambiguous', { detail: /app\/b\/page\.tsx/ }),
  sharedCase('a template that names a folder after ../..', jsxOnlyA({ 'app/b/page.tsx': 'export default async function B({ n }) { const m = await import(`../../components/${n}`); return <main>{m.default}</main> }\n' }), 'ambiguous', { detail: /app\/b\/page\.tsx/ }),
  sharedCase('a template that names a folder elsewhere', jsxOnlyA({ 'app/b/page.tsx': 'export default async function B({ n }) { const m = await import(`../../lib/${n}`); return <main>{m.default}</main> }\n', 'lib/x.ts': 'export default 1;\n' }), 'ok'),
  // more file types
  sharedCase('a glob in an .mdx file', jsxOnlyA({ 'app/b/page.mdx': `export const g = import.meta.glob('../../components/*.tsx')\n\n# Plans\n` }), 'ambiguous', { detail: /Cards is loaded by import\.meta\.glob in app\/b\/page\.mdx:1/ }),
  sharedCase('a computed import in an .mdx file', jsxOnlyA({ 'app/b/page.mdx': `# Plans\n\nexport const m = await import(name)\n` }), 'ambiguous', { detail: COMPUTED('app/b/page.mdx') }),
  sharedCase('a glob in an html module script', jsxOnlyA({ 'app/b/index.html': `<main></main>\n<script type="module">\n  const g = import.meta.glob('../../components/*.tsx');\n</script>\n` }), 'ambiguous', { detail: /Cards is loaded by import\.meta\.glob in app\/b\/index\.html:3/ }),
  sharedCase('a computed import in an html module script', jsxOnlyA({ 'app/b/index.html': `<main></main>\n<script type="module">import(location.hash)</script>\n` }), 'ambiguous', { detail: COMPUTED('app/b/index.html') }),
  sharedCase('an html classic script and prose are not scanned', jsxOnlyA({ 'app/b/index.html': `<main><p>call import(x) to load it</p></main>\n<script>import(location.hash)</script>\n` }), 'ok'),
  sharedCase('a glob in a svelte script', jsxOnlyA({ 'app/b/Page.svelte': `<script>\n  const g = import.meta.glob('../../components/*.tsx');\n</script>\n<main />\n` }), 'ambiguous', { detail: /Cards is loaded by import\.meta\.glob in app\/b\/Page\.svelte:2/ }),
  sharedCase('a glob in a vue script setup', jsxOnlyA({ 'app/b/Page.vue': `<template><main /></template>\n<script setup>\nconst g = import.meta.glob('../../components/*.tsx')\n</script>\n` }), 'ambiguous', { detail: /Cards is loaded by import\.meta\.glob in app\/b\/Page\.vue:3/ }),
  sharedCase('a computed import in a vue script', jsxOnlyA({ 'app/b/Page.vue': `<template><main /></template>\n<script>\nexport default { async mounted() { await import(this.name) } }\n</script>\n` }), 'ambiguous', { detail: COMPUTED('app/b/Page.vue') }),
  sharedCase('prose in a vue template is not scanned', jsxOnlyA({ 'app/b/Page.vue': `<template><main>import(x) and require(y)</main></template>\n` }), 'ok'),
  // static folders
  sharedCase('a computed import in public/', jsxOnlyA({ 'public/x.js': `export const l = (n) => import(n);\n` }), 'ok'),
  sharedCase('a computed import in static/', jsxOnlyA({ 'static/x.js': `export const l = (n) => import(n);\n` }), 'ok'),
  sharedCase('a computed import in a nested public folder', jsxOnlyA({ 'app/public/x.js': `export const l = (n) => import(n);\n` }), 'ambiguous', { detail: COMPUTED('app/public/x.js') }),
];
// ── routes that make several pages ──
const DYN_A = 'src/pages/blog/[...slug].astro';
const dynamicCases: Case[] = [
  astroSharedCase('used by two pages and a [...slug] route', { ...astroShared('Shared', '<Shared />'), [DYN_A]: astroPageWith('Shared', '<Shared />', `import Shared from '../../components/Shared.astro';`) }, 'ok', { pageCount: 2, component: 'Shared', dynamicRoutes: [DYN_A], notice: `Added to Shared, so it shows on 2 pages and on every page made by ${DYN_A}.` }),
  astroSharedCase('used by a [slug] route and a [[...rest]] route', { ...astroShared('Shared', '<Shared />'), 'src/pages/[slug].astro': astroPageWith('Shared', '<Shared />'), 'src/pages/docs/[[...rest]].astro': astroPageWith('Shared', '<Shared />', `import Shared from '../../components/Shared.astro';`) }, 'ok', { pageCount: 2, component: 'Shared', dynamicRoutes: ['src/pages/[slug].astro', 'src/pages/docs/[[...rest]].astro'], notice: 'Added to Shared, so it shows on 2 pages and on every page made by src/pages/[slug].astro and src/pages/docs/[[...rest]].astro.' }),
  astroSharedCase('used by a route with getStaticPaths', { ...astroShared('Shared', '<Shared />'), 'src/pages/tags.astro': `---\nimport Shared from '../components/Shared.astro';\nexport async function getStaticPaths() { return []; }\n---\n<main><Shared /></main>\n` }, 'ok', { pageCount: 2, component: 'Shared', dynamicRoutes: ['src/pages/tags.astro'] }),
  astroSharedCase('used only by a dynamic route', { 'src/components/Shared.astro': sharedAstro, 'src/pages/[slug].astro': astroPageWith('Shared', '<Shared />') }, 'ok', { route: 'src/pages/[slug].astro', pageCount: 0, component: 'Shared', dynamicRoutes: ['src/pages/[slug].astro'], notice: 'Added to Shared, so it shows on every page made by src/pages/[slug].astro.' }),
  sharedCase('Next: used by two pages and a generateStaticParams route', jsxOnlyA({ 'app/b/page.tsx': `import Cards from '../../components/Cards';\nexport default () => <main><Cards /></main>\n`, 'app/p/page.tsx': `import Cards from '../../components/Cards';\nexport function generateStaticParams() { return []; }\nexport default () => <main><Cards /></main>\n` }), 'ok', { pageCount: 2, component: 'Cards', dynamicRoutes: ['app/p/page.tsx'], notice: 'Added to Cards, so it shows on 2 pages and on every page made by app/p/page.tsx.' }),
  sharedCase('Next: used by a [slug] route', jsxOnlyA({ 'app/b/page.tsx': `import Cards from '../../components/Cards';\nexport default () => <main><Cards /></main>\n`, 'app/[slug]/page.tsx': `import Cards from '../../components/Cards';\nexport default () => <main><Cards /></main>\n` }), 'ok', { pageCount: 2, component: 'Cards', dynamicRoutes: ['app/[slug]/page.tsx'] }),
  nextLayoutCase('Next layout over two pages and a [slug] page', { 'app/layout.tsx': nextLayout(), 'app/page.tsx': nextPage('Home'), 'app/about/page.tsx': nextPage('About'), 'app/blog/[slug]/page.tsx': nextPage('Post') }, 'app/about/page.tsx', 'ok', { file: 'app/layout.tsx', pageCount: 2, dynamicRoutes: ['app/blog/[slug]/page.tsx'], notice: 'Added to the layout, so it shows on 2 pages and on every page made by app/blog/[slug]/page.tsx.' }),
  layoutCase('Astro layout over two pages and a [slug] page', layoutFiles(layoutPage(useLayout('<h1>Three</h1>')), { 'src/pages/blog/[slug].astro': layoutPage(useLayout('<h1>Post</h1>'), `import Layout from '../../layouts/Layout.astro';`) }), 'ok', { pageCount: 3, dynamicRoutes: ['src/pages/blog/[slug].astro'], notice: 'Added to the layout, so it shows on 3 pages and on every page made by src/pages/blog/[slug].astro.' }),
];

// ── tsconfig baseUrl never resolves a glob pattern ──
const BASE = { 'tsconfig.json': '{ "compilerOptions": { "baseUrl": "." } }\n' };
const baseGlob = (pattern: string, extra: Record<string, string> = {}) => jsxOnlyA({ ...BASE, ...extra, 'app/b/page.tsx': `const g = import.meta.glob('${pattern}');\nexport default () => <main>{Object.keys(g).length}</main>\n` });
const UNRESOLVED = (pattern: string) => new RegExp(`app/b/page\\.tsx:1 loads files with a pattern Radial can't resolve \\(${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`);
const baseCases: Case[] = [
  sharedCase('baseUrl: a # pattern nothing defines', baseGlob('#comp/*.tsx'), 'ambiguous', { detail: UNRESOLVED('#comp/*.tsx') }),
  sharedCase('baseUrl: a made-up @nope pattern', baseGlob('@nope/*.tsx'), 'ambiguous', { detail: UNRESOLVED('@nope/*.tsx') }),
  sharedCase('baseUrl: a bare pattern', baseGlob('components/*.tsx'), 'ambiguous', { detail: UNRESOLVED('components/*.tsx') }),
  sharedCase('baseUrl: an alias written with path.resolve, as @comp', baseGlob('@comp/*.tsx', { 'vite.config.ts': `import path from 'node:path';\nexport default { resolve: { alias: { '@comp': path.resolve(__dirname, 'components') } } };\n` }), 'ambiguous', { detail: UNRESOLVED('@comp/*.tsx') }),
  sharedCase('baseUrl: an alias written with path.resolve, as #comp', baseGlob('#comp/*.tsx', { 'vite.config.ts': `import path from 'node:path';\nexport default { resolve: { alias: { '#comp': path.resolve(__dirname, 'components') } } };\n` }), 'ambiguous', { detail: UNRESOLVED('#comp/*.tsx') }),
  sharedCase('baseUrl: an alias written with fileURLToPath', baseGlob('@comp/*.tsx', { 'vite.config.ts': "export default { resolve: { alias: { '@comp': fileURLToPath(new URL('./components', import.meta.url)) } } };\n" }), 'ambiguous', { detail: UNRESOLVED('@comp/*.tsx') }),
  sharedCase('baseUrl: a tsconfig paths alias that resolves', baseGlob('@c/*.tsx', { 'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@c/*": ["./components/*"] } } }\n' }), 'ambiguous', { detail: CARDS_GLOB }),
  sharedCase('baseUrl: a literal Vite alias that resolves', baseGlob('@comp/*.tsx', { 'vite.config.ts': `export default { resolve: { alias: { '@comp': '/components' } } };\n` }), 'ambiguous', { detail: CARDS_GLOB }),
  sharedCase('baseUrl: a relative pattern', baseGlob('../../components/*.tsx'), 'ambiguous', { detail: CARDS_GLOB }),
  sharedCase('baseUrl: a plain import through baseUrl that exists, rendered once', jsxOnlyA({ ...BASE, 'app/b/page.tsx': `import Cards from 'components/Cards';\nexport default () => <main><Cards /></main>\n` }), 'ok'),
  sharedCase('baseUrl: a plain import through baseUrl that exists, in a map', jsxOnlyA({ ...BASE, 'app/b/page.tsx': `import Cards from 'components/Cards';\nexport default () => <main>{[1, 2].map(n => <Cards key={n} />)}</main>\n` }), 'data', { detail: /app\/b\/page\.tsx/ }),
  sharedCase('baseUrl: a plain import that finds no file, in a map', jsxOnlyA({ ...BASE, 'app/b/page.tsx': `import Cards from 'ui/Cards';\nexport default () => <main>{[1, 2].map(n => <Cards key={n} />)}</main>\n` }), 'data', { detail: /app\/b\/page\.tsx/ }),
];

CASES.push(...policy, ...shares, ...helpers, ...dataNotStale, ...astroShares, ...globs, ...pageCounts, ...layouts, ...aliasCases, ...forms, ...dynamicCases, ...baseCases);

// ── v6: a shared component's item, whoever renders it and with what ──
const footer = `export default function Footer({ year }) {\n  return <footer>\n    <ul>\n      <li>Terms</li>\n      <li>Privacy</li>\n    </ul>\n  </footer>\n}\n`;
const footerPage = (use: string, imp = `import Footer from '../components/Footer';`) => `${imp}\nconst plans = ['x', 'y'];\nexport default () => <main>${use}</main>\n`;
const footerRendered = html('<main><footer><ul><li>Terms</li><li>Privacy</li></ul></footer></main>');
const footerCase = (name: string, files: Record<string, string>, expect: Case['expect'], extra: Partial<Case> = {}): Case =>
  ({ name: `shared: ${name}`, files: { 'components/Footer.tsx': footer, ...files }, route: 'app/p1.tsx', rendered: footerRendered, pick: { tag: 'li', index: 1 }, expect,
    ...(expect === 'ok' ? { file: 'components/Footer.tsx', item: '<li>Privacy</li>' } : {}), ...extra });
const footers: Case[] = [
  footerCase('Footer used once by 3 pages, two pass props', { 'app/p1.tsx': footerPage('<Footer />'), 'app/p2.tsx': footerPage('<Footer year={2025} />'), 'app/p3.tsx': footerPage('<Footer year={2026}><b>x</b></Footer>') }, 'ok', { pageCount: 3, component: 'Footer' }),
  footerCase('Footer rendered from a map on one page', { 'app/p1.tsx': footerPage('<Footer />'), 'app/p2.tsx': footerPage('<Footer />'), 'app/p3.tsx': footerPage('{plans.map(p => <Footer year={p} />)}') }, 'data', { detail: /plans\.map in app\/p3\.tsx:\d+/, generated: true }),
  footerCase('Footer imported through a barrel, once per page', { 'components/index.ts': `export { default as Footer } from './Footer';\n`, 'app/p1.tsx': footerPage('<Footer />', `import { Footer } from '../components';`), 'app/p2.tsx': footerPage('<Footer year={1} />', `import { Footer } from '../components';`) }, 'ok', { pageCount: 2, component: 'Footer' }),
  footerCase('Footer, only the picked page renders it', { 'app/p1.tsx': footerPage('<Footer />') }, 'ok', { pageCount: 1, component: 'Footer' }),
];
// A component the page writes more than once: refuse by itself, say why, and name the instance.
const card = `export default function Card({ title }) {\n  return <article className="card">\n    <h3>Plan</h3>\n    <ul>\n      <li>One</li>\n      <li>Two</li>\n    </ul>\n  </article>\n}\n`;
const cardsPage = `import Card from '../components/Card';\nexport default function Page() {\n  return (\n    <main>\n      <Card title="A" />\n      <Card title="B" />\n      <Card title="C" />\n    </main>\n  )\n}\n`;
const cardsRendered = html(`<main>${'<article class="card"><h3>Plan</h3><ul><li>One</li><li>Two</li></ul></article>'.repeat(3)}</main>`);
const cardCase = (name: string, pick: Case['pick'], expect: Case['expect'], extra: Partial<Case>, files: Record<string, string> = { 'app/page.tsx': cardsPage, 'components/Card.tsx': card }): Case =>
  ({ name: `instance: ${name}`, files, route: 'app/page.tsx', rendered: cardsRendered, pick, expect, ...extra });
const instances: Case[] = [
  cardCase('Card written 3 times, the root of the second selected', { tag: 'article', index: 1 }, 'ambiguous', { instance: { count: 3, component: 'Card', root: true, pageLine: 6 }, detail: 'app/page.tsx renders Card 3 times' }),
  cardCase('Card written 3 times, an item inside the third selected', { tag: 'li', index: 5 }, 'ambiguous', { instance: { count: 3, component: 'Card', root: false, pageLine: 7 }, detail: 'app/page.tsx renders Card 3 times' }),
  cardCase('Card written 3 times, the heading of the first selected', { tag: 'h3', index: 0 }, 'ambiguous', { instance: { count: 3, component: 'Card', root: false, pageLine: 5 } }),
  cardCase('Card written 3 times, an expression in another instance is not guessed', { tag: 'li', index: 1 }, 'ambiguous',
    { instance: { count: 3, component: 'Card', root: false }, rendered: cardsRendered },
    { 'app/page.tsx': cardsPage.replace('<Card title="A" />', '{items}<Card title="A" />'), 'components/Card.tsx': card }),
  cardCase('Card written once, the item uses a prop in its text', { tag: 'article' }, 'data', {},
    { 'app/page.tsx': cardsPage.replace(/      <Card title="B" \/>\n      <Card title="C" \/>\n/, ''), 'components/Card.tsx': card.replace('<h3>Plan</h3>', '<h3>{title}</h3>') }),
];
CASES.push(...footers, ...instances);
