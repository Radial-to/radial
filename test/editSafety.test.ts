import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyTextEdit, setHeadTagValue } from '../src/main/editEngine';
import { tmpDir } from './support/tmp';

function fixture(files: Record<string, string>, tag = 'a') {
  const repo = tmpDir('text-safety-');
  for (const [file, src] of Object.entries(files)) fs.writeFileSync(path.join(repo,file),src);
  const context = { tagName:tag, preferFile:Object.keys(files)[0],
    path:[{ tag, id:'target', cls:[], own:'', nth:0, cnt:1 }] };
  return {
    edit: (originalText:string, newText:string) => applyTextEdit(repo, {originalText,newText,context}),
    read: (file = context.preferFile) => fs.readFileSync(path.join(repo,file),'utf8'),
  };
}

const menu = '<a class="brand">Studio Tools</a><nav><a id="target">{item.label}</a></nav>';
test('an exact menu label in data wins over a partial logo in the current file', () => {
  const site = fixture({'page.astro':menu,'labels.json':'["Tools"]'});
  assert.equal(site.edit('Tools','Products').ok,true);
  assert.equal(site.read(),menu);
  assert.equal(site.read('labels.json'),'["Products"]');
});

test('a missing menu label cannot change a longer logo or data string', () => {
  for (const src of [menu, '<a id="target">Studio Tools</a>', '---\nconst name = "Studio Tools"\n---\n<nav/>']) {
    const site = fixture({'page.astro':src});
    assert.equal(site.edit('Tools','Products').ok,false);
    assert.equal(site.read(),src);
  }
});

test('a named entity in the selected page beats a decoded twin elsewhere', () => {
  const site = fixture({'page.astro':'<a id="target">Caf&eacute; &rarr;</a>','other.html':'<a>Café →</a>'});
  assert.equal(site.edit('Café →','Café guide →').ok,true);
  assert.equal(site.read(),'<a id="target">Caf&eacute; guide &rarr;</a>');
  assert.equal(site.read('other.html'),'<a>Café →</a>');
});

test('deleting part of a dynamic heading cannot claim the remainder was already saved', () => {
  const src = '---\nconst title = "Build beautiful sites"; const accent = "together";\n---\n<h1 id="target">{title} <em>{accent}</em></h1>';
  const site = fixture({'page.astro':src},'h1');
  const result = site.edit('Build beautiful sites together','Build beautiful sites');
  assert.ok(!result.ok && result.reason !== 'already-applied');
  assert.equal(site.read(),src);
});

test('deleting a static accent or arrow leaves its wrapper and surrounding copy intact', () => {
  for (const accent of ['together','→']) {
    const src = '<h1 id="target">Build beautiful sites <em>'+accent+'</em></h1>';
    const site = fixture({'page.astro':src},'h1');
    assert.equal(site.edit('Build beautiful sites '+accent,'Build beautiful sites').ok,true);
    assert.equal(site.read(),src.replace(accent,''));
  }
});

test('keep untouched character references on both sides of a change and escape the new words', () => {
  const src = '<a id="target">Maps &amp; tours &copy; &#x1F600; &mdash; More</a>';
  const site = fixture({'index.html':src});
  assert.equal(site.edit('Maps & tours © 😀 — More','Maps & <news> © 😀 — More').ok,true);
  assert.equal(site.read(),src.replace('tours','&lt;news>'));
});

test('literal entity names in escaped strings are distinct from markup', () => {
  const site = fixture({'page.astro':'<a>Don\'t miss &rarr; this</a>', 'labels.ts':"const label = 'Don\\'t miss &rarr; this'"});
  assert.equal(site.edit("Don't miss &rarr; this","Don't skip &rarr; this").ok,true);
  assert.equal(site.read('labels.ts'),"const label = 'Don\\'t skip &rarr; this'");
  assert.equal(site.read(),"<a>Don't miss &rarr; this</a>");
});

test('Pug tag prefixes are separate from copy, but pipeless blocks and filters are prose', () => {
  for (const [line,allowed] of [['h1 Tools',true],['p.lead Tools',true],['p.\n    Studio Tools',false],[':markdown-it\n    Studio Tools',false],['//- hidden\n    Studio Tools',false]] as const) {
    const src = '<template lang="pug">\n  '+line+'\n</template>';
    const site = fixture({'Page.vue':src});
    assert.equal(site.edit('Tools','Products').ok,allowed,line);
    assert.equal(site.read(),allowed ? src.replace('Tools','Products') : src);
  }
});

test('Astro page metadata changes never replace a shared title expression', () => {
  const repo = tmpDir('page-props-');
  const page = path.join(repo,'page.astro'), layout = path.join(repo,'Layout.astro');
  const shell = '---\nconst { title, description } = Astro.props;\n---\n<title>{title ? title + " | Studio" : "Studio"}</title><meta name="description" content={description}/>';
  const src = '---\nimport Layout from "@/Layout.astro";\n---\n<Layout title="Home" description="A shop"><h1>Home</h1></Layout>';
  fs.writeFileSync(layout,shell);
  fs.writeFileSync(page,src);
  fs.writeFileSync(path.join(repo,'tsconfig.json'),'{"compilerOptions":{"paths":{"@/*":["./*"]}}}');
  const args = {preferFile:'page.astro',locator:'<title',value:'About | Studio',previous:'Home | Studio'};
  const result = setHeadTagValue(repo,args);
  assert.equal(fs.readFileSync(layout,'utf8'),shell);
  assert.ok(result.ok);
  const expected = src.replace('"Home"','"About"');
  assert.equal(fs.readFileSync(page,'utf8'),expected);
  assert.equal(setHeadTagValue(repo,args).ok,false,'stale preview');
  assert.equal(setHeadTagValue(repo,{...args,previous:'About | Studio',value:'Missing suffix'}).ok,false);
  const desc = {...args,locator:'name="description"',attr:'content',previous:'A shop',value:'Our shop'};
  assert.equal(setHeadTagValue(repo,desc).ok,true);
  assert.equal(fs.readFileSync(page,'utf8'),expected.replace('A shop','Our shop'));
});

