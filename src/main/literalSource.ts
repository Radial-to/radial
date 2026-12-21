// The structural locator proposes an offset. Only a syntax tree can prove that
// the item is literal markup and that the path to it consists of literal
// elements. Anything uncertain is refused with a reason, never written.
//
// Reason precedence, first match wins:
//   1. where the component renders (every file that renders it must do so once, literally)
//   2. what the item and the elements around it are: template (directives that repeat,
//      replace or conditionally render), data (expressions), identity (IDs a copy would duplicate)
//   3. where the DOM path says the item is: structure (tag, id, classes, position, count)
//      first, which can say ambiguous, or data when an expression may account for the difference
//   4. stale, last: only when the structure agrees and nothing that renders from an expression
//      could explain a text that differs. Text from an expression never yields stale.
import fs from 'fs';
import path from 'path';
import type { SourceEntry } from './editInsert';
import type { HtmlNode } from './htmlScan';
import type { ElementPathLevel } from '../shared/radialApi';
import type { DefaultTreeAdapterMap } from 'parse5';
import type { Node as BabelNode, JSXElement, JSXFragment, JSXOpeningElement, Statement } from '@babel/types';

/** Why an item can't be copied. Each has its own message (see MESSAGES). */
export type RefusalReason = 'template' | 'data' | 'identity' | 'encoding' | 'stale' | 'ambiguous';
/** A component that appears more than once on a page: the item is part of every instance. */
export interface Instance { component: string; count: number; /** The file the instances are written in. */ page: string; /** The component's file. */ file: string; /** The selected instance, when the DOM path singles it out. */ pageLine?: number; /** The selected element is the root of an instance. */ root: boolean; message: string }
/** Where a copy that went into a shared file shows up. */
export interface Shared { /** Pages that show the copy, not counting the routes that make several. */ pages: number; component: string; layout: boolean; /** Routes that make as many pages as they have data for: `[slug]`, `[...slug]`, or a `getStaticPaths` / `generateStaticParams` route. */ dynamic: string[] }
export type Proof = { ok: true; shared?: Shared } | { ok: false; reason: RefusalReason; detail?: string; generated?: boolean; instance?: Instance; final?: boolean };

export const MESSAGES: Record<RefusalReason, string> = {
  template: 'This item is in a template or component, or uses a framework directive, so the agent will make the change.',
  data: 'This item comes from data or a loop, so the agent will add the record.',
  identity: 'This item has an ID, key, name or reference that a copy would duplicate. Give the copy its own in source.',
  encoding: 'This file can’t be rewritten byte for byte, so Radial left it alone.',
  stale: 'The file changed since this page was read. Refresh and try again.',
  ambiguous: 'More than one source element could be this item, or Radial can’t prove where it renders, so nothing was changed.',
};

class Refuse extends Error {
  reason: RefusalReason;
  detail?: string;
  generated?: boolean;
  /** Set by the walk up through a component's callers when one file renders it several times. */
  raw?: { component: string; count: number; page: Parsed; uses: Lit[]; direct: boolean };
  instance?: Instance;
  /** A cap or the time limit: the answer for this attempt, never retried with a different proof. */
  final?: boolean;
  constructor(reason: RefusalReason, detail?: string, generated?: boolean) { super(reason); this.reason = reason; this.detail = detail; this.generated = generated; }
}
const refuse = (reason: RefusalReason, detail?: string, generated?: boolean): never => { throw new Refuse(reason, detail, generated); };
const fail = (reason: RefusalReason, detail?: string, generated?: boolean, instance?: Instance, final?: boolean): Proof => ({ ok: false, reason, ...(detail && { detail }), ...(generated && { generated }), ...(instance && { instance }), ...(final && { final }) });

type Attr = [name: string, value: string | null]; // null: an expression
interface Unit {
  /** The local name of the component this unit declares ('' for a page, an anonymous default export, an Astro or HTML file). */
  name: string;
  /** What it is exported as: 'default' and/or names. */
  exposes: Set<string>;
  roots: Array<Lit | null>;
  /** A JSX return whose root is a single element can't take a sibling. */
  closedRoot: boolean;
  /** It places its children (`children`, a `<slot>`): a layout. */
  layout: boolean;
}
interface Lit {
  kind: 'native' | 'component';
  tag: string;
  start: number;
  end?: number;
  attrs: Attr[];
  spread: boolean;
  /** Element children in order; null stands for something that renders unknown output (an expression). */
  kids: Array<Lit | null>;
  text: string;
  own: string;
  /** Source of the open tag and the non-element children, for template syntax (HTML). */
  raw: string;
  /** Parser error offsets that fall in this element's tags (HTML). */
  broken: boolean;
  dynText: boolean;
  /** Renders no element of its own (an Astro `<slot>`): the DOM path goes straight through it. */
  transparent?: boolean;
  parent: Lit | null;
  sibs: Array<Lit | null>;
  unit: Unit | null;
}
interface Imp { source: string; kind: 'default' | 'named' | 'namespace'; imported: string }
/** A component used in an Astro template: `expr` is the text of the expression it sits in, null when it's literal. */
interface AstroUse { tag: string; start: number; line: number; expr: string | null }
interface Parsed {
  entry: SourceEntry;
  kind: 'html' | 'astro' | 'jsx';
  units: Unit[];
  /** The roots of every unit. */
  roots: Array<Lit | null>;
  imports: Map<string, Imp>;
  /** Parser error offsets (HTML). */
  errors?: number[];
  /** Astro: every component in the template, and the frontmatter's statements. */
  uses?: AstroUse[];
  frontmatter?: Statement[];
  /** The imports of an Astro frontmatter that wouldn't parse can't be known. */
  broken?: boolean;
}
interface Ctx {
  repoDir: string;
  files: SourceEntry[];
  /** Source files too large to read into the snapshot. A scan for references can't see into them. */
  skipped?: string[];
  /** Filled in as the checks need them. */
  cache?: { index?: Map<string, SourceEntry[]>; aliases: Map<string, ReturnType<typeof aliases>>; graph?: Map<string, Importer[]>; deadline?: number; loads?: Array<{ rel: string; loads: Loads }>; globIdx?: GlobIndex; components?: SourceEntry[]; stems?: Map<string, SourceEntry[]>; installed?: Map<string, boolean>; failed?: Error };
}

