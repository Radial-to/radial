import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import type { ElementPathLevel } from '../../src/shared/radialApi';

type El = DefaultTreeAdapterMap['element'];
const kids = (el: El): El[] => el.childNodes.filter((n): n is El => 'tagName' in n);
const text = (el: El): string => el.childNodes.map(n => 'tagName' in n ? text(n) : 'value' in n ? n.value : '').join('');
const own = (el: El): string => el.childNodes.map(n => !('tagName' in n) && 'value' in n ? n.value : '').join('');
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const attr = (el: El, name: string) => el.attrs.find(a => a.name === name)?.value ?? null;

/**
 * The structural path the overlay sends for the `index`th `tag` of a rendered
 * page: the element first, up to and including <body>, as buildStructuralPath
 * builds it from the live DOM.
 */
export function domPath(rendered: string, tag: string, index = 0): ElementPathLevel[] {
  const doc = parse(rendered);
  const all: El[] = [];
  const parents = new Map<El, El | null>();
  const walk = (el: El, parent: El | null) => { parents.set(el, parent); if (el.tagName === tag) all.push(el); for (const k of kids(el)) walk(k, el); };
  for (const n of doc.childNodes) if ('tagName' in n) walk(n, null);
  const found = all[index];
  if (!found) throw new Error(`no <${tag}> number ${index} in the rendered page`);
  const out: ElementPathLevel[] = [];
  for (let n: El | null = found; n && n.tagName !== 'html'; n = parents.get(n) ?? null) {
    const parent = parents.get(n) ?? null;
    const same = parent ? kids(parent).filter(c => c.tagName === n!.tagName) : [n];
    const cls = (attr(n, 'class') || '').split(/\s+/).filter(Boolean);
    out.push({
      tag: n.tagName, ...(n === found && { content: collapse(text(n)) }), id: attr(n, 'id'), cls,
      own: collapse(own(n)).slice(0, 60), nth: same.indexOf(n), cnt: same.length,
      twins: same.filter(c => (attr(c, 'class') || '') === (attr(n!, 'class') || '')).length,
      src: n.tagName === 'img' ? attr(n, 'src') : null, href: n.tagName === 'a' ? attr(n, 'href') : null,
      alt: attr(n, 'alt'), ariaLabel: attr(n, 'aria-label'), placeholder: attr(n, 'placeholder'),
    });
    if (n.tagName === 'body') break;
  }
  return out;
}