test('a CSS class or link address never wins over the same word in menu data', () => {
  for (const attr of ['class="Tools"', 'href="Tools"']) {
    const page = '<a '+attr+' id="target">{item.label}</a>';
    const site = fixture({'page.astro':page,'labels.json':'["Tools"]'});
    assert.equal(site.edit('Tools','Products').ok,true);
    assert.equal(site.read(),page);
    assert.equal(site.read('labels.json'),'["Products"]');
  }
});

test('literal ampersand escapes in markup still match when a line wraps', () => {
  const site = fixture({'index.html':'<p>Show &amp;rarr;\n here</p>'});
  assert.equal(site.edit('Show &rarr; here','Show &rarr; below').ok,true);
  assert.equal(site.read(),'<p>Show &amp;rarr; below</p>');
});

test('a removed accent can be retried without changing an unrelated sentence', () => {
  const src = '<h1 id="target">Build beautiful sites <em></em></h1><p>Build beautiful sites together</p>';
  const site = fixture({'page.astro':src},'h1');
  const retry = site.edit('Build beautiful sites together','Build beautiful sites');
  assert.ok(!retry.ok && retry.reason === 'already-applied');
  assert.equal(site.read(),src);
});

test('a word wrapped in a styled part of a logo is still not a CMS label', () => {
  const src = '<a class="brand">Studio <span>Tools</span></a><nav><a id="target">{item.label}</a></nav>';
  const site = fixture({'page.astro':src});
  assert.equal(site.edit('Tools','Products').ok,false);
  assert.equal(site.read(),src);
});

test('a standalone styled label can still be edited directly', () => {
  const site = fixture({'page.astro':'<a>Studio <span id="target">Tools</span></a>'},'span');
  assert.equal(site.edit('Tools','Products').ok,true);
  assert.equal(site.read(),'<a>Studio <span id="target">Products</span></a>');
});

test('a page-local metadata object can supply a title, but a shared value cannot', () => {
  const repo = tmpDir('astro-page-title-');
  const page = path.join(repo,'page.astro');
  for (const reused of [true,false]) {
    const src = '---\nimport Layout from "../Layout.astro";\nconst metadata = { title: "Home", description: "A shop" };\n---\n<Layout metadata={metadata}>'+(reused ? '<p>{metadata.title}</p>' : '')+'</Layout>';
    fs.writeFileSync(page,src);
    const args = {preferFile:'page.astro',locator:'<title',value:'About | Studio',previous:'Home | Studio'};
    assert.equal(setHeadTagValue(repo,args).ok,!reused);
    assert.equal(fs.readFileSync(page,'utf8'),reused ? src : src.replace('"Home"','"About"'));
  }
});

test('a simple Astro title variable is writable only when used for the title alone', () => {
  const repo = tmpDir('single-title-');
  for (const usage of ['<title>{title}</title>','<Layout title={title} />','<Layout metadata={metadata} />']) {
    for (const reused of [false,true]) {
      const page = path.join(repo,'page.astro');
      const src = '---\nimport Layout from "./Layout.astro";\nconst title = "Home";\n'+
        (usage.includes('metadata') ? 'const metadata = { title };\n' : '')+
        '---\n'+usage+(reused ? '<p>{title}</p>' : '');
      fs.writeFileSync(page,src);
      const args = {preferFile:'page.astro',locator:'<title',value:'About',previous:'Home'};
      assert.equal(setHeadTagValue(repo,args).ok,!reused,usage);
      assert.equal(fs.readFileSync(page,'utf8'),reused ? src : src.replace('"Home"','"About"'));
    }
  }
});

test('a same-size rewrite with a preserved timestamp rechecks the clicked source', () => {
  const repo = tmpDir('rapid-rewrite-');
  const file = path.join(repo,'index.html');
  const stamp = new Date('2020-01-01');
  const edit = {context:{tagName:'p',path:[{tag:'p',id:'target',cls:[],nth:0,cnt:1,own:''}]},
    originalText:'Find a word',newText:'Change a word'};
  for (const space of ['&emsp;','&ensp;']) {
    const rendered = space === '&emsp;' ? '\u2003' : '\u2002';
    edit.originalText = 'Find'+rendered+'a word';
    edit.newText = 'Change'+rendered+'a word';
    const src = '<p id="target">Find'+space+'a word</p>';
    fs.writeFileSync(file,src);
    fs.utimesSync(file,stamp,stamp);
    assert.equal(applyTextEdit(repo,edit).ok,true);
    assert.equal(fs.readFileSync(file,'utf8'),src.replace('Find','Change'));
  }
});