function lit(kind: Lit['kind'], tag: string, start: number, attrs: Attr[], end?: number): Lit {
  return { kind, tag, start, end, attrs, spread: false, kids: [], text: '', own: '', raw: '', broken: false, dynText: false, parent: null, sibs: [], unit: null };
}
function adopt(parent: Lit, child: Lit | null): void {
  parent.kids.push(child);
  if (child) { child.parent = parent; parent.text += child.text; }
  else parent.dynText = true;
}
function link(roots: Array<Lit | null>, unit: Unit): void {
  const walk = (list: Array<Lit | null>, parent: Lit | null) => {
    for (const n of list) { if (!n) continue; n.parent = parent; n.sibs = list; n.unit = unit; walk(n.kids, n); }
  };
  walk(roots, null);
}
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const lineOf = (src: string, offset: number) => src.slice(0, Math.max(0, offset)).split('\n').length;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── attribute rules ──────────────────────────────────────────────────────
// Refuse what makes a copy wrong, and nothing more.
//  - On the item, its subtree or any element above it: anything that repeats, conditionally
//    renders or replaces content (a copy would repeat, vanish or be overwritten with the original).
//  - On the item or its subtree: anything that must stay unique (IDs and what points at them, keys, refs).
//  - On the item or an ancestor: an htmx request (the copy would fire it too, into the same target).
// State, styling and event attributes are fine: Alpine x-data, x-init, x-show, x-cloak, x-transition*,
// :class, :style, @event, x-on:…, Vue v-show, Angular (event), [class], [style].
const LOOP = /^(?:v-for|x-for|ng-repeat|data-ng-repeat|ng-repeat-start|\*ngfor|th:each|tal:repeat)$/;
const REPLACES = /^(?:x-if|x-html|x-text|x-teleport|v-if|v-else|v-else-if|v-html|v-text|ng-if|data-ng-if|ng-switch|ng-switch-when|ng-switch-default|ng-bind|ng-bind-html|ng-include|\[innerhtml\]|\[innertext\]|\[textcontent\]|\[outerhtml\]|dangerouslysetinnerhtml|set:html|set:text|th:(?:if|unless|text|utext|replace|insert|include|remove|switch|case|block|with)|tal:(?:condition|content|replace))$/;
const HTMX = /^(?:data-)?hx-(?:get|post|put|patch|delete)$/;
const KNOCKOUT_LOOP = /(?:^|[,{]\s*)foreach\s*:/;
const KNOCKOUT_REPLACES = /(?:^|[,{]\s*)(?:if|ifnot|with|template|component|html|text)\s*:/;
const TEMPLATE_SYNTAX = /\{\{|\{%|\{#|<%|%>|<\?|\?>/;
const TEMPLATE_LOOP = /\{\{[#~\s]*(?:each|for)\b|\{%-?\s*(?:for|loop)\b|<%\s*(?:for|foreach)\b|<%[\s\S]*?(?:forEach|\.map)\s*\(|<\?(?:php)?\s*(?:foreach|for|while)\b/i;
/** 'loop' repeats the item, 'replace' conditionally renders or overwrites it. */
function replaces([name, value]: Attr): 'loop' | 'replace' | null {
  const key = name.toLowerCase();
  if (LOOP.test(key)) return 'loop';
  if (key.startsWith('*') || REPLACES.test(key)) return 'replace'; // Angular structural directives all repeat, hide or swap the element
  if (key === 'data-bind' && value != null) {
    if (KNOCKOUT_LOOP.test(value)) return 'loop';
    if (KNOCKOUT_REPLACES.test(value)) return 'replace';
  }
  return null;
}
// Attributes whose value names, or is, an ID or a reference. A copy would duplicate it.
const IDENTITY = new Set(['id', 'key', 'name', 'for', 'htmlfor', 'aria-describedby', 'aria-labelledby', 'aria-controls', 'aria-owns',
  'aria-activedescendant', 'aria-errormessage', 'aria-details', 'aria-flowto', 'popovertarget', 'commandfor', 'list', 'headers', 'itemref', 'form',
  'ref', 'x-ref', 'x-id', 'v-ref', 'wire:key', 'wire:id']);
function entities(): typeof import('entities') { return require('entities'); }
function identity([name, value]: Attr): boolean {
  const key = name.toLowerCase();
  if (IDENTITY.has(key) || key.startsWith('#')) return true; // #ref is an Angular template reference
  // A bound attribute (:id, v-bind:for, x-bind:key, [id], [attr.for]) is as unique as the one it binds.
  const bound = key.replace(/^(?:v-bind:|x-bind:|bind-|:)/, '').replace(/^\[(?:attr\.)?(.*)\]$/, '$1');
  if (bound !== key && IDENTITY.has(bound)) return true;
  if (value == null) return false;
  const text = entities().decodeHTMLAttribute(value).trim();
  if (/^(?:xlink:)?href$|^usemap$/.test(key) && text.length > (key === 'usemap' ? 0 : 1) && text.startsWith('#')) return true;
  return /url\(\s*['"]?#/i.test(text);
}
const NATIVE_TAG = /^[a-z][a-zA-Z0-9-]*$/;
const NOT_COPYABLE = /^(?:body|head|html|script|style|template|slot|noscript)$/;
const literalAttr = (n: Lit, ...names: string[]) => n.attrs.find(([k]) => names.includes(k))?.[1];

// ── HTML ─────────────────────────────────────────────────────────────────
function html(src: string): { roots: Array<Lit | null>; errors: number[] } {
  const { parse } = require('parse5') as typeof import('parse5');
  const errors: number[] = [];
  const doc = parse(src, { sourceCodeLocationInfo: true, onParseError(e) { if (e.code !== 'missing-doctype') errors.push(e.startOffset); } });
  const hit = (a: number, b: number) => errors.some(o => o >= a && o <= b);
  function visit(el: DefaultTreeAdapterMap['element']): Lit {
    const loc = el.sourceCodeLocation;
    const item = lit('native', el.tagName, loc?.startOffset ?? -1, el.attrs.map(a => [a.name, a.value]), loc?.endOffset);
    if (loc) {
      item.raw = src.slice(loc.startTag?.startOffset ?? loc.startOffset, loc.startTag?.endOffset ?? loc.endOffset);
      item.broken = hit(loc.startOffset, loc.startTag?.endOffset ?? loc.endOffset) || (!!loc.endTag && hit(loc.endTag.startOffset, loc.endTag.endOffset));
    }
    // A <template>'s content is a separate fragment in the tree.
    const content = (el as unknown as { content?: { childNodes: DefaultTreeAdapterMap['childNode'][] } }).content;
    for (const child of [...el.childNodes, ...(content?.childNodes ?? [])]) {
      if ('tagName' in child) adopt(item, visit(child));
      else if ('value' in child) { item.text += child.value; item.own += child.value; if (child.sourceCodeLocation) item.raw += src.slice(child.sourceCodeLocation.startOffset, child.sourceCodeLocation.endOffset); }
      else if ('data' in child && child.sourceCodeLocation) item.raw += src.slice(child.sourceCodeLocation.startOffset, child.sourceCodeLocation.endOffset);
    }
    return item;
  }
  return { roots: doc.childNodes.flatMap(n => 'tagName' in n ? [visit(n)] : []), errors };
}

// ── Astro ────────────────────────────────────────────────────────────────
function astro(src: string): { roots: Array<Lit | null>; frontmatter: string; uses: AstroUse[] } {
  const { parse } = require('@astrojs/compiler/sync') as typeof import('@astrojs/compiler/sync');
  const { ast, diagnostics } = parse(src, { position: true });
  if (diagnostics.some(d => d.severity === 1)) refuse('ambiguous');
  // Astro indexes UTF-8 bytes. The editor and the other parsers use UTF-16.
  const offsets = new Map<number, number>();
  let bytes = 0, chars = 0;
  for (const char of src) { offsets.set(bytes, chars); bytes += Buffer.byteLength(char); chars += char.length; }
  offsets.set(bytes, chars);
  const at = (o: number | undefined) => (o == null ? undefined : offsets.get(o));
  let frontmatter = '';
  function kids(parent: Lit | null, list: typeof ast.children, out: Array<Lit | null>) {
    for (const child of list) {
      let made: Lit | null | undefined;
      if (child.type === 'text') {
        const value = entities().decodeHTML(child.value);
        if (parent) { parent.text += value; parent.own += value; }
        continue;
      }
      if (child.type === 'comment' || child.type === 'doctype' || child.type === 'frontmatter') continue;
      if (child.type === 'fragment') { kids(parent, child.children, out); continue; }
      if (child.type === 'element' || child.type === 'custom-element' || child.type === 'component') {
        const attrs: Attr[] = child.attributes.map(a => [a.name, a.kind === 'quoted' ? entities().decodeHTMLAttribute(a.value) : a.kind === 'empty' ? '' : null]);
        const start = child.position ? at(child.position.start.offset) : -1;
        const end = child.position?.end ? at(child.position.end.offset) : undefined;
        if (start == null) refuse('ambiguous');
        made = lit(child.type === 'component' ? 'component' : 'native', child.name, start!, attrs, end);
        made.spread = child.attributes.some(a => a.kind === 'spread');
        if (made.kind === 'native' && child.name === 'slot') made.transparent = true;
        kids(made, child.children, made.kids);
      } else made = null; // an expression
      if (parent) { if (made) parent.text += made.text; else parent.dynText = true; }
      out.push(made);
    }
  }
  // Every component in the template, with the expression (a loop, a conditional) it sits in.
  const uses: AstroUse[] = [];
  const collect = (list: typeof ast.children, expr: string | null) => {
    for (const child of list) {
      if (child.type === 'expression') {
        const own = child.children.map(c => (c.type === 'text' ? c.value : ' ')).join('');
        collect(child.children, (expr ?? '') + ' ' + own);
      } else if (child.type === 'component') {
        const start = at(child.position?.start.offset);
        uses.push({ tag: child.name, start: start ?? -1, line: start == null ? 0 : lineOf(src, start), expr });
        collect(child.children, expr);
      } else if ('children' in child && Array.isArray(child.children)) collect(child.children as typeof ast.children, expr);
    }
  };
  const roots: Array<Lit | null> = [];
  for (const child of ast.children) if (child.type === 'frontmatter') frontmatter = child.value;
  kids(null, ast.children, roots);
  collect(ast.children, null);
  return { roots, frontmatter, uses };
}

// ── JSX ──────────────────────────────────────────────────────────────────
const programCache = new WeakMap<SourceEntry, Statement[]>();
function parseProgram(src: string, jsx: boolean): Statement[] {
  const { parse } = require('@babel/parser') as typeof import('@babel/parser');
  return parse(src, { sourceType: 'module', plugins: jsx ? ['jsx', 'typescript'] : ['typescript'], errorRecovery: false }).program.body;
}
function program(entry: SourceEntry): Statement[] {
  let body = programCache.get(entry);
  if (!body) { body = parseProgram(entry.src, !/\.[cm]?ts$/i.test(entry.relFile)); programCache.set(entry, body); }
  return body;
}
// React's own rules for the whitespace in JSX text.
function jsxText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  let out = '';
  lines.forEach((line, i) => {
    let l = line.replace(/\t/g, ' ');
    if (i) l = l.replace(/^ +/, '');
    if (i < lines.length - 1) l = l.replace(/ +$/, '');
    if (l) out += (out && i ? ' ' : '') + l;
  });
  return out;
}
function jsxName(open: JSXElement['openingElement']): { tag: string; kind: Lit['kind'] } {
  const n = open.name;
  if (n.type === 'JSXIdentifier') return { tag: n.name, kind: /^[a-z]/.test(n.name) ? 'native' : 'component' };
  return { tag: '', kind: 'component' };
}
function jsx(el: JSXElement): Lit {
  const open = el.openingElement;
  const { tag, kind } = jsxName(open);
  const item = lit(kind, tag, el.start!, [], el.end!);
  for (const a of open.attributes) {
    if (a.type !== 'JSXAttribute') { item.spread = true; continue; }
    const name = a.name.type === 'JSXIdentifier' ? a.name.name : `${a.name.namespace.name}:${a.name.name.name}`;
    const v = a.value;
    let value: string | null = null;
    if (!v) value = '';
    else if (v.type === 'StringLiteral') value = v.value;
    else if (v.type === 'JSXExpressionContainer' && v.expression.type === 'StringLiteral') value = v.expression.value;
    item.attrs.push([name, value]);
  }
  jsxKids(item, el.children, item.kids);
  return item;
}
function jsxKids(parent: Lit, children: (JSXElement | JSXFragment | BabelNode)[], out: Array<Lit | null>): void {
  for (const child of children) {
    if (child.type === 'JSXText') { const t = jsxText(child.value); parent.text += t; parent.own += t; }
    else if (child.type === 'JSXElement') { const sub = jsx(child); out.push(sub); parent.text += sub.text; }
    else if (child.type === 'JSXFragment') jsxKids(parent, child.children, out);
    else if (child.type === 'JSXExpressionContainer') {
      const e = child.expression;
      if (e.type === 'JSXEmptyExpression') continue; // a comment
      if (e.type === 'StringLiteral') { parent.text += e.value; parent.own += e.value; continue; }
      out.push(null); parent.dynText = true;
    } else { out.push(null); parent.dynText = true; }
  }
}
type Fn = Extract<BabelNode, { type: 'FunctionDeclaration' | 'ArrowFunctionExpression' | 'FunctionExpression' }>;
function anyReturn(n: unknown): boolean {
  if (!n || typeof n !== 'object') return false;
  if (Array.isArray(n)) return n.some(anyReturn);
  const node = n as BabelNode;
  if (node.type === 'ReturnStatement') return true;
  if (/Function/.test(node.type)) return false;
  return Object.entries(node).some(([k, v]) => k !== 'loc' && k !== 'leadingComments' && k !== 'trailingComments' && anyReturn(v));
}
// A top-level declaration that returns one JSX element or fragment. Whitelist
// direct returns, never search inside arbitrary JS expressions. Statements
// before the return are fine, a second return is not.
function returned(statement: Statement): JSXElement | JSXFragment | null {
  let value: BabelNode | null | undefined;
  if (statement.type === 'ExportDefaultDeclaration' || statement.type === 'ExportNamedDeclaration') value = statement.declaration;
  else if (statement.type === 'ExpressionStatement') value = statement.expression;
  else value = statement;
  if (value?.type === 'VariableDeclaration' && value.declarations.length === 1) value = value.declarations[0].init;
  if (value?.type === 'FunctionDeclaration' || value?.type === 'ArrowFunctionExpression' || value?.type === 'FunctionExpression') {
    const fn = value as Fn;
    if (fn.body.type === 'BlockStatement') {
      const body = fn.body.body;
      const last = body.at(-1);
      if (last?.type !== 'ReturnStatement' || anyReturn(body.slice(0, -1))) return null;
      value = last.argument;
    } else value = fn.body;
  }
  return value?.type === 'JSXElement' || value?.type === 'JSXFragment' ? value : null;
}
function walk(n: unknown, visit: (n: BabelNode) => void): void {
  if (!n || typeof n !== 'object') return;
  if (Array.isArray(n)) { n.forEach(x => walk(x, visit)); return; }
  const node = n as BabelNode;
  if (typeof node.type === 'string') visit(node);
  for (const [k, v] of Object.entries(node)) if (k !== 'loc' && k !== 'leadingComments' && k !== 'trailingComments') walk(v, visit);
}
function jsxImports(body: Statement[]): Map<string, Imp> {
  const out = new Map<string, Imp>();
  for (const s of body) {
    if (s.type !== 'ImportDeclaration') continue;
    for (const sp of s.specifiers) {
      if (sp.type === 'ImportDefaultSpecifier') out.set(sp.local.name, { source: s.source.value, kind: 'default', imported: 'default' });
      else if (sp.type === 'ImportNamespaceSpecifier') out.set(sp.local.name, { source: s.source.value, kind: 'namespace', imported: '*' });
      else out.set(sp.local.name, { source: s.source.value, kind: 'named', imported: sp.imported.type === 'Identifier' ? sp.imported.name : sp.imported.value });
    }
  }
  return out;
}

// ── JSX units ────────────────────────────────────────────────────────────
// A unit is a top-level declaration that returns literal JSX: a component. A file can hold several.
function declaredName(statement: Statement): { name: string; exported?: string } {
  let d: BabelNode | null | undefined = statement;
  let exported: string | undefined;
  if (statement.type === 'ExportDefaultDeclaration') { d = statement.declaration; exported = 'default'; }
  else if (statement.type === 'ExportNamedDeclaration') d = statement.declaration;
  let name = '';
  if (d?.type === 'FunctionDeclaration' && d.id) name = d.id.name;
  else if (d?.type === 'VariableDeclaration' && d.declarations.length === 1 && d.declarations[0].id.type === 'Identifier') name = d.declarations[0].id.name;
  if (statement.type === 'ExportNamedDeclaration' && name) exported = name;
  return { name, exported };
}
function unitsOf(body: Statement[], src: string): Unit[] {
  const units: Unit[] = [];
  const statements: Statement[] = [];
  for (const s of body) {
    const root = returned(s);
    if (!root) continue;
    const { name, exported } = declaredName(s);
    const unit: Unit = { name, exposes: new Set(exported ? [exported] : []), roots: [], closedRoot: root.type === 'JSXElement', layout: /\bchildren\b/.test(src.slice(s.start ?? 0, s.end ?? 0)) };
    if (root.type === 'JSXFragment') {
      const holder = lit('native', '', -1, []);
      jsxKids(holder, root.children, holder.kids);
      unit.roots = holder.kids;
    } else unit.roots = [jsx(root)];
    link(unit.roots, unit);
    units.push(unit); statements.push(s);
  }
  // `export default Name` and `export { Name as Other }` in a separate statement.
  for (const s of body) {
    if (s.type === 'ExportDefaultDeclaration' && s.declaration.type === 'Identifier') {
      const name = s.declaration.name;
      for (const u of units) if (u.name === name) u.exposes.add('default');
    } else if (s.type === 'ExportNamedDeclaration' && !s.source && !s.declaration) {
      for (const sp of s.specifiers) {
        if (sp.type !== 'ExportSpecifier') continue;
        const exported = sp.exported.type === 'Identifier' ? sp.exported.name : sp.exported.value;
        for (const u of units) if (u.name === sp.local.name) u.exposes.add(exported);
      }
    }
  }
  return units;
}

// ── modules: imports, re-exports and dynamic imports ────────────────────
interface Imported { source: string; kind: Imp['kind']; imported: string; local: string; line: number }
interface ReExport { source: string; imported: string; exported: string; line: number }
interface Dynamic { source: string | null; bound?: string; line: number }
interface Mod { body: Statement[]; imports: Imported[]; reexports: ReExport[]; dynamics: Dynamic[] }
const modCache = new WeakMap<SourceEntry, Mod>();
const idName = (n: { type: string; name?: string; value?: string }) => (n.type === 'Identifier' ? n.name! : n.value!);
const SKIP_KEYS = new Set(['loc', 'leadingComments', 'trailingComments', 'innerComments', 'typeAnnotation', 'typeParameters', 'returnType', 'superTypeParameters', 'extra']);
function children(node: BabelNode): Array<[string, BabelNode]> {
  const out: Array<[string, BabelNode]> = [];
  for (const [k, v] of Object.entries(node)) {
    if (SKIP_KEYS.has(k)) continue;
    if (Array.isArray(v)) { for (const x of v) if (x && typeof x === 'object' && typeof x.type === 'string') out.push([k, x]); }
    else if (v && typeof v === 'object' && typeof (v as BabelNode).type === 'string') out.push([k, v as BabelNode]);
  }
  return out;
}
const STATIC_STRING = (n: BabelNode | undefined): string | null =>
  n?.type === 'StringLiteral' ? n.value : n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis[0].value.cooked ?? null : null;
const LAZY = /^(?:dynamic|lazy|loadable)$/;
function moduleInfo(entry: SourceEntry): Mod {
  const hit = modCache.get(entry);
  if (hit) return hit;
  const body = program(entry);
  const src = entry.src;
  const mod: Mod = { body, imports: [], reexports: [], dynamics: [] };
  for (const s of body) {
    const line = lineOf(src, s.start ?? 0);
    if (s.type === 'ImportDeclaration') {
      for (const sp of s.specifiers) {
        if (sp.type === 'ImportDefaultSpecifier') mod.imports.push({ source: s.source.value, kind: 'default', imported: 'default', local: sp.local.name, line });
        else if (sp.type === 'ImportNamespaceSpecifier') mod.imports.push({ source: s.source.value, kind: 'namespace', imported: '*', local: sp.local.name, line });
        else mod.imports.push({ source: s.source.value, kind: 'named', imported: idName(sp.imported as { type: string; name?: string; value?: string }), local: sp.local.name, line });
      }
    } else if (s.type === 'ExportAllDeclaration') mod.reexports.push({ source: s.source.value, imported: '*', exported: '*', line });
    else if (s.type === 'ExportNamedDeclaration' && s.source) {
      for (const sp of s.specifiers) {
        if (sp.type === 'ExportSpecifier') mod.reexports.push({ source: s.source.value, imported: idName(sp.local as { type: string; name?: string; value?: string }), exported: idName(sp.exported as { type: string; name?: string; value?: string }), line });
        else if (sp.type === 'ExportNamespaceSpecifier') mod.reexports.push({ source: s.source.value, imported: '*', exported: idName(sp.exported as { type: string; name?: string; value?: string }), line });
        else mod.reexports.push({ source: s.source.value, imported: 'default', exported: idName(sp.exported as { type: string; name?: string; value?: string }), line });
      }
    }
  }
  // import() and require(), anywhere. A lazy(() => import('./X')) bound to a name is a default import in disguise.
  const visit = (n: BabelNode, stack: BabelNode[]) => {
    if (n.type === 'CallExpression') {
      const callee = n.callee;
      const line = lineOf(src, n.start ?? 0);
      if (callee.type === 'Import') {
        const source = STATIC_STRING(n.arguments[0]);
        let bound: string | undefined;
        let i = stack.length - 1;
        while (i >= 0 && (stack[i].type === 'BlockStatement' || stack[i].type === 'ReturnStatement')) i--;
        const fn = stack[i], call = stack[i - 1], decl = stack[i - 2];
        if (fn && (fn.type === 'ArrowFunctionExpression' || fn.type === 'FunctionExpression') && call?.type === 'CallExpression'
          && ((call.callee.type === 'Identifier' && LAZY.test(call.callee.name)) || (call.callee.type === 'MemberExpression' && call.callee.property.type === 'Identifier' && call.callee.property.name === 'lazy'))
          && decl?.type === 'VariableDeclarator' && decl.id.type === 'Identifier') bound = decl.id.name;
        mod.dynamics.push({ source: source ?? (n.arguments[0]?.type === 'TemplateLiteral' ? `${(n.arguments[0] as { quasis: Array<{ value: { cooked?: string | null } }> }).quasis[0].value.cooked ?? ''}*` : null), bound, line });
      } else if (callee.type === 'Identifier' && callee.name === 'require') {
        mod.dynamics.push({ source: STATIC_STRING(n.arguments[0]), line });
      }
    }
    const next = [...stack, n];
    for (const [, c] of children(n)) visit(c, next);
  };
  for (const s of body) visit(s, []);
  modCache.set(entry, mod);
  return mod;
}

// ── references to a local name ──────────────────────────────────────────
type Ref =
  | { kind: 'jsx'; node: JSXOpeningElement; stack: BabelNode[]; line: number }
  | { kind: 'export'; names: string[]; line: number }
  | { kind: 'stray'; stack: BabelNode[]; line: number };
/** Every place `local` is used in a file's own code (not its import). */
function scanRefs(body: Statement[], local: string, src: string): Ref[] {
  const out: Ref[] = [];
  const visit = (n: BabelNode, stack: BabelNode[], key: string) => {
    const parent = stack[stack.length - 1];
    if (n.type === 'ImportDeclaration') return;
    if (n.type === 'ExportSpecifier') {
      if (n.local.name === local) out.push({ kind: 'export', names: [idName(n.exported as { type: string; name?: string; value?: string })], line: lineOf(src, n.start ?? 0) });
      return;
    }
    if (n.type === 'ExportDefaultDeclaration' && n.declaration.type === 'Identifier') {
      if (n.declaration.name === local) out.push({ kind: 'export', names: ['default'], line: lineOf(src, n.start ?? 0) });
      return;
    }
    if (n.type === 'JSXIdentifier') {
      if (n.name !== local) return;
      if (parent?.type === 'JSXOpeningElement' && key === 'name') out.push({ kind: 'jsx', node: parent as JSXOpeningElement, stack: stack.slice(0, -1), line: lineOf(src, parent.start ?? 0) });
      else if (parent?.type === 'JSXMemberExpression' && key === 'object') out.push({ kind: 'stray', stack, line: lineOf(src, n.start ?? 0) });
      return;
    }
    if (n.type === 'Identifier' && n.name === local) {
      const skip =
        ((parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') && key === 'property' && !parent.computed)
        || ((parent?.type === 'ObjectProperty' || parent?.type === 'ObjectMethod' || parent?.type === 'ClassProperty' || parent?.type === 'ClassMethod') && key === 'key' && !parent.computed)
        || (key === 'id' && /^(?:VariableDeclarator|FunctionDeclaration|FunctionExpression|ClassDeclaration|ClassExpression)$/.test(parent?.type ?? ''))
        || (parent?.type === 'LabeledStatement' || parent?.type === 'BreakStatement' || parent?.type === 'ContinueStatement');
      if (!skip) out.push({ kind: 'stray', stack, line: lineOf(src, n.start ?? 0) });
      return;
    }
    const next = [...stack, n];
    for (const [k, c] of children(n)) visit(c, next, k);
  };
  for (const s of body) visit(s, [], 'body');
  return out;
}
function parseJsonc(text: string): Record<string, any> | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  let out = '';
  for (let i = 0, str = false; i < text.length; i++) {
    const c = text[i];
    if (str) { out += c; if (c === '\\') out += text[++i] ?? ''; else if (c === '"') str = false; continue; }
    if (c === '"') { str = true; out += c; }
    else if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; }
    else if (c === '/' && text[i + 1] === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; }
    else out += c;
  }
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')); } catch { return null; }
}
/** compilerOptions.paths and baseUrl of the nearest tsconfig/jsconfig above a file, with `extends` followed. */
function aliases(repoDir: string, fromRel: string): Array<{ prefix: string; wild: boolean; targets: string[]; /** tsconfig's baseUrl: it resolves imports, never a glob pattern. */ base?: boolean }> {
  const out: Array<{ prefix: string; wild: boolean; targets: string[]; /** tsconfig's baseUrl: it resolves imports, never a glob pattern. */ base?: boolean }> = [];
  let dir = path.dirname(path.join(repoDir, fromRel));
  for (;;) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      let file: string | null = path.join(dir, name);
      for (let hops = 0; file && hops < 4; hops++) {
        let cfg: ReturnType<typeof parseJsonc> = null;
        try { cfg = parseJsonc(fs.readFileSync(file, 'utf8')); } catch { /* no config here */ }
        if (!cfg) break;
        const co = cfg.compilerOptions || {};
        const base = path.resolve(path.dirname(file), co.baseUrl || '.');
        for (const [pattern, targets] of Object.entries<string[]>(co.paths || {})) {
          const wild = pattern.endsWith('*');
          out.push({ prefix: wild ? pattern.slice(0, -1) : pattern, wild, targets: (targets || []).map(t => path.relative(repoDir, path.resolve(base, wild ? t.replace(/\*$/, '') : t))) });
        }
        if (co.baseUrl && !out.some(a => a.prefix === '')) out.push({ prefix: '', wild: true, targets: [path.relative(repoDir, base)], base: true });
        file = typeof cfg.extends === 'string' && cfg.extends.startsWith('.') ? path.resolve(path.dirname(file), cfg.extends.endsWith('.json') ? cfg.extends : cfg.extends + '.json') : null;
      }
      if (out.length) return out;
    }
    const up = path.dirname(dir);
    if (up === dir || path.relative(repoDir, up).startsWith('..')) return out;
    dir = up;
  }
}
// ── files, imports and routes ───────────────────────────────────────────
const parsedCache = new WeakMap<SourceEntry, Parsed>();
function importsOf(body: Statement[]): Map<string, Imp> {
  const out = new Map<string, Imp>();
  for (const s of body) {
    if (s.type !== 'ImportDeclaration') continue;
    for (const sp of s.specifiers) {
      if (sp.type === 'ImportDefaultSpecifier') out.set(sp.local.name, { source: s.source.value, kind: 'default', imported: 'default' });
      else if (sp.type === 'ImportNamespaceSpecifier') out.set(sp.local.name, { source: s.source.value, kind: 'namespace', imported: '*' });
      else out.set(sp.local.name, { source: s.source.value, kind: 'named', imported: idName(sp.imported as { type: string; name?: string; value?: string }) });
    }
  }
  return out;
}
function load(entry: SourceEntry): Parsed {
  const hit = parsedCache.get(entry);
  if (hit) return hit;
  const { src, relFile } = entry;
  let parsed: Parsed;
  if (/\.(?:[jt]sx|[cm]?js)$/i.test(relFile)) {
    const body = program(entry);
    const units = unitsOf(body, src);
    parsed = { entry, kind: 'jsx', units, roots: units.flatMap(u => u.roots), imports: importsOf(body) };
  } else if (/\.astro$/i.test(relFile)) {
    const { roots, frontmatter, uses } = astro(src);
    const unit: Unit = { name: '', exposes: new Set(['default']), roots, closedRoot: false, layout: /<slot(?![\w-])/.test(src) };
    link(roots, unit);
    let body: Statement[] = [], broken = false;
    try { body = parseProgram(frontmatter, true); } catch { broken = !!frontmatter.trim(); }
    parsed = { entry, kind: 'astro', units: [unit], roots, imports: importsOf(body), uses, frontmatter: body, broken };
  } else if (/\.html?$/i.test(relFile)) {
    const { roots, errors } = html(src);
    const unit: Unit = { name: '', exposes: new Set(), roots, closedRoot: false, layout: false };
    link(roots, unit);
    parsed = { entry, kind: 'html', units: [unit], roots, imports: new Map(), errors };
  } else return refuse('ambiguous', `${relFile} is not a page or component Radial can read`);
  parsedCache.set(entry, parsed);
  return parsed;
}

// ── resolving module specifiers ─────────────────────────────────────────
/** How much of a project the search for references will read before it gives up and refuses. */
export const LIMITS = { files: 5000, ms: 4000 };
const EXTS = ['.tsx', '.jsx', '.ts', '.js', '.mjs', '.cjs', '.mts', '.cts', '.astro', '.mdx', '.md', '.vue', '.svelte', '.html', '.htm'];
const TS_OF: Record<string, string[]> = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };
const lower = (p: string) => path.normalize(p).toLowerCase();
/** The clock the time limit reads (tests replace it). */
export const clock = { now: () => Date.now() };
/** A cap or the time limit was hit: this attempt's answer is final, and every later call in it gets the same one. */
function limit(ctx: Ctx, detail: string): never {
  const e = new Refuse('ambiguous', detail);
  e.final = true;
  (ctx.cache ??= newCache()).failed = e;
  throw e;
}
const newCache = (): NonNullable<Ctx['cache']> => ({ aliases: new Map(), deadline: clock.now() + LIMITS.ms });
function tick(ctx: Ctx): void {
  const c = caches(ctx);
  if (c.failed) throw c.failed;
  if (clock.now() > c.deadline!) limit(ctx, 'checking where this renders took too long');
}
function caches(ctx: Ctx): NonNullable<Ctx['cache']> { return (ctx.cache ??= newCache()); }
type AliasList = ReturnType<typeof aliases>;
const CONFIGS = ['astro.config', 'vite.config', 'vitest.config', 'svelte.config', 'nuxt.config'];
/** `resolve.alias` written as plain string literals in a bundler config, and `imports` in package.json. Anything else in them is left out, so a pattern that needs it stays unresolved. */
function configAliases(repoDir: string, dirRel: string): AliasList {
  const out: AliasList = [];
  const here = path.join(repoDir, dirRel);
  const target = (v: string): string => {
    const abs = path.isAbsolute(v) && !v.startsWith(repoDir) ? path.join(repoDir, v) : v;
    return path.relative(repoDir, path.resolve(here, abs));
  };
  const add = (key: string, value: string) => {
    const t = target(value);
    if (key.endsWith('*')) { if (value.endsWith('*')) out.push({ prefix: key.slice(0, -1), wild: true, targets: [target(value.slice(0, -1))] }); return; }
    if (key.endsWith('/')) out.push({ prefix: key, wild: true, targets: [t] });
    else { out.push({ prefix: key, wild: false, targets: [t] }); out.push({ prefix: key + '/', wild: true, targets: [t] }); }
  };
  let names: string[] = [];
  try { names = fs.readdirSync(here); } catch { return out; }
  for (const n of names) {
    if (!CONFIGS.some(c => n.startsWith(c + '.')) || !/\.[cm]?[jt]s$/.test(n)) continue;
    let body: Statement[];
    try { body = parseProgram(fs.readFileSync(path.join(here, n), 'utf8'), false); } catch { continue; }
    const str = (x: any): string | null => x?.type === 'StringLiteral' ? x.value : x?.type === 'TemplateLiteral' && x.expressions.length === 0 ? x.quasis[0].value.cooked ?? null : null; // eslint-disable-line @typescript-eslint/no-explicit-any
    const key = (x: any): string | null => x?.type === 'Identifier' ? x.name : str(x); // eslint-disable-line @typescript-eslint/no-explicit-any
    const walk = (x: any, depth: number): void => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (!x || typeof x !== 'object' || depth > 40) return;
      if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return; }
      if (x.type === 'ObjectProperty' && key(x.key) === 'alias') {
        const v = x.value;
        if (v?.type === 'ObjectExpression') for (const pr of v.properties) { const k = pr.type === 'ObjectProperty' ? key(pr.key) : null, val = pr.type === 'ObjectProperty' ? str(pr.value) : null; if (k && val != null) add(k, val); }
        else if (v?.type === 'ArrayExpression') for (const el of v.elements) {
          if (el?.type !== 'ObjectExpression') continue;
          const f = el.properties.find((q: any) => q.type === 'ObjectProperty' && key(q.key) === 'find'), r = el.properties.find((q: any) => q.type === 'ObjectProperty' && key(q.key) === 'replacement'); // eslint-disable-line @typescript-eslint/no-explicit-any
          const fk = f ? str(f.value) : null, rv = r ? str(r.value) : null;
          if (fk && rv != null) add(fk, rv);
        }
      }
      for (const k of Object.keys(x)) if (k !== 'loc' && k !== 'extra') walk(x[k], depth + 1);
    };
    walk(body, 0);
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
    const leaves = (v: unknown): string[] => typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(leaves) : [];
    for (const [k, v] of Object.entries<unknown>(pkg.imports || {})) for (const t of leaves(v)) if (t.startsWith('.') || t.startsWith('/')) add(k, t);
  } catch { /* no package.json here */ }
  return out;
}
function aliasesFor(ctx: Ctx, fromRel: string): AliasList {
  const c = caches(ctx), key = path.dirname(fromRel);
  let hit = c.aliases.get(key);
  if (!hit) {
    const list = [...aliases(ctx.repoDir, fromRel)];
    for (let d = key; ; d = path.dirname(d)) {
      list.push(...configAliases(ctx.repoDir, d === '.' ? '' : d));
      if (d === '.' || d === '' || d === path.dirname(d)) break;
    }
    hit = list;
    c.aliases.set(key, hit);
  }
  return hit;
}
function indexOf(ctx: Ctx): Map<string, SourceEntry[]> {
  const c = caches(ctx);
  if (!c.index) {
    const index = new Map<string, SourceEntry[]>();
    for (const e of ctx.files) { const k = lower(e.relFile); index.set(k, [...(index.get(k) ?? []), e]); }
    c.index = index;
  }
  return c.index;
}
/** Every file a specifier could mean: case-insensitive, with or without an extension, through index files, aliases and `.js` → `.ts`. A `*` ends a dynamic specifier's known prefix. */
function resolveSpec(fromRel: string, spec: string, ctx: Ctx): SourceEntry[] {
  const found = resolveExact(fromRel, spec, ctx);
  if (found.length) return found;
  return unresolved(fromRel, spec, ctx);
}
function resolveExact(fromRel: string, spec: string, ctx: Ctx): SourceEntry[] {
  const clean = spec.split(/\?|(?<=.)#/)[0];
  if (!clean) return [];
  const bases: string[] = [];
  if (clean.startsWith('.')) bases.push(path.join(path.dirname(fromRel), clean));
  else {
    for (const a of aliasesFor(ctx, fromRel)) {
      if (a.wild ? clean.startsWith(a.prefix) : clean === a.prefix) for (const t of a.targets) bases.push(path.join(t, a.wild ? clean.slice(a.prefix.length) : ''));
    }
    if (/^[@~]\//.test(clean) || clean.startsWith('/')) { const rest = clean.replace(/^[@~]?\//, ''); bases.push(rest, path.join('src', rest)); }
  }
  const index = indexOf(ctx);
  const out = new Set<SourceEntry>();
  for (const base of bases) {
    if (clean.includes('*')) { // a dynamic import with a known prefix could be any file below it
      const prefix = lower(base.replace(/\*+$/, ''));
      for (const e of ctx.files) if (lower(e.relFile).startsWith(prefix)) out.add(e);
      continue;
    }
    const variants = [path.normalize(base)];
    const ext = /\.(?:jsx?|mjs|cjs)$/i.exec(base)?.[0].toLowerCase();
    if (ext) for (const t of TS_OF[ext] ?? []) variants.push(path.normalize(base.slice(0, -ext.length) + t));
    let found = false;
    for (const v of variants) for (const s of ['', ...EXTS, ...EXTS.map(x => '/index' + x)]) {
      for (const e of index.get(lower(v + s)) ?? []) { out.add(e); found = true; }
      if (found) break;
    }
  }
  return [...out];
}
/** Whether a bare specifier names an installed package (or one the project depends on), in this folder or any above it. */
function installedPackage(fromRel: string, spec: string, ctx: Ctx): boolean {
  const parts = spec.split('/');
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const c = caches(ctx);
  const installed = (c.installed ??= new Map());
  for (let d = path.dirname(fromRel); ; d = path.dirname(d)) {
    const key = `${d}\0${name}`;
    let hit = installed.get(key);
    if (hit == null) {
      const dir = path.join(ctx.repoDir, d === '.' ? '' : d);
      hit = fs.existsSync(path.join(dir, 'node_modules', name));
      if (!hit) try { const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); hit = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].some(k => pkg[k] && name in pkg[k]); } catch { /* none here */ }
      installed.set(key, hit);
    }
    if (hit) return true;
    if (d === '.' || d === path.dirname(d)) return false;
  }
}
/**
 * A bare specifier that isn't an alias Radial can read and isn't an installed package may still be a project alias
 * (a bundler config it couldn't read). Count every file its last segment names as imported by it, so the usual checks apply.
 */
function unresolved(fromRel: string, spec: string, ctx: Ctx): SourceEntry[] {
  const clean = spec.split(/\?|(?<=.)#/)[0];
  if (!clean || clean.startsWith('.') || clean.startsWith('/') || /^[\w-]+:/.test(clean) || installedPackage(fromRel, clean, ctx)) return [];
  if (clean.includes('*')) return clean.replace(/\*+$/, '') ? ctx.files : []; // a dynamic path with no fixed start is a computed load, refused elsewhere; one under a prefix nothing explains could be anywhere
  const segs = clean.split('/').filter(Boolean);
  let last = (segs.pop() ?? '').replace(/\.[a-z]+$/i, '').toLowerCase();
  if (last === 'index') last = (segs.pop() ?? '').toLowerCase();
  const c = caches(ctx);
  if (!c.stems) {
    const stems = new Map<string, SourceEntry[]>();
    for (const e of ctx.files) { const stem = path.basename(e.relFile).replace(/\.[^.]+$/, '').toLowerCase(); stems.set(stem, [...(stems.get(stem) ?? []), e]); }
    c.stems = stems;
  }
  return c.stems.get(last) ?? [];
}
/** resolveSpec when it names exactly one file. */
function resolveImport(from: SourceEntry, source: string, ctx: Ctx): SourceEntry | null {
  const found = resolveSpec(from.relFile, source, ctx);
  return found.length === 1 ? found[0] : null;
}

// ── who references a file ───────────────────────────────────────────────
// A cheap textual pass over every source file finds the candidates. The ones that matter are
// then parsed. Nothing here proves a file is unreferenced: anything it can't read is refused.
interface Importer { relFile: string; entry: SourceEntry | null }
const SPECIFIER = /\b(?:from|import|require)\s*\(?\s*(?:\/\*[\s\S]*?\*\/\s*)*(['"`])([^'"`\n]+?)\1/g;
const specCache = new WeakMap<SourceEntry, string[]>();
function specsOf(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(SPECIFIER)) { const s = m[2]; const at = s.indexOf('${'); out.push(at < 0 ? s : s.slice(0, at) + '*'); }
  return out;
}
const testish = (rel: string) => /(?:^|\/)(?:__tests__|__mocks__|__snapshots__|\.storybook|cypress|e2e)\//i.test(rel.replace(/\\/g, '/')) || /\.(?:test|spec|stories|story)\.[a-z]+$/i.test(rel);
function importersOf(file: SourceEntry, ctx: Ctx): Importer[] {
  const c = caches(ctx);
  if (!c.graph) {
    const graph = new Map<string, Importer[]>();
    const add = (target: SourceEntry, from: Importer) => {
      const list = graph.get(target.relFile) ?? [];
      if (!list.some(i => i.relFile === from.relFile)) list.push(from);
      graph.set(target.relFile, list);
    };
    if (ctx.files.length > LIMITS.files) limit(ctx, 'the project has too many files to check where this renders');
    const scan = (rel: string, entry: SourceEntry | null, src: string) => {
      tick(ctx);
      for (const spec of specsOf(src)) for (const t of resolveSpec(rel, spec, ctx)) if (t.relFile !== rel) add(t, { relFile: rel, entry });
    };
    for (const e of ctx.files) {
      if (/\.json$/i.test(e.relFile) || testish(e.relFile)) continue;
      let specs = specCache.get(e);
      if (!specs) { specs = specsOf(e.src); specCache.set(e, specs); }
      tick(ctx);
      for (const spec of specs) for (const t of resolveSpec(e.relFile, spec, ctx)) if (t !== e) add(t, { relFile: e.relFile, entry: e });
    }
    // Files too large for the snapshot can't be parsed, but they can still be searched.
    for (const rel of ctx.skipped ?? []) {
      if (testish(rel)) continue;
      let text = '';
      try { text = fs.readFileSync(path.join(ctx.repoDir, rel), 'utf8'); } catch { /* unreadable: can't import anything we know of */ }
      scan(rel, null, text);
    }
    c.graph = graph;
  }
  return c.graph.get(file.relFile) ?? [];
}

// ── component ownership ─────────────────────────────────────────────────
// When the element lives in a component, every place that renders that component must render it
// literally, once, with no props and no children. One .map(), conditional or prop anywhere makes
// the source node stand for something other than the item that was selected. A reference that can't
// be read, or followed, is refused: the component might be rendered from data there.
// ── glob and computed loads ─────────────────────────────────────────────
// `import.meta.glob`, `Astro.glob` and `require.context` load every file a pattern matches, and
// `import(x)` / `require(x)` with a computed path can load anything. A textual pass finds them.
interface Glob { kind: string; line: number; include: string[]; exclude: string[]; ctxDir?: string; recursive?: boolean; regex?: RegExp }
interface Loads { globs: Glob[]; computed: number[] }
const loadsCache = new Map<string, Loads>();
const SCANNABLE = /\.(?:[jt]sx?|[cm][jt]s|astro|vue|svelte|mdx|html?)$/i;
const COMPONENTISH = /\.(?:[jt]sx?|[cm][jt]s|astro|vue|svelte|mdx)$/i;
/** Files that can't render a page component: root config files, scripts, tests, static folders, dependencies and build output. */
const inert = (rel: string) => { const r = rel.replace(/\\/g, '/'); return testish(r) || /^(?:tests?|scripts|public|static)\//i.test(r) || /^[^/]*\.config\.[a-z]+$/i.test(r) || /(?:^|\/)(?:node_modules|dist|\.next|\.astro|\.output|\.svelte-kit)\//.test(r); };
/** Past whitespace and comments. */
function skipWs(s: string, i: number): number {
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s.startsWith('/*', i)) { const e = s.indexOf('*/', i + 2); if (e < 0) return s.length; i = e + 2; }
    else if (s.startsWith('//', i)) { const e = s.indexOf('\n', i); if (e < 0) return s.length; i = e + 1; }
    else return i;
  }
}
/** The string literals of an argument (one, or an array of them) starting at `i`; null when it is anything else. */
function stringArg(s: string, i: number): { values: string[]; end: number } | null {
  const one = (): string | null => {
    i = skipWs(s, i);
    const q = s[i];
    if (q !== '"' && q !== "'" && q !== '`') return null;
    let j = i + 1, v = '';
    for (; j < s.length && s[j] !== q; j++) { if (s[j] === '\\') j++; else if (q === '`' && s[j] === '$' && s[j + 1] === '{') return null; if (s[j] === '\n' && q !== '`') return null; v += s[j]; }
    if (j >= s.length) return null;
    i = j + 1;
    return v;
  };
  i = skipWs(s, i);
  if (s[i] === '[') {
    i++;
    const values: string[] = [];
    for (;;) {
      i = skipWs(s, i);
      if (s[i] === ']') { i++; break; }
      const v = one();
      if (v == null) return null;
      values.push(v); i = skipWs(s, i);
      if (s[i] === ',') i++; else if (s[i] !== ']') return null;
    }
    return { values, end: i };
  }
  const v = one();
  if (v == null) return null;
  return { values: [v], end: skipWs(s, i) };
}
/** The directory a template literal's fixed start names, past its `./` and `../` segments; '' when it names none. */
const templateDir = (prefix: string) => /^(?:\.{1,2}\/|\/|[@~]\/)*(?!\.{1,2}\/)([^/${}]+\/)/.exec(prefix)?.[1] ?? '';
/** `import.meta` members that read the module's own environment. */
const META_SAFE = new Set(['env', 'url', 'dirname', 'filename', 'resolve', 'hot', 'main']);
function loadsOf(rel: string, src: string): Loads {
  const key = rel + '\0' + src.length + '\0' + src.slice(0, 64) + src.slice(-64);
  const hit = loadsCache.get(key);
  if (hit) return hit;
  const out: Loads = { globs: [], computed: [] };
  const lineAt = (at: number) => { let n = 1; for (let k = src.indexOf('\n'); k >= 0 && k < at; k = src.indexOf('\n', k + 1)) n++; return n; };
  const ident = (i: number) => /^[\w$]+/.exec(src.slice(i, i + 40))?.[0] ?? '';
  /** After `import.meta.glob`, `Astro.glob` or `require.context` at `i`: the call's own arguments start where `(` is. */
  const callAt = (i: number): number => {
    i = skipWs(src, i);
    const g = /^<[^()]*>/.exec(src.slice(i, i + 300));
    if (g) i = skipWs(src, i + g[0].length);
    if (src.startsWith('?.', i)) i = skipWs(src, i + 2);
    return src[i] === '(' ? i + 1 : -1;
  };
  const glob = (kind: string, at: number, after: number) => {
    const line = lineAt(at), open = callAt(after);
    if (open < 0) { out.computed.push(line); return; } // used without being called here
    if (kind === 'require.context') {
      const dir = stringArg(src, open);
      if (!dir || dir.values.length !== 1) { out.computed.push(line); return; }
      const rest = src.slice(dir.end, dir.end + 400);
      const rec = /^\s*,\s*(true|false)\b/.exec(rest);
      const rx = /^(?:\s*,\s*(?:true|false))?\s*,\s*\/((?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/([a-z]*)/.exec(rest);
      let regex: RegExp | undefined;
      try { if (rx) regex = new RegExp(rx[1], rx[2].replace(/[^imsu]/g, '')); } catch { /* an unreadable pattern matches everything */ }
      out.globs.push({ kind, line, include: [], exclude: [], ctxDir: dir.values[0], recursive: rec ? rec[1] === 'true' : true, regex });
      return;
    }
    const arg = stringArg(src, open);
    if (!arg) { out.computed.push(line); return; }
    out.globs.push({ kind, line, include: arg.values.filter(p => !p.startsWith('!')), exclude: arg.values.filter(p => p.startsWith('!')).map(p => p.slice(1)) });
  };
  /** import( … ) and require( … ): `open` is just past the parenthesis. */
  const load = (at: number, open: number) => {
    const arg = stringArg(src, open);
    if (arg && arg.values.length === 1 && /^[,)]/.test(src.slice(arg.end, arg.end + 1))) return;
    const k = skipWs(src, open);
    if (src[k] === '`') {
      const e = src.indexOf('${', k + 1), close = src.indexOf('`', k + 1);
      if (e > 0 && (close < 0 || e < close) && templateDir(src.slice(k + 1, e))) return; // a static directory prefix: every file under it counts elsewhere
    }
    out.computed.push(lineAt(at));
  };
  for (const m of src.matchAll(/(?<![\w$])(?<![^.]\.)import(?![\w$])/g)) {
    const at = m.index!, j = skipWs(src, at + 6);
    if (src[j] === '(') { load(at, j + 1); continue; }
    if (src[j] !== '.') continue; // an import statement
    const k = skipWs(src, j + 1);
    if (ident(k) !== 'meta') continue;
    const p = skipWs(src, k + 4);
    let member = '', after = p;
    if (src[p] === '.' || src.startsWith('?.', p)) {
      const q = skipWs(src, p + (src[p] === '.' ? 1 : 2));
      if (src[q] === '[') { const s = stringArg(src, q + 1); if (s && s.values.length === 1 && src[s.end] === ']') { member = s.values[0]; after = s.end + 1; } }
      else { member = ident(q); after = q + member.length; }
    } else if (src[p] === '[') {
      const s = stringArg(src, p + 1);
      if (s && s.values.length === 1 && src[s.end] === ']') { member = s.values[0]; after = s.end + 1; }
    }
    if (member === 'glob' || member === 'globEager') glob(`import.meta.${member}`, at, after);
    else if (!META_SAFE.has(member)) out.computed.push(lineAt(at)); // assigned, passed, spread or indexed by a computed key
  }
  for (const m of src.matchAll(/(?<![\w$])(?<![^.]\.)(?:Astro\s*\.\s*glob|require\s*\.\s*context)(?![\w$])/g)) glob(/glob/.test(m[0]) ? 'Astro.glob' : 'require.context', m.index!, m.index! + m[0].length);
  for (const m of src.matchAll(/(?<![\w$])(?<![^.]\.)require(?![\w$])/g)) {
    const j = skipWs(src, m.index! + 7);
    if (src[j] === '(') load(m.index!, j + 1);
  }
  if (loadsCache.size > 20000) loadsCache.clear();
  loadsCache.set(key, out);
  return out;
}
/** What of a file can load modules: all of it, except that an HTML, Vue or Svelte file only runs its scripts. */
function scriptsOf(rel: string, src: string): string {
  const html = /\.html?$/i.test(rel);
  if (!html && !/\.(?:vue|svelte)$/i.test(rel)) return src;
  const keep = new Array<string>(src.length).fill(' ');
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') keep[i] = '\n';
  for (const m of src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (html && !/\btype\s*=\s*["']?module\b/i.test(m[1])) continue;
    const from = m.index! + m[0].indexOf('>') + 1;
    for (let i = 0; i < m[2].length; i++) keep[from + i] = m[2][i];
  }
  return keep.join('');
}
/** A glob pattern as a case-insensitive regular expression over normalized file paths. */
function globRegex(pattern: string): RegExp {
  let out = '', i = 0;
  const p = pattern.replace(/\\/g, '/');
  while (i < p.length) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') { i += 2; if (p[i] === '/') { i++; out += '(?:.*/)?'; } else out += '.*'; continue; }
      out += '[^/]*'; i++;
    } else if (c === '?') { out += '[^/]'; i++; }
    else if (c === '{') { const e = p.indexOf('}', i); if (e < 0) { out += '\\{'; i++; } else { out += '(?:' + p.slice(i + 1, e).split(',').map(x => globRegex(x).source.slice(1, -1)).join('|') + ')'; i = e + 1; } }
    else if (c === '[') { const e = p.indexOf(']', i + 1); if (e < 0) { out += '\\['; i++; } else { out += '[' + p.slice(i + 1, e).replace(/^!/, '^').replace(/\\/g, '\\\\') + ']'; i = e + 1; } }
    else { out += c.replace(/[.+^$()|\\/]/g, '\\$&'); i++; }
  }
  return new RegExp('^' + out + '$', 'i');
}
const norm = (p: string) => p.replace(/\\/g, '/');
/** The project-relative patterns a glob written in `fromRel` can mean; null when its prefix isn't a path, a root or a configured alias. */
function globBases(fromRel: string, pattern: string, ctx: Ctx): string[] | null {
  if (pattern.startsWith('.')) return [norm(path.join(path.dirname(fromRel), pattern))];
  if (pattern.startsWith('/')) { const rest = pattern.replace(/^\/+/, ''); return [rest, norm(path.join('src', rest))]; }
  const out: string[] = [];
  for (const a of aliasesFor(ctx, fromRel)) if (!a.base && (a.wild ? pattern.startsWith(a.prefix) : pattern === a.prefix)) for (const t of a.targets) out.push(norm(path.join(t, a.wild ? pattern.slice(a.prefix.length) : '')));
  return out.length ? out : null;
}
/** The component-capable files of the project, listed once. */
function componentFiles(ctx: Ctx): SourceEntry[] {
  const c = caches(ctx);
  return (c.components ??= ctx.files.filter(e => COMPONENTISH.test(e.relFile)));
}
/** The component-capable files a glob matches, or null when its pattern can't be resolved. */
function globMatches(fromRel: string, g: Glob, ctx: Ctx): SourceEntry[] | null {
  const files = componentFiles(ctx);
  if (g.ctxDir != null) {
    if (!g.ctxDir.startsWith('.') && !g.ctxDir.startsWith('/')) return null;
    const dir = g.ctxDir.startsWith('/') ? norm(g.ctxDir).replace(/^\/+/, '').replace(/\/$/, '') : norm(path.join(path.dirname(fromRel), g.ctxDir)).replace(/\/$/, '');
    return files.filter(e => {
      const rel = norm(e.relFile);
      if (!rel.toLowerCase().startsWith(dir.toLowerCase() + '/')) return false;
      const sub = rel.slice(dir.length + 1);
      return (g.recursive || !sub.includes('/')) && (!g.regex || g.regex.test('./' + sub));
    });
  }
  const yes: RegExp[] = [];
  for (const p of g.include) { const b = globBases(fromRel, p, ctx); if (!b) return null; yes.push(...b.map(globRegex)); }
  const no = g.exclude.flatMap(p => globBases(fromRel, p, ctx) ?? []).map(globRegex);
  return files.filter(e => { tick(ctx); const rel = norm(e.relFile); return yes.some(r => r.test(rel)) && !no.some(r => r.test(rel)); });
}
/** Every file's glob and computed loads, read once per search. Counts toward the file and time limits. */
function allLoads(ctx: Ctx): Array<{ rel: string; loads: Loads }> {
  const c = caches(ctx);
  if (!c.loads) {
    const list: Array<{ rel: string; loads: Loads }> = [];
    if (ctx.files.length > LIMITS.files) limit(ctx, 'the project has too many files to check where this renders');
    const add = (rel: string, src: string) => {
      tick(ctx);
      const loads = loadsOf(rel, scriptsOf(rel, src));
      if (loads.globs.length || loads.computed.length) list.push({ rel, loads });
    };
    for (const e of ctx.files) if (SCANNABLE.test(e.relFile) && !inert(e.relFile)) add(e.relFile, e.src);
    for (const rel of ctx.skipped ?? []) {
      if (!SCANNABLE.test(rel) || inert(rel)) continue;
      let text = '';
      try { text = fs.readFileSync(path.join(ctx.repoDir, rel), 'utf8'); } catch { /* unreadable */ }
      add(rel, text);
    }
    c.loads = list; // published whole: a search that gave up leaves nothing half-built behind
  }
  return c.loads;
}
interface GlobIndex { globbed: Map<string, Array<{ rel: string; kind: string; line: number }>>; unresolved: Array<{ rel: string; line: number; pattern: string }> }
/** Which files each glob loads, and the globs whose patterns can't be resolved. */
function globIndex(ctx: Ctx): GlobIndex {
  const c = caches(ctx);
  if (!c.globIdx) {
    const globbed: GlobIndex['globbed'] = new Map(), unresolved: GlobIndex['unresolved'] = [];
    for (const { rel, loads } of allLoads(ctx)) for (const g of loads.globs) {
      tick(ctx);
      const hits = globMatches(rel, g, ctx);
      if (!hits) { unresolved.push({ rel, line: g.line, pattern: g.ctxDir ?? g.include.find(p => !p.startsWith('.') && !p.startsWith('/')) ?? g.include[0] ?? '' }); continue; }
      for (const t of hits) if (t.relFile !== rel) { const l = globbed.get(t.relFile) ?? []; l.push({ rel, kind: g.kind, line: g.line }); globbed.set(t.relFile, l); }
    }
    c.globIdx = { globbed, unresolved };
  }
  return c.globIdx;
}
/** The files that load `file` through a glob. */
const globbers = (file: SourceEntry, ctx: Ctx) => globIndex(ctx).globbed.get(file.relFile) ?? [];

interface Trace {
  ctx: Ctx; reached: Set<string>; seen: Set<string>; found: Refuse[];
  /** The unit being walked up from takes whatever its callers pass: its own markup sits outside every slot, so props and children can't change it. */
  relaxed: boolean;
  /** Files that render, or re-export, another file in the walk: not pages themselves. */
  parents: Set<string>;
  /** The file whose component the importers being read are rendering. */
  below?: string;
  /** The file of the unit being walked up from, which barrels between it and its importers don't change. */
  origin?: string;
  /** How many components up from the item's own the walk is: 0 is the item's own component. */
  level: number;
  /** What the component is called in messages. */
  label?: string;
}
const note = (st: Trace, reason: RefusalReason, detail: string, generated?: boolean, raw?: Refuse['raw']) => { const r = new Refuse(reason, detail, generated); r.raw = raw; st.found.push(r); };
const where = (g: Parsed, at: number) => `${g.entry.relFile}:${lineOf(g.entry.src, at)}`;
const calleeText = (src: string, callee: BabelNode): string => collapse(src.slice(callee.start ?? 0, callee.end ?? 0)).slice(0, 50);
const LOOPERS = /^(?:map|flatMap|forEach|filter|reduce|from)$/;
function exprDetail(expr: string, at: string): string {
  const m = /([\w$.?]+)\s*\.\s*(map|flatMap|forEach|filter|reduce)\s*\(/.exec(expr) ?? /(Array\.from)\s*\(/.exec(expr);
  if (m) return `rendered by ${m[2] ? `${m[1]}.${m[2]}` : m[1]} in ${at}`;
  if (/&&|\|\||\?\?|\?/.test(expr)) return `rendered conditionally in ${at}`;
  return `rendered from an expression in ${at}`;
}
/** A reference that isn't part of the literal markup: what is it doing? */
function classify(st: Trace, g: Parsed, ref: Extract<Ref, { kind: 'jsx' }>): void {
  const at = `${g.entry.relFile}:${ref.line}`;
  let expression = false;
  for (let i = ref.stack.length - 1; i >= 0; i--) {
    const n = ref.stack[i];
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.type === 'Identifier' && LOOPERS.test(n.callee.property.name)) {
      return note(st, 'data', `rendered by ${calleeText(g.entry.src, n.callee)} in ${at}`);
    }
    if (n.type === 'ConditionalExpression' || n.type === 'LogicalExpression' || n.type === 'IfStatement' || n.type === 'SwitchCase') return note(st, 'data', `rendered conditionally in ${at}`);
    if (n.type === 'JSXExpressionContainer') expression = true;
  }
  if (expression) note(st, 'data', `rendered from an expression in ${at}`);
  else note(st, 'ambiguous', `${at} renders it in a way Radial can't follow`);
}
/** A usage that is literal markup must also have no props, no children, and only literal elements around it. */
function literalUse(st: Trace, g: Parsed, use: Lit): boolean {
  const at = where(g, use.start);
  if (!st.relaxed && (use.attrs.length || use.spread || use.kids.length)) { note(st, 'data', `props or children are passed to it in ${at}`); return false; }
  let around: Lit[] = [];
  if (g.kind === 'astro') {
    try { around = ancestry(use, g, st.ctx); } catch (e) {
      if (!(e instanceof Refuse)) throw e;
      note(st, 'template', `${at} renders it inside a component that is not a plain layout`); return false;
    }
  } else for (const p of ancestors(use)) {
    if (p.kind !== 'native') { note(st, 'template', `${at} renders it inside <${p.tag}>`); return false; }
    around.push(p);
  }
  for (const a of around) {
    const bad = repeatOrReplace(a, at, 'ancestor');
    if (bad) { note(st, 'template', bad.detail, bad.generated); return false; }
  }
  return true;
}
/** The literal usages of a local name, and what to do with the references that are not. */
function useRefs(st: Trace, g: Parsed, refs: Ref[], label: string, depth: number, self?: Unit): void {
  let literal = 0;
  const lits: Lit[] = [];
  const below = st.below;
  for (const r of refs) {
    if (r.kind === 'export') continue;
    if (r.kind === 'stray') { note(st, 'ambiguous', `${g.entry.relFile}:${r.line} uses ${label} as a value`); continue; }
    const use = lineageOf(g.roots, r.node.start ?? -1);
    if (!use) { classify(st, g, r); continue; }
    if (!literalUse(st, g, use)) continue;
    if (use.unit === self) { note(st, 'ambiguous', `${g.entry.relFile}:${r.line} renders ${label} inside itself`); continue; }
    literal++; lits.push(use);
    if (below && below !== g.entry.relFile) st.parents.add(below);
    if (use.unit) reach(st, g, use.unit, depth + 1, relaxedAt(g, use.unit, use));
  }
  if (literal > 1) note(st, 'ambiguous', `${g.entry.relFile} renders ${label} ${literal} times`, undefined, { component: label, count: literal, page: g, uses: lits, direct: st.level === 0 });
}
/** A component used from an Astro template. */
function useAstro(st: Trace, g: Parsed, local: string, depth: number): void {
  const members = g.uses!.find(u => u.tag.startsWith(local + '.'));
  if (members) note(st, 'ambiguous', `${where(g, members.start)} uses it as ${members.tag}`);
  const script = scanRefs(g.frontmatter ?? [], local, '');
  if (script.length) note(st, 'ambiguous', `${g.entry.relFile} uses ${local} in its script`);
  let literal = 0, last: Lit | null = null;
  const lits: Lit[] = [];
  const below = st.below;
  for (const u of g.uses!.filter(x => x.tag === local)) {
    const at = `${g.entry.relFile}:${u.line}`;
    if (u.expr !== null) { note(st, 'data', exprDetail(u.expr, at)); continue; }
    const use = lineageOf(g.roots, u.start);
    if (!use) { note(st, 'ambiguous', `${at} renders it in a way Radial can't follow`); continue; }
    if (!literalUse(st, g, use)) continue;
    literal++; last = use; lits.push(use);
  }
  if (literal > 1) note(st, 'ambiguous', `${g.entry.relFile} renders ${local} ${literal} times`, undefined, { component: local, count: literal, page: g, uses: lits, direct: st.level === 0 });
  if (literal) {
    if (below && below !== g.entry.relFile) st.parents.add(below);
    reach(st, g, g.units[0], depth + 1, relaxedAt(g, g.units[0], last!));
  }
}
/** `local` is bound in a JS module to the component (an import, or a lazy one). */
function useLocal(st: Trace, g: SourceEntry, local: string, depth: number): void {
  const mod = moduleInfo(g);
  const refs = scanRefs(mod.body, local, g.src);
  for (const r of refs) if (r.kind === 'export') { st.parents.add(g.relFile); exposed(st, g, new Set(r.names), depth + 1); }
  const rest = refs.filter(r => r.kind !== 'export');
  if (!rest.length) return;
  let parsed: Parsed;
  try { parsed = load(g); } catch { note(st, 'ambiguous', `${g.relFile} uses ${local} and can't be read as a component`); return; }
  useRefs(st, parsed, rest, local, depth);
}
/** Prove everything that references the file's exports `names`. */
function exposed(st: Trace, file: SourceEntry, names: Set<string>, depth: number): void {
  tick(st.ctx);
  if (depth > 8) return note(st, 'ambiguous', `${file.relFile} is re-exported through too many files`);
  const key = `${file.relFile}>${[...names].sort().join(',')}`;
  if (st.seen.has(key)) return;
  st.seen.add(key);
  if (names.has('default')) st.reached.add(file.relFile);
  for (const gl of globbers(file, st.ctx)) note(st, 'ambiguous', `${st.label ?? path.basename(file.relFile).replace(/\.[^.]+$/, '')} is loaded by ${gl.kind} in ${gl.rel}:${gl.line}, so Radial can't tell how many times it shows`);
  for (const imp of importersOf(file, st.ctx)) {
    tick(st.ctx);
    if (imp.relFile === file.relFile) continue;
    if (!imp.entry) { note(st, 'ambiguous', `${imp.relFile} is too large to read and may reference it`); continue; }
    const g = imp.entry;
    st.below = st.origin ?? file.relFile;
    const here = (source: string) => resolveSpec(g.relFile, source, st.ctx).includes(file);
    if (/\.astro$/i.test(g.relFile)) {
      let parsed: Parsed;
      try { parsed = load(g); } catch { note(st, 'ambiguous', `${g.relFile} can't be read`); continue; }
      if (parsed.broken) { note(st, 'ambiguous', `${g.relFile}'s script can't be read`); continue; }
      for (const [local, i] of parsed.imports) {
        if (!here(i.source)) continue;
        if (i.kind === 'namespace') note(st, 'ambiguous', `${g.relFile} imports everything from it`);
        else if (names.has(i.imported)) useAstro(st, parsed, local, depth);
      }
    } else if (/\.(?:[jt]sx?|[cm][jt]s)$/i.test(g.relFile)) {
      let mod: Mod;
      try { mod = moduleInfo(g); } catch { note(st, 'ambiguous', `${g.relFile} references it and can't be read`); continue; }
      for (const i of mod.imports) {
        if (!here(i.source)) continue;
        if (i.kind === 'namespace') note(st, 'ambiguous', `${g.relFile}:${i.line} imports everything from it`);
        else if (names.has(i.imported)) useLocal(st, g, i.local, depth);
      }
      for (const x of mod.reexports) {
        if (!here(x.source)) continue;
        if (x.imported === '*' && x.exported === '*') { const rest = new Set([...names].filter(n => n !== 'default')); if (rest.size) st.parents.add(g.relFile); exposed(st, g, rest, depth + 1); }
        else if (x.imported === '*') note(st, 'ambiguous', `${g.relFile}:${x.line} re-exports everything from it as a namespace`);
        else if (names.has(x.imported)) { st.parents.add(g.relFile); exposed(st, g, new Set([x.exported]), depth + 1); }
      }
      for (const d of mod.dynamics) {
        if (d.source == null || !here(d.source)) continue;
        if (d.bound && !d.source.includes('*') && names.has('default')) useLocal(st, g, d.bound, depth);
        else note(st, 'ambiguous', `${g.relFile}:${d.line} loads it in a way Radial can't follow`);
      }
    } else note(st, 'ambiguous', `${g.relFile} references it and Radial can't read that kind of file`);
  }
}
/** The unit is rendered where it says: walk up through everything that renders it. */
function reach(st: Trace, g: Parsed, unit: Unit, depth: number, relaxed: boolean): void {
  tick(st.ctx);
  if (depth > 8) return note(st, 'ambiguous', `${g.entry.relFile} is nested too deeply to follow`);
  const key = `${g.entry.relFile}#${unit.name}#${relaxed}`;
  if (st.seen.has(key)) return;
  st.seen.add(key);
  const saved = { relaxed: st.relaxed, below: st.below, level: st.level, origin: st.origin };
  st.origin = g.entry.relFile;
  st.relaxed = relaxed;
  st.level = depth === 0 ? 0 : saved.level + 1;
  try {
    if (g.kind === 'jsx' && unit.name) { // a helper component rendered in its own file
      st.below = undefined;
      useRefs(st, g, scanRefs(moduleInfo(g.entry).body, unit.name, g.entry.src), unit.name, depth, unit);
    }
    if (unit.exposes.size) exposed(st, g.entry, unit.exposes, depth + 1);
  } finally { st.relaxed = saved.relaxed; st.below = saved.below; st.level = saved.level; st.origin = saved.origin; }
  if (g.kind !== 'jsx' || unit.exposes.has('default')) st.reached.add(g.entry.relFile);
}
/** Files that are pages even when something else renders them too, so they are never left out of the count. */
const PAGE_LIKE = /(?:^|\/)pages\/|(?:^|\/)(?:page|layout)\.[jt]sx?$|\+page\.[a-z]+$/i;
const NEXT_LAYOUT = /(?:^|\/)layout\.[jt]sx?$/;
const layoutLike = (g: Parsed, unit: Unit) => unit.layout || NEXT_LAYOUT.test(g.entry.relFile);
const insideSlot = (n: Lit) => ancestors(n).some(a => a.kind === 'native' && a.tag.toLowerCase() === 'slot');
/** What a caller passes to `unit` (props, children) can't change the literal `below` markup it holds, unless `below` sits inside a slot's fallback. */
const relaxedAt = (g: Parsed, _unit: Unit, below: Lit): boolean => !(g.kind === 'astro' && insideSlot(below));
/** The routes a Next layout.tsx serves: every page beneath its folder (not in a parallel-route slot folder). */
function nextPages(layout: string, ctx: Ctx): string[] {
  const dir = path.dirname(layout);
  return ctx.files.map(f => f.relFile).filter(f => /(?:^|\/)page\.(?:[jt]sx?|mdx)$/.test(f) && !testish(f)
    && (dir === '.' || f.startsWith(dir + '/')) && !f.slice(dir === '.' ? 0 : dir.length + 1).split('/').some(seg => seg.startsWith('@')));
}
/** A route file that makes pages from data: a `[param]` segment, or a path function. */
function dynamicRoute(rel: string, ctx: Ctx): boolean {
  if (/\[[^\]]+\]/.test(rel)) return true;
  const e = ctx.files.find(f => f.relFile === rel);
  return !!e && /\b(?:getStaticPaths|generateStaticParams)\b/.test(e.src);
}
/** Throws unless every file that renders this component's unit renders it once, literally. */
function ownership(g: Parsed, unit: Unit, route: SourceEntry | undefined, ctx: Ctx, item: Lit, levels: ElementPathLevel[]): { shared?: Shared } {
  const page = g.kind !== 'jsx' || unit.exposes.has('default');
  if (page && (!route || route === g.entry)) return {}; // the page itself
  const c = caches(ctx);
  if (c.failed) throw c.failed;
  const st: Trace = { ctx, reached: new Set(), seen: new Set(), found: [], relaxed: false, parents: new Set(), level: 0, label: unit.name || path.basename(g.entry.relFile).replace(/\.[^.]+$/, '') };
  reach(st, g, unit, 0, relaxedAt(g, unit, item));
  for (const reason of ['data', 'template', 'ambiguous'] as const) {
    const f = st.found.find(x => x.reason === reason);
    if (!f) continue;
    if (f.raw) f.instance = instanceOf(f, g, item, levels, route);
    throw f;
  }
  if (route && ![...st.reached].some(r => serves(r, route.relFile))) refuse('ambiguous', `${g.entry.relFile} is not rendered by ${route.relFile}`);
  if (route === g.entry) return {}; // a helper in the page's own file: the copy shows on this page
  // A computed import() or require() anywhere could load this component any number of times.
  for (const { rel, loads } of allLoads(ctx)) if (loads.computed.length) refuse('ambiguous', `${rel}:${loads.computed[0]} loads modules with a computed path, so Radial can't tell where ${st.label} renders`);
  const lost = globIndex(ctx).unresolved[0];
  if (lost) refuse('ambiguous', `${lost.rel}:${lost.line} loads files with a pattern Radial can't resolve (${lost.pattern}), so it can't tell where ${st.label} renders`);
  // The copy goes into this file, so it shows on every page that uses it: the pages are the roots of the walk.
  const pages = new Set<string>();
  for (const r of st.reached) {
    if (st.parents.has(r) && !PAGE_LIKE.test(r) && r !== route?.relFile) continue;
    if (NEXT_LAYOUT.test(r)) for (const p of nextPages(r, ctx)) pages.add(p);
    else pages.add(r);
  }
  if (route && !pages.size) pages.add(route.relFile);
  // A route that makes several pages counts once as a file, so it is named instead of added to the total.
  const dynamic = [...pages].filter(r => dynamicRoute(r, ctx)).sort();
  const stem = path.basename(g.entry.relFile).replace(/\.[^.]+$/, '');
  return { shared: { pages: Math.max(dynamic.length ? 0 : 1, pages.size - dynamic.length), component: unit.name || stem, layout: layoutLike(g, unit), dynamic } };
}
/** A component written several times in one file: which instance the selection is in, when the DOM path says, and how to put it. */
function instanceOf(f: Refuse, g: Parsed, item: Lit, levels: ElementPathLevel[], route: SourceEntry | undefined): Instance {
  const raw = f.raw!;
  const file = raw.page.entry.relFile;
  const root = !item.parent;
  let line: number | undefined;
  if (raw.direct && raw.page.entry === route) {
    let top = item, up = 0;
    while (top.parent) { top = top.parent; up++; }
    const dom = levels.filter(l => !/^(?:html|body)$/i.test(l.tag));
    const level = dom[up];
    const tag = top.tag.toLowerCase();
    if (level && level.tag.toLowerCase() === tag && top.unit?.roots.length === 1) {
      // Each instance renders one root of this tag, in the order they are written.
      const at = raw.uses.filter(u => {
        let nth = 0;
        for (const s of u.sibs.slice(0, u.sibs.indexOf(u))) {
          if (s && s.kind === 'native' && s.tag.toLowerCase() === tag) nth++;
          else if (s && raw.uses.includes(s)) nth++;
          else return false; // an expression or another component may render the same tag
        }
        return nth === (level.nth || 0);
      });
      if (at.length === 1) line = lineOf(raw.page.entry.src, at[0].start);
    }
  }
  const where = raw.page.entry === route ? 'on this page' : `in ${file}`;
  return { component: raw.component, count: raw.count, page: file, file: g.entry.relFile, pageLine: line, root,
    message: `This is part of ${raw.component}, which appears ${raw.count} times ${where} (${file}), so Radial can't add it here by itself.` };
}
/** Whether `root` is a route the file `route` is served by (a Next layout serves everything beneath it). */
function serves(root: string, route: string): boolean {
  if (root === route) return true;
  return /(?:^|\/)layout\.[jt]sx?$/.test(root) && (path.dirname(root) === '.' || route.startsWith(path.dirname(root) + '/'));
}

/** The element or an ancestor repeats, conditionally renders, replaces its content, or fires a request. */
function repeatOrReplace(n: Lit, at: string, scope: 'item' | 'subtree' | 'ancestor'): { detail: string; generated: boolean } | null {
  if (scope === 'ancestor' && n.kind === 'native' && n.tag.toLowerCase() === 'template') return { detail: `inside a <template> (${at})`, generated: false };
  for (const a of n.attrs) {
    const kind = replaces(a);
    if (kind) return { detail: `${a[0]} on <${n.tag}> (${at})`, generated: kind === 'loop' };
    if (scope !== 'subtree' && HTMX.test(a[0].toLowerCase())) return { detail: `${a[0]} on <${n.tag}> (${at}): a copy would fire the same request`, generated: false };
  }
  return null;
}

// ── Astro layouts ───────────────────────────────────────────────────────
// A layout component is transparent only when its source puts exactly one
// plain <slot /> in literal elements. Returns the native elements around the slot.
function slotAncestors(comp: Lit, from: Parsed, ctx: Ctx, depth: number): Lit[] {
  const plain = `<${comp.tag}> is a component other than a plain layout`;
  if (depth > 3 || from.kind !== 'astro') return refuse('template', plain);
  const imp = from.imports.get(comp.tag);
  const target = imp && imp.kind === 'default' ? resolveImport(from.entry, imp.source, ctx) : null;
  if (!target || !/\.astro$/i.test(target.relFile)) return refuse('template', plain);
  const layout = load(target);
  const slots = (layout.entry.src.match(/<slot(?![\w-])/g) || []).length;
  let slot: Lit | null = null;
  const find = (list: Array<Lit | null>) => list.forEach(n => { if (n) { if (n.kind === 'native' && n.tag === 'slot') slot = n; find(n.kids); } });
  find(layout.roots);
  const found = slot as Lit | null;
  if (slots !== 1 || !found || found.attrs.some(([k]) => k.toLowerCase() === 'name') || found.spread) return refuse('template', plain);
  return ancestry(found, layout, ctx, depth + 1);
}
// Native ancestors of `n` innermost first, expanding layout components.
function ancestry(n: Lit, parsed: Parsed, ctx: Ctx, depth = 0): Lit[] {
  const out: Lit[] = [];
  for (let p = n.parent; p; p = p.parent) {
    if (p.kind === 'native') out.push(p);
    else out.push(...slotAncestors(p, parsed, ctx, depth));
  }
  return out;
}

function lineageOf(roots: Array<Lit | null>, start: number): Lit | null {
  for (const n of roots) {
    if (!n) continue;
    if (n.start === start) return n;
    const sub = lineageOf(n.kids, start);
    if (sub) return sub;
  }
  return null;
}
const ancestors = (n: Lit): Lit[] => { const out: Lit[] = []; for (let p = n.parent; p; p = p.parent) out.push(p); return out; };

/** What renders the element at `offset` from an expression: a loop, a conditional. For the refusal's detail. */
function whyExpression(g: Parsed, offset: number): string | undefined {
  const src = g.entry.src;
  const at = `${g.entry.relFile}:${lineOf(src, offset)}`;
  if (g.kind === 'jsx') {
    let found: Ref | undefined;
    const visit = (n: BabelNode, stack: BabelNode[]) => {
      if (found) return;
      if (n.type === 'JSXElement' && n.start === offset) { found = { kind: 'jsx', node: n.openingElement, stack, line: lineOf(src, offset) }; return; }
      const next = [...stack, n];
      for (const [, c] of children(n)) visit(c, next);
    };
    for (const s of program(g.entry)) visit(s, []);
    if (found && found.kind === 'jsx') {
      const trace: Trace = { ctx: { repoDir: '', files: [] }, reached: new Set(), seen: new Set(), found: [], relaxed: false, parents: new Set(), level: 0 };
      classify(trace, g, found);
      return trace.found[0]?.detail;
    }
    return undefined;
  }
  if (g.kind === 'astro') {
    let depth = 0, i = offset;
    for (; i > 0; i--) { const c = src[i - 1]; if (c === '}') depth++; else if (c === '{') { if (!depth) break; depth--; } }
    return i > 0 ? exprDetail(src.slice(i, offset), at) : undefined;
  }
  return undefined;
}

type Fit = 'ok' | 'no' | 'stale' | 'shifted' | 'over' | 'under';
// Does this source node sit where the DOM says, among its same-tag siblings?
// Anything that renders unknown output (an expression, a component) beside it
// can add same-tag siblings, which is fine only when it can't have shifted it.
function placed(n: Lit, level: ElementPathLevel): Fit {
  const kin = n.sibs.filter((s): s is Lit => !!s && s.kind === 'native' && s.tag.toLowerCase() === n.tag.toLowerCase());
  const nth = level.nth || 0, cnt = level.cnt || 1;
  if (cnt === kin.length) return kin[nth] === n ? 'ok' : 'no';
  if (cnt < kin.length) return 'under';
  if (!n.sibs.some(s => !s || s.kind === 'component')) return 'over'; // the DOM has more than the source can account for
  if (n.sibs.slice(0, n.sibs.indexOf(n)).some(s => !s || s.kind === 'component')) return 'shifted';
  if (kin[nth] !== n) return nth >= kin.length ? 'over' : 'no';
  return 'ok';
}

/** The element or something in it has content a directive replaces: the source's text says nothing about what renders. */
const replacing = (n: Lit): boolean => n.attrs.some(a => replaces(a)) || n.kids.some(k => !!k && replacing(k));
const dynamic = (n: Lit): boolean => n.dynText || n.spread || n.kids.some(k => !k || dynamic(k));
/** Structure only: tag, id, source, class and position. Text is compared last, in fits(). */
function matches(n: Lit, level: ElementPathLevel, free = false): Fit {
  if (level.tag.toLowerCase() !== n.tag.toLowerCase()) return 'no';
  const id = literalAttr(n, 'id');
  if (id != null && (level.id || '') !== id) return 'no';
  if (id === undefined && level.id) return 'no';
  const src = literalAttr(n, 'src'), href = literalAttr(n, 'href');
  if (level.src && src != null && level.src !== src) return 'no';
  if (level.href && href != null && level.href !== href) return 'no';
  const classy = n.attrs.filter(([k]) => /^(?:class|classname|class:list)$/i.test(k));
  if (classy.length && classy.every(([, v]) => v != null)) {
    const have = classy.map(([, v]) => v).join(' ').split(/\s+/);
    if ((level.cls || []).some(c => !have.includes(c))) return 'no';
  } else if (!classy.length && (level.cls || []).length) return 'no';
  return free ? 'ok' : placed(n, level);
}
const REASON: Record<Exclude<Fit, 'ok'>, RefusalReason> = { no: 'ambiguous', under: 'ambiguous', shifted: 'ambiguous', stale: 'stale', over: 'data' };

/**
 * The DOM path against a source chain (the item and what is around it), level for level.
 * Structure is decided for every level before any text is compared. A text that differs
 * is `stale` only when nothing in the chain could render from an expression: an expression
 * (or a component) in the item or beside it explains text the source doesn't have.
 */
function fits(chain: Lit[], levels: ElementPathLevel[], strict: boolean, componentFile = false): Fit {
  const dom = levels.filter(l => !/^(?:html|body)$/i.test(l.tag));
  const own = chain.filter(n => !/^(?:html|body|head)$/i.test(n.tag) && !n.transparent);
  if (dom.length < own.length || (strict && dom.length !== own.length)) return 'no';
  for (const [i, n] of own.entries()) {
    // The root of a component is written once however many times the page renders it: its place among the
    // page's elements is the page's to say. Only when it has no same-tag sibling in the component can that be left open.
    const free = componentFile && !n.parent && n.sibs.filter(k => !!k && k.kind === 'native' && k.tag.toLowerCase() === n.tag.toLowerCase()).length === 1;
    const f = matches(n, dom[i], free); if (f !== 'ok') return f;
  }
  const item = own[0], level = dom[0];
  if (item && !replacing(item) && ((level.content !== undefined && collapse(item.text) !== level.content) || (level.own !== undefined && collapse(item.own).slice(0, 60) !== level.own))) {
    const unknown = own.some(n => n.sibs.some(s => !s || s.kind === 'component'));
    return dynamic(item) || unknown ? 'over' : 'stale';
  }
  return 'ok';
}

/**
 * Find the one literal element the DOM path describes, without the structural
 * locator: it needs no more than the source and the path. Used when the
 * locator can't pin an element beside expressions that may render siblings.
 */
export function locateLiteral(files: SourceEntry[], route: SourceEntry | undefined, levels: ElementPathLevel[], ctx: Ctx): { entry: SourceEntry; start: number } | { reason: RefusalReason | null; detail?: string; generated?: boolean; hint?: string } {
  const want = levels[0].tag.toLowerCase();
  const found: Array<{ entry: SourceEntry; start: number }> = [];
  let miss: { reason: RefusalReason; detail?: string } | null = null;
  let templated: { detail: string; generated: boolean } | null = null;
  const hints: string[] = [];
  const rank: RefusalReason[] = ['data', 'ambiguous', 'stale'];
  const ordered = [...(route ? [route] : []), ...files.filter(f => f !== route)];
  for (const entry of ordered) {
    if (!/\.(?:[jt]sx|[cm]?js|astro|html?)$/i.test(entry.relFile) || !entry.src.includes('<')) continue;
    let parsed: Parsed;
    try { parsed = load(entry); } catch { continue; }
    const strict = parsed.kind === 'html' || (parsed.kind === 'astro' && entry === route);
    const visit = (list: Array<Lit | null>) => {
      for (const n of list) {
        if (!n) continue;
        visit(n.kids);
        // The element an expression may be rendering the item into: its parent fits the path above the item.
        if (entry === route && n.kind === 'native' && n.kids.includes(null) && levels.length > 1 && n.tag.toLowerCase() === levels[1].tag.toLowerCase()) {
          let parentFit: Fit = 'no';
          try { parentFit = fits([n, ...ancestry(n, parsed, ctx)], levels.slice(1), strict); } catch { /* not this one */ }
          const hint = parentFit === 'ok' ? explain(parsed, n) : undefined;
          if (hint) hints.push(hint);
        }
        if (n.kind !== 'native' || n.tag.toLowerCase() !== want) continue;
        let fit: Fit;
        try { fit = fits([n, ...ancestry(n, parsed, ctx)], levels, strict, entry !== route); } catch { continue; }
        const syntax = parsed.kind === 'html' && (TEMPLATE_SYNTAX.test(entry.src.slice(n.start, n.end ?? n.start)) || ancestors(n).some(a => TEMPLATE_SYNTAX.test(a.raw)));
        if (fit === 'ok' && syntax) templated = { detail: `template syntax in ${entry.relFile}:${lineOf(entry.src, n.start)}`, generated: TEMPLATE_LOOP.test(entry.src.slice(n.start, n.end ?? n.start) + ancestors(n).map(a => a.raw).join('')) };
        else if (fit === 'ok') found.push({ entry, start: n.start });
        else if (fit !== 'no' && entry === route) {
          const r = REASON[fit];
          if (!miss || rank.indexOf(r) > rank.indexOf(miss.reason)) miss = { reason: r, detail: fit === 'over' ? whyExpression(parsed, n.start) : undefined };
        }
      }
    };
    visit(parsed.roots);
    if (found.length && entry === route) break; // the page itself decides before any other file does
  }
  if (found.length === 1) return found[0];
  if (found.length) return { reason: 'ambiguous', detail: `${found.length} elements in the source fit the same place` };
  if (templated) return { reason: 'template', ...(templated as { detail: string; generated: boolean }) };
  const text = route?.src ?? '';
  if (/\.html?$/i.test(route?.relFile ?? '') && TEMPLATE_SYNTAX.test(text)) return { reason: 'template', detail: `template syntax in ${route!.relFile}`, generated: TEMPLATE_LOOP.test(text) };
  const m = miss as { reason: RefusalReason; detail?: string } | null;
  return m ? { reason: m.reason, detail: m.detail, hint: hints.length === 1 ? hints[0] : undefined } : { reason: null, hint: hints.length === 1 ? hints[0] : undefined };
}

/** The first loop or conditional in an element's source, for the detail of an item an expression renders. */
function explain(g: Parsed, parent: Lit): string | undefined {
  const text = g.entry.src.slice(parent.start, parent.end ?? parent.start);
  const found = /([\w$.?]+)\s*\.\s*(?:map|flatMap|forEach|filter|reduce)\s*\(|&&|\|\||\?\?|\?(?!\.)/.exec(text);
  if (!found) return undefined;
  return exprDetail(text.slice(found.index), `${g.entry.relFile}:${lineOf(g.entry.src, parent.start + found.index)}`);
}

type Flags = Map<RefusalReason, { detail: string; generated?: boolean }>;
function subtreeFlags(n: Lit, flags: Flags, file: SourceEntry, isItem: boolean): void {
  const at = n.start < 0 ? file.relFile : `${file.relFile}:${lineOf(file.src, n.start)}`;
  const set = (reason: RefusalReason, detail: string, generated?: boolean) => { if (!flags.has(reason)) flags.set(reason, { detail, generated }); };
  if (n.kind !== 'native' || !NATIVE_TAG.test(n.tag) || NOT_COPYABLE.test(n.tag)) set('template', n.kind === 'native' ? `<${n.tag}> can't be copied (${at})` : `<${n.tag}> is a component inside the item (${at})`);
  const bad = repeatOrReplace(n, at, isItem ? 'item' : 'subtree');
  if (bad) set('template', bad.detail, bad.generated);
  if (n.dynText || n.spread || n.attrs.some(([, v]) => v == null)) set('data', `an expression in the item (${at})`);
  const id = n.attrs.find(identity);
  if (id) set('identity', `${id[0]} on <${n.tag}> (${at})`);
  for (const k of n.kids) if (k) subtreeFlags(k, flags, file, false); else set('data', `an expression in the item (${at})`);
}

/** Prove `node` (the located source element) is one literal item the DOM path describes. */
export function proveLiteral(file: SourceEntry, node: HtmlNode, levels: ElementPathLevel[], route: SourceEntry | undefined, ctx: Ctx, inner: ElementPathLevel[] = []): Proof {
  try {
    const parsed = load(file);
    const item = lineageOf(parsed.roots, node.openStart);
    const at = `${file.relFile}:${lineOf(file.src, node.openStart)}`;
    if (!item) return fail('data', whyExpression(parsed, node.openStart) ?? `${at} is rendered from an expression`); // not reachable through literal elements
    if (item.end != null && item.end !== node.end) return fail('ambiguous', `${at} is not the element the page shows`);
    const { shared } = item.unit ? ownership(parsed, item.unit, route, ctx, item, levels) : { shared: undefined };
    if (parsed.kind === 'jsx' && !item.parent && item.unit?.closedRoot) return fail('ambiguous', `${at} is the only element a component returns, a copy would need a wrapper`);
    if (parsed.kind === 'html') {
      const text = file.src.slice(node.openStart, node.end);
      const around = ancestors(item).map(n => n.raw).join('');
      if (TEMPLATE_SYNTAX.test(text) || TEMPLATE_SYNTAX.test(around)) return fail('template', `template syntax in ${at}`, TEMPLATE_LOOP.test(text + around));
    }
    // The located HTML node and the syntax tree must agree on every ancestor.
    let scanned: HtmlNode | null = node;
    const lineage: Lit[] = [];
    for (let n: Lit | null = item; n; n = n.parent) lineage.push(n);
    for (const n of lineage) {
      if (n.start < 0) continue; // implicit html/body
      const same = !!scanned && scanned.openStart === n.start && scanned.tag.toLowerCase() === n.tag.toLowerCase();
      // The scanner reads a component named like a void tag (<Base>, <Link>) as a childless element and files its content beside it.
      if (n.kind === 'component' && !same) continue;
      if (!same) return fail('ambiguous', `the source around ${at} doesn't match the page`);
      scanned = scanned!.parent;
    }
    while (scanned && /^(?:html|body)$/i.test(scanned.tag)) scanned = scanned.parent; // implicit in the tree, explicit to the scanner
    if (scanned) return fail('ambiguous', `the source around ${at} doesn't match the page`);
    // What the item is, and the elements around it.
    const flags: Flags = new Map();
    subtreeFlags(item, flags, file, true);
    const around = ancestry(item, parsed, ctx);
    for (const a of [...lineage.slice(1).filter(n => n.kind === 'native'), ...around]) {
      const bad = repeatOrReplace(a, a.start < 0 ? file.relFile : `${file.relFile}:${lineOf(file.src, a.start)}`, 'ancestor');
      if (bad && !flags.has('template')) flags.set('template', bad);
    }
    if (parsed.kind === 'html') {
      // Parse errors elsewhere in the file don't matter. Errors in the item or in its ancestors' own tags do.
      if (lineage.some(n => n.broken) || parsed.errors!.some(o => o >= node.openStart && o <= node.end)) return fail('ambiguous', `the HTML around ${at} has a syntax error`);
    }
    for (const r of ['template', 'data', 'identity'] as const) { const f = flags.get(r); if (f) return fail(r, f.detail, f.generated); }
    // The DOM path must be the source ancestry, level for level (html and body are implicit).
    const fit = fits([item, ...around], levels, parsed.kind === 'html' || (parsed.kind === 'astro' && file === route), file !== route);
    if (fit !== 'ok') return fail(REASON[fit], fit === 'over' ? whyExpression(parsed, item.start) ?? `${at} doesn't account for everything the page shows there` : undefined);
    // The captured element, when it's inside the item (a field's text), is checked in place.
    if (inner.length) {
      let cur = item;
      for (let j = inner.length - 1; j >= 0; j--) {
        const kin = cur.kids.filter((k): k is Lit => !!k && k.kind === 'native' && k.tag.toLowerCase() === inner[j].tag.toLowerCase());
        if (kin.length !== (inner[j].cnt || 1) || !kin[inner[j].nth || 0]) return fail('ambiguous', `the field inside ${at} isn't where the page shows it`);
        cur = kin[inner[j].nth || 0];
      }
      if (inner[0].content !== undefined && collapse(cur.text) !== inner[0].content) return fail('stale');
      if (inner[0].own !== undefined && collapse(cur.own).slice(0, 60) !== inner[0].own) return fail('stale');
    }
    return { ok: true, ...(shared && { shared }) };
  } catch (e) {
    if (e instanceof Refuse) return fail(e.reason, e.detail, e.generated, e.instance, e.final);
    return fail('ambiguous'); // a parse error is never permission to edit
  }
}
