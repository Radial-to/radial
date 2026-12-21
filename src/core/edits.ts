/**
 * Edits written into a project's source: the window's text, structural, style,
 * meta and token edits and the CLI's `radial edit` and `meta set`, each landing
 * in the undo history; the head tags `meta set` knows; the page file a route
 * edits; an image swap; and the nudge that refreshes the preview after a write
 * from outside the window. Moved from main.ts (plans/headless-core.md, phase 1).
 */
import fs from 'fs';
import path from 'path';
import * as editEngine from '../main/editEngine';
import * as editInsert from '../main/editInsert';
import { astroConfigRoot, detectProject, resolveStaticFile } from '../main/devServer';
import { parseNodes } from '../main/htmlScan';
import * as tokens from '../main/tokens';
import * as project from '../main/project';
import * as projectData from '../main/projectData';
import type { MetaTag } from '../main/cliSpec';
import type { HeadTagValue } from '../shared/radialApi';
import type * as RadialIpc from '../shared/radialApi';
import type { AnswerTo, ArgTo, LooseUnion } from './types';
import { histories, recordEdit } from './history';
import type { EditRecord } from '../main/editHistory';
import { sessions } from './sessions';
import { browserPage } from './host';

// The head tags `radial meta set` edits, by the same locators the SEO panel uses.
export const META_FIELDS: Record<MetaTag, Pick<HeadTagValue, 'locator' | 'attr'>> = {
  title: { locator: '<title' },
  description: { locator: 'name="description"', attr: 'content' },
  'og:title': { locator: 'og:title', attr: 'content' }, 'og:description': { locator: 'og:description', attr: 'content' }, 'og:image': { locator: 'og:image', attr: 'content' }, 'og:image:alt': { locator: 'og:image:alt', attr: 'content' }, 'og:type': { locator: 'og:type', attr: 'content' },
  'twitter:card': { locator: 'twitter:card', attr: 'content' }, 'twitter:title': { locator: 'twitter:title', attr: 'content' }, 'twitter:image': { locator: 'twitter:image', attr: 'content' }, 'twitter:image:alt': { locator: 'twitter:image:alt', attr: 'content' },
  canonical: { locator: 'canonical', attr: 'href' }, robots: { locator: 'robots', attr: 'content' }, favicon: { locator: 'icon', attr: 'href' }, 'theme-color': { locator: 'theme-color', attr: 'content' },
};
// A route → the page's source file (what the Content panel passes as preferFile), for open projects.
export function pageFileFor(dir: string, route: string | null): string | null {
  const s = sessions.get(dir);
  if (!route || !s) return null;
  // '/about', '/about/', '/about.html' and '/about/index.html' are the same page (listPages
  // names static routes without the extension; the preview's URL keeps it).
  const norm = (r: string) => { let x = String(r || '/').split(/[?#]/)[0].toLowerCase(); if (!x.startsWith('/')) x = '/' + x; x = x.replace(/\/index\.html?$/, '/').replace(/\.html?$/, '').replace(/\/+$/, ''); return x || '/'; };
  try {
    const pages = project.listPages(dir, s.project);
    const hit = pages.find((pg) => norm(pg.route) === norm(route)) || pages.find((pg) => pg.file && pg.file.toLowerCase() === String(route).replace(/^\/+/, '').toLowerCase());
    return hit ? hit.file : null;
  } catch { return null; }
}
// After a write from outside the window: refresh the preview (best effort; the dev server's own reload covers framework sites). No window, no preview to refresh.
export function nudgePreview(dir: string): void { browserPage()?.reload(dir); }

function httpUrl(value: string | null | undefined): URL | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  return /^https?:$/.test(url.protocol) ? url : null;
}

// Capture object identity before opening the dialog. A restart can reuse both
// the project directory and the URL, but not the running server handle.
export function beginImagePicker(repoDir: string, oldSrc: string, documentUrl?: string | null) {
  const session = sessions.get(repoDir);
  const handle = session?.handle;
  const document = httpUrl(documentUrl);
  if (!session || session.suspended || !handle || handle.stopped || !document ||
      document.origin !== httpUrl(handle.url)?.origin) return null;
  const nodePage = session.project.type === 'node'
    ? nodePickerPage(repoDir, document) : undefined;
  return (file: string) => {
    if (sessions.get(repoDir) !== session || session.handle !== handle || session.suspended ||
        handle.stopped || document.origin !== httpUrl(handle.url)?.origin) return null;
    if (nodePage !== undefined) {
      const current = nodePickerPage(repoDir, document);
      if (!nodePage || !current || current.file !== nodePage.file || current.source !== nodePage.source ||
          current.root !== nodePage.root) {
        return unverifiedImage('Cannot verify the original preview page. Refresh and select the image again.');
      }
    }
    return swapImageFile(repoDir, oldSrc, file, { documentUrl });
  };
}

function nodePickerPage(repoDir: string, document: URL) {
  try {
    const handle = sessions.get(repoDir)?.handle;
    const app = handle?.project;
    if (app?.type !== 'node') return null;
    let root = path.join(repoDir, 'public');
    if (app.framework === 'astro') {
      if (!handle?.child || !handle.astroAssetRoot || handle.astroAssetRoot !== astroConfigRoot(repoDir, app)) return null;
      root = handle.astroAssetRoot;
    }
    if (!root || !fs.statSync(root).isDirectory() ||
        fs.realpathSync(root) !== path.join(fs.realpathSync(repoDir), path.relative(repoDir, root))) return null;
    const pathname = decodeURIComponent(document.pathname);
    const rel = project.uniquePageFile(repoDir, app, pathname);
    if (!rel) return null;
    if (app.framework === 'astro') {
      const route = pathname.replace(/\/$/, '');
      const source = '/' + path.relative(path.join(repoDir, 'src/pages'), path.resolve(repoDir, rel)).split(path.sep).join('/');
      if (source !== `${route}.astro` && source !== `${route}/index.astro`) return null;
    }
    const shadow = path.join(root, pathname);
    if (fs.statSync(shadow, { throwIfNoEntry: false })?.isFile() ||
        fs.existsSync(path.join(shadow, 'index.html'))) return null;
    const file = path.resolve(repoDir, rel);
    return insideProject(repoDir, file) ? { file, root, source: fs.readFileSync(file, 'utf8') } : null;
  } catch { return null; }
}

// A local swap generates a fresh filename on each write. Keep its exact
// destination for as long as the corresponding undo record is live.
const localSwaps = new WeakMap<EditRecord, { src: string; copiedTo: string; newSrc: string }>();

// Copy a replacement image into the repo (mirroring the old asset's location)
// and rewrite the src that pointed at the old file. Shared by the panel's file
// picker and `radial edit image`.
export function swapImageFile(repoDir: string, oldSrc: string, chosen: string, picker?: { documentUrl: string | null | undefined }): RadialIpc.ImageSwapResult {
  // Desktop always supplies the picker context, even if getURL failed. Check
  // the live session after selection, before a direct match can copy or edit.
  const preview = sessions.get(repoDir);
  const handle = preview?.suspended ? null : preview?.handle;
  const previewUrl = handle && !handle.stopped ? httpUrl(handle.url) : null;
  const document = httpUrl(picker?.documentUrl);
  if (picker && (!document || document.origin !== previewUrl?.origin)) {
    return { ok: false, reason: 'image-destination-unverified', newSrc: '', copiedTo: '',
      message: 'Cannot verify the preview origin. Reopen the project preview and choose the image again.' };
  }
  const cleanSrc = (oldSrc || '').split('?')[0].split('#')[0];
  const local = projectData.isLocal(repoDir);
  const original = path.basename(cleanSrc);
  let imageTarget: editEngine.TextEditOptions['imageTarget'];
  let servedAsset: { absDir: string; refPrefix: string } | undefined;
  if (local || (document && preview?.project.type === 'node')) {
    let pageFile: string | undefined;
    let nodeRoot: string | undefined;
    if (document && preview?.project.type === 'node') {
      const page = nodePickerPage(repoDir, document);
      pageFile = page?.file;
      nodeRoot = page?.root;
      if (!pageFile) return unverifiedImage('Cannot identify the page that contains this image.');
    } else if (document) {
      const project = preview?.project;
      const failure = 'Cannot verify the served document. Refresh the preview and select the image again.';
      if (project?.type !== 'static') return unverifiedImage(failure);
      try {
        const page = resolveStaticFile(project.staticRoot, decodeURIComponent(document.pathname));
        if (page.status !== 200 || !insideProject(repoDir, page.file)) return unverifiedImage(failure);
        pageFile = page.file;
      } catch { return unverifiedImage(failure); }
    }
    const undo = histories.get(repoDir)?.undo ?? [];
    for (let i = undo.length - 1; i >= 0; i--) {
      const edit = undo[i];
      const prior = localSwaps.get(edit);
      if (!prior || prior.src !== cleanSrc || (pageFile && edit.file !== pageFile)) continue;
      if (!pageFile && undo.some(other => other.file !== edit.file && localSwaps.get(other)?.src === cleanSrc)) {
        return unverifiedImage('Multiple pages used this image. Retry from the intended preview.');
      }
      return verifyImageRetry(repoDir, cleanSrc, chosen, prior.newSrc, prior.copiedTo, document, previewUrl, edit);
    }
    if (pageFile) {
      const ref = imageReference(repoDir, cleanSrc, original, document, previewUrl, undefined, pageFile, nodeRoot);
      if (typeof ref === 'string') return unverifiedImage(ref);
      if (!ref.target || ref.asset.status !== 200 || path.basename(ref.asset.file) !== original ||
          !insideProject(repoDir, ref.asset.file)) return unverifiedImage('Cannot verify the original image in the served project.');
      imageTarget = ref.target;
      servedAsset = { absDir: path.dirname(ref.asset.file), refPrefix: path.posix.dirname(ref.url.pathname) };
    }
  }
  const ext = path.extname(chosen);
  const baseName = path.basename(cleanSrc, path.extname(cleanSrc)) || 'image';
  // The rewrite below changes only the src's file name, so the new file goes where the
  // old one is; only an image that isn't in the site (a CDN's) goes to an asset folder.
  const assetDirGuess = servedAsset || besideOldAsset(repoDir, cleanSrc) || pickAssetDir(repoDir, cleanSrc);
  let stamp = Date.now();
  let destName = `${baseName}-${local ? 'edited-' + stamp : 'radial'}${ext}`;
  while (local && fs.existsSync(path.join(assetDirGuess.absDir, destName))) destName = `${baseName}-edited-${++stamp}${ext}`;
  const destAbs = path.join(assetDirGuess.absDir, destName);
  const copiedTo = path.relative(repoDir, destAbs);
  const newSrc = path.posix.join(assetDirGuess.refPrefix, destName);

  // Rewrite the src reference in source via the same content-locating engine.
  const result: LooseUnion<import('../main/editEngine').TextEditOutcome> = editEngine.applyTextEdit(repoDir, {
    originalText: original,
    newText: destName,
    context: { tagName: 'img', attribute: 'src' },
  }, {
    imageTarget,
    beforeWrite() {
      fs.mkdirSync(assetDirGuess.absDir, { recursive: true });
      fs.copyFileSync(chosen, destAbs, local ? fs.constants.COPYFILE_EXCL : 0);
    },
  });
  if (!result.ok && local && (result.reason === 'already-applied' || result.reason === 'not-found')) {
    return unverifiedImage('Cannot verify the previous local image swap. Refresh the preview and select the current image.');
  }
  if (!result.ok && result.reason === 'already-applied') {
    return verifyImageRetry(repoDir, cleanSrc, chosen, newSrc, copiedTo, document, previewUrl);
  }
  recordEdit(repoDir, result);
  if (local && result.ok) {
    const edit = histories.get(repoDir)?.undo.at(-1);
    if (edit && edit.file === result.file && edit.next === result.newContent) {
      localSwaps.set(edit, { src: cleanSrc, copiedTo, newSrc });
    }
  }

  return { ok: result.ok, reason: result.ok ? undefined : result.reason, relFile: result.relFile, line: result.line, candidates: result.candidates, newSrc, copiedTo };
}

function insideProject(repoDir: string, file: string): boolean {
  try {
    const rel = path.relative(repoDir, file);
    return !rel.startsWith('..' + path.sep) && fs.statSync(file).isFile() &&
      fs.realpathSync(file) === path.join(fs.realpathSync(repoDir), rel);
  } catch { return false; }
}

function unverifiedImage(message: string): RadialIpc.ImageSwapResult {
  return { ok: false, reason: 'image-destination-unverified', message, newSrc: '', copiedTo: '' };
}

function verifyImageRetry(repoDir: string, src: string, chosen: string, newSrc: string, copiedTo: string,
  document: URL | null, previewUrl: URL | null, edit?: EditRecord): RadialIpc.ImageSwapResult {
  const destName = path.basename(copiedTo);
  const replacementSrc = src.slice(0, src.lastIndexOf('/') + 1) + destName;
  const reference = imageReference(repoDir, replacementSrc, destName, document, previewUrl, edit);
  if (typeof reference === 'string') return unverifiedImage(reference);
  const { url, relFile, line, asset } = reference;
  if (edit && asset.status === 200) {
    try {
      if (path.relative(repoDir, asset.file) !== copiedTo ||
          fs.realpathSync(asset.file) !== path.join(fs.realpathSync(repoDir), copiedTo)) {
        return unverifiedImage('The preview is not serving the original replacement file. Check the image path.');
      }
    } catch {
      return unverifiedImage('Cannot verify the local image path. Check the preview’s serving root.');
    }
  }
  const issue = asset.status === 200 ? replacementIssue(asset.file, chosen)
    : asset.status === 404 ? 'is missing' : 'cannot be served from this root';
  if (!issue) return { ok: false, reason: 'already-applied', relFile, line, newSrc, copiedTo };
  const expectedPath = asset.file ? path.relative(repoDir, asset.file) : url.pathname;
  return unverifiedImage(`The image references ${replacementSrc}, but ${expectedPath} ${issue}. Restore the intended file before retrying.`);
}

/** Require one literal image src resolving to the expected URL. A fresh local
 * picker may only replace the filename inside that exact attribute. */
function imageReference(repoDir: string, replacementSrc: string, destName: string, document: URL | null, previewUrl: URL | null, edit?: EditRecord, pageFile?: string, nodeRoot?: string): {
  target?: editEngine.TextEditOptions['imageTarget'];
  relFile: string; line: number; url: URL; asset: ReturnType<typeof resolveStaticFile>;
} | string {
  const unknown = `Cannot verify an image source for ${replacementSrc}. Check the image's current src before retrying.`;
  const unknownRoot = `Cannot verify the serving root for ${replacementSrc}. Check which file the preview serves before retrying.`;
  const unknownOrigin = `Cannot verify the preview origin for ${replacementSrc}. Retry with the matching project preview open.`;
  try {
    const preview = sessions.get(repoDir);
    const project = preview?.project || detectProject(repoDir);
    const anchor = document || previewUrl || new URL('http://localhost/');
    const expected = new URL(replacementSrc, anchor);
    if (!/^https?:$/.test(expected.protocol)) return unknown;
    const origin = anchor.origin;
    if (expected.origin !== origin || (!previewUrl && hasImageOrigin(replacementSrc, expected))) return unknownOrigin;
    // A framework's public folder is a candidate for an initial literal edit,
    // never proof of what its runtime served for an already-applied retry.
    const directNode = project.type === 'node' && !!pageFile && !!document && !edit;
    if (project.type !== 'static' && !directNode) return unknownRoot;
    const root = project.type === 'static' ? project.staticRoot : nodeRoot;
    if (!root) return unknownRoot;
    if (directNode) {
      const hits = editEngine.findOccurrences(repoDir, destName);
      if (hits.length !== 1 || hits[0].file !== pageFile || !hits[0].exact) return unknown;
    }
    const files = pageFile ? [pageFile] : new Set(editEngine.findOccurrences(repoDir, destName).map(({ file }) => file));
    let target: editEngine.TextEditOptions['imageTarget'];
    let match: { relFile: string; line: number } | undefined;
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      const nodes = parseNodes(source).roots;
      const html = /\.html?$/i.test(file);
      const routes = directNode ? [document.pathname] : html ? staticDocumentPaths(root, file) : [];
      if (!routes.length || (document && !routes.includes(document.pathname))) continue;
      if (edit && document) {
        const page = resolveStaticFile(root, decodeURIComponent(document.pathname));
        if (page.status !== 200 || page.file !== file) continue;
      }
      // Flatten the tree once, so a <base> anywhere in the document is visible.
      for (const node of nodes) nodes.push(...node.children);
      const customBase = nodes.some((node) => node.tag === 'base');
      for (const node of nodes) {
        if (node.tag !== 'img' || !node.open.includes(destName)) continue;
        const src = literalImageSrc(node.open);
        if (!src || customBase) return unknown;
        const based = /^(?:\/|https?:)/i.test(src);
        const bases = based ? [origin] : routes.map((route) => document?.href || new URL(route, origin).href);
        const actuals = new Set(bases.map((base) => {
          const url = new URL(src, base);
          return url.origin + url.pathname;
        }));
        if (actuals.size !== 1) return `Cannot verify an image source for ${replacementSrc} without an unambiguous document URL. Retry from the preview at the intended URL.`;
        if (!actuals.has(expected.origin + expected.pathname)) continue;
        if (edit && (file !== edit.file || source !== edit.next || edit.prev.includes(destName) ||
            !src.includes(destName) || source.indexOf(destName) !== source.lastIndexOf(destName))) return unknown;
        if (!previewUrl && hasImageOrigin(src, expected)) return unknownOrigin;
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (/^(?:picture|template|noscript|iframe|xmp|plaintext|noembed|noframes)$/.test(parent.tag)) return unknown;
        }
        if (match) return `More than one image source references ${replacementSrc}. Identify the image before retrying.`;
        if (pageFile) {
          const literal = src.split(/[?#]/)[0];
          if (!destName || path.posix.basename(literal) !== destName || node.open.indexOf(src) !== node.open.lastIndexOf(src)) return unknown;
          target = { file, source, start: node.openStart + node.open.indexOf(src) + literal.length - destName.length };
        }
        match = { relFile: path.relative(repoDir, file), line: source.slice(0, node.openStart).split('\n').length };
      }
    }
    if (!match) return unknown;
    const assetPath = decodeURIComponent(expected.pathname);
    if (directNode && (!assetPath.startsWith('/') || assetPath.split('/').includes('..'))) return unknownRoot;
    const asset = resolveStaticFile(root, assetPath);
    if (directNode && (asset.status !== 200 || asset.file !== path.join(root, assetPath))) return unknownRoot;
    return { ...match, url: expected, asset, target };
  } catch {
    return unknown;
  }
}

/** Absolute URLs parse on their own. Network-path references keep their origin under another base. */
function hasImageOrigin(src: string, resolved: URL): boolean {
  return URL.canParse(src) || new URL(src, 'http://radial.invalid/').origin === resolved.origin;
}

/** The built-in static server serves an index at both directory URL spellings. */
function staticDocumentPaths(root: string, file: string): string[] {
  const rel = path.relative(root, file);
  if (!rel || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return [];
  const direct = '/' + rel.split(path.sep).map(encodeURIComponent).join('/');
  const directory = direct.slice(0, -'index.html'.length);
  if (direct.endsWith('/index.html')) return [direct, directory, directory.replace(/\/$/, '') || '/'];
  if (direct.endsWith('.html') && !fs.existsSync(file.slice(0, -'.html'.length))) return [direct, direct.slice(0, -'.html'.length)];
  return [direct];
}

/** Read literal attributes in order so text inside another attribute can't count as src. */
function literalImageSrc(open: string): string | null {
  const attributes = open.slice(4, -1).trimEnd();
  const attribute = /\s+([^\s=/>"'{}`]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`{}]+)))?/gy;
  let src: string | undefined;
  while (attribute.lastIndex < attributes.length) {
    if (attributes.slice(attribute.lastIndex).trim() === '/') break;
    const token = attribute.exec(attributes);
    if (!token) return null;
    const name = token[1].toLowerCase();
    if (/^(?:srcset|v-bind|:src)/.test(name)) return null;
    if (name === 'src') {
      if (src !== undefined) return null;
      src = token[2] ?? token[3] ?? token[4] ?? '';
    }
  }
  return src?.trim() || null;
}

function replacementIssue(destination: string, chosen: string): string | null {
  try {
    const file = fs.lstatSync(destination, { throwIfNoEntry: false });
    if (!file) return 'is missing';
    if (!file.isFile()) return 'is not a regular file';
    return fs.readFileSync(destination).equals(fs.readFileSync(chosen)) ? null : 'contains different bytes from the requested image';
  } catch {
    return 'could not be compared with the requested image';
  }
}

/** The folders a site's dev server serves its files from, the site's own first: where an image's URL path is found, and where a new one goes. */
const ASSET_ROOTS = ['public', 'static', 'assets', 'src/assets', 'images'];

/**
 * The folder of the file an image's src names, when it's in the site: the src
 * is the page's URL for it (an <img>'s currentSrc), root-relative, or relative
 * (read from the site's root). Its path is looked up in the site, then in the
 * folders dev servers serve; refPrefix is the src's own folder, so the new src
 * reads like the old one.
 */
function besideOldAsset(repoDir: string, src: string): { absDir: string; refPrefix: string } | null {
  let urlPath: string;
  try { urlPath = decodeURIComponent(new URL(src, 'http://localhost/').pathname); } catch { return null; }
  const rel = urlPath.replace(/^\/+/, '');
  if (!rel) return null;
  const root = path.resolve(repoDir);
  for (const dir of ['', ...ASSET_ROOTS]) {
    const abs = path.resolve(root, dir, rel);
    if (!abs.startsWith(root + path.sep)) continue; // a src that climbs out of the site
    try { if (!fs.statSync(abs).isFile()) continue; } catch { continue; }
    const refPrefix = /^[a-z][a-z\d+.-]*:/i.test(src) ? path.posix.dirname(urlPath) : path.posix.dirname(src); // a full URL reads as its path
    return { absDir: path.dirname(abs), refPrefix };
  }
  return null;
}

function pickAssetDir(repoDir: string, oldSrc: string): { absDir: string; refPrefix: string } {
  // Prefer the directory the old asset lived in; else common asset dirs.
  for (const root of ASSET_ROOTS) {
    if (fs.existsSync(path.join(repoDir, root))) {
      return { absDir: path.join(repoDir, root), refPrefix: oldSrc.startsWith('/') ? path.posix.dirname(oldSrc) : root };
    }
  }
  return { absDir: repoDir, refPrefix: '.' };
}

// ── The window's edits ──
// edit:applyText
export async function applyTextEdit(repoDir: ArgTo<'applyTextEdit', 0>, edit: ArgTo<'applyTextEdit', 1>): Promise<AnswerTo<'applyTextEdit'>> {
  const result: LooseUnion<import('../main/editEngine').TextEditOutcome> = editEngine.applyTextEdit(repoDir, edit);
  recordEdit(repoDir, result);
  // Don't ship the full file contents back to the renderer.
  const { prevContent, newContent, ...slim } = result;
  return slim;
}
// Structural fast path (the Add panel + layer moves): editInsert's scanner
// proves the edit, writes it, and lands in the same undo history; a bail
// ({ ok:false, reason }) is the renderer's cue to hand the SAME instruction
// to the agent. Never both.
// edit:insertElement
export async function insertElement(repoDir: ArgTo<'insertElement', 0>, spec: ArgTo<'insertElement', 1>): Promise<AnswerTo<'insertElement'>> {
  const result: LooseUnion<import('../main/editInsert').StructuralEditOutcome> = editInsert.applyInsert(repoDir, spec || {});
  recordEdit(repoDir, result);
  const { prevContent, newContent, ...slim } = result;
  return slim;
}
// edit:moveElement
export async function moveElement(repoDir: ArgTo<'moveElement', 0>, spec: ArgTo<'moveElement', 1>): Promise<AnswerTo<'moveElement'>> {
  const result: LooseUnion<import('../main/editInsert').StructuralEditOutcome> = editInsert.applyMove(repoDir, spec || {});
  recordEdit(repoDir, result);
  const { prevContent, newContent, ...slim } = result;
  return slim;
}
export async function duplicateElement(repoDir: string, spec: ArgTo<'duplicateElement', 1>): Promise<AnswerTo<'duplicateElement'>> {
  const result = editInsert.applyDuplicate(repoDir, spec);
  if (!result.ok) return result;
  recordEdit(repoDir, result);
  const { prevContent, newContent, exact, ...slim } = result;
  return slim;
}
// edit:removeElement
export async function removeElement(repoDir: ArgTo<'removeElement', 0>, spec: ArgTo<'removeElement', 1>): Promise<AnswerTo<'removeElement'>> {
  const result: LooseUnion<import('../main/editInsert').StructuralEditOutcome> = editInsert.applyRemove(repoDir, spec || {});
  recordEdit(repoDir, result);
  const { prevContent, newContent, ...slim } = result;
  return slim;
}
// edit:wrapElement
export async function wrapElement(repoDir: ArgTo<'wrapElement', 0>, spec: ArgTo<'wrapElement', 1>): Promise<AnswerTo<'wrapElement'>> {
  const result: LooseUnion<import('../main/editInsert').StructuralEditOutcome> = editInsert.applyWrap(repoDir, spec || {});
  recordEdit(repoDir, result);
  const { prevContent, newContent, ...slim } = result;
  return slim;
}
// edit:unwrapElement
export async function unwrapElement(repoDir: ArgTo<'unwrapElement', 0>, spec: ArgTo<'unwrapElement', 1>): Promise<AnswerTo<'unwrapElement'>> {
  const result: LooseUnion<import('../main/editInsert').StructuralEditOutcome> = editInsert.applyUnwrap(repoDir, spec || {});
  recordEdit(repoDir, result);
  const { prevContent, newContent, ...slim } = result;
  return slim;
}
// The adjust steppers' direct-write fast path: deterministic style deltas
// (a Tailwind token swap, an inline style value, a plain CSS declaration)
// skip the agent entirely — located and rewritten like a text edit, with the
// same undo/auto-commit/history treatment. Ambiguous batches never get here;
// the renderer's planner (adjustDirect.js) already routed those to the agent.
// edit:applyStyle
export async function applyStyleEdit(repoDir: ArgTo<'applyStyleEdit', 0>, plans: ArgTo<'applyStyleEdit', 1>, context: ArgTo<'applyStyleEdit', 2>): Promise<AnswerTo<'applyStyleEdit'>> {
  const result = editEngine.applyStyleEdits(repoDir, plans || [], context || {});
  if (!result.ok) return result;
  for (const f of result.files) recordEdit(repoDir, f);
  return { ok: true, summary: result.summary, files: result.files.map(({ prevContent, newContent, ...slim }: import('../main/editEngine').WrittenFileEdit) => slim) };
}
// meta:addTag
export async function metaAddTag(repoDir: ArgTo<'metaAddTag', 0>, relFile: ArgTo<'metaAddTag', 1>, snippet: ArgTo<'metaAddTag', 2>): Promise<AnswerTo<'metaAddTag'>> {
  const result: LooseUnion<import('../main/editEngine').AddHeadTagOutcome> = editEngine.addHeadTag(repoDir, relFile, snippet);
  recordEdit(repoDir, result);
  const { prevContent, newContent, ...slim } = result;
  return slim;
}
// Locator-driven meta rewrite — the fallback when the rendered value doesn't
// appear literally in source (framework-resolved URLs, e.g. og:image).
// meta:setTagValue
export async function metaSetTagValue(repoDir: ArgTo<'metaSetTagValue', 0>, args: ArgTo<'metaSetTagValue', 1>): Promise<AnswerTo<'metaSetTagValue'>> {
  const result: LooseUnion<import('../main/editEngine').SetHeadTagOutcome> = editEngine.setHeadTagValue(repoDir, args || {});
  recordEdit(repoDir, result);
  const { prevContent, newContent, ...slim } = result;
  return slim;
}
// tokens:set
export async function tokensSet(repoDir: ArgTo<'tokensSet', 0>, { name, value, mode, file, selector }: Partial<NonNullable<ArgTo<'tokensSet', 1>>>): Promise<AnswerTo<'tokensSet'>> {
  const result: LooseUnion<import('../main/tokens').SetTokenResult> = tokens.setToken(repoDir, { name, value, mode: mode || null, file: file || null, selector: selector || null });
  recordEdit(repoDir, result);
  const { prevContent, newContent, ...slim } = result;
  if (slim.ok) nudgePreview(repoDir);
  return slim;
}
