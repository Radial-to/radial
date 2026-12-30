// Project navigation for the editor. Home keeps the project library.
// The selected project, chat, drafts and terminals stay owned by
// the existing controllers, regardless of how the user reaches them.
const projectNavigation = (() => {
  const key = 'radial.projectNavigation';
  const options = [
    ['tabs', 'Project tabs', 'Switch between projects often? See their names across the top when you open a second project.'],
    ['compact', 'Compact', 'Usually focus on one project? Keep the others as icons above chat.'],
    ['sidebar', 'Sidebar', 'Keep projects and conversations in a list on the left.'],
  ];
  let layout = 'tabs', chosen = false, showingSidebar = false;
  let collapsed: boolean | undefined;
  try {
    const rail = localStorage.getItem('railCollapsed');
    if (rail === '1' || rail === '0') collapsed = rail === '1';
    const saved = localStorage.getItem(key);
    if (saved && options.some(([value]) => value === saved)) { layout = saved; chosen = true; }
  } catch {}
  document.getElementById('projectNav')!.classList.toggle('mac', navigator.platform.includes('Mac'));
  const pairs = new WeakMap<Tab, string[]>();

  function picker(first: boolean): string {
    const name = first ? 'start-navigation' : 'settings-navigation';
    return `<fieldset class="pn-picker"><legend>${first ? 'How do you like to work?' : 'Project navigation'}</legend>
      <div class="pn-options">${options.slice(0, first ? 2 : 3).map(([value, title, hint]) =>
        `<label><input type="radio" name="${name}" value="${value}" ${layout === value ? 'checked' : ''}>
          <span><strong>${title}</strong>${hint}</span></label>`).join('')}</div>
      ${first ? '<p>Change this anytime in Settings → General → Appearance.</p>' : ''}
    </fieldset>`;
  }

  function bindPicker(root: HTMLElement): void {
    root.querySelectorAll<HTMLInputElement>('.pn-picker input').forEach(input => {
      input.checked = input.value === layout;
      input.onchange = () => {
        if (!input.checked) return;
        layout = input.value;
        chosen = true;
        showingSidebar = false;
        try { localStorage.setItem(key, layout); }
        catch { toast('This layout will last until you quit Radial.', ''); }
        if (layout === 'sidebar') saveCollapse(false);
        if (input.name === 'settings-navigation') { $('hgNavigation')!.hidden = true; $('hgNavigation')!.replaceChildren(); }
        render();
        applyDockLayout();
      };
    });
  }

  function onboarding(first: boolean): void {
    const host = $('hgNavigation')!;
    // Keep the choice editable throughout this first visit, including when
    // template availability or the workspace refreshes in the background.
    host.hidden = !first || (chosen && !host.firstChild);
    if (!host.hidden && !host.firstChild) {
      host.innerHTML = picker(true);
      bindPicker(host);
    }
    if (!first && chosen) host.replaceChildren();
  }

  function saveCollapse(value: boolean): void {
    collapsed = value;
    try { localStorage.setItem('railCollapsed', value ? '1' : '0'); } catch {}
  }

  function toggleSidebar(collapse: boolean): boolean {
    if (layout === 'sidebar' || homeActive || !activeTab()) {
      saveCollapse(collapse);
      return false;
    }
    showingSidebar = !collapse;
    render();
    const nav = $('projectNav')!;
    const toggle = settingsOpen ? $(collapse ? 'settingsClose' : 'railCollapse')
      : nav.querySelector<HTMLElement>('[data-nav=sidebar]');
    (toggle || (collapse ? nav.querySelector('button') : $('railCollapse')))?.focus({ preventScroll: true });
    applyDockLayout();
    return true;
  }

  function name(tab: Tab): string {
    const title = tab.pageTitle || tab.name;
    return title !== tab.name && tabs.some(t => t !== tab && (t.pageTitle || t.name) === title)
      ? title + ' · ' + tab.name : title;
  }

  function mark(tab: Tab): string {
    return tab.favicon ? `<img alt="" src="${escapeHtml(tab.favicon)}">`
      : `<span class="pn-initial">${escapeHtml(Array.from(tab.name)[0] || '?')}</span>`;
  }

  function projects(anchor: HTMLElement, current: Tab): void {
    openHomeMenu(anchor, [
      ...tabs.map(t => ({ label: name(t), checked: current === t, icon: mark(t), action: () => switchTab(t.id) })),
      { label: 'Open local project', icon: icon('IconFolder1', 15), action: openProject },
      { label: 'Home', icon: icon('IconHome', 15), action: showHome },
      { label: showingSidebar ? 'Hide sidebar' : 'Show sidebar', icon: sidebarIcon(15), action: () => setRailCollapsed(showingSidebar) },
      { label: 'Settings', icon: icon('IconSettingsGear1', 15), action: () => openSettings('global') },
      { label: 'Close project', icon: icon('IconCrossSmall', 15), action: () => closeTab(current.id, { anchor }) },
    ]);
  }

  function button(id: string, label: string, content: string, popup = false): string {
    return `<button type="button" data-nav="${escapeHtml(id)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"${popup ? ' aria-haspopup="menu" aria-expanded="false"' : ''}>${content}</button>`;
  }

  // The rail also renders on status events. Leave navigation and active
  // menus mounted when the same choices are still visible.
  const last = new WeakMap<HTMLElement, string>();
  function update(host: HTMLElement, html: string): void {
    if (last.get(host) === html) return;
    last.set(host, html);
    const focused = document.activeElement as HTMLElement;
    const restore = host.contains(focused) && focused.dataset.nav;
    if (homeMenu && host.contains(homeMenu.anchor)) homeMenu.close();
    host.innerHTML = html;
    if (restore) host.querySelector<HTMLElement>(`[data-nav="${CSS.escape(restore)}"]`)?.focus({ preventScroll: true });
    host.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderChats(tab: Tab): void {
    const host = $('projectChats')!;
    const threads = [...(tab.terminals || []).filter(t => !t._nativeChatId), ...window.RadialNativeChat.terms(tab)];
    const current = threads.find(t => t._nativeChatId ? window.RadialNativeChat.selected(t._nativeChatId)
      : !window.RadialNativeChat.active() && tab.activeTerminalId === t.id);
    const select = (term: TermSession) => term._nativeChatId
      ? window.RadialNativeChat.select(term._nativeChatId) : selectProjectTerminal(tab.id, term.id);
    const pair = (pairs.get(tab) || []).filter(id => threads.some(t => t.id === id));
    if (current && !pair.includes(current.id)) {
      if (pair.length === 2) pair.shift();
      pair.push(current.id);
    }
    pairs.set(tab, pair);
    const showPair = layout === 'compact' && current && pair.length === 2;
    const title = current?.label || 'Chats';
    let html = '';
    if (showPair) for (const id of pair) {
      const term = threads.find(t => t.id === id)!;
      html += `<div class="pn-chat${current.id === id ? ' active' : ''}">` +
        button('select-' + id, term.label, `<span>${escapeHtml(term.label)}</span>`) +
        button('hide-' + id, 'Hide chat tab for ' + term.label, icon('IconCrossSmall', 12)) + '</div>';
    }
    html += button('history', 'Chat history', (showPair ? '' : `<span>${escapeHtml(title)}</span>`) + icon('IconChevronDownSmall', 14), true)
      + button('new', 'New chat', icon('IconEditBig', 15), true);
    update(host, html);
    host.onclick = e => {
      const anchor = (e.target as Element).closest('button');
      if (!anchor) return;
      const id = anchor.dataset.nav!;
      if (id === 'new') return void openNewTermMenu(anchor, tab);
      if (id === 'history') {
        const items = threads.map(t => ({ label: t.label, checked: t === current, action: () => select(t) }));
        if (items.length) openHomeMenu(anchor, items);
        else openNewTermMenu(anchor, tab);
        return;
      }
      if (id.startsWith('hide-')) {
        const keep = pair.find(k => k !== id.slice(5))!;
        pairs.set(tab, [keep]);
        if (keep !== current?.id) {
          void select(threads.find(t => t.id === keep)!).then(() => {
            if (tab === activeTab() && !homeActive) { pairs.set(tab, [keep]); renderChats(tab); }
          });
        }
        else renderChats(tab);
      } else {
        const term = threads.find(t => 'select-' + t.id === id);
        if (term) void select(term);
      }
    };
  }

  function render(): void {
    const tab = activeTab(), host = $('projectNav')!;
    const home = homeActive || !tab;
    if (home) showingSidebar = false;
    // The Home library can show its sidebar independently of the editor.
    // An explicit collapse/expand choice survives returning to Home.
    document.body.classList.toggle('rail-collapsed', (home || layout === 'sidebar') && (collapsed ?? layout !== 'sidebar'));
    document.body.classList.toggle('pn-sidebar', showingSidebar);
    if (!tab || homeActive || (showingSidebar && layout === 'compact') || layout === 'sidebar') {
      if (document.body.dataset.projectNav) {
        delete document.body.dataset.projectNav;
        update(host, ''); update($('projectChats')!, '');
        host.onclick = host.oncontextmenu = $('projectChats')!.onclick = null;
      }
      return;
    }
    const solo = layout === 'tabs' && tabs.length === 1 && !showingSidebar;
    const mode = solo ? 'solo' : layout;
    if (document.body.dataset.projectNav !== mode) document.body.dataset.projectNav = mode;
    let html = '';
    if (!solo) for (const t of tabs) {
      const on = tab === t, label = name(t);
      const content = mark(t) + (layout === 'tabs' || on ? `<span>${escapeHtml(label)}</span>` : '');
      html += `<div class="pn-tab"${on ? ' aria-current="page"' : ''}>` +
        button('project-' + t.id, label, content) +
        (on && layout === 'tabs' ? button('close', 'Close ' + label, icon('IconCrossSmall', 13)) : '') + '</div>';
    }
    html += button('projects', 'Projects', solo ? `<span>${escapeHtml(name(tab))}</span>` + icon('IconChevronDownSmall', 13) : icon('IconPlusMedium', 15), true);
    if (mode === 'tabs') {
      const label = showingSidebar ? 'Hide sidebar' : 'Show sidebar';
      html = `<button type="button" data-nav="sidebar" aria-label="${label}" title="${label}" aria-controls="projectsRail" aria-expanded="${showingSidebar}">${sidebarIcon(15)}</button>`
        + button('home', 'Home', icon('IconHome', 15))
        + `<div class="pn-projects">${html}</div>`;
    }
    update(host, html);
    host.onclick = e => {
      const anchor = (e.target as Element).closest('button');
      if (!anchor) return;
      const id = anchor.dataset.nav!;
      if (id === 'sidebar') setRailCollapsed(showingSidebar);
      else if (id === 'home') showHome();
      else if (id === 'projects') projects(anchor, tab);
      else if (id === 'close') void closeTab(tab.id, { anchor });
      else if (id === 'project-' + tab.id) projects(anchor, tab);
      else void switchTab(id.slice(8));
    };
    host.oncontextmenu = e => {
      const id = (e.target as Element).closest('button')?.dataset.nav;
      if (id === 'sidebar' || id === 'home') return;
      openProjectMenu(e, id?.startsWith('project-') ? id.slice(8) : tab.id);
    };
    renderChats(tab);
  }
  return { render, picker, bindPicker, onboarding, toggleSidebar };
})();
