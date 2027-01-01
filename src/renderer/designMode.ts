// A design is a local proposal. Only an explicit handoff appends text to Chat.
// Neither the page nor its source is modified, even temporarily.
interface DesignSource { name: string; top: number; bottom: number }
interface DesignPage { width: number; height: number; sections: DesignSource[] }
interface DesignBox { x: number; y: number; w: number; h: number; label: string }
interface DesignPart {
  id: number;
  source?: number;
  copy?: boolean;
  note: string;
  boxes: DesignBox[];
  split?: number;
  height?: number; // CSS pixels at the captured page width, never editor pixels
}
interface DesignState { parts: DesignPart[]; current: number; box: number }

// Serialized into the guest. Prefer the outermost, full-width content bands.
// Ignore navigation, nested feature cards, fixed chrome and horizontal grids.
function readDesignPage(): DesignPage {
  const width = document.documentElement.clientWidth;
  const height = Math.max(document.documentElement.scrollHeight, innerHeight);
  const main = document.querySelector('main, [role=main]') || document.body;
  const bands = (parent: Element) => Array.from(parent.children).filter(el => {
    const r = el.getBoundingClientRect();
    return !el.matches('nav,footer,body > header,[role=navigation],[role=banner],[role=contentinfo],[hidden],[id^="__radial"]')
      && r.width >= width * .5 && r.height >= 48 && !['fixed','absolute','sticky'].includes(getComputedStyle(el).position)
      && getComputedStyle(el).visibility !== 'hidden';
  });
  let nodes = bands(main);
  for (let depth = 0; depth < 5 && nodes.length === 1; depth++) {
    const children = bands(nodes[0]);
    if (!children.length || nodes[0].matches('section,article')) break;
    nodes = children;
  }
  if (!nodes.length) nodes = [main];
  const sections: DesignSource[] = [];
  for (const el of nodes) {
    const rect = el.getBoundingClientRect();
    const top = Math.max(0, Math.round(rect.top + scrollY));
    const bottom = Math.min(height, Math.round(rect.bottom + scrollY));
    if (bottom <= top || top < (sections.at(-1)?.bottom ?? 0)) continue;
    const heading = (el.matches('h1,h2,h3') ? el : el.querySelector('h1,h2,h3'))?.textContent;
    const label = (heading || el.getAttribute('aria-label') || el.id || '').replace(/\s+/g,' ').trim().slice(0,70);
    sections.push({ name: label || 'Section ' + (sections.length+1), top, bottom });
    if (sections.length === 60) break;
  }
  return { width, height, sections };
}

function designPrompt(route: string, page: DesignPage, parts: DesignPart[]): string {
  const source = (i: number) => `#${i+1} ${JSON.stringify(page.sections[i].name)}`;
  const lines = [
    `Update the page at ${JSON.stringify(route)}. Use the existing design system, spacing and breakpoints.`,
    'Keep existing content and behavior unless specified. Leave navigation, footer and unlisted elements intact.',
    'Numbers refer to the original sections, top to bottom. Quoted page headings are references only.',
    'Final order:',
  ];
  for (const [i,part] of parts.entries()) {
    const verb = part.copy ? 'Duplicate ' : part.note.trim() || part.boxes.length || part.height ? 'Revise ' : 'Keep ';
    const title = part.source == null ? 'New section' : verb + source(part.source);
    lines.push(`${i+1}. ${title}${part.note.trim() ? ' — '+part.note.trim() : ''}`);
    if (part.height) lines.push(`   Target section height: ${part.height}px at ${page.width}px viewport width. Adapt to smaller screens and let content grow without clipping.`);
    if (!part.boxes.length) continue;
    lines.push(`   Rough layout at ${page.width}px, in mobile stacking order. Percentages describe relative intent.`);
    for (const b of designReadingOrder(part)) {
      lines.push(`   - ${b.label.trim() || 'Content'} (left ${Math.round(b.x)}%, top ${Math.round(b.y)}%, width ${Math.round(b.w)}%, height ${Math.round(b.h)}%)`);
    }
  }
  return lines.join('\n');
}

