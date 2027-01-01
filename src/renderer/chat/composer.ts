(() => {
  function create({ input, form, key, context, changed, menu, icon, commands, previewImage }: ChatComposerOptions): ChatComposer {
    const drafts = new Map<string, ChatAttachment[]>(); let loading = 0, request = 0, timer: TimerId | undefined, picker: HTMLDivElement | null | undefined;
    const chips = document.createElement('div'); chips.className = 'chat-context'; chips.setAttribute('aria-label', 'Attached context'); const contextHost = form.querySelector('#fluidChatContext'); if (contextHost) contextHost.append(chips); else input.before(chips);
    const fileInput = document.createElement('input'); fileInput.type = 'file'; fileInput.multiple = true; fileInput.hidden = true; form.append(fileInput);
    const attach = document.createElement('button'); attach.type = 'button'; attach.id = 'nativeChatAttach'; attach.innerHTML = icon('IconPlusMedium', 16); attach.setAttribute('aria-label', 'Add files and context'); attach.setAttribute('aria-haspopup', 'menu');
    form.querySelector('.native-chat-settings')!.prepend(attach);
    const importStatus = document.createElement('div'); importStatus.className = 'chat-import-status'; importStatus.setAttribute('role', 'status'); form.before(importStatus);
    const files = () => drafts.get(key()) || [];
    function refresh() {
      if (window.RadialFluidChat) {
        const owner = key();
        // The chat panel is only up for a project or Home's folder (nativeChat's refresh()
        // skips a context without one), so its composer's context has a repoDir.
        window.RadialFluidChat.attachments(chips, { items: files(), repoDir: context().repoDir!, preview: previewImage,
          remove: item => { if (key() !== owner) return; drafts.set(owner, files().filter(file => file.path !== item.path)); refresh(); changed(); input.focus(); },
        });
        importStatus.textContent = loading ? 'Adding files…' : '';
        return;
      }
      chips.replaceChildren();
      for (const item of files()) {
        const chip = document.createElement('span'); chip.className = 'chat-context-chip'; chip.title = item.path;
        const label = document.createElement('span'); label.textContent = item.name;
        const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Remove ' + item.name);
        remove.onclick = () => { drafts.set(key(), files().filter(file => file.path !== item.path)); refresh(); changed(); input.focus(); };
        chip.append(label, remove); chips.append(chip);
      }
      importStatus.textContent = loading ? 'Adding files…' : '';
    }
    function add(item: ChatAttachment, targetKey: string): void { const list = drafts.get(targetKey) || []; if (!list.some(file => file.path === item.path)) { if (list.length >= 10) throw new Error('Attach up to 10 files per message.'); drafts.set(targetKey, [...list, item]); } }
    async function importFiles(list: File[]): Promise<void> {
      if (input.readOnly) return;
      const targetKey = key(); loading++; refresh(); changed();
      try {
        for (const file of list) {
          if (!file.size || file.size > 20 * 1024 * 1024) throw new Error('Each attachment must be between 1 byte and 20 MB.');
          if ((drafts.get(targetKey) || []).length >= 10) throw new Error('Attach up to 10 files per message.');
          const item = await window.radial.nativeChatAttach({ name: file.name || 'Screenshot.png', bytes: new Uint8Array(await file.arrayBuffer()) });
          add(item, targetKey);
        }
      } catch (error) { changed((error as Error).message); }
      finally { loading--; refresh(); changed(); }
    }
    let activeIndex = 0, pendingMention = false;
    let mentionEnd: number | undefined;
    function closePicker() {
      mentionEnd = undefined;
      pendingMention = false;
      clearTimeout(timer);
      request++;
      if (!picker) return;
      picker.remove(); picker = null;
      input.removeAttribute('aria-expanded');
      input.removeAttribute('aria-controls');
      input.removeAttribute('aria-activedescendant');
    }
    function highlight(index: number) {
      const options = picker?.querySelectorAll('button');
      if (!options?.length) return;
      options[activeIndex]?.setAttribute('aria-selected', 'false');
      activeIndex = (index + options.length) % options.length;
      const option = options[activeIndex];
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    }
    function showChoices<T extends { name: string; icon?: string; detail?: string }>(items: T[], select: (item: T) => void, title: string): void {
      closePicker();
      picker = document.createElement('div');
      picker.id = 'nativeChatContextPicker'; picker.className = 'chat-context-picker';
      picker.setAttribute('role', 'listbox'); picker.setAttribute('aria-label', title);
      const heading = document.createElement('div');
      heading.className = 'chat-picker-heading'; heading.textContent = title;
      picker.append(heading);
      input.setAttribute('aria-controls', picker.id); input.setAttribute('aria-expanded', 'true');
      for (const [index, item] of items.entries()) {
        const button = document.createElement('button');
        button.id = 'chat-choice-' + index;
        button.type = 'button'; button.tabIndex = -1; button.title = item.name;
        button.setAttribute('role', 'option'); button.setAttribute('aria-selected', 'false');
        const label = document.createElement('span');
        if (item.detail) {
          label.className = 'chat-command-name';
          label.textContent = '/' + item.name;
          const detail = document.createElement('span'); detail.className = 'chat-command-detail';
          detail.textContent = item.detail; button.title = label.textContent + ' · ' + item.detail;
          button.append(label, detail);
        } else {
          button.innerHTML = icon(item.icon || 'IconPageText', 15);
          label.textContent = item.name; button.append(label);
        }
        button.onpointerdown = event => event.preventDefault();
        button.onclick = () => { closePicker(); input.focus(); select(item); };
        picker.append(button);
      }
      if (!items.length) heading.textContent = 'No matching project files. Press Esc to dismiss.';
      form.append(picker);
      highlight(0);
    }
    async function showFiles(mention?: { start: number; end: number; query: string }) {
      const seq = ++request, targetKey = key(), repo = context().repoDir;
      try {
        const items = await window.radial.nativeChatFiles(repo!, mention?.query || '');
        if (seq !== request || key() !== targetKey || input.readOnly || input.disabled) return;
        input.focus();
        showChoices(items, item => {
          try {
            add(item, targetKey);
            if (mention) input.setRangeText('', mention.start, mention.end, 'end');
            refresh(); changed();
          } catch (error) { changed((error as Error).message); }
        }, 'Project files');
        mentionEnd = mention?.end;
      } catch (error) { if (seq === request) changed((error as Error).message); }
      finally { if (seq === request) pendingMention = false; }
    }
    attach.onclick = () => menu(attach, [
      { label: 'Attach files', action: () => fileInput.click() },
      { label: 'Reference project file', action: () => showFiles() },
      ...commands().filter(item => item.name === 'help').map(item => ({ label: 'Chat capabilities', action: item.action })),
    ]);
    fileInput.onchange = () => { importFiles([...fileInput.files!]); fileInput.value = ''; };
    input.addEventListener('paste', event => { const files = [...(event.clipboardData?.files || [])]; if (files.length) { event.preventDefault(); importFiles(files); } });
    form.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); form.classList.add('chat-dragover'); } });
    form.addEventListener('dragleave', event => { if (!form.contains(event.relatedTarget as Node | null)) form.classList.remove('chat-dragover'); });
    form.addEventListener('drop', event => { form.classList.remove('chat-dragover'); if (event.dataTransfer?.files.length) { event.preventDefault(); event.stopPropagation(); importFiles([...event.dataTransfer.files]); } });
    function chooseCommand(item: ChatCommand) {
      closePicker();
      input.value = '';
      changed();
      item.action();
    }
    // The send button and Enter after dismissing the picker both submit
    // directly. Only complete, standalone commands belong to the editor.
    function runCommand() {
      const text = input.value.trim();
      if (!text.startsWith('/')) return false;
      const query = text.slice(1).toLowerCase();
      const item = commands().find(item => query === item.name || item.aliases?.includes(query));
      if (!item) return false;
      chooseCommand(item);
      return true;
    }
    // Invalidate the previous result immediately, including during debounce.
    input.addEventListener('input', event => {
      closePicker();
      if ((event as InputEvent).isComposing || input.selectionStart !== input.selectionEnd) return;
      const end = input.selectionStart;
      const mention = input.value.slice(0, end).match(/(?:^|\s)@([^\n@]*)$/);
      if (mention) {
        mentionEnd = end;
        pendingMention = true;
        const query = mention[1];
        timer = setTimeout(() => showFiles({ start: end - query.length - 1, end, query }), 120);
      } else if (/^\/[\w ]*$/.test(input.value)) {
        const query = input.value.slice(1).toLowerCase();
        const matches = commands().filter(item => !item.hidden).flatMap(item => {
          const name = [item.name, ...(item.aliases || [])].find(name => name.startsWith(query));
          return name ? [{ ...item, name }] : [];
        }).sort((a, b) => Number(b.name === query) - Number(a.name === query));
        if (matches.length) showChoices(matches, chooseCommand, 'Chat commands');
      }
    });
    // Once the caret leaves the query, Enter must not attach a stale
    // result or delete the text at the old position.
    input.addEventListener('selectionchange', () => {
      if (mentionEnd !== undefined && (input.selectionStart !== mentionEnd || input.selectionEnd !== mentionEnd)) closePicker();
    });
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      // Enter during a lookup must never send the unfinished @query.
      if (pendingMention && (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey))) {
        if (event.key === 'Escape') closePicker();
        event.preventDefault(); event.stopImmediatePropagation(); return;
      }
      if (!picker || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      const choice = picker.querySelector<HTMLButtonElement>('[aria-selected="true"]');
      if (event.key === 'Escape') closePicker();
      else if (choice && event.key === 'ArrowDown') highlight(activeIndex + 1);
      else if (choice && event.key === 'ArrowUp') highlight(activeIndex - 1);
      // Consume Enter even with no matches. Escape dismisses the picker.
      else if (event.key === 'Enter' || (choice && event.key === 'Tab')) choice?.click();
      else return;
      event.preventDefault(); event.stopImmediatePropagation();
    }, true);
    document.addEventListener('focusin', event => {
      if (event.target !== input && event.target !== attach && !picker?.contains(event.target as Node)) closePicker();
    });
    document.addEventListener('pointerdown', event => {
      if (!picker?.contains(event.target as Node) && event.target !== attach) closePicker();
    });
    return { files, refresh, closePicker, runCommand, clear: target => { drafts.delete(target); refresh(); }, busy: () => loading > 0, restore: (list, target = key()) => { drafts.set(target, list); refresh(); } };
  }
  window.RadialChatComposer = { create };
})();
