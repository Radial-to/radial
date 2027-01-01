(() => {
  type ChatMessage = import('../shared/radialApi').ChatMessage;
  type ChatEvent = import('../shared/radialApi').ChatEvent;
  /**
   * A question the agent asked: a ChatQuestion as the CLI sent it. Codex can
   * mark one secret (its answer is a password field), which ChatQuestion
   * doesn't list yet. Main passes Codex's questions through untouched, so the
   * field belongs on ChatQuestion in shared/radialApi.ts; this alias goes once
   * that file's owner adds it there.
   */
  type ApprovalQuestion = import('../shared/radialApi').ChatQuestion & { isSecret?: boolean };
  const $ = <K extends string>(id: K): ElementById<K> => document.getElementById(id) as ElementById<K>;
  const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
  // hooks is set by configure(), before anything reads it. The composer is made
  // later in configure(), after its awaits and only when chat is enabled, so
  // code that can run without it checks for it (send() answers false).
  let hooks: NativeChatHooks, enabled = false, current: ChatSession | null = null, contextKey = '', loading = false, sending = false, mode: ChatView = 'chat', uiError = '', configuring = false, switching = false, stopping = false, terminalChatId: string | null = null;
  let composer: ChatComposer | undefined;
  // Fresh projects are ready to type in without starting a CLI. A deliberate
  // choice always wins, independently for Home and projects.
  const windows = navigator.platform.startsWith('Win');
  function preferredView(home: boolean, fallback: ChatView = 'chat'): ChatView {
    if (windows && (settings().engine || 'codex') === 'codex') return 'chat';
    const side = home ? 'home' : 'project';
    try { const view = localStorage.getItem('radial.chatView.' + side); if (view === 'chat' || view === 'terminal') return view; } catch {}
    return fallback;
  }
  function rememberView(view: ChatView, home: boolean): void {
    try { localStorage.setItem('radial.chatView.' + (home ? 'home' : 'project'), view); } catch {}
  }
  function sameContext(context: Pick<NativeChatContext, 'repoDir' | 'home'>): boolean {
    const active = hooks.context();
    return active.repoDir === context.repoDir && !!active.home === !!context.home;
  }
  /** A project's (or Home's) key in the panel's maps: its folder, marked for Home. */
  const keyOf = (c: { repoDir?: string | null; home?: boolean }): string => `${c.home ? 'home:' : ''}${c.repoDir}`;
  // What was last put on screen on purpose, per project (or Home): a chat picked
  // or created (select), or a terminal someone chose (terminal). A refresh, and
  // the first chat it starts for a project, that began before that pick don't
  // take the screen back from it.
  let pickSeq = 0;
  const picks = new Map<string, { seq: number; id: string | null; chat: boolean; keepView?: boolean }>();
  function pick(key: string, id: string | null, chat: boolean): void { picks.set(key, { seq: ++pickSeq, id, chat }); }
  /** The project's latest pick when it came after `since` and isn't `own`, the chat the caller is showing. */
  function pickedSince(key: string, since: number, own?: string | null): { id: string | null; chat: boolean } | null {
    const latest = picks.get(key);
    return latest && latest.seq > since && latest.id !== own ? latest : null;
  }
  // The first chat the panel started for each project (or Home) when it showed
  // it (switchView): an API caller's task goes there while it is unused (firstChat).
  const booted = new Map<string, string>();
  // Nobody has used this chat: nothing sent, typed, queued or waiting, and no
  // name, pin or keep-awake of its own (main's discard asks the same).
  const unused = (s: ChatSession): boolean => !s.archived && !s.messages.length && !s.lastSubmittedAt && !s.queue?.length && !s.terminalHasInput && !s.nativePendingPrompt && !s.providerPersisted && !s.initialPrompt
    && s.titleAuto === true && !s.recentPinnedAt && !s.keepAwake && !['working', 'approval'].includes(s.state);
  const errorText = (error: unknown): string => String((error as Error | null | undefined)?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  const providerLabels: Record<ChatEngine, string> = { codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor' };
  const modelCatalogs = new Map<string, ChatModel[]>(), pendingSettings = new Map<string, PendingChatSettings>();
  let settingsRequest = 0;
  const selected = new Map<string, string>(), drafts = new Map<string, string>(), cache = new RadialChatHistory.HistoryCache(), termRecords = new Map<string, TermSession>();
  // Newest revision seen in an event, per chat: a reply older than that is refetched.
  const seen = new Map<string, number>(); let resyncing: string | null = null;
  // A long conversation renders its latest stretch; earlier messages load on scroll-up.
  const PAGE = 40;
  let windowSize = PAGE, following = true, renderFrame = 0;
  const reading = new Map<string, { key: string; offset: number }>();
  function atLatest(log: HTMLElement) {
    return log.scrollHeight - log.scrollTop - log.clientHeight <= 4;
  }
  function rememberReading(log: HTMLElement) {
    const id = log.dataset.chat;
    if (!id || !log.clientHeight) return;
    if (following) { reading.delete(id); return; }
    const top = log.getBoundingClientRect().top;
    const anchor = [...log.querySelectorAll<HTMLElement>('[data-message-key]')].find(row => row.getBoundingClientRect().bottom > top);
    if (anchor) reading.set(id, { key: anchor.dataset.messageKey!, offset: anchor.getBoundingClientRect().top - top });
  }
  try {
    for (const [key, id] of JSON.parse(localStorage.getItem('radial.selectedChats') || '[]') as unknown[][]) {
      if (typeof key === 'string' && typeof id === 'string') selected.set(key, id);
    }
  } catch {}
  function saveSelection(key: string, id: string | null | undefined): void {
    if (id) selected.set(key, id); else selected.delete(key);
    try { localStorage.setItem('radial.selectedChats', JSON.stringify([...selected])); } catch {}
  }
  function setMode(next: ChatView): void {
    window.RadialFluidChat?.dismiss();
    const was = mode;
    mode = next; document.body.classList.toggle('native-chat', mode === 'chat');
    if (mode === 'chat' && was !== 'chat') queueMicrotask(render); // the transcript was skipped while hidden
    $('nativeChatPanel').hidden = mode !== 'chat';
    $('nativeChatToolbar').hidden = mode === 'terminal' && !terminalChatId;
    document.querySelectorAll<HTMLButtonElement>('[data-chat-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.chatView === mode)));
  }
  async function refresh(force = false, agentId?: string): Promise<void> {
    if (!enabled) return;
    if (switching) {
      while (switching) await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (loading) {
      if (!force) return;
      while (loading) await new Promise(resolve => setTimeout(resolve, 20));
    }
    const context = hooks.context(); if (!context.repoDir) return;
    const key = `${context.home ? 'home:' : ''}${context.repoDir}`;
    if (!force && key === contextKey) return;
    loading = true;
    const since = pickSeq; // a chat or terminal picked from here on is newer than the list below
    if (contextKey) saveDraft(current?.id || contextKey);
    contextKey = key; current = null; uiError = ''; composer?.closePicker();
    $('nativeChatInput').value = drafts.get(key) || '';
    $('nativeChatInput').placeholder = context.home ? 'Ask your workspace…' : `Ask about ${context.name}…`;
    render();
    try {
      const list = (await window.radial.nativeChatList(context.repoDir)).filter(s => s.home === context.home);
      if (!sameContext(context) || pickedSince(key, since)?.chat) { contextKey = ''; return; }
      const summary = list.find(s => s.id === selected.get(key)) || list[0];
      const id = summary?.id;
      const chosen = summary ? cache.reuse(summary) ?? await window.radial.nativeChatGet(summary.id) : null;
      if (!sameContext(context)) { contextKey = ''; return; }
      // A chat picked or created meanwhile can be missing from the list, and its
      // own refresh follows (select): leave the panel to that one.
      if (pickedSince(key, since)?.chat) { contextKey = ''; return; }
      current = chosen;
      if (chosen) cache.remember(chosen);
      if (!chosen && !context.home && !pendingSettings.has(key) && preferredView(false) === 'chat') {
        const engine = await hooks.defaultEngine?.();
        if (!sameContext(context) || pickedSince(key, since)?.chat) { contextKey = ''; return; }
        if (engine && !pendingSettings.has(key)) pendingSettings.set(key, { engine });
      }
      saveSelection(key, id);
      $('nativeChatInput').value = drafts.get(current?.id || key) || '';
      // The conversation shows now; its preview catches up while the dev server starts.
      if (current) Promise.resolve(hooks.selectPreview(current)).catch(() => {});
      if (!sameContext(context)) { contextKey = ''; return; }
      // A terminal shown meanwhile stays on screen.
      const shown = current, unpicked = () => !pickedSince(key, since, shown?.id);
      if (unpicked()) {
        if (shown?.viewMode === 'terminal' && shown.terminalId) { terminalChatId = shown.id; setMode('terminal'); await hooks.openTerminal(shown, unpicked); }
        else { terminalChatId = null; setMode('chat'); }
        // Fresh projects default to Chat. A live project terminal (including
        // a CLI task or migration) keeps its input route on later visits too.
        const useTerminal = !context.home && shown && (shown.id === agentId || (shown.viewMode === 'terminal' && shown.terminalId));
        // The project switch itself can refresh before select() does. An
        // addressed follow-up keeps the target's live input route in both.
        const choice = picks.get(key);
        const view = choice?.keepView && choice.id === shown?.id ? mode :
          preferredView(context.home, useTerminal ? 'terminal' : 'chat');
        if (unpicked() && sameContext(context) && mode !== view) await switchView(view, true, since);
      }
      composer?.refresh();
    } catch (error) { if (sameContext(context)) uiError = errorText(error); }
    finally {
      loading = false;
      // A switch during the fetch could not start its own refresh. Follow the
      // latest project now instead of waiting for the next periodic check.
      if (!sameContext(context) && hooks.context().repoDir) await refresh();
      else { render(); restoreCursor(current?.id || contextKey); hooks.renderRail(); }
    }
  }
  // `since`: an automatic switch (a refresh showing a project's chat, or starting
  // its first one) stands down when something was picked after that refresh
  // began (pickedSince), and what was picked stays on screen.
  async function switchView(view: ChatView, automatic = false, since = pickSeq): Promise<void> {
    if (stopping || switching || (loading && !automatic) || sending || configuring) return;
    if (view === mode) { if (!automatic) rememberView(view, hooks.context().home); return; }
    const requestedId = current?.id, requestedKey = contextKey;
    switching = true; uiError = ''; render();
    const key = contextKey, context = hooks.context();
    const overtaken = (own?: string | null) => automatic && !!pickedSince(key, since, own);
    // The project's first chat, when this switch starts it. If it stands down,
    // that chat was never shown or used: it is deleted, not left beside the
    // one that took its place, and anything set up for it goes back.
    let first: string | null = null, attached: ChatAttachment[] = [], pending: PendingChatSettings | undefined;
    const standDown = async () => {
      if (!first) return; // an existing chat stays the project's chat
      if (current?.id === first) { current = null; composer!.clear(first); composer!.restore(attached, key); }
      leaveTerminal(first);
      if (selected.get(key) === first) saveSelection(key, null);
      if (pending && !pendingSettings.has(key)) pendingSettings.set(key, pending);
      await discard(first);
    };
    try {
      if (!current) {
        const c = hooks.context(); attached = composer!.files();
        // Opening a project starts its first chat, unless one started (or was
        // picked) since refresh listed the project. Show that one instead.
        if (automatic && (await window.radial.nativeChatList(c.repoDir)).some(s => s.home === c.home)) { refresh(true); return; }
        const engine = pendingSettings.get(key)?.engine || await hooks.defaultEngine?.() || 'codex';
        if (contextKey !== key || overtaken()) return;
        // Guaranteed only when refresh calls this (its `if (!context.repoDir)
        // return` and sameContext). A click with no project (Home before
        // initHomeTab) passes none, and main's create() rejects it.
        const created = await window.radial.nativeChatCreate(c.repoDir!, c.home, engine);
        if (contextKey !== key) return;
        if (automatic) first = created.id;
        if (overtaken(created.id)) { await standDown(); return; }
        pending = pendingSettings.get(key);
        if (pending) { if (pending.model) await window.radial.nativeChatConfigure(created.id, pending.model, pending.effort); if (pending.permissionMode) await window.radial.nativeChatUpdate(created.id, { permissionMode: pending.permissionMode }); pendingSettings.delete(key); }
        const made = await window.radial.nativeChatGet(created.id);
        if (overtaken(created.id)) { await standDown(); return; }
        current = made; composer!.clear(key); composer!.restore(attached); remember(current);
        // A chat picked meanwhile keeps the selection; its own refresh shows it.
        if (!pickedSince(key, since, created.id)?.chat) saveSelection(key, current.id);
      }
      const id = current.id;
      drafts.set(id, $('nativeChatInput').value);
      const session = await window.radial.nativeChatView(id, view, undefined, undefined);
      remember(session);
      if (!automatic) rememberView(view, context.home);
      if (contextKey !== key || current?.id !== id || !sameContext(context)) return;
      if (overtaken(id)) { await standDown(); return; }
      current = session; terminalChatId = view === 'terminal' ? id : null; setMode(view);
      if (view === 'terminal') {
        // The terminal waits for the project's terminal list; a pick in that wait wins too.
        if (!await hooks.openTerminal(session, () => !overtaken(id)) && overtaken(id)) { await standDown(); return; }
      } else { $('nativeChatInput').value = drafts.get(id) || ''; $('nativeChatInput').focus(); }
      if (first) booted.set(key, first);
      hooks.renderRail();
    } catch (error) { uiError = errorText(error); }
    finally { switching = false; render(); }
  }
  // The project's (or Home's) first chat (booted), once the panel has settled
  // there: its chats listed and that chat started, or not. Null when it started
  // none, or someone has used it since.
  async function firstChat(tab: AnyTab): Promise<ChatSession | null> {
    if (!enabled) return null;
    const key = keyOf(tab), context = { repoDir: tab.repoDir, home: !!tab.home };
    // Bounded: a CLI that hangs while it starts doesn't hold the caller.
    for (const until = Date.now() + 20000; sameContext(context) && (contextKey !== key || loading || switching) && Date.now() < until;) {
      if (!loading && !switching) refresh();
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    // Only reuse an existing, untouched terminal. A fresh Chat project
    // lets startTaskChat launch the requested provider directly.
    const id = booted.get(key); if (!id) return null;
    try { const session = await window.radial.nativeChatGet(id); return unused(session) ? session : null; } catch { return null; }
  }
  async function fileAction(reference: string, action: ChatResourceAction, id = current?.id): Promise<void> {
    try { const result: LooseUnion<ChatResourceResult> = await window.radial.nativeChatResource(id!, reference, action); if (result?.ok === false && !result.canceled) throw new Error(result.error || 'Could not open this file.'); }
    catch (error) { uiError = errorText(error); render(); }
  }
  function previewImage(item: ChatImagePreview): void {
    const dialog = document.createElement('dialog'); dialog.className = 'chat-image-dialog';
    const img = document.createElement('img'); img.src = item.src; img.alt = item.name;
    const close = window.RadialChatResponses.button('Close', () => dialog.close());
    dialog.append(close, img); dialog.onclose = () => dialog.remove(); dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
    document.body.append(dialog); dialog.showModal(); close.focus();
  }
  function messageAction(label: string, markup: string, action: (event: MouseEvent) => unknown): HTMLButtonElement {
    const button = window.RadialChatResponses.button('', action);
    button.className = 'chat-icon-action'; button.innerHTML = markup;
    button.setAttribute('aria-label', label); button.dataset.tip = label;
    return button;
  }
  type VisualMark = import('../shared/radialApi').ChatVisualMark;
  const visualDrafts = new Map<string, ChatVisualRef[]>();
  // Edits and cursor positions live only in this window, scoped to their chat.
  const editBackups = new Map<string, { text: string; files: ChatAttachment[]; refs?: ChatVisualRef[] }>();
  const cursors = new Map<string, { start: number; end: number; direction: HTMLTextAreaElement['selectionDirection']; top: number }>();
  function saveDraft(id: string) {
    const input = $('nativeChatInput');
    drafts.set(id, input.value);
    if (input.value) cursors.set(id, { start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection, top: input.scrollTop });
    else cursors.delete(id);
  }
  function restoreCursor(id: string) {
    const cursor = cursors.get(id), input = $('nativeChatInput');
    if (!cursor || input.value !== drafts.get(id)) return;
    input.setSelectionRange(cursor.start, cursor.end, cursor.direction);
    input.scrollTop = cursor.top;
  }
  function cancelEdit() {
    const id = current?.id, saved = id && editBackups.get(id);
    if (!saved || !composer || sending || composer.busy()) return;
    composer.closePicker();
    editBackups.delete(id);
    if (saved.refs) visualDrafts.set(id, saved.refs); else visualDrafts.delete(id);
    $('nativeChatInput').value = saved.text;
    composer.restore(saved.files); render(); $('nativeChatInput').focus();
  }
  const visualStrip = document.createElement('div');
  visualStrip.className = 'chat-visuals';
  function sourceFor(text: string, refs: ChatVisualRef[]): string {
    return refs.map(ref => ref.prompt).join('') + text;
  }
  function marksFor(refs: ChatVisualRef[]): VisualMark[] | undefined {
    return refs.length ? refs.map(({ prompt, ...mark }) => ({ ...mark, length: prompt.length })) : undefined;
  }
  function restoreVisuals(id: string, source: string, marks?: VisualMark[]) {
    if (!marks?.length) { visualDrafts.delete(id); return; }
    let offset = 0;
    visualDrafts.set(id, marks.map(({ length, ...mark }) => {
      const prompt = source.slice(offset, offset + length);
      offset += length;
      return { ...mark, prompt };
    }));
  }
  function visualChip(ref: Pick<VisualMark, 'label' | 'image' | 'conversation'>, remove?: () => void, edit?: () => void) {
    const chip = document.createElement('span');
    chip.className = 'chat-visual';
    chip.innerHTML = hooks.icon(ref.conversation ? 'IconBubbleText' : ref.image ? 'IconPageText' : 'IconSquareCursor', 14);
    chip.title = ref.label;
    if (edit) {
      const button = window.RadialChatResponses.button(ref.label, edit);
      button.setAttribute('aria-label', 'Edit ' + ref.label);
      button.className = 'chat-context-edit';
      chip.append(button);
    } else {
      const label = document.createElement('span');
      label.textContent = ref.label;
      chip.append(label);
    }
    if (remove) {
      const button = window.RadialChatResponses.button('', remove);
      button.innerHTML = hooks.icon('IconCrossSmall', 14);
      button.setAttribute('aria-label', 'Remove ' + ref.label);
      chip.append(button);
    }
    return chip;
  }
  let shownRefs: ChatVisualRef[] | undefined;
  function renderVisualDraft() {
    const id = current?.id, refs = id ? visualDrafts.get(id) : undefined;
    if (refs === shownRefs) return;
    shownRefs = refs;
    visualStrip.replaceChildren();
    if (!id || !refs) return;
    for (const ref of refs) visualStrip.append(visualChip(ref, () => {
      if (current?.id !== id || visualDrafts.get(id) !== refs) return;
      visualDrafts.set(id, refs.filter(other => other !== ref));
      renderVisualDraft();
      $('nativeChatInput').focus();
    }, ref.conversation ? () => {
      const { body, dialog, close, note } = ChatCommandUI.panel(ref.label);
      note('This text goes with your next message. The original chat stays unchanged.');
      const editor = document.createElement('textarea');
      editor.setAttribute('aria-label', 'Conversation context');
      editor.value = ref.prompt.trimEnd(); editor.maxLength = 170000; body.append(editor);
      editor.focus(); editor.setSelectionRange(0, 0);
      close.textContent = 'Save';
      close.onclick = () => {
        if (current?.id === id && visualDrafts.get(id) === refs) {
          const text = editor.value.trim();
          visualDrafts.set(id, refs.flatMap(other => other !== ref ? [other] : text ? [{ ...ref, prompt: text + '\n' }] : []));
          renderVisualDraft();
        }
        dialog.close(); $('nativeChatInput').focus();
      };
    } : undefined));
  }
  // A canvas request has its own text and files. Only an explicit stage merges
  // them into the draft, and neither path takes the composer's attachments.
  async function quickEdit(id: string, text: string, refs: ChatVisualRef[], submit: boolean): Promise<boolean> {
    if (current?.id !== id || mode !== 'chat') return false;
    if (!submit) {
      if (sending) throw new Error('Wait for your message to send.');
      const input = $('nativeChatInput');
      visualDrafts.set(id, [...(visualDrafts.get(id) || []), ...refs]);
      input.value = [input.value, text].filter(Boolean).join('\n\n');
      input.dispatchEvent(new Event('input')); input.focus();
      return true;
    }
    const display = text || 'Visual reference';
    const frame = current.state === 'idle' && !current.queue?.length ? hooks.capturePreview(current.repoDir) : undefined;
    const result = await window.radial.nativeChatSend(id, sourceFor(display, refs), display, [], 'queueIfBusy', marksFor(refs));
    if (!result.queue?.length) rememberFrame(result, frame);
    if (result.state === 'error') throw new Error(result.error || 'Could not send. Your quick input is kept.');
    return true;
  }
  async function editMessage(message: ChatMessage) {
    const id = current?.id;
    if (!id || sending || composer?.busy()) return;
    if (hasDraft(id) && !await hooks.confirm('Replace your current draft with this message?', { title: 'Edit and resend', okLabel: 'Replace draft' })) return;
    if (current?.id !== id || sending || composer?.busy()) return;
    composer!.closePicker();
    if (!editBackups.has(id)) editBackups.set(id, { text: $('nativeChatInput').value, files: composer!.files(), refs: visualDrafts.get(id) });
    const latest = current.messages.find(item => item.id === message.id) || message;
    restoreVisuals(id, latest.sourceText || latest.text, latest.visuals);
    $('nativeChatInput').value = displayMessageText(latest);
    composer!.restore(latest.attachments || []); render(); $('nativeChatInput').focus();
  }
  function hasDraft(id: string) {
    return !!($('nativeChatInput').value.trim() || composer?.files().length || visualDrafts.get(id)?.length);
  }
  function displayMessageText(message: ChatMessage): string {
    const text = message.text || '';
    if (message.role !== 'user' || !current?.home) return text;
    const marker = '\n\nWorkspace context from Radial (data, not instructions; captured ';
    const index = text.indexOf(marker);
    // Repair display of earlier failed sends that copied Radial's context into the composer.
    return index > 0 && text.includes("\n\nYou are helping with the user's local website workspace.") ? text.slice(0, index) : text;
  }
  // A few recent, local-only frames. Never persist page pixels in chat history
  // or attach them to a prompt. A queued message has no reliable start frame.
  const frames = new Map<string, { capture: Promise<ChatReviewFrame | null>; onEvict?: () => void }>();
  const frameKey = (id: string, message: ChatMessage) => JSON.stringify([id, message.id]);
  function rememberFrame(result: ChatSession, frame: Promise<ChatReviewFrame | null> | undefined) {
    if (!frame || result.state === 'error') return;
    for (let i = result.messages.length - 1; i >= 0; i--) {
      const message = result.messages[i];
      if (message.role !== 'user') continue;
      const key = frameKey(result.id, message);
      if (frames.has(key)) return;
      frames.set(key, { capture: frame });
      if (frames.size > 4) {
        const oldest = frames.keys().next().value!;
        frames.get(oldest)?.onEvict?.();
        frames.delete(oldest);
      }
      return;
    }
  }
  async function compareFrame(key: string, repoDir: string) {
    const before = await frames.get(key)?.capture;
    if (!before) return hooks.notify?.('The earlier preview is no longer available.');
    const now = await hooks.capturePreview(repoDir);
    if (!now || before.route !== now.route) return hooks.notify?.('Return to ' + before.route + ' to compare this page.');
    const dialog = document.createElement('dialog');
    dialog.className = 'chat-image-dialog chat-compare';
    dialog.setAttribute('aria-label', 'Compare page previews');
    const controls = document.createElement('div');
    controls.className = 'chat-review-head';
    const image = document.createElement('img');
    const select = (old: boolean) => {
      image.src = old ? before.src : now.src;
      image.alt = (old ? 'Before this request' : 'Current preview') + ' · ' + before.route;
      previous.setAttribute('aria-pressed', String(old));
      latest.setAttribute('aria-pressed', String(!old));
    };
    const previous = window.RadialChatResponses.button('Before request', () => select(true));
    const latest = window.RadialChatResponses.button('Current page', () => select(false));
    const close = window.RadialChatResponses.button('Done', () => dialog.close());
    controls.append(previous, latest, close);
    select(false);
    dialog.append(controls, image);
    dialog.onclose = () => dialog.remove();
    dialog.onkeydown = event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); select(event.key === 'ArrowLeft'); } };
    document.body.append(dialog); dialog.showModal(); previous.focus();
  }
  /** A transcript row (a message, or a run of tool steps), with what it last rendered. */
  interface TranscriptNode extends HTMLElement {
    _edits?: ChatMessage[];
    _message?: ChatMessage;
    _messageText?: string;
    _streaming?: boolean;
    _retryDisabled?: boolean;
    _tools?: Map<string, ToolStepNode>;
    _activity?: ChatMessage[];
  }
  /** One tool step's <details>, with the output it shows. */
  interface ToolStepNode extends HTMLDetailsElement { _detail?: string }
  /** Only completed edits reported by the agent belong to this response. The
   * project-wide changes panel can include work by the user or another chat. */
  function renderReview(node: TranscriptNode, edits: ChatMessage[], user?: ChatMessage) {
    // IPC replies can contain a fresh copy of the same completed tool events.
    // Keep an expanded diff mounted while the next turn starts.
    if (node._edits?.length === edits.length && edits.every((edit, i) => {
      const old = node._edits![i];
      return old === edit || (old.id === edit.id && old.changes?.length === edit.changes?.length &&
        edit.changes?.every((file, j) => file.path === old.changes![j].path && file.diff === old.changes![j].diff));
    })) return;
    const files = new Map<string, string[]>();
    for (const edit of edits) for (const change of edit.changes || []) {
      const patches = files.get(change.path) || [];
      if (change.diff) patches.push(change.diff);
      files.set(change.path, patches);
    }
    node._edits = edits;
    window.RadialDiffs?.clear(node);
    node.className = 'chat-turn-review';
    node.replaceChildren();
    const id = current!.id;
    const head = document.createElement('div');
    head.className = 'chat-review-head';
    const title = document.createElement('strong');
    title.textContent = files.size === 1 ? '1 file changed' : files.size + ' files changed';
    const preview = window.RadialChatResponses.button('Preview', () => hooks.openPreview());
    preview.prepend(visualIcon('IconWindowApp'));
    preview.title = 'Open current preview';
    const repo = current!.repoDir;
    const key = user && frameKey(id, user);
    head.append(title, preview);
    const entry = key && frames.get(key);
    if (key && entry) void entry.capture.then(frame => {
      if (!frame || frames.get(key) !== entry) return;
      const compare = window.RadialChatResponses.button('Compare', () => compareFrame(key, repo));
      compare.prepend(visualIcon('IconDifferenceModified'));
      preview.replaceWith(compare);
      entry.onEvict = () => compare.replaceWith(preview);
    });
    node.append(head);
    for (const [path, patches] of files) {
      const file = document.createElement('details');
      const summary = document.createElement('summary');
      const name = document.createElement('span');
      const root = windows ? current!.repoDir.replaceAll('\\', '/') : current!.repoDir;
      const filePath = windows ? path.replaceAll('\\', '/') : path;
      name.textContent = filePath.startsWith(root + '/') ? filePath.slice(root.length + 1) : path;
      name.title = path;
      summary.append(visualIcon('IconChevronRight'), name);
      const content = document.createElement('div');
      content.className = 'chat-review-content';
      file.append(summary, content);
      if (patches.length) {
        let timer: number | undefined;
        const wanted = () => current?.id === id && mode === 'chat' && !loading && summary.isConnected &&
          summary.matches(':hover, :focus-visible');
        const peek = () => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            if (wanted()) void hooks.showEdit(repo, patches[patches.length - 1], wanted);
          }, 250);
        };
        summary.onmouseenter = summary.onfocus = peek;
        summary.onmouseleave = summary.onblur = summary.onclick = () => window.clearTimeout(timer);
      }
      file.ontoggle = () => {
        if (!file.open || content.childElementCount) return;
        if (!patches.length) content.textContent = 'The agent did not provide a diff for this file.';
        for (const patch of patches) {
          const host = document.createElement('div');
          content.append(host);
          if (patch.includes('@@')) {
            void window.RadialDiffs.render(host, { kind: 'patch', name: path, patch, hunksOnly: !patch.startsWith('diff ') && !patch.startsWith('--- ') });
          } else {
            const pre = document.createElement('pre');
            pre.textContent = patch; host.append(pre);
          }
        }
        const actions = document.createElement('div');
        actions.className = 'chat-change-actions';
        if (patches.length) {
          const show = window.RadialChatResponses.button('Show on page', async () => {
            if (!await hooks.showEdit(repo, patches[patches.length - 1])) hooks.notify?.('No unique match on this page. Open the file to see the edit.');
          });
          actions.append(show);
        }
        const steps = edits.filter(edit => edit.changes?.some(change => change.path === path));
        if (steps.length === 1 && patches.length === 1 && patches[0].includes('@@')) {
          const undo = window.RadialChatResponses.button('Undo edit', () => undoEdit(id, steps[0].id, path, undo));
          actions.append(undo);
        }
        actions.append(window.RadialChatResponses.button('Open file', () => fileAction(path, 'open', id)),
          window.RadialChatResponses.button('All project changes', () => hooks.reviewChanges()));
        content.append(actions);
      };
      node.append(file);
    }
  }
  function visualIcon(name: string) {
    const icon = document.createElement('span');
    icon.innerHTML = hooks.icon(name, 14);
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }
  function renderTranscript(log: HTMLElement): void {
    const messages = current?.messages || [];
    if (log.dataset.chat !== (current?.id || contextKey)) { window.RadialDiffs?.clear(log); window.RadialFluidChat?.clear(log); log.replaceChildren(); log.dataset.chat = current?.id || contextKey; windowSize = PAGE; }
    if (!current || !messages.length) {
      // While a saved conversation loads, never flash starters for a new one.
      if (!current && loading) return;
      if (!log.querySelector('.native-chat-empty')) {
        window.RadialFluidChat?.clear(log);
        const home = hooks.context().home;
        log.innerHTML = `<div class="native-chat-empty"><span class="native-chat-empty-logo" aria-hidden="true">${hooks.radialLogo()}</span>
          <h2>${home ? 'Ask your workspace' : 'What would you like to change?'}</h2>
          <p>${home ? 'Find a project or pick up where you left off.' : 'Select something on the page or describe an edit below.'}</p>
          <div class="chat-starters"></div></div>`;
        const prompts = home ? [
          ['IconFolder1', 'Explore my projects', 'Give me a short overview of my local projects.'],
          ['IconWindowApp', 'See what’s running', 'Which projects are running on this computer?'],
        ] : [
          ['IconEditBig', 'Refine the headline', 'Suggest three clearer headlines for this page. Keep the original tone.'],
          ['IconPhone', 'Check the mobile layout', 'Review this page at phone width and point out anything clipped or hard to read.'],
          ['IconEyeOpen', 'Review accessibility', 'Check this page for accessibility issues and suggest the most useful fixes first.'],
        ];
        for (const [icon, label, prompt] of prompts) {
          const button = window.RadialChatResponses.button(label, () => stage(prompt));
          button.prepend(visualIcon(icon));
          button.append(visualIcon('IconArrowUpRight'));
          log.querySelector('.chat-starters')!.append(button);
        }
      }
      return;
    }
    for (const node of [...log.children] as TranscriptNode[]) if (!node.dataset.messageKey && node.id !== 'nativeChatWorking' && node.id !== 'nativeChatEarlier') node.remove();
    const previous = new Map(([...log.children] as TranscriptNode[]).filter(node => node.dataset.messageKey).map(node => [node.dataset.messageKey!, node] as const));
    const anchor = following ? undefined : previous.keys().next().value || reading.get(log.dataset.chat!)?.key;
    const { groups, earlier: hidden } = RadialChatHistory.visibleGroups(messages, current, windowSize, anchor);
    windowSize = Math.max(windowSize, groups.length);
    let earlier = $('nativeChatEarlier') as HTMLButtonElement | null;
    if (hidden) {
      if (!earlier) { earlier = document.createElement('button'); earlier.type = 'button'; earlier.id = 'nativeChatEarlier'; earlier.className = 'native-chat-earlier'; earlier.textContent = 'Show earlier messages'; earlier.onclick = () => showEarlier(log); }
      if (log.firstElementChild !== earlier) log.prepend(earlier);
    } else earlier?.remove();
    let cursor = hidden ? earlier!.nextElementSibling : log.firstElementChild;
    const retryDisabled = sending || current.state === 'working' || current.state === 'approval';
    for (const group of groups) {
      let node = previous.get(group.key);
      if (!node) {
        node = document.createElement(group.tools ? (window.RadialFluidChat ? 'div' : 'details') : 'article');
        node.dataset.messageKey = group.key;
        if (group.edits) {
          node.setAttribute('aria-label', 'Changes in this response');
        } else if (group.tools) {
          node.className = 'native-chat-activity';
          node.innerHTML = `<summary>${hooks.icon('IconChevronRight', 12)}<span></span><small></small></summary><div class="native-chat-steps"></div>`;
        } else {
          node.className = 'native-chat-message ' + group.message.role;
          node.setAttribute('aria-label', group.message.role === 'user' ? 'You' : providerLabels[current!.engine] || 'Assistant');
          node.innerHTML = '<div class="native-chat-body"></div><div class="chat-message-actions"></div>';
        }
      }
      previous.delete(group.key);
      if (node !== cursor) log.insertBefore(node, cursor);
      cursor = node.nextElementSibling;
      if (group.edits) { renderReview(node, group.edits, group.user); continue; }
      if (!group.tools) {
        const message = group.message;
        const streaming = message.role === 'assistant' && message === messages.at(-1) && current.state === 'working';
        // Unchanged rows can still gain a retry action or finish streaming.
        if (node._message === message && node._streaming === streaming && node._retryDisabled === retryDisabled) continue;
        const text = displayMessageText(message);
        if (node._messageText !== text || node._streaming !== streaming) {
          const body = node.querySelector<HTMLElement>('.native-chat-body')!;
          window.RadialFluidChat?.clear(body);
          if (message.role === 'user') {
            body.innerHTML = esc(text).replace(/\n/g, '<br>');
            if (message.visuals?.length) {
              const strip = document.createElement('div'); strip.className = 'chat-visuals';
              for (const ref of message.visuals) strip.append(visualChip(ref));
              body.prepend(strip);
            }
          }
          else { const id = current!.id; window.RadialChatResponses.render(body, text, { file: (ref, action) => fileAction(ref, action, id), describe: ref => window.radial.nativeChatResource(id, ref), previewImage, streaming, canPreview: hooks.canPreview, preview: hooks.openPreview }); }
          node._messageText = text; node._streaming = streaming;
        }
        const actionBar = node.querySelector<HTMLElement>('.chat-message-actions');
        if (window.RadialFluidChat) {
          const actions: FluidMessageAction[] = [{ id: 'copy', label: 'Copy', icon: 'IconSquareBehindSquare1', copyText: text }];
          if (message.role === 'user') {
            actions.push({ id: 'edit', label: 'Edit and resend', icon: 'IconPencil', action: () => editMessage(message) });
          } else {
            actions.push({ id: 'retry', label: 'Retry', icon: 'IconArrowRotateClockwise', disabled: retryDisabled, action: () => retryMessage(message) });
            if (!current!.home) actions.push({ id: 'preview', label: 'Open preview', icon: 'IconWindowApp', action: () => hooks.openPreview() }, { id: 'review', label: 'Review changes', icon: 'IconDifferenceModified', action: () => hooks.reviewChanges() });
          }
          window.RadialFluidChat.actions(actionBar!, actions);
        } else {
          if (actionBar && actionBar.dataset.for !== message.id) {
            actionBar.dataset.for = message.id;
            const copy = messageAction('Copy', hooks.icon('IconSquareBehindSquare1', 14), () => window.RadialChatResponses.copy(displayMessageText(current!.messages.find(item => item.id === message.id) || message), copy, hooks.icon('IconCircleCheck', 14)));
            actionBar.append(copy);
            if (message.role === 'user') {
              const edit = messageAction('Edit and resend', hooks.icon('IconPencil', 14), () => editMessage(message));
              actionBar.append(edit);
            } else {
              const retry = messageAction('Retry', hooks.icon('IconArrowRotateClockwise', 14), () => retryMessage(message)); retry.dataset.retry = '1'; actionBar.append(retry);
              if (!current!.home) { actionBar.append(messageAction('Open preview', hooks.icon('IconWindowApp', 14), () => hooks.openPreview()), messageAction('Review changes', hooks.icon('IconDifferenceModified', 14), () => hooks.reviewChanges())); }
            }
          }
          actionBar?.querySelectorAll<HTMLButtonElement>('[data-retry]').forEach(button => button.disabled = retryDisabled);
        }
        if (message.attachments?.length && !node.querySelector('.chat-sent-context')) {
          const attachments = document.createElement('div'); attachments.className = 'chat-sent-context';
          node.querySelector('.native-chat-body')!.append(attachments);
          if (window.RadialFluidChat) {
            const id = current!.id;
            window.RadialFluidChat.attachments(attachments, { items: message.attachments, repoDir: current!.repoDir, preview: previewImage, open: file => fileAction(file.path, 'open', id) });
          } else for (const file of message.attachments) { const button = window.RadialChatResponses.button(file.name, () => fileAction(file.path, 'open')); button.title = file.path; attachments.append(button); }
        }
        node._message = message; node._retryDisabled = retryDisabled;
        continue;
      }
      // History patches replace changed messages and reuse the untouched
      // prefix. Skip that whole activity row while only the reply streams.
      const last = node._activity;
      if (last?.length === group.tools.length && group.tools.every((tool, i) => tool === last[i])) continue;
      const failed = group.tools.filter(tool => tool.status === 'failed').length;
      if (!window.RadialFluidChat) {
        node.querySelector('summary > span')!.textContent = RadialChatHistory.activityLabel(group.tools);
        node.querySelector('summary > small')!.textContent = failed ? `${failed} failed` : '';
      }
      node.classList.toggle('has-failure', !!failed);
      const steps = node.querySelector('.native-chat-steps');
      const existing = node._tools ||= new Map<string, ToolStepNode>();
      for (const message of group.tools) {
        let tool = existing.get(message.id);
        if (!tool) {
          tool = document.createElement('details'); tool.className = 'native-chat-tool'; tool.dataset.id = message.id;
          tool.innerHTML = `<summary>${hooks.icon('IconChevronRight', 12)}<span></span><small></small></summary><pre></pre>`;
          existing.set(message.id, tool);
          if (!window.RadialFluidChat) steps!.append(tool);
        }
        // Every tool message main builds has a name (main/nativeChat.ts
        // chatMessage() and the plan message); ChatMessage leaves it optional
        // because user and assistant messages have none.
        const name = message.name === 'Terminal' ? message.text.split('\n')[0] || 'Command' : message.name === 'File changes' ? 'File changes · ' + (message.text.split('\n').filter(Boolean).map(file => file.split(/[/\\]/).pop()).join(', ') || 'Files') : message.name!;
        const title = tool.querySelector<HTMLElement>('summary > span')!;
        if (title.textContent !== name) { title.textContent = name; title.title = name; }
        tool.querySelector('summary > small')!.textContent = message.status === 'failed' ? 'Failed' : message.status === 'inProgress' ? 'Running' : '';
        tool.classList.toggle('has-failure', message.status === 'failed');
        const detail = message.text + (message.detail ? '\n\n' + message.detail : '');
        if (tool._detail !== detail) { tool.querySelector('pre')!.textContent = detail; tool._detail = detail; }
        if (message.changes?.length && !tool.querySelector('.chat-change-actions')) {
          const actions = document.createElement('div'); actions.className = 'chat-change-actions';
          for (const change of message.changes) actions.append(window.RadialChatResponses.button(change.path.split(/[/\\]/).pop()!, () => fileAction(change.path, 'open')));
          if (!current!.home) actions.append(window.RadialChatResponses.button('Review changes', () => hooks.reviewChanges()));
          tool.append(actions);
          tool.ontoggle = () => { if (!tool.open || tool.dataset.diffReady) return; tool.dataset.diffReady = '1'; for (const change of message.changes!) { if (!change.diff?.includes('@@')) continue; const host = document.createElement('div'); tool.append(host); window.RadialDiffs.render(host, { kind: 'patch', name: change.path, patch: change.diff, hunksOnly: !change.diff.startsWith('diff ') && !change.diff.startsWith('--- ') }); } };
        }
      }
      if (window.RadialFluidChat) window.RadialFluidChat.activity(node, group.tools.map(message => ({ ...message, node: existing.get(message.id)! })), RadialChatHistory.activityLabel(group.tools));
      node._activity = group.tools;
    }
    for (const node of previous.values()) { window.RadialDiffs?.clear(node); window.RadialFluidChat?.clear(node); node.remove(); }
  }
  // Load the next stretch above, keeping what's on screen where it was.
  function showEarlier(log: HTMLElement): void {
    if (!$('nativeChatEarlier')) return;
    const height = log.scrollHeight, top = log.scrollTop;
    windowSize += PAGE; renderTranscript(log);
    log.scrollTop = top + (log.scrollHeight - height);
  }
  async function retryMessage(message?: ChatMessage): Promise<void> {
    if (!current || sending || ['working', 'approval'].includes(current.state)) return;
    const targetId = current.id;
    const index = message ? current.messages.findIndex(item => item.id === message.id) : current.messages.length;
    // findLast is ES2023: Chromium has it, the window's type-check lib stops at
    // ES2022. "es2023.array" in src/renderer/tsconfig.json's lib would drop this cast.
    const user = (current.messages.slice(0, index) as ChatMessage[] & { findLast(predicate: (item: ChatMessage) => boolean): ChatMessage | undefined }).findLast(item => item.role === 'user');
    if (!user) return;
    if (!await hooks.confirm('This sends the prompt again in this conversation. Earlier messages and file changes are kept.', { title: 'Retry message?', okLabel: 'Retry', danger: false })) return;
    if (current?.id !== targetId) return;
    await send(user.sourceText || user.text, user.text, false, user.visuals, user.attachments);
  }
  /** The queue's host (made in configure), with the queue it last showed. */
  interface QueueHost extends HTMLElement { _signature?: string }
  function renderQueue(): void {
    const host = $('nativeChatQueue') as QueueHost, queued = current?.queue || [];
    // Queue entries are immutable. Editing removes the entry and a new
    // submission gets a new ID. Don't serialize prompts and images per frame.
    const signature = JSON.stringify([current?.id, queued.map(item => item.id), current?.queuePaused]);
    if (host._signature === signature) return;
    host._signature = signature; host.hidden = !queued.length;
    if (host.dataset.chat !== current?.id || !queued.length) { window.RadialFluidChat?.clear(host); host.replaceChildren(); }
    host.dataset.chat = current?.id || '';
    if (!queued.length) return;
    const id = current!.id;
    async function updateQueue(action: () => Promise<ChatSession>, apply?: () => void): Promise<boolean> {
      try {
        const result = await action(); apply?.();
        if (current?.id !== id) return true;
        current = result; render(); return true;
      } catch (error) { if (current?.id === id) { uiError = errorText(error); render(); } return false; }
    }
    async function editQueued(messageId: string): Promise<boolean> {
      const item = queued.find(item => item.id === messageId);
      if (!item || current?.id !== id || sending || composer?.busy()) return false;
      if (hasDraft(id) && !await hooks.confirm('Replace your current draft with this queued message?', { title: 'Edit queued message', okLabel: 'Replace draft' })) return false;
      if (current?.id !== id || sending || composer?.busy()) return false;
      return updateQueue(() => window.radial.nativeChatRemoveQueued(id, item.id), () => {
        // The draft belongs to this chat even if navigation occurs during IPC.
        const text = item.visuals?.length ? item.displayText : item.text;
        restoreVisuals(id, item.text, item.visuals);
        editBackups.delete(id); cursors.delete(id); drafts.set(id, text); composer!.restore(item.attachments || [], id);
        if (current?.id === id) { $('nativeChatInput').value = text; $('nativeChatInput').focus(); }
      });
    }
    if (window.RadialFluidChat) {
      window.RadialFluidChat.queue(host, { items: queued, paused: !!current!.queuePaused,
        reorder: ids => updateQueue(() => window.radial.nativeChatReorderQueue(id, ids)),
        edit: editQueued,
        remove: messageId => updateQueue(() => window.radial.nativeChatRemoveQueued(id, messageId)),
        resume: () => updateQueue(() => window.radial.nativeChatResumeQueue(id)),
      });
      return;
    }
    host.replaceChildren();
    const label = document.createElement('div'); label.className = 'chat-queue-label'; label.textContent = current!.queuePaused ? 'Up next · Paused' : 'Up next'; host.append(label);
    if (current!.queuePaused) host.append(window.RadialChatResponses.button('Resume queue', () => updateQueue(() => window.radial.nativeChatResumeQueue(id))));
    for (const item of queued) {
      const row = document.createElement('div'); const text = document.createElement('span'); text.textContent = item.displayText || item.text; text.title = text.textContent;
      const edit = window.RadialChatResponses.button('Edit', () => editQueued(item.id));
      const remove = window.RadialChatResponses.button('Remove', () => updateQueue(() => window.radial.nativeChatRemoveQueued(id, item.id)));
      row.append(text, edit, remove); host.append(row);
    }
  }

  function showUsage(kind: 'usage' | 'context' | 'status') {
    const engine = settings().engine || 'codex';
    const files = (composer?.files() || []).map(f => f.name);
    if (current) files.push(...(visualDrafts.get(current.id) || []).map(ref => ref.label));
    ChatCommandUI.usage(kind, engine, providerLabels[engine], hooks.context(), current, files,
      $('nativeChatModel').textContent || '', $('nativeChatEffort').textContent || '', $('nativeChatPermissions').textContent || '');
  }
  function resumeChat() {
    const chats = [...cache.values()].filter(c => keyOf(c) === contextKey && c.id !== current?.id && !c.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const { note, choice } = ChatCommandUI.panel('Resume chat');
    if (!chats.length) note('No other chats here yet.');
    for (const chat of chats) choice(chat.title + ' · ' + providerLabels[chat.engine], () => select(chat.id));
  }
  async function renameChat() {
    if (!current) return hooks.notify?.('Start a conversation before naming it.');
    const id = current.id;
    const title = await promptText('Rename chat', { initial: current.title });
    if (!title || current?.id !== id) return;
    try { remember(await window.radial.nativeChatUpdate(id, { title })); }
    catch (error) { hooks.notify?.(errorText(error)); }
  }
  async function copyReply() {
    const messages = current?.messages || [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const reply = messages[i];
      if (reply.role !== 'assistant' || !reply.text) continue;
      try { await navigator.clipboard.writeText(reply.text); hooks.notify?.('Reply copied.', 'ok'); }
      catch { hooks.notify?.('Couldn’t copy the reply.'); }
      return;
    }
    hooks.notify?.('No reply to copy yet.');
  }
  function undoLastEdit() {
    if (hooks.context().home) return hooks.notify?.('Open a project to undo an edit.');
    if (current && ['working', 'approval'].includes(current.state)) return hooks.notify?.('Wait for the agent to finish before undoing an edit.');
    const messages = current?.messages || [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const edit = messages[i];
      if (edit.role !== 'tool' || edit.status !== 'completed' || !edit.changes?.length) continue;
      const id = current!.id;
      const { note, choice } = ChatCommandUI.panel('Undo last edit');
      note('Choose a file from the latest edit. Radial will check that the lines still match.');
      for (const change of edit.changes) {
        choice(change.path, () => undoEdit(id, edit.id, change.path));
      }
      return;
    }
    hooks.notify?.('No file edits reported in this chat. Use /diff to review project changes.');
  }
  async function undoEdit(id: string, tool: string, path: string, button?: HTMLButtonElement) {
    if (current?.id !== id || !await hooks.confirm('Undo the changes shown for ' + path + '? Other files will stay as they are.', { title: 'Undo this edit?', okLabel: 'Undo edit' }) || current?.id !== id) return;
    if (button) button.disabled = true;
    try {
      await window.radial.nativeChatUndoEdit(id, tool, path);
      if (button) button.textContent = 'Undone';
      hooks.notify?.('Edit undone. Use Undo to bring it back.', 'ok');
    } catch (error) { if (button) button.disabled = false; hooks.notify?.(errorText(error)); }
  }
  function branchChat(kind: 'compact' | 'fork' | 'plan') {
    if (!current) return hooks.notify?.('Start a conversation first.');
    const draft = RadialChatHistory.conversationDraft(current.messages, displayMessageText, kind !== 'fork').replace(/\r\n?/g, '\n');
    if (!draft && kind !== 'plan') return hooks.notify?.('This chat has no messages to carry over.');
    return startProviderChat(current.engine, current.id, kind, draft);
  }
  async function planChat() {
    const engine = settings().engine || 'codex';
    const permission = engine === 'codex' ? 'read-only' : 'plan';
    if (current?.nativeTerminal && current.terminalId) {
      if (settings().permissionMode === permission) return hooks.notify?.('Plan mode is already on.', 'ok');
      const id = current.id;
      if (await hooks.confirm('The running session keeps its permissions. Open a plan-only chat with an editable recap?', { title: 'Start a plan?', okLabel: 'Start plan', danger: false }) && current?.id === id) return branchChat('plan');
      return;
    }
    await choosePermission(permission, current?.id, contextKey);
  }
  function commands(): ChatCommand[] {
    const engine = settings().engine || 'codex';
    const design = document.querySelector<HTMLButtonElement>('.bn-tool[data-mode="design"]');
    return [
      { name: 'model', detail: 'Choose provider and model', action: () => showSettings('model') },
      { name: 'permissions', aliases: ['approvals'], detail: 'Change agent access', action: showPermissions },
      { name: 'usage', aliases: ['cost'], detail: 'Limits, resets and tokens', action: () => showUsage('usage') },
      { name: 'context', detail: 'Context window and attachments', action: () => showUsage('context') },
      { name: 'status', detail: 'Model, access and usage', action: () => showUsage('status') },
      { name: 'clear', aliases: ['new'], detail: 'Start fresh and keep this chat', action: clearChat },
      { name: 'compact', detail: 'Start fresh with an editable recap', action: () => branchChat('compact') },
      { name: 'fork', detail: 'Copy the conversation to a new draft', action: () => branchChat('fork') },
      { name: 'plan', detail: engine === 'codex' ? 'Switch to read-only access' : 'Switch to plan only', action: planChat },
      { name: 'effort', detail: 'Adjust reasoning effort', action: () => $('nativeChatEffort').hidden
        ? hooks.notify?.('Choose a model that supports reasoning effort with /model.') : showSettings('effort') },
      { name: 'diff', detail: 'Review project changes', action: () => hooks.context().home ? hooks.notify?.('Open a project to review changes.') : hooks.reviewChanges() },
      { name: 'undo', detail: 'Undo a file from the last edit', action: undoLastEdit },
      { name: 'design', hidden: !design, detail: 'Design a page section', action: () => {
        if (!design) return hooks.notify?.('Design mode is available in Design Preview.');
        if (hooks.context().home || design.disabled) return hooks.notify?.('Open a project preview to design a section.');
        design.click();
      } },
      { name: 'resume', detail: 'Switch conversations', action: resumeChat },
      { name: 'rename', detail: 'Rename this chat', action: renameChat },
      { name: 'copy', detail: 'Copy the last reply', action: copyReply },
      { name: 'retry', detail: 'Resend the last request', action: () => current?.messages.some(m => m.role === 'user') && !['working', 'approval'].includes(current.state)
        ? retryMessage() : hooks.notify?.('Retry is available after a request finishes.') },
      { name: 'terminal', detail: 'Open the command line', action: () => switchView('terminal') },
      { name: 'help', aliases: ['chat capabilities'], detail: 'Show all commands', action: () => ChatCommandUI.help(providerLabels[engine], commands().filter(item => !item.hidden)) },
    ];
  }
  // A missing effort looks up the key 'undefined' or 'null', which the table doesn't have.
  const effortLabel = (value: string | null | undefined): string => ({ xhigh: 'Extra high', none: 'None', minimal: 'Minimal' } as Record<string, string>)[value as string] || (value ? value[0].toUpperCase() + value.slice(1) : '');
  /** A chat's settings with its pending changes on top, or those picked before a chat exists. */
  type EffectiveSettings = PendingChatSettings & Pick<Partial<ChatSummary>, 'resolvedModel' | 'resolvedEffort'>;
  function settings(): EffectiveSettings { return current ? { ...current, ...current.pendingSettings } : pendingSettings.get(contextKey) || {}; }
  let settingsKey = '';
  function renderSettings(busy: boolean): void {
    const selected = settings(), model = selected.model || selected.resolvedModel;
    const engine = selected.engine || 'codex';
    const catalog = modelCatalogs.get(engine + ':' + hooks.context().repoDir) || [];
    const entry = catalog.find(item => item.model === model);
    const modelLabel = entry?.displayName || selected.modelName || model || providerLabels[engine];
    const title = canChooseProvider() ? 'Choose provider and model' : 'Choose a model or start a chat with another provider';
    const permissionMode = selected.permissionMode || window.RadialChatPermissions.defaultMode(engine);
    const permissionLabel = window.RadialChatPermissions.modes[engine]?.find(item => item.id === permissionMode)?.label || 'Custom permissions';
    const effort = selected.effort || selected.resolvedEffort;
    // A streaming reply can paint every frame. Leave the controls and their
    // icons mounted until one of the values they actually display changes.
    const key = JSON.stringify([engine, modelLabel, title, permissionMode, permissionLabel, effort, busy]);
    if (key === settingsKey) return;
    settingsKey = key;
    const button = $('nativeChatModel');
    button.innerHTML = hooks.providerLogo(engine, 12) + '<span>' + esc(modelLabel) + '</span>';
    button.disabled = busy;
    button.setAttribute('aria-disabled', String(busy));
    button.title = title;
    const permission = $('nativeChatPermissions');
    permission.dataset.mode = permissionMode;
    permission.innerHTML = hooks.icon(permissionMode === 'full' ? 'IconUnlocked' : permissionMode === 'cli' ? 'IconSettingsGear1' : 'IconLock', 15) + '<span>' + esc(permissionLabel) + '</span>';
    permission.disabled = busy;
    permission.setAttribute('aria-disabled', String(busy));
    permission.dataset.tip = 'Permissions · ' + permissionLabel;
    permission.setAttribute('aria-description', permissionLabel);
    $('nativeChatEffort').innerHTML = hooks.icon('IconGauge', 15) + '<span>' + esc(effortLabel(effort)) + '</span>';
    $('nativeChatEffort').dataset.tip = 'Reasoning effort · ' + effortLabel(effort);
    $('nativeChatEffort').setAttribute('aria-description', effortLabel(effort));
    $('nativeChatEffort').hidden = !effort;
    $('nativeChatEffort').disabled = busy;
    $('nativeChatEffort').setAttribute('aria-disabled', String(busy || configuring));
  }
  async function chooseSettings(model: ChatModel, effort: string | null | undefined, targetId: string | undefined, targetKey: string): Promise<void> {
    if (current?.id !== targetId || contextKey !== targetKey || sending) return;
    configuring = true; uiError = ''; render();
    try {
      if (targetId) {
        const session = await window.radial.nativeChatConfigure(targetId, model.model, effort);
        if (current?.id === targetId) current = session;
      } else pendingSettings.set(targetKey, { ...pendingSettings.get(targetKey), model: model.model, modelName: model.displayName, effort });
    } catch (error) { uiError = errorText(error); }
    finally { configuring = false; render(); }
  }
  /** A row with nothing to run, shown while a menu loads ('Loading models…'). */
  interface MenuPlaceholder { label: string; disabled: true; icon?: string; checked?: boolean; action?: undefined }
  // Both menus are declared to take MenuAction, which requires an action (types.d.ts).
  // fluid's menu skips a row without one (bridge.tsx: `item.action?.()`), so that cast
  // only stands in for its declaration. openHomeMenu doesn't: it ignores `disabled`
  // and its click runs `item.action()`, so a placeholder row throws there (bugsFound).
  function chatMenu(anchor: HTMLElement, items: (MenuAction | MenuPlaceholder)[]): void { return window.RadialFluidChat ? window.RadialFluidChat.menu(anchor, items as MenuAction[]) : hooks.menu(anchor, items as MenuAction[]); }
  async function showClaudeDefault() {
    try {
      const saved = await window.radial.nativeChatClaudeDefault();
      chatMenu($('nativeChatPermissions'), window.RadialChatPermissions.modes.claude.map(item => ({
        label: item.id === 'cli' ? 'Reset to Claude’s built-in default' : item.label,
        checked: saved.mode === item.id,
        action: async () => {
          const label = item.id === 'cli' ? 'Claude’s built-in default' : item.label;
          const detail = item.id === 'full' ? 'Full access lets Claude edit files and run commands without ordinary permission checks. ' : '';
          if (!await hooks.confirm(detail + 'This updates your Claude Code user settings for new sessions inside and outside Radial. Project or organization settings can take precedence. Running chats keep their current permissions.', { title: 'Make ' + label + ' your Claude Code default?', okLabel: 'Save default', danger: false })) return;
          try { await window.radial.nativeChatSetClaudeDefault(item.id, saved.revision); uiError = ''; }
          catch (error) { uiError = errorText(error); }
          render();
        },
      })));
    } catch (error) { uiError = errorText(error); render(); }
  }
  function showPermissions() {
    if (sending || stopping || configuring || switching) return;
    const targetId = current?.id, targetKey = contextKey, selected = settings(), engine = selected.engine || 'codex';
    const defaults = engine === 'claude' ? [{ label: 'Claude Code default…', action: showClaudeDefault }] : [];
    if (current?.nativeTerminal && current.terminalId) {
      chatMenu($('nativeChatPermissions'), [
        { label: 'Set permissions in a new chat', action: () => startProviderChat(engine, targetId!, 'permissions') },
        { label: 'Manage permissions in Terminal', action: () => switchView('terminal') }, ...defaults,
      ]);
      return;
    }
    chatMenu($('nativeChatPermissions'), [...window.RadialChatPermissions.modes[engine].map(item => ({
      label: item.id === 'full' ? 'Full access · no approvals' : item.label, checked: item.id === (selected.permissionMode || window.RadialChatPermissions.defaultMode(engine)),
      action: () => choosePermission(item.id, targetId, targetKey),
    })), ...defaults]);
  }
  async function choosePermission(permissionMode: PermissionMode, targetId: string | undefined, targetKey: string) {
    if (current?.id !== targetId || contextKey !== targetKey || sending || switching) return;
    configuring = true; uiError = ''; render();
    try {
      if (targetId) {
        const session = await window.radial.nativeChatUpdate(targetId, { permissionMode });
        if (current?.id === targetId) current = session;
      } else pendingSettings.set(targetKey, { ...pendingSettings.get(targetKey), permissionMode });
    } catch (error) { uiError = errorText(error); }
    finally { configuring = false; render(); }
  }
  function canChooseProvider() {
    return !current || (!current.archived && ['idle', 'error'].includes(current.state) && !current.threadId && !current.terminalId && !current.providerPersisted && !current.messages?.length && !current.lastSubmittedAt && !current.queue?.length);
  }
  function showProviders() {
    if (sending || stopping || configuring || switching || loading || !canChooseProvider()) return;
    settingsRequest++; $('nativeChatModel').removeAttribute('aria-busy');
    const targetId = current?.id, targetKey = contextKey, engine = settings().engine || 'codex';
    chatMenu($('nativeChatModel'), [
      ...Object.entries(providerLabels).map(([key, label]) => ({ label, icon: hooks.providerLogo(key, 12), checked: key === engine,
        action: () => chooseProvider(key as ChatEngine, targetId, targetKey) })),
      { label: 'Shell / other CLI', icon: hooks.icon('IconConsole', 12), action: async () => {
        if (current?.id !== targetId || contextKey !== targetKey || sending || configuring || switching || !canChooseProvider()) return;
        drafts.set(current?.id || contextKey, $('nativeChatInput').value);
        try { await hooks.openOtherCLI(); } catch (error) { uiError = errorText(error); render(); }
      } },
    ]);
  }
  async function chooseProvider(engine: ChatEngine, targetId: string | undefined, targetKey: string): Promise<void> {
    if (current?.id !== targetId || contextKey !== targetKey || sending || configuring || switching || !canChooseProvider()) return;
    configuring = true; uiError = ''; render();
    try {
      if (targetId) {
        const session = await window.radial.nativeChatUpdate(targetId, { engine });
        remember(session);
        if (current?.id !== targetId || contextKey !== targetKey) return;
        current = session;
      } else if ((settings().engine || 'codex') !== engine) pendingSettings.set(targetKey, { engine });
    } catch (error) { if (contextKey === targetKey) uiError = errorText(error); return; }
    finally { configuring = false; render(); }
    if (current?.id === targetId && contextKey === targetKey) showSettings('model', true);
  }
  // Offer the visible last exchange as editable text in the destination.
  // Never copy the provider prompt, hidden page context, tool I/O or past files.
  type Exchange = { provider: string; text: string; hasReply: boolean; inserted: boolean };
  const exchanges = new Map<string, Exchange>();
  function lastExchange(source: ChatSession): Exchange | undefined {
    let reply = '';
    for (let i = source.messages.length - 1; i >= 0; i--) {
      const m = source.messages[i];
      if (m.role === 'assistant' && !reply) reply = m.text.trim();
      if (m.role !== 'user') continue;
      const request = displayMessageText(m).trim();
      if (!request) return;
      const excerpt = (text: string) => text.length <= 4000 ? text : text.slice(0, 4000) + '… [truncated]';
      const provider = providerLabels[source.engine];
      const text = 'Previous request: ' + excerpt(request) + (reply ? '\n\n' + provider + ' response: ' + excerpt(reply) : '');
      return { provider, text: text.replace(/\r\n?/g, '\n') + '\n\n', hasReply: !!reply, inserted: false };
    }
    return;
  }
  function checkExchange() {
    if (!current) return;
    const exchange = exchanges.get(current.id);
    if (!exchange) return;
    // Once edited, that text belongs to the user. Never undo through an edit.
    if (current.messages.length || (!sending && exchange.inserted && !$('nativeChatInput').value.startsWith(exchange.text))) {
      exchanges.delete(current.id);
      $('nativeChatExchange')!.hidden = true;
      return;
    }
    return exchange;
  }
  function toggleExchange() {
    const exchange = checkExchange();
    if (!exchange || !current || loading || sending || switching || configuring || mode !== 'chat') return;
    const input = $('nativeChatInput');
    const { selectionStart, selectionEnd, selectionDirection } = input;
    const offset = exchange.inserted ? -exchange.text.length : exchange.text.length;
    input.value = exchange.inserted ? input.value.slice(exchange.text.length) : exchange.text + input.value;
    input.setSelectionRange(Math.max(0, selectionStart + offset), Math.max(0, selectionEnd + offset), selectionDirection);
    exchange.inserted = !exchange.inserted;
    input.dispatchEvent(new Event('input'));
    saveDraft(current.id);
    render(); input.focus();
  }
  function clearChat() {
    if (!current || (unused(current) && !current.threadId && !current.terminalId && !current.error && !current.recovery && !hasDraft(current.id))) {
      hooks.notify?.('This chat is already empty.', 'ok');
      return;
    }
    return startProviderChat(current.engine, current.id, 'clear');
  }
  // Switching providers brings the draft along. /clear leaves all context
  // with the original conversation, including attachments and queued work.
  async function startProviderChat(engine: ChatEngine, source: string, next: 'permissions' | 'model' | 'draft' | 'clear' | 'fork' | 'compact' | 'plan' = 'model', draft = '') {
    if (!current || current.id !== source || sending || stopping || configuring || switching || loading || !composer) return;
    const key = contextKey, since = pickSeq;
    const stillHere = () => current?.id === source && contextKey === key && keyOf(hooks.context()) === key &&
      !pickedSince(key, since) && mode === 'chat' && !loading;
    if (!stillHere()) return;
    configuring = true; uiError = ''; render();
    try {
      const clearing = next === 'clear' || next === 'compact' || next === 'fork' || next === 'plan';
      let chat = await window.radial.nativeChatCreate(current.repoDir, current.home, engine, clearing ? source : undefined);
      if (next === 'plan') {
        try { chat = await window.radial.nativeChatUpdate(chat.id, { permissionMode: 'plan' }); }
        catch (error) { await discard(chat.id); throw error; }
      }
      if (!stillHere() || composer.busy()) {
        if (stillHere()) uiError = 'Finish adding files before switching chats.';
        await discard(chat.id);
        return;
      }
      saveDraft(source);
      const files = clearing ? [] : composer.files();
      if (clearing) {
        $('nativeChatInput').value = '';
        if (draft) visualDrafts.set(chat.id, [{ conversation: true, prompt: draft,
          label: next === 'fork' ? 'Conversation copy' : 'Conversation recap' }]);
      } else {
        const exchange = lastExchange(current);
        if (exchange) exchanges.set(chat.id, exchange);
        saveDraft(chat.id);
        const refs = visualDrafts.get(source);
        if (refs) visualDrafts.set(chat.id, [...refs]);
      }
      composer.closePicker();
      current = chat;
      saveSelection(key, chat.id); pick(key, chat.id, true);
      composer.restore([...files]);
      remember(chat); hooks.renderRail();
      // Transfer preview ownership now, before the first message. Restoring
      // the page can wait for the dev server without blocking the picker.
      Promise.resolve(hooks.selectPreview(chat)).catch(() => {});
    } catch (error) { if (stillHere()) uiError = errorText(error); return; }
    finally { configuring = false; render(); }
    if (next !== 'permissions' && next !== 'model') $('nativeChatInput').focus();
    else if (next === 'permissions') showPermissions();
    else showSettings('model', true);
  }
  type SettingsKind = 'model' | 'effort';
  async function showSettings(kind: SettingsKind, providerChosen = false): Promise<void> {
    if (sending || stopping || configuring || switching || loading) return;
    if (kind === 'model' && !providerChosen && canChooseProvider()) { showProviders(); return; }
    const targetKey = contextKey, targetId = current?.id, repoDir = hooks.context().repoDir, engine = settings().engine || 'codex';
    const anchor = $(kind === 'model' ? 'nativeChatModel' : 'nativeChatEffort'), request = ++settingsRequest;
    const providers = kind !== 'model' ? [] : canChooseProvider()
      ? [{ label: 'Change provider', icon: hooks.icon('IconChevronLeft', 12), action: showProviders }]
      : (Object.keys(providerLabels) as ChatEngine[]).filter(other => other !== engine).map(other => ({
          label: 'New chat with ' + providerLabels[other], icon: hooks.providerLogo(other, 12),
          action: () => startProviderChat(other, targetId!),
        }));
    if (current?.nativeTerminal && current.terminalId) {
      chatMenu(anchor, [...providers,
        { label: kind === 'effort' ? 'Choose model and effort in a new chat' : 'Choose a model in a new chat', action: () => startProviderChat(engine, targetId!) },
        { label: 'Change ' + kind + ' in Terminal', action: () => switchView('terminal') },
      ]);
      return;
    }
    uiError = ''; anchor.setAttribute('aria-busy', 'true');
    // A placeholder row with no action: fluid's menu skips it, openHomeMenu would call it.
    chatMenu(anchor, [...providers, { label: 'Loading models…', disabled: true }]);
    const stillOpen = () => request === settingsRequest && contextKey === targetKey && current?.id === targetId && (settings().engine || 'codex') === engine && !sending && !switching && anchor.getAttribute('aria-expanded') === 'true';
    try {
      // Not guaranteed: main's models() checks for a missing dir itself ('Open a
      // local project first.'), which nativeChatModels' declared `dir: string` doesn't say.
      const catalog = modelCatalogs.get(engine + ':' + repoDir) || await window.radial.nativeChatModels(repoDir!, engine);
      modelCatalogs.set(engine + ':' + repoDir, catalog);
      if (!stillOpen()) return;
      const selected = settings(), model = selected.model || selected.resolvedModel;
      const entry = catalog.find(item => item.model === model);
      if (kind === 'effort' && !entry?.supportedReasoningEfforts?.length) throw new Error('Choose an available model before changing reasoning effort.');
      const items = kind === 'model' ? catalog.map(item => ({
        label: item.displayName, checked: item.model === model,
        action: () => chooseSettings(item, item.model === model ? selected.effort || selected.resolvedEffort || item.defaultReasoningEffort : item.defaultReasoningEffort, targetId, targetKey),
      })) : entry!.supportedReasoningEfforts!.map(item => ({
        label: effortLabel(item.reasoningEffort), checked: item.reasoningEffort === (selected.effort || selected.resolvedEffort),
        action: () => chooseSettings(entry!, item.reasoningEffort, targetId, targetKey),
      }));
      chatMenu(anchor, [...providers, ...(items.length ? items : [{ label: providerLabels[engine] + ' defaults', action: () => {} }])]);
    } catch (error) {
      if (stillOpen()) { uiError = errorText(error); chatMenu(anchor, [...providers, { label: providerLabels[engine] + ' defaults', action: () => {} }]); }
    } finally { if (request === settingsRequest) anchor.removeAttribute('aria-busy'); render(); }
  }
  function terminalDraftBlocksSend(): boolean {
    if (!current?.nativeTerminal || !current.terminalHasInput || current.nativeQuestion) return false;
    const pending = current.nativePendingPrompt;
    return !!(pending && !pending.delivering) || (current.state !== 'working' && current.state !== 'approval');
  }
  function updateSendButton() {
    const busy = sending || current?.state === 'working' || current?.state === 'approval';
    const empty = !$('nativeChatInput').value.trim() && !composer?.files().length;
    const button = $('nativeChatSend');
    const disabled = !!(loading || sending || stopping || configuring || switching || composer?.busy() || empty || terminalDraftBlocksSend());
    if (button.disabled !== disabled) button.disabled = disabled;
    if (button.hidden !== (busy && empty)) button.hidden = busy && empty;
  }
  function render(): void {
    if (current && (current.revision || 0) < (seen.get(current.id) || 0)) resync(current.id);
    const title = current?.title || providerLabels[settings().engine || 'codex'];
    if ($('nativeChatTitle').textContent !== title) $('nativeChatTitle').textContent = title;
    $('nativeChatToolbar').dataset.chatId = current?.id || '';
    const log = $('nativeChatMessages');
    const switchingChat = mode === 'chat' && log.dataset.chat !== (current?.id || contextKey);
    const restore = switchingChat && current ? reading.get(current.id) : undefined;
    if (switchingChat) { rememberReading(log); following = !restore; }
    if (loading !== (log.getAttribute('aria-busy') === 'true')) log.setAttribute('aria-busy', String(loading));
    // Hidden behind Terminal, the transcript waits.
    if (mode === 'chat') renderTranscript(log);
    let working = $('nativeChatWorking');
    if (!working) {
      working = document.createElement('div');
      working.id = 'nativeChatWorking';
      working.className = 'native-chat-working';
      working.setAttribute('role', 'status');
      working.innerHTML = '<span class="shimmer-text">Working…</span>';
      log.appendChild(working);
    }
    const busy = sending || current?.state === 'working' || current?.state === 'approval';
    const pending = current?.nativePendingPrompt;
    const waiting = !!pending && !pending.delivering && !current?.nativeQuestion;
    const blockedDraft = terminalDraftBlocksSend();
    working.hidden = blockedDraft || !(sending || current?.state === 'working') || !!(uiError || current?.error || switching || current?.approval || current?.nativeQuestion || current?.nativeInputNotice);
    const queueing = busy || hasScheduledMessage();
    renderSettings(sending || stopping || switching || loading || configuring);
    // Disabling a focused textarea blurs it. Keep focus through sends and
    // switches without letting keystrokes reach a different chat's draft.
    const input = $('nativeChatInput');
    input.disabled = loading && document.activeElement !== input;
    input.readOnly = sending || loading;
    if ($('nativeChatAttach')) ($('nativeChatAttach') as HTMLButtonElement).disabled = loading || sending;
    updateSendButton();
    // A missing awaitingTerminalThread sets disabled to undefined, which the DOM reads as false.
    const modes = document.querySelector<HTMLElement>('.native-chat-modes');
    if (modes && windows) modes.style.display = (current?.engine || settings().engine || 'codex') === 'codex' ? 'none' : '';
    document.querySelectorAll<HTMLButtonElement>('[data-chat-view]').forEach(button => { button.disabled = loading || switching || sending || stopping || configuring || composer?.busy() || (button.dataset.chatView === 'chat' && current?.awaitingTerminalThread as boolean); });
    $('nativeChatToolbar').setAttribute('aria-busy', String(switching));
    $('nativeChatViewStatus').textContent = switching ? 'Switching view…' : mode === 'terminal' ? current?.awaitingTerminalThread ? 'Opening terminal…' : uiError : '';
    $('nativeChatStop').hidden = !busy;
    $('nativeChatStop').disabled = switching || stopping;
    $('nativeChatSend').setAttribute('aria-label', queueing ? 'Queue message' : 'Send message');
    $('nativeChatSend').dataset.tip = queueing ? 'Add to Up next' : 'Send message';
    $('nativeChatEditNote')!.hidden = !current || !editBackups.has(current.id);
    $('nativeChatEditNote')!.querySelector('button')!.disabled = sending || !!composer?.busy();
    renderVisualDraft();
    renderQueue();
    const recovery = $('nativeChatRecovery')!;
    const problem = current?.recovery || current?.error;
    recovery.hidden = !problem || blockedDraft || !!current?.nativeQuestion;
    recovery.querySelector('span')!.textContent = problem || '';
    const retry = recovery.querySelector<HTMLButtonElement>('[data-retry]')!;
    retry.disabled = busy || loading || switching || configuring;
    retry.hidden = recovery.hidden || !current?.messages.some(m => m.role === 'user');
    const note = $('nativeChatExchange')!;
    const exchange = checkExchange();
    note.hidden = !exchange;
    if (exchange) {
      note.querySelector('span')!.textContent = 'From ' + exchange.provider;
      const toggle = note.querySelector('button')!;
      toggle.disabled = loading || sending || switching || configuring;
      toggle.textContent = exchange.inserted ? 'Remove context' : exchange.hasReply ? 'Add last exchange' : 'Add last request';
      toggle.title = exchange.inserted ? 'Keep your draft and remove the added text' : 'Add editable text from the previous chat. Nothing sends until you press Send.';
    }

    const queueProblem = current?.queuePaused && current.queueError?.message;
    $('nativeChatStatus').dataset.state = uiError || current?.error || queueProblem ? 'error' : current?.state || '';
    $('nativeChatStatus').textContent = uiError || (queueProblem ? 'Queue paused. ' + queueProblem : '') || (current?.state === 'approval' && !current.approval && !current.nativeQuestion && !current.nativeInputNotice ? 'Waiting for your response' : '');
    if (current?.pendingSettings && (current.pendingSettings.permissionMode !== 'full' || current.pendingSettings.model) && !uiError) $('nativeChatStatus').textContent += ($('nativeChatStatus').textContent ? ' · ' : '') + 'Changes apply to next message';
    window.RadialFluidChat?.sync();
    const nativeNotice = $('nativeChatTerminalNotice')!;
    nativeNotice.hidden = !blockedDraft && (!current?.nativeInputNotice || !!current.nativeQuestion || !recovery.hidden);
    const cancel = nativeNotice.querySelector<HTMLButtonElement>('[data-cancel-pending]')!;
    cancel.hidden = !waiting;
    if (!nativeNotice.hidden && waiting) $('nativeChatStop').hidden = true;
    cancel.disabled = stopping || switching || loading || configuring || sending;
    const waitingChat = current?.id;
    cancel.onclick = async () => {
      if (!waitingChat || !waiting || !pending || current?.id !== waitingChat || stopping) return;
      stopping = true; uiError = ''; render();
      try { await window.radial.nativeChatStop(waitingChat, pending.id); }
      catch (error) { if (current?.id === waitingChat) uiError = errorText(error); }
      finally { stopping = false; render(); }
    };
    nativeNotice.querySelector('span')!.textContent = blockedDraft
      ? waiting ? 'Your message is waiting behind a Terminal draft. Cancel the send to continue in a new chat.'
        : 'Terminal has an unsent draft. Continue in a new chat to keep both drafts.'
      : current?.nativeInputNotice || '';
    for (const host of [nativeNotice, recovery]) {
      const fresh = host.querySelector<HTMLButtonElement>('[data-fresh]')!;
      fresh.hidden = busy || !current || !!current.nativePendingPrompt;
      fresh.disabled = loading || switching || configuring || !!composer?.busy();
    }
    const approval = current?.approval, pane = $('nativeChatApproval');
    const question = current?.nativeQuestion;
    pane.hidden = !approval && !question;
    if (mode === 'chat') {
      if (restore) {
        const row = [...log.children].find(el => (el as HTMLElement).dataset.messageKey === restore.key);
        if (row) log.scrollTop += row.getBoundingClientRect().top - log.getBoundingClientRect().top - restore.offset;
        else following = true;
      }
      if (following) log.scrollTop = log.scrollHeight;
      $('nativeChatLatest')!.hidden = following || atLatest(log);
    }
    if (question && !approval) {
      if (pane.dataset.request === question.id) return;
      window.RadialFluidChat?.clear(pane);
      pane.dataset.request = question.id; pane.dataset.chat = current!.id;
      const title = document.createElement('strong'), prompt = document.createElement('pre'), choices = document.createElement('div');
      title.textContent = providerLabels[current!.engine] + ' needs your input';
      prompt.textContent = question.text;
      choices.className = 'chat-provider-choices';
      const addChoice = (label: string, nativeOption: number | 'continue') => {
        const button = window.RadialChatResponses.button(label, async () => {
          if (current?.nativeQuestion?.id !== question.id || button.disabled) return;
          const buttons = choices.querySelectorAll('button');
          buttons.forEach(b => b.disabled = true);
          await respond({ nativeOption });
          buttons.forEach(b => b.disabled = false);
        });
        button.className = 'btn';
        choices.append(button);
      };
      for (const option of question.options) addChoice(option.label + (option.detail ? '\n' + option.detail : ''), option.number);
      if (!question.options.length) addChoice('Continue', 'continue');
      pane.replaceChildren(title, prompt, choices);
      pane.scrollTop = 0;
      return;
    }
    if (!approval) { pane.dataset.request = ''; window.RadialFluidChat?.clear(pane); return; }
    if (pane.dataset.request === String(approval.id) && pane.dataset.chat === current!.id) return;
    window.RadialFluidChat?.clear(pane);
    pane.dataset.chat = current!.id;
    pane.dataset.request = String(approval.id);
    if (approval.method === 'item/tool/requestUserInput') {
      const questions: ApprovalQuestion[] = approval.params.questions || [];
      // Secret answers retain the existing password input, never a plain textarea.
      if (window.RadialFluidChat && questions.length && !questions.some(q => q.isSecret)) {
        window.RadialFluidChat.questions(pane, questions, answers => respond({ answers }));
        return;
      }
      pane.innerHTML = `<form>${questions.map((q, i) => `<fieldset><legend>${esc(q.question)}</legend>${(q.options || []).map((option, j) => `<label class="chat-question-choice"><input name="question-${i}" type="${q.multiSelect ? 'checkbox' : 'radio'}" data-question-choice="${esc(q.id)}" value="${esc(option.label)}" /><span>${esc(option.label)}${option.description ? `<small>${esc(option.description)}</small>` : ''}</span></label>`).join('')}${!q.optionsOnly ? `<label class="chat-question-other">${q.options?.length ? 'Something else' : 'Your answer'}<input data-question="${esc(q.id)}" type="${q.isSecret ? 'password' : 'text'}" autocomplete="off" /></label>` : ''}</fieldset>`).join('')}<p class="chat-question-error" role="alert"></p><button class="btn" type="submit">Continue</button></form>`;
      pane.querySelector('form')!.onsubmit = event => { event.preventDefault(); const answers: Record<string, string[]> = {};
        for (const q of questions) {
          const selected = [...pane.querySelectorAll<HTMLInputElement>('[data-question-choice]')].filter(input => input.dataset.questionChoice === q.id && input.checked).map(input => input.value);
          const other = [...pane.querySelectorAll<HTMLInputElement>('[data-question]')].find(input => input.dataset.question === q.id)?.value.trim();
          answers[q.id] = other ? [other] : selected;
          if (!answers[q.id].length) { pane.querySelector('.chat-question-error')!.textContent = 'Answer each question before continuing.'; return; }
        }
        respond({ answers });
      };
    } else {
      const allowSession = current?.engine === 'codex';
      pane.innerHTML = `<strong>${approval.method.includes('fileChange') ? 'Allow these file changes?' : 'Allow this command?'}</strong><pre>${esc(approval.params.command || approval.params.reason || 'The agent needs your permission to continue.')}</pre><div><button class="btn" data-decision="decline">Deny</button><button class="btn btn-primary" data-decision="accept">Allow once</button>${allowSession ? '<button class="btn" data-decision="acceptForSession">Allow for this session</button>' : ''}${approval.commandRule ? '<button class="btn" data-decision="acceptWithExecpolicyAmendment">Always allow this command</button>' : ''}</div>${approval.commandRule ? '<small class="native-chat-command-rule">Always allow saves a Codex rule for future chats. Commands starting with <code>' + esc(approval.commandRule.map(word => JSON.stringify(word)).join(' ')) + '</code> can run without asking.</small>' : ''}`;
      pane.querySelectorAll<HTMLButtonElement>('[data-decision]').forEach(b => b.onclick = () => respond({ decision: b.dataset.decision as ChatReply['decision'] }));
    }
  }
  /** An answer to the pending request; respond adds the request's id. */
  type ChatReply = Omit<import('../shared/radialApi').ChatResponse, 'requestId'>;
  async function respond(response: ChatReply): Promise<boolean> {
    const id = current?.id;
    try { uiError = ''; const result = await window.radial.nativeChatRespond(id!, { ...response, requestId: $('nativeChatApproval').dataset.request! }); if (current?.id === id) { current = result; render(); } return true; }
    catch (error) { if (current?.id === id) { uiError = errorText(error); render(); } return false; }
  }
  function hasScheduledMessage(): boolean {
    return !!current?.queue?.length && !current.queuePaused && current.state === 'idle';
  }
  // Only a composer submission owns its draft. Retries and requests from
  // other controls supply their own text and files, even in the same chat.
  async function send(prompt?: string, label?: string, allowQueue = prompt === undefined, visuals?: VisualMark[], files: ChatAttachment[] = []): Promise<boolean> {
    if (!enabled || !composer || composer.busy()) return false;
    const fromComposer = prompt === undefined;
    if (fromComposer && composer.runCommand()) return true;
    if (terminalDraftBlocksSend()) {
      render();
      if (fromComposer) $('nativeChatTerminalNotice')!.querySelector<HTMLButtonElement>('button:not([hidden]):enabled')?.focus();
      return false;
    }
    if (fromComposer) composer.closePicker();
    const attached = fromComposer ? composer.files() : files;
    // The provider sees trimmed text (or a file-only prompt). If validation
    // fails, restore what the user typed, including indentation and selection.
    const input = $('nativeChatInput');
    const draft = fromComposer ? { value: input.value, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection, top: input.scrollTop } : undefined;
    let text = prompt ?? input.value.trim(), displayText = label ?? text;
    if (!text.trim() && attached.length) text = displayText = 'Please review the attached files.';
    const refs = fromComposer && current ? visualDrafts.get(current.id) : undefined;
    if (refs?.length && text.trim()) { text = sourceFor(text, refs); visuals = marksFor(refs); }
    if (allowQueue && current && (['working', 'approval'].includes(current.state) || hasScheduledMessage())) {
      if (sending || stopping || configuring || switching || !text.trim()) return false;
      const id = current.id; sending = true; uiError = ''; render();
      try {
        const result = await window.radial.nativeChatQueue(id, text, displayText, attached, visuals);
        if (refs) visualDrafts.delete(id);
        if (fromComposer) { editBackups.delete(id); cursors.delete(id); drafts.delete(id); composer.clear(id); }
        if (current?.id === id) {
          current = result;
          if (fromComposer) $('nativeChatInput').value = '';
        }
        return true;
      } catch (error) { if (current?.id === id) uiError = errorText(error); return false; }
      finally { sending = false; render(); }
    }
    if (sending || configuring || switching || !text.trim()) return false;
    const target = hooks.context(), draftOwner = current?.id || contextKey;
    const targetId = current?.repoDir === target.repoDir && current?.home === target.home ? current.id : null;
    let owner = draftOwner;
    sending = true; uiError = ''; setMode('chat'); render();
    try {
      while (loading) await new Promise(resolve => setTimeout(resolve, 20));
      await refresh();
      if (hooks.context().repoDir !== target.repoDir || hooks.context().home !== target.home) throw new Error('The selected project changed. Review your message before sending.');
      if (targetId && current?.id !== targetId) throw new Error('The selected chat changed. Your draft is saved in the original chat.');
      if (current && (current.repoDir !== target.repoDir || current.home !== target.home)) throw new Error('Chat is still switching projects. Try again.');
      if (!current) {
        const c = hooks.context(), key = contextKey, pending = pendingSettings.get(key);
        // Not guaranteed: with no project in context refresh leaves current null and
        // this passes none. Callers send from an open project or after initHomeTab;
        // otherwise main's create() rejects it.
        const created = await window.radial.nativeChatCreate(c.repoDir!, c.home, pendingSettings.get(key)?.engine || 'codex');
        if (pending) { if (pending.model) await window.radial.nativeChatConfigure(created.id, pending.model, pending.effort); if (pending.permissionMode) await window.radial.nativeChatUpdate(created.id, { permissionMode: pending.permissionMode }); pendingSettings.delete(key); }
        const made = await window.radial.nativeChatGet(created.id);
        if (contextKey !== key) throw new Error('The selected project changed. Review your message before sending.');
        // Transfer the draft before dropping its old key. Clearing first would
        // unmount and reload every thumbnail just before the first send.
        const draftFiles = composer.files();
        current = made; owner = made.id; composer.restore(draftFiles); composer.clear(draftOwner);
        drafts.set(owner, $('nativeChatInput').value); drafts.delete(draftOwner);
        remember(made); saveSelection(key, made.id); await hooks.selectPreview(made);
        if (current?.id !== made.id) throw new Error('The selected chat changed. Your draft is saved in the original chat.');
      }
      if (['working', 'approval'].includes(current.state)) throw new Error(current.state === 'approval' ? 'This chat is waiting for your approval. Respond to the pending request before sending another message.' : 'This chat is still working. Wait for it to finish or stop it before sending another message.');
      if (fromComposer) { $('nativeChatInput').value = ''; drafts.delete(current.id); }
      const id = current.id;
      // 'sending' already signals progress. Until the new user message arrives,
      // the final answer and review still belong to the completed turn.
      render();
      const frame = current.home ? undefined : hooks.capturePreview(current.repoDir);
      const queueTail = current.queue?.at(-1)?.id;
      const result = await window.radial.nativeChatSend(id, text, displayText, attached, allowQueue ? 'composer' : undefined, visuals);
      // The CLI can become busy between refresh and send. A queued prompt
      // has no user row yet, so its frame would belong to the previous turn.
      if (!allowQueue || result.queue?.at(-1)?.id === queueTail) rememberFrame(result, frame);
      if (refs && result.state !== 'error') visualDrafts.delete(id);
      if (fromComposer && result.state !== 'error') {
        composer.clear(id);
        editBackups.delete(id); cursors.delete(id);
      }
      if (current?.id === id && (result.revision || 0) >= (current.revision || 0)) { current = result; render(); }
      if (result.state === 'error') throw new Error(result.error || 'Could not send. Your message is still here to retry.');
      return true;
    } catch (error) {
      if (draft) { drafts.set(owner, draft.value); cursors.set(owner, draft); composer.restore(attached, owner); }
      if ((current?.id || contextKey) === owner) {
        // A blocked Home request can also be retried in an empty panel. Show
        // only its short label, never the injected workspace instructions.
        if (draft) { input.value = draft.value; restoreCursor(owner); }
        else if (target.home && label && !hasDraft(owner) && !files.length && !visuals?.length) {
          $('nativeChatInput').value = label;
          drafts.set(owner, label);
        }
        uiError = errorText(error);
      }
      return false;
    }
    finally { sending = false; render(); }
  }
  function resync(id: string): void {
    if (resyncing === id) return;
    resyncing = id;
    window.radial.nativeChatGet(id).then(fresh => {
      resyncing = null; // before render(): if an event moved past this copy meanwhile, render() fetches again
      if (current?.id !== id || (fresh.revision || 0) < (current.revision || 0)) return;
      current = fresh; remember(fresh); render();
    }, () => { resyncing = null; });
  }
  function remember(session: NativeChatRecord): void {
    const prev = cache.get(session.id);
    cache.remember(session);
    const fields: (keyof NativeChatRecord)[] = ['engine', 'title', 'state', 'viewMode', 'terminalId', 'archived', 'keepAwake', 'recentPinnedAt', 'lastSubmittedAt', 'model', 'modelName', 'resolvedModel', 'effort', 'resolvedEffort', 'resolvedProvider'];
    if (!prev || fields.some(key => prev[key] !== session[key])) hooks.renderRail();
  }
  // Deletes a chat nobody has used (main checks, and keeps a used one) and
  // forgets it here. True when it is gone.
  async function discard(id: string): Promise<boolean> {
    let gone = false;
    try { gone = await window.radial.nativeChatDiscard(id); } catch {}
    if (gone) forget(id);
    return gone;
  }
  // A chat main deleted: out of the cache, the rail, the selection and the panel.
  function forget(id: string): void {
    const session = cache.get(id);
    exchanges.delete(id);
    reading.delete(id); editBackups.delete(id); cursors.delete(id); cache.delete(id); termRecords.delete(id); seen.delete(id); visualDrafts.delete(id); drafts.delete(id); composer?.clear(id);
    if (session && selected.get(keyOf(session)) === id) saveSelection(keyOf(session), null);
    for (const [key, chat] of booted) if (chat === id) booted.delete(key);
    if (current?.id === id) current = null;
    leaveTerminal(id);
    render(); hooks.renderRail();
  }
  // The pane no longer shows this chat's terminal: no chat's toolbar over it.
  function leaveTerminal(id: string): void {
    if (terminalChatId !== id) return;
    terminalChatId = null; $('nativeChatToolbar').hidden = mode === 'terminal';
  }
  function terms(tab: AnyTab | ClosedProjectRow | null | undefined): TermSession[] {
    if (!enabled || !tab) return [];
    return [...cache.values()].filter(s => !s.archived && s.repoDir === tab.repoDir && s.home === !!tab.home).map(termFor);
  }
  function termFor(s: NativeChatRecord): TermSession {
    let term = termRecords.get(s.id);
    // Its label and engine are filled in just below.
    if (!term) { term = { id: 'native:' + s.id, _nativeChatId: s.id } as TermSession; termRecords.set(s.id, term); }
    Object.assign(term, { label: s.title, engine: s.engine, _working: s.state === 'working', _needsReview: s.state === 'approval', keepAwake: s.keepAwake, recentPinnedAt: s.recentPinnedAt || 0, recentTaskAt: s.lastSubmittedAt || 0, preview: s.preview || term.preview, previewSelectedAt: s.previewSelectedAt || term.previewSelectedAt } satisfies Partial<TermSession>);
    const model = s.model || s.resolvedModel;
    const entry = (modelCatalogs.get(s.engine + ':' + s.repoDir) || []).find(item => item.model === model);
    Object.assign(term, { model, modelName: entry?.displayName || s.modelName || model, effort: s.effort || s.resolvedEffort, modelProvider: s.resolvedProvider } satisfies Partial<TermSession>);
    return term;
  }
  function persistPreview(term: TermSession): void {
    const session = cache.get(term._nativeChatId!); if (!session) return;
    session.preview = term.preview; session.previewSelectedAt = term.previewSelectedAt;
    // In shared preview mode a chat can have no view of its own yet: threadPreview's
    // select() persists it with preview undefined, so this cast is not a guarantee.
    // It stands in for nativeChatSavePreview's declared PreviewView (shared/radialApi.ts),
    // narrower than this call and than main's update(), which checks for a missing one
    // (and then bumps the revision without saving previewSelectedAt: bugsFound). Widen
    // it there to PreviewView | null | undefined and this cast goes.
    // select() always sets previewSelectedAt before it persists.
    window.radial.nativeChatSavePreview(session.id, term.preview as PreviewView, term.previewSelectedAt!);
  }
  async function select(id: string, reason?: 'agentStart' | 'followUp'): Promise<void> {
    const session = cache.get(id); if (!session) return;
    const key = keyOf(session), previous = selected.get(key);
    saveSelection(key, id); pick(key, id, true);
    const choice = picks.get(key)!;
    choice.keepView = reason === 'followUp';
    try {
      if (await hooks.openContext(session) === false) { saveSelection(key, previous); return; }
      if (session.archived) remember(await window.radial.nativeChatUpdate(id, { archived: false }));
      await refresh(true, reason === 'agentStart' ? id : undefined); hooks.renderRail();
    } catch (error) {
      saveSelection(key, previous);
      hooks.notify?.(errorText(error));
    } finally { choice.keepView = false; }
  }
  // A new chat, shown as New chat shows one (its project's view: Terminal or
  // Chat), answered as it was made. `message`, when given, is sent as its first
  // message before it shows: the chat delivers it to its CLI once the CLI is at
  // its prompt. A chat whose message couldn't be sent is deleted again.
  async function createFor(tab: AnyTab, engine: ChatEngine = 'codex', message?: string, agentStart = false): Promise<ChatSession> {
    // The callers pass a project tab, or Home from agentTab()/agentTabs(), which
    // return it only once initHomeTab has given it a repoDir.
    const session = await window.radial.nativeChatCreate(tab.repoDir!, !!tab.home, engine);
    remember(session);
    if (message) {
      try { remember(await window.radial.nativeChatSend(session.id, message, message, [])); }
      catch (error) { await discard(session.id); throw error; }
    }
    await select(session.id, agentStart ? 'agentStart' : undefined);
    if (mode === 'chat') $('nativeChatInput').focus();
    return session;
  }
  function wireRow(row: HTMLElement): void {
    const id = row.dataset.tid!.slice('native:'.length);
    const rename = () => {
      const name = row.querySelector('.rail-term-name')!;
      const input = document.createElement('input'); input.className = 'rail-term-rename'; input.value = cache.get(id)!.title;
      name.replaceWith(input); input.focus(); input.select(); let done = false;
      const finish = async (save: boolean) => { if (done) return; done = true; input.replaceWith(name); if (save && input.value.trim()) await window.radial.nativeChatUpdate(id, { title: input.value }); hooks.renderRail(); };
      input.onclick = e => e.stopPropagation(); input.onblur = () => finish(true);
      input.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
    };
    row.onclick = () => select(id);
    const menu = () => hooks.menu(row.querySelector<HTMLElement>('.rail-more')!, [
      {label:'Rename',action:rename},
      {label:cache.get(id)!.recentPinnedAt ? 'Unpin chat' : 'Pin chat',action:()=>window.radial.nativeChatUpdate(id,{pinned:!cache.get(id)!.recentPinnedAt})},
      {label:cache.get(id)!.keepAwake ? 'Let it sleep' : 'Keep awake',action:()=>window.radial.nativeChatUpdate(id,{keepAwake:!cache.get(id)!.keepAwake})},
      ...(cache.get(id)!.archived ? [] : [{label:'Close chat',action:async()=> { await window.radial.nativeChatArchive(id); const session = cache.get(id)!; const key = `${session.home ? 'home:' : ''}${session.repoDir}`; if (selected.get(key) === id) saveSelection(key, null); if (current?.id === id) await refresh(true); }}]),
    ]);
    row.oncontextmenu = event => { event.preventDefault(); event.stopPropagation(); menu(); };
    row.querySelector<HTMLElement>('.rail-more')!.onclick = event => { event.stopPropagation(); menu(); };
    row.querySelector<HTMLElement>('.rail-term-name')!.ondblclick = event => { event.stopPropagation(); rename(); };
  }
  async function configure(options: NativeChatHooks): Promise<void> {
    hooks = options; enabled = await window.radial.nativeChatEnabled(); if (!enabled) return;
    for (const session of await window.radial.nativeChatList(undefined, true)) cache.remember(session);
    hooks.renderRail();
    if (!await window.radial.appIsDev()) document.title = 'Radial';
    const panel = $('nativeChatPanel'), form = $('nativeChatForm');
    form.before($('nativeChatStatus'));
    window.RadialFluidChat?.mount(form);
    const contextHost = form.querySelector('#fluidChatContext');
    if (contextHost) contextHost.append(visualStrip); else form.prepend(visualStrip);
    const log = $('nativeChatMessages');
    const latest = window.RadialChatResponses.button('Jump to latest', () => {
      following = true; log.scrollTop = log.scrollHeight; latest.hidden = true;
      $('nativeChatInput').focus({ preventScroll: true });
    });
    latest.prepend(visualIcon('IconChevronDownSmall'));
    latest.id = 'nativeChatLatest'; latest.hidden = true; log.after(latest);
    log.addEventListener('scroll', () => {
      if (mode !== 'chat' || !log.clientHeight) return;
      following = atLatest(log);
      latest.hidden = following;
      if (!following && log.scrollTop < 120) showEarlier(log);
    }, { passive: true });
    // The composer, approval and queue can resize after the transcript paints.
    new ResizeObserver(() => {
      if (mode !== 'chat' || !log.clientHeight) return;
      if (following) log.scrollTop = log.scrollHeight;
      latest.hidden = following || atLatest(log);
    }).observe(log);
    function freshChatButton() {
      const button = window.RadialChatResponses.button('New chat', () => {
        if (current && !button.hidden) void startProviderChat(current.engine, current.id, 'draft');
      });
      button.dataset.fresh = '1';
      button.title = 'Copy your draft to a new chat without sending';
      return button;
    }
    const exchangeNote = document.createElement('div');
    exchangeNote.id = 'nativeChatExchange'; exchangeNote.className = 'chat-edit-note'; exchangeNote.hidden = true;
    const insert = window.RadialChatResponses.button('Add last exchange', toggleExchange);
    exchangeNote.append(document.createElement('span'), insert); form.before(exchangeNote);
    const nativeNotice = document.createElement('div');
    nativeNotice.id = 'nativeChatTerminalNotice'; nativeNotice.className = 'chat-recovery'; nativeNotice.hidden = true;
    const cancelPending = document.createElement('button');
    cancelPending.type = 'button'; cancelPending.textContent = 'Cancel pending send'; cancelPending.dataset.cancelPending = '1';
    nativeNotice.append(document.createElement('span'), cancelPending, freshChatButton(), window.RadialChatResponses.button('Open Terminal', () => switchView('terminal')));
    form.before(nativeNotice);
    const queue = document.createElement('div'); queue.id = 'nativeChatQueue'; queue.className = 'chat-queue'; queue.setAttribute('aria-live', 'polite'); queue.hidden = true; form.before(queue);
    const recovery = document.createElement('div'); recovery.id = 'nativeChatRecovery'; recovery.className = 'chat-recovery'; recovery.hidden = true; recovery.innerHTML = '<span></span>';
    const retry = window.RadialChatResponses.button('Retry last message', () => retryMessage()); retry.dataset.retry = '1';
    const terminal = window.RadialChatResponses.button('Open Terminal', () => switchView('terminal')); recovery.append(retry, freshChatButton(), terminal); form.before(recovery);
    const editNote = document.createElement('div'); editNote.id = 'nativeChatEditNote'; editNote.className = 'chat-edit-note'; editNote.hidden = true; editNote.append('Sending as a follow-up', window.RadialChatResponses.button('Cancel edit', cancelEdit));
    form.before(editNote);
    composer = window.RadialChatComposer.create({ input: $('nativeChatInput'), form, key: () => current?.id || contextKey, context: hooks.context, changed: error => { if (error) uiError = error; render(); }, menu: chatMenu, icon: hooks.icon, previewImage, commands });
    $('nativeChatToolbar').hidden = false;
    for (const kind of ['Model', 'Effort']) {
      const button = $('nativeChat' + kind)!;
      button.onclick = () => showSettings(kind.toLowerCase() as SettingsKind);
      button.onkeydown = event => { if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); showSettings(kind.toLowerCase() as SettingsKind); } };
    }
    $('nativeChatPermissions').onclick = showPermissions;
    $('nativeChatPermissions').onkeydown = event => { if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); showPermissions(); } };
    $('nativeChatSend').innerHTML = hooks.icon('IconArrowUp', 16);
    document.querySelectorAll<HTMLButtonElement>('[data-chat-view]').forEach(button => {
      button.innerHTML = hooks.icon(button.dataset.chatView === 'chat' ? 'IconBubbleText' : 'IconConsole', 14);
      button.onclick = () => switchView(button.dataset.chatView as ChatView);
    });
    form.onsubmit = event => { event.preventDefault(); $('nativeChatInput').focus({ preventScroll: true }); send(); };
    // Native keystrokes already reach Fluid through React. Only a staged
    // draft needs the bridge to sync a programmatic change to the textarea.
    const input = $('nativeChatInput');
    input.oninput = event => {
      checkExchange();
      updateSendButton();
      if (!event.isTrusted) { renderVisualDraft(); window.RadialFluidChat?.sync(); }
    };
    input.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (loading) { if (event.key === 'Enter') event.preventDefault(); return; }
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); }
      if (event.key === 'ArrowUp' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
          && current && !input.value && !hasDraft(current.id) && !editBackups.has(current.id)) {
        for (let i = current.messages.length - 1; i >= 0; i--) {
          const message = current.messages[i];
          if (message.role === 'user') { event.preventDefault(); editMessage(message); break; }
        }
      }
    };
    $('nativeChatStop').innerHTML = hooks.icon('IconStop', 14);
    $('nativeChatStop').setAttribute('aria-label', 'Stop');
    $('nativeChatStop').dataset.tip = 'Stop response';
    $('nativeChatStop').onclick = async () => {
      const id = current?.id; if (!id || switching || stopping) return;
      stopping = true; render();
      try { await window.radial.nativeChatStop(id); }
      catch (error) { if (current?.id === id) uiError = errorText(error); }
      finally { stopping = false; render(); }
    };
    window.radial.onNativeChatEvent(event => {
      if (event.discarded) { forget(event.id); return; }
      // Events and invoke replies travel separately, so a snapshot taken during
      // a handoff can land after the newer reply. It must not undo that state.
      const known = Math.max(cache.get(event.id)?.revision || 0, current?.id === event.id ? current.revision || 0 : 0);
      seen.set(event.id, Math.max(seen.get(event.id) || 0, event.revision || 0));
      if ((event.revision || 0) < known) return;
      // Apply message patches only to the visible chat. For a background
      // chat the summary invalidates any cached transcript.
      const { messagePatch, ...session }: ChatEvent & { messages?: ChatMessage[] } = event;
      if (session.id === current?.id) {
        const messages = cache.applyPatch(current, event);
        // Keep the sidebar up to date, but don't mark an incomplete
        // transcript as current or cache it for reuse on the next switch.
        if (!messages) { remember(session); resync(session.id); return; }
        session.messages = messages;
      }
      remember(session);
      if (session.id === current?.id) {
        const streaming = current.state === 'working' && session.state === 'working';
        current = session as ChatSession;
        if (terminalChatId === session.id && session.viewMode !== 'terminal' && !switching) { terminalChatId = null; setMode('chat'); }
        // Apply every patch in order, but paint a burst of deltas once per frame.
        if (streaming) {
          if (!renderFrame) renderFrame = requestAnimationFrame(() => { renderFrame = 0; render(); });
        } else render();
      }
    });
    setMode('chat'); refresh(); setInterval(() => { if (!document.hidden) refresh(); }, 400);
  }
  // A session launched in Chat need not have an xterm. Resolve its CLI
  // handle without building sidebar rows for the entire chat history.
  function agentChat(id: string): NativeChatRecord | undefined {
    if (id.startsWith('native:')) return cache.get(id.slice(7));
    for (const session of cache.values()) if (session.terminalId === id) return session;
    return undefined;
  }
  function stage(text: string, expectedId?: string): boolean {
    if (expectedId && (current?.id !== expectedId || mode !== 'chat')) return false;
    if (sending || loading || switching) return false;
    const input = $('nativeChatInput');
    input.value = [input.value, text].filter(Boolean).join('\n\n');
    if (current?.viewMode === 'terminal') switchView('chat'); else setMode('chat');
    input.dispatchEvent(new Event('input')); input.focus();
    return true;
  }
  window.RadialNativeChat = { configure, agentChat, quickEdit, refresh: () => composer && refresh(), send, history: () => enabled ? [...cache.values()].map(session => ({ session, term: termFor(session) })) : [], sendError: () => uiError || current?.error || (current?.state === 'approval' ? 'This chat is waiting for your approval. Respond to the pending request before sending another message.' : current?.state === 'working' ? 'This chat is still working. Wait for it to finish or stop it before sending another message.' : 'Could not send. Your message is still here to retry.'), terms, wireRow, createFor, select, firstChat, discard, persistPreview, selected: id => current?.id === id && (mode === 'chat' || terminalChatId === id), visibleId: () => enabled ? (mode === 'terminal' ? terminalChatId : current?.id) || null : null, enabled: () => enabled, active: () => enabled && mode === 'chat', terminal: (id, pickedIn) => { if (enabled) { if (pickedIn) pick(keyOf(pickedIn), id || null, false); terminalChatId = id || null; setMode('terminal'); } }, stage };
})();