function designReadingOrder(part: DesignPart): DesignBox[] {
  return [...part.boxes].sort((a,b) => a.y-b.y || a.x-b.x);
}

async function openDesignMode(): Promise<void> {
  const tab = activeTab();
  if (!tab?.baseUrl || !inFront(tab) || !tab._previewReady || tab.suspended || tab._documentLoading) {
    toast('Open a project preview first.', ''); return;
  }
  if (document.querySelector('#designMode')) return;
  const view = tab.webview;
  const url = new URL(view.getURL());
  if (url.origin !== new URL(tab.baseUrl).origin) { toast('Return to your project page to design sections.', ''); return; }
  const chat = window.RadialNativeChat;
  const chatId = chat.active() ? chat.visibleId() : null;
  const current = () => tab === agentTab() && tab.webview === view && view.isConnected && !tab._documentLoading && view.getURL() === url.href;
  const dialog = document.createElement('dialog');
  dialog.id = 'designMode';
  dialog.setAttribute('aria-label', 'Design mode');
  dialog.innerHTML = `
    <header><strong>Design</strong><span data-route></span>
      <button data-action="undo" disabled>Undo</button>
      <button data-action="redo" disabled>Redo</button>
      <button data-action="compare" disabled>Show original</button>
      <button data-action="close" aria-label="Close design mode">✕</button>
    </header>
    <div class="dm-body">
      <aside><strong>Page sections</strong><div class="dm-list"></div>
        <button data-action="add" disabled>＋ Add section</button>
      </aside>
      <div class="dm-scroll"><div class="dm-page">Reading page…</div></div>
      <aside class="dm-properties" hidden>
        <strong data-title></strong>
        <div class="dm-row"><button data-action="up" aria-label="Move up">↑</button>
          <button data-action="down" aria-label="Move down">↓</button>
          <button data-action="duplicate">Duplicate</button></div>
        <button data-action="remove">Remove draft</button>
        <div class="dm-height">
          <label for="dm-height">Height</label>
          <input id="dm-height" type="number" min="48" max="50000" aria-label="Section height in pixels">
          <span>px</span>
          <button data-action="auto" title="Reset section height">Reset</button>
        </div>
        <button data-action="redesign">Sketch new layout</button>
        <div class="dm-new">
          <div class="dm-row"><button data-action="free">Sketch</button><button data-action="split">Two columns</button></div>
          <p data-hint></p>
          <label data-box>Box label<input maxlength="100" placeholder="What goes here?"></label>
          <div class="dm-row"><button data-action="box">＋ Box</button><button data-action="delete">Delete box</button></div>
          <button data-action="swap">Swap sides</button>
          <button data-action="phone">Preview stack</button>
        </div>
        <label>Instructions<textarea rows="5" maxlength="2000" placeholder="What should change here?"></textarea></label>
      </aside>
    </div>
    <footer><span role="status">Preparing a local snapshot…</span>
      <button data-action="copy" disabled>Copy plan</button>
      <button data-action="chat" class="btn btn-primary" disabled>Add to Chat</button></footer>`;
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const action = (name: string) => find<HTMLButtonElement>(`[data-action="${name}"]`);
  const status = find('[role=status]');
  find('[data-route]').textContent = url.pathname;
  let dirty = false;
  let abandon = false;
  const dismiss = () => {
    if (dirty && !abandon) {
      abandon = true;
      action('close').textContent = 'Discard edits';
      status.textContent = 'Close again to discard these edits.';
      return;
    }
    dialog.close();
  };
  action('close').onclick = dismiss;
  dialog.oncancel = e => { e.preventDefault(); dismiss(); };
  dialog.onclose = () => dialog.remove();
  dialog.addEventListener('keydown', e => e.stopPropagation());
  document.body.append(dialog);
  dialog.showModal();
  const scan = async () => {
    const data = await view.executeJavaScript('('+readDesignPage.toString()+')()') as DesignPage;
    if (!(Number.isFinite(data.width) && data.width>0 && Number.isFinite(data.height) && data.height>0)
      || !Array.isArray(data.sections) || !data.sections.length || data.sections.length>60 ||
      !data.sections.every(s => typeof s.name==='string' && s.name.length<=70 && Number.isFinite(s.top) &&
        Number.isFinite(s.bottom) && s.top>=0 && s.bottom>s.top && s.bottom<=data.height)) throw Error('Page unavailable');
    return data;
  };
  let page: DesignPage, image: string | null;
  try {
    page = await scan();
    image = await window.radial.designSnapshot(view.getWebContentsId());
    if (!dialog.open) return;
    if (!current()) throw Error('Page changed');
  } catch {
    find('.dm-page').textContent = 'Couldn’t read this page.';
    status.textContent = 'Wait for the project to finish loading, then reopen Design.';
    return;
  }
  const original: DesignPart[] = page.sections.map((_,i) => ({id:i, source:i, note:'', boxes:[]}));
  const stack: DesignState[] = [];
  const forward: DesignState[] = [];
  let state: DesignState = {parts:structuredClone(original), current:0, box:0};
  let next = original.length, compare = false, phone = false, sketching = false;
  const part = () => state.parts[state.current];
  const focusBox = () => { label.focus(); label.select(); };
  const list = find('.dm-list'), sheet = find('.dm-page'), props = find('.dm-properties');
  const note = find<HTMLTextAreaElement>('textarea'), label = find<HTMLInputElement>('[data-box] input');
  const height = find<HTMLInputElement>('#dm-height');
  const nameOf = (p: DesignPart) => p.source == null ? 'New section' : (p.copy ? 'Copy of ' : '') + page.sections[p.source].name;
  const checkpoint = () => {
    forward.length = 0;
    stack.push(structuredClone(state));
    if (stack.length > 40) stack.shift();
  };
  function refresh() {
    dirty = JSON.stringify(state.parts)!==JSON.stringify(original);
    abandon = false;
    action('close').textContent = '✕';
    action('undo').disabled = compare || !stack.length;
    action('redo').disabled = compare || !forward.length;
    action('compare').disabled = !dirty;
    action('compare').textContent = compare ? 'Show edits' : 'Show original';
    action('add').disabled = compare;
    action('copy').disabled = action('chat').disabled = compare || !dirty;
    action('chat').hidden = !chatId;
    status.textContent = compare ? 'Original page order' : !image ? 'Screenshot unavailable. You can still use the outline.' :
      !dirty ? 'Drag sections to reorder, or add a section between them.' :
      chatId ? 'Local edits only. Review your plan in Chat before sending.' : 'Copy this plan into a chat, or open Design from an active chat.';
  }
  function select(index: number, scroll = true) {
    state.current = index; state.box = 0; phone = sketching = false;
    render();
    if (scroll) sheet.querySelector('.dm-selected')?.scrollIntoView({block:'nearest'});
    list.children[index]?.scrollIntoView({block:'nearest'});
  }
  function insert(index: number, from?: DesignPart) {
    checkpoint();
    const added: DesignPart = from ? structuredClone(from) : {id:next,note:'',boxes:[]};
    added.id = next++;
    if (added.source!=null) added.copy = true;
    state.parts.splice(index,0,added);
    select(index);
    if (from) note.focus();
  }
  function move(from: number,to: number) {
    if (from===to || to<0 || to>=state.parts.length) return;
    checkpoint();
    state.parts.splice(to,0,state.parts.splice(from,1)[0]);
    select(to);
  }
  function tool(title: string, run: () => void) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = title; button.onclick = run;
    return button;
  }
  function gap(index: number) {
    if (compare) return;
    const plus = tool('＋', () => insert(index));
    plus.className = 'dm-gap';
    plus.setAttribute('aria-label', 'Insert section '+(index?'after '+nameOf(state.parts[index-1]):'at the start'));
    sheet.append(plus);
  }
  function crop(top: number,bottom: number) {
    const el = document.createElement('div');
    el.className = 'dm-crop';
    el.style.aspectRatio = page.width + ' / ' + (bottom-top);
    if (image) {
      const img = document.createElement('img');
      img.src = image; img.alt = ''; img.draggable = false;
      img.style.top = -100*top/(bottom-top)+'%';
      img.style.height = 100*page.height/(bottom-top)+'%';
      el.append(img);
    }
    return el;
  }

  function sizeSection(surface: HTMLElement, p: DesignPart) {
    // Keep sketches proportional and clip the snapshot instead of stretching it.
    const sized = p.height != null && !surface.classList.contains('dm-stack');
    surface.style.aspectRatio = sized ? page.width + ' / ' + p.height : '';
    surface.classList.toggle('dm-sized', sized);
  }
  function heightControls(surface: HTMLElement, p: DesignPart) {
    const stacked = surface.classList.contains('dm-stack');
    const source = p.source == null ? null : page.sections[p.source];
    height.placeholder = source ? String(source.bottom-source.top) : '—';
    height.value = p.height == null ? '' : String(p.height);
    height.disabled = stacked;
    action('auto').disabled = stacked || p.height == null;
    if (stacked) return;
    const resize = (value: number | undefined) => {
      if (value == null) delete p.height;
      else p.height = value;
      sizeSection(surface,p);
      action('auto').disabled = value == null;
      refresh();
    };
    const bounded = (value: number) => clamp(Math.round(value),Number(height.min),Number(height.max));
    let editing = false;
    height.oninput = () => {
      if (height.validity.badInput) return;
      if (!editing) checkpoint();
      editing = true;
      resize(height.value ? bounded(height.valueAsNumber) : undefined);
    };
    height.onblur = () => {
      editing = false;
      height.value = p.height == null ? '' : String(p.height);
    };
    height.onkeydown = e => { if (e.key === 'Enter') height.blur(); };
    action('auto').onclick = () => {
      checkpoint();
      resize(undefined);
      height.value = '';
    };
    const grip = document.createElement('div');
    grip.className = 'dm-resize';
    grip.title = 'Drag to change section height';
    grip.onclick = e => e.stopPropagation();
    grip.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      height.blur();
      const rect = surface.getBoundingClientRect();
      const scale = page.width / rect.width;
      const scroller = find('.dm-scroll');
      const scroll = scroller.scrollTop;
      let changed = false;
      grip.setPointerCapture(e.pointerId);
      grip.onpointermove = ev => {
        const delta = ev.clientY - e.clientY + scroller.scrollTop - scroll;
        if (!changed) {
          if (Math.abs(delta) < 2) return;
          checkpoint();
          changed = true;
        }
        const value = bounded((rect.height + delta) * scale);
        grip.dataset.size = value + ' px';
        height.value = String(value);
        resize(value);
      };
      grip.onlostpointercapture = () => {
        grip.onpointermove = null;
        delete grip.dataset.size;
      };
    };
    surface.after(grip);
  }

  function render() {
    list.replaceChildren(); sheet.replaceChildren();
    list.inert = sheet.inert = compare;
    props.hidden = compare;
    const rows = compare ? original : state.parts;
    const start = page.sections[0].top;
    if (start && image) sheet.append(crop(0,start));
    rows.forEach((p,index) => {
      gap(index);
      const selected = !compare && index===state.current;
      const row = tool('', () => select(index));
      const grip = document.createElement('span');
      grip.textContent = '⠿';
      const title = document.createElement('span');
      title.textContent = nameOf(p);
      row.append(grip,title); row.title = title.textContent;
      row.setAttribute('aria-pressed', String(selected));
      list.append(row);
      const block = document.createElement('div');
      block.className = 'dm-section';
      block.classList.toggle('dm-selected',selected);
      sheet.append(block);
      for (const el of [row,block]) {
        el.dataset.part = String(index);
        el.draggable = !compare;
      }
      row.onkeydown = e => {
        if (e.key!=='ArrowUp' && e.key!=='ArrowDown') return;
        e.preventDefault();
        const to = index + (e.key==='ArrowUp'?-1:1);
        move(index,to);
        (list.children[to] as HTMLElement | undefined)?.focus();
      };
      let surface: HTMLElement;
      if (p.source!=null && !(selected && sketching) && !p.boxes.length) {
        const s = page.sections[p.source];
        const bottom = page.sections[p.source+1]?.top ?? s.bottom;
        surface = document.createElement('div');
        surface.className = 'dm-frame';
        block.append(surface);
        if (image) {
          surface.append(crop(s.top,s.bottom));
          if (bottom > s.bottom) block.append(crop(s.bottom,bottom));
        } else surface.textContent = s.name;
        block.onclick = () => select(index,false);
      } else {
        const handle = tool('⠿  '+nameOf(p), () => select(index,false));
        handle.className = 'dm-handle';
        block.append(handle);
        surface = drawBoard(block,p,selected);
        if (!selected) block.onclick = () => select(index,false);
      }
      sizeSection(surface,p);
      if (selected) heightControls(surface,p);
    });
    gap(rows.length);
    const end = page.sections.at(-1)!.bottom;
    if (end<page.height && image) sheet.append(crop(end,page.height));
    const p = part();
    find('[data-title]').textContent = nameOf(p);
    action('up').disabled = !state.current;
    action('down').disabled = state.current===rows.length-1;
    action('remove').hidden = p.source!=null && !p.copy;
    note.value = p.note;
    action('redesign').hidden = p.source==null || !!p.boxes.length || sketching;
    find('.dm-new').hidden = !action('redesign').hidden;
    refresh();
  }
  // Use the same insertion calculation for the outline and the page.
  let moving: number | null = null;
  const resetDrop = () => dialog.querySelectorAll('.dm-before,.dm-after').forEach(el => el.classList.remove('dm-before','dm-after'));
  dialog.ondragstart = e => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-part]');
    if (!el || compare || !e.dataTransfer) { e.preventDefault(); return; }
    moving = Number(el.dataset.part);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-radial-section',String(moving));
  };
  dialog.ondragend = () => { resetDrop(); moving = null; };
  function landing(e: DragEvent) {
    resetDrop();
    if (moving==null) return null;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-part]');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const after = e.clientY>rect.top+rect.height/2;
    const pos = Number(el.dataset.part)+(after ? 1 : 0);
    e.preventDefault();
    el.classList.add(after?'dm-after':'dm-before');
    return pos>moving ? pos-1 : pos;
  }
  dialog.ondragover = landing;
  dialog.ondrop = e => {
    e.preventDefault();
    const to = landing(e), from = moving;
    moving = null; resetDrop();
    if (from!=null && to!=null) move(from,to);
  };
  const clamp = (n:number,lo:number,hi:number) => Math.max(lo,Math.min(hi,n));
  function boxControls(p: DesignPart) {
    const split = p.split!=null;
    const b = p.boxes[state.box];
    find('[data-box]').hidden = !b;
    label.value = b?.label || '';
    action('box').hidden = action('delete').hidden = split || phone;
    action('delete').disabled = !b;
    action('swap').hidden = !split;
    action('phone').disabled = !p.boxes.length;
    action('phone').textContent = phone ? 'Back to layout' : 'Preview stack';
    action('free').setAttribute('aria-pressed',String(!split));
    action('split').setAttribute('aria-pressed',String(split));
    find('[data-hint]').textContent = phone ? 'Mobile reading order' : split ?
      'Drag the divider to adjust the columns. Select either side to name it.' :
      'Draw a box and type its label. Drag it to move or pull its corner to resize.';
  }
  function columns(p: DesignPart, width: number) {
    p.split = clamp(Math.round(width),20,80);
    p.boxes[0].w = p.split-6;
    p.boxes[1].x = p.split+2;
    p.boxes[1].w = 94-p.split;
  }
  function drawBoard(block: HTMLElement,p: DesignPart,selected:boolean) {
    const board = document.createElement('div');
    board.className = 'dm-board';
    block.append(board);
    board.inert = !selected;
    const stacked = selected && phone;
    board.classList.toggle('dm-stack',stacked);
    board.classList.toggle('dm-columns',p.split!=null);
    if (selected) boxControls(p);
    const paint = (el: HTMLElement,b: DesignBox) => {
      Object.assign(el.style,{left:b.x+'%',top:b.y+'%',width:b.w+'%',height:b.h+'%'});
    };
    function highlight() {
      board.querySelectorAll('.dm-box').forEach((btn,i) => btn.setAttribute('aria-pressed',String(selected && state.box===i)));
      boxControls(p);
    }
    for (const b of stacked ? designReadingOrder(p) : p.boxes) {
      const btn = tool(b.label || 'Content', () => {
        if (stacked) return;
        state.box = p.boxes.indexOf(b);
        highlight(); focusBox();
      });
      btn.className = 'dm-box';
      btn.setAttribute('aria-pressed',String(selected && !stacked && b===p.boxes[state.box]));
      if (!stacked) paint(btn,b);
      board.append(btn);
    }
    if (p.split!=null && !stacked) {
      const slider = document.createElement('input');
      slider.type = 'range'; slider.min = '20'; slider.max = '80'; slider.value = String(p.split);
      slider.setAttribute('aria-label','Left column width');
      slider.className = 'dm-divider';
      slider.style.left = p.split+'%';
      board.append(slider);
      slider.oninput = () => { checkpoint(); columns(p,+slider.value); redraw(); refresh(); };
    }
    function redraw() {
      p.boxes.forEach((b,i) => paint(board.children[i] as HTMLElement,b));
      if (p.split!=null) {
        const divider = board.querySelector('input')!;
        divider.style.left = p.split+'%'; divider.value = String(p.split);
      }
    }
    if (!selected || stacked) return board;
    board.ondragstart = e => e.preventDefault();
    board.onpointerdown = e => {
      if (e.button!==0 || !e.isPrimary) return;
      const target = e.target as HTMLElement;
      const divider = target.matches('input');
      const btn = target.closest('button');
      if (btn) {
        state.box = Array.from(board.children).indexOf(btn);
        highlight();
      }
      if (p.split!=null && !divider) return;
      e.preventDefault();
      board.setPointerCapture(e.pointerId);
      const rect = board.getBoundingClientRect();
      const x = (e.clientX-rect.left)*100/rect.width, y = (e.clientY-rect.top)*100/rect.height;
      const resizing = btn && btn.getBoundingClientRect().right-e.clientX < 16 && btn.getBoundingClientRect().bottom-e.clientY < 16;
      const prior = {...p.boxes[state.box]};
      let changed = false;
      board.onpointermove = ev => {
        const dx = (ev.clientX-e.clientX)*100/rect.width, dy = (ev.clientY-e.clientY)*100/rect.height;
        if (!changed) {
          if (Math.hypot(dx,dy)<1) return;
          checkpoint(); changed = true;
          if (!divider && !btn) {
            state.box = p.boxes.push({x,y,w:14,h:14,label:''})-1;
            const fresh = tool('Content',()=>{});
            fresh.className = 'dm-box';
            board.append(fresh);
            highlight();
          }
        }
        if (divider) columns(p,x+dx);
        else {
          const b = p.boxes[state.box];
          if (!btn) {
            b.w = clamp(Math.abs(dx),14,100); b.h = clamp(Math.abs(dy),14,100);
            b.x = clamp(Math.min(x,x+dx),0,100-b.w); b.y = clamp(Math.min(y,y+dy),0,100-b.h);
          } else if (resizing) {
            b.w = clamp(prior.w+dx,14,100-b.x); b.h = clamp(prior.h+dy,14,100-b.y);
          } else {
            const snap = (v:number, other:number[]) => other.find(n=>Math.abs(v-n)<1) ?? v;
            const others = p.boxes.filter(item=>item!==b);
            b.x = clamp(snap(prior.x+dx,others.map(o=>o.x)),0,100-b.w);
            b.y = clamp(snap(prior.y+dy,others.map(o=>o.y)),0,100-b.h);
          }
        }
        redraw();
      };
      board.onlostpointercapture = () => {
        board.onpointermove = null;
        if (changed) render();
        if (!divider && (changed ? !btn : btn)) focusBox();
      };
    };
    return board;
  }

  function restore(from: DesignState[], to: DesignState[]) {
    to.push(state);
    state = from.pop()!;
    phone = sketching = false; render();
    sheet.querySelector('.dm-selected')?.scrollIntoView({block:'nearest'});
  }
  action('undo').onclick = () => restore(stack,forward);
  action('redo').onclick = () => restore(forward,stack);
  action('compare').onclick = () => { compare = !compare; render(); };
  action('add').onclick = () => insert(state.current+1);
  action('redesign').onclick = () => { sketching = true; render(); };
  action('duplicate').onclick = () => insert(state.current+1,part());
  action('remove').onclick = () => {
    checkpoint(); state.parts.splice(state.current,1);
    select(Math.max(0,state.current-1));
  };
  action('up').onclick = () => move(state.current,state.current-1);
  action('down').onclick = () => move(state.current,state.current+1);
  action('phone').onclick = () => { phone = !phone; render(); };
  action('box').onclick = () => {
    checkpoint();
    const boxes = part().boxes;
    state.box = boxes.push({x:boxes.length%2 ? 52 : 4,y:5+Math.floor(boxes.length/2)%4*23,w:44,h:20,label:''})-1;
    render(); focusBox();
  };
  action('delete').onclick = () => {
    checkpoint(); part().boxes.splice(state.box,1); state.box = 0; render();
  };
  action('split').onclick = () => {
    const p = part();
    if (p.split!=null) return;
    checkpoint(); phone = false;
    p.boxes = ['Image','Heading and text'].map((label,i) => ({
      x:4,y:10,w:42,h:80,label:p.boxes[i]?.label || label,
    }));
    columns(p,50); state.box = 0; render();
  };
  action('free').onclick = () => {
    if (part().split==null) return;
    checkpoint(); phone = false; delete part().split; render();
  };
  action('swap').onclick = () => {
    checkpoint();
    const p = part();
    p.boxes.reverse(); state.box = 1-state.box;
    p.boxes[0].x = 4; columns(p,100-p.split!); render();
  };
  for (const input of [label,note]) {
    input.onfocus = () => { input.dataset.edited = ''; };
    input.oninput = () => {
      if (!input.dataset.edited) checkpoint();
      input.dataset.edited = 'yes';
      if (input===note) part().note = input.value;
      else {
        const b = part().boxes[state.box];
        b.label = input.value;
        const index = phone ? designReadingOrder(part()).indexOf(b) : state.box;
        sheet.querySelectorAll('.dm-selected .dm-box')[index].textContent = b.label || 'Content';
      }
      refresh();
    };
  }
  const plan = () => designPrompt(url.pathname,page,state.parts);
  action('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(plan()); status.textContent = 'Copied the plan.'; }
    catch { status.textContent = 'Couldn’t copy the plan.'; }
  };
  action('chat').onclick = async () => {
    const prompt = plan();
    action('chat').disabled = true;
    try {
      if (!current() || JSON.stringify(await scan())!==JSON.stringify(page)) {
        status.textContent = 'The page changed. Copy the plan and check the sections before using it.'; return;
      }
      if (!chatId || !chat.active() || chat.visibleId()!==chatId ||
          (await window.radial.nativeChatGet(chatId)).repoDir!==tab.repoDir) {
        status.textContent = 'No matching active chat. Copy the plan to use it in a chat.'; return;
      }
      if (!dialog.open || compare || prompt!==plan() || !current() || !chat.stage(prompt,chatId)) {
        status.textContent = 'Couldn’t add to Chat. Your design is still here.'; return;
      }
      dialog.close();
      setRightTab('terminal',{focus:true,create:false});
      $('nativeChatInput').focus();
    } catch {
      status.textContent = 'Couldn’t add to Chat. Copy the plan or try again.';
    } finally { action('chat').disabled = compare || !dirty; }
  };
  render();
}
