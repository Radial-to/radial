import type { ChatEvent, ChatMessage, ChatSession, ChatSummary } from '../../shared/radialApi';

/** Keep all sidebar entries, but only the two most recently viewed transcripts.
 * A background event replaces its chat with a summary, invalidating reuse. */
export class HistoryCache {
  private readonly records = new Map<string, ChatSummary | ChatSession>();
  private readonly recent = new Set<string>();
  private readonly streamBuffers = new WeakSet<ChatMessage[]>();

  get(id: string) { return this.records.get(id); }
  values() { return this.records.values(); }
  delete(id: string) { this.recent.delete(id); this.records.delete(id); }

  remember(session: ChatSummary | ChatSession): void {
    const { id } = session;
    if ((this.records.get(id)?.revision || 0) > (session.revision || 0)) return;
    this.records.set(id, session);
    this.recent.delete(id);
    if (!('messages' in session)) return;
    if (session.state !== 'working') this.streamBuffers.delete(session.messages);
    this.recent.add(id);
    if (this.recent.size > 2) {
      const oldest = this.recent.values().next().value!;
      this.recent.delete(oldest);
      const { messages, ...summary } = this.records.get(oldest) as ChatSession;
      this.records.set(oldest, { ...summary, messageCount: messages.length });
    }
  }

  /** Only write into arrays we made for the live stream. IPC snapshots can be
   * frozen, and a saved idle transcript may still be in use by the sidebar. */
  applyPatch(current: ChatSession, event: ChatEvent): ChatMessage[] | undefined {
    const base = current.messages, patch = event.messagePatch;
    if (!patch || current.id !== event.id) return undefined;
    const { from, messages } = patch;
    if (from === 0) return messages;
    // A missed event may have changed an earlier row without changing the
    // length. Wait for a full snapshot before accepting another partial tail.
    if (from > base.length || (event.revision || 0) > (current.revision || 0) + 1) return undefined;
    if (from === base.length && !messages.length) return base;
    const result = this.streamBuffers.has(base) ? base : base.slice(0, from);
    // A tool finishing can replace several rows. A long tail can exceed
    // the argument limit of push(...messages).
    for (let i = 0; i < messages.length; i++) result[from + i] = messages[i];
    result.length = from + messages.length;
    this.streamBuffers.add(result);
    return result;
  }

  reuse(summary: ChatSummary): ChatSession | undefined {
    const record = this.records.get(summary.id);
    if (summary.state !== 'idle' || !summary.revision || record?.revision !== summary.revision ||
        !('messages' in record) || record.messages.length !== summary.messageCount) return;
    // Preview saves don't advance the revision. Always use the new metadata.
    return { ...summary, messages: record.messages };
  }
}

type TranscriptGroup =
  | { key: string; message: ChatMessage; tools?: undefined; edits?: undefined }
  | { key: string; tools: ChatMessage[]; message?: undefined; edits?: undefined }
  | { key: string; edits: ChatMessage[]; user?: ChatMessage; message?: undefined; tools?: undefined };

/** Keep whole turns while grouping so a review always has its prompt and all its edits.
 * The visible window may extend back to a row the reader is still looking at. */
export function visibleGroups(messages: ChatMessage[], chat: Pick<ChatSession, 'home' | 'state'>, size: number, anchor?: string) {
  // Count a lower bound on rows from the end. Adjacent tools share one row
  // and completed edits may add a review, so never count those reviews here.
  let start = messages.length, rows = 0, seeking = !!anchor;
  while (start > 0) {
    const message = messages[--start];
    if (message.role !== 'tool' || messages[start + 1]?.role !== 'tool') rows++;
    if (seeking && (message.id === anchor || 'tools:' + message.id === anchor || 'review:' + message.id === anchor)) seeking = false;
    if (!seeking && rows >= size && message.role === 'user') break;
  }

  const groups: TranscriptGroup[] = [];
  let edits: ChatMessage[] = [], user: ChatMessage | undefined;
  function finishTurn() {
    if (edits.length) groups.push({ key: 'review:' + edits[0].id, edits, user });
    edits = [];
  }
  for (let i = start; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === 'user') { finishTurn(); user = message; }
    if (!chat.home && message.role === 'tool' && message.status === 'completed' && message.changes?.length) edits.push(message);
    if (message.role === 'tool' && groups.at(-1)?.tools) groups.at(-1)!.tools!.push(message);
    else groups.push(message.role === 'tool' ? { key: 'tools:' + message.id, tools: [message] } : { key: message.id, message });
  }
  if (chat.state === 'idle' || chat.state === 'error') finishTurn();

  const first = anchor ? groups.findIndex(group => group.key === anchor) : -1;
  const hidden = Math.max(0, groups.length - size);
  const offset = first < 0 ? hidden : Math.min(first, hidden);
  return { groups: offset ? groups.slice(offset) : groups, earlier: start > 0 || offset > 0 };
}

/** Summarize only unambiguous actions. Never promote raw arguments, queries,
 * tool output or an arbitrary shell pipeline into the collapsed activity row. */
function stepLabel(step: ChatMessage): string | undefined {
  const live = step.status === 'inProgress';
  if (!live && step.status !== 'completed') return;
  const file = (path: unknown) => {
    if (typeof path !== 'string') return;
    const name = path.split(/[\\/]/).pop();
    return name && /^[\p{L}\p{N}_. -]{1,48}$/u.test(name) ? name : undefined;
  };
  if (step.name === 'File changes' && step.changes?.length === 1) {
    const name = file(step.changes[0].path);
    if (name) return (live ? 'Editing ' : 'Edited ') + name;
  }
  if (step.name === 'Search') return live ? 'Searching the web' : 'Searched the web';
  if (step.name === 'Grep' || step.name === 'Glob') return live ? 'Searching files' : 'Searched files';
  let command = step.text;
  if (['Read', 'Edit', 'Write', 'MultiEdit', 'Bash'].includes(step.name || '')) {
    if (step.text.length > 16384) return;
    try {
      const args = JSON.parse(step.text);
      if (step.name !== 'Bash') {
        const name = file(args.file_path);
        if (name) return (step.name === 'Read' ? live ? 'Reading ' : 'Read ' : live ? 'Editing ' : 'Edited ') + name;
        return;
      }
      command = args.command;
    } catch { return; }
  } else if (step.name !== 'Terminal') return;
  if (typeof command !== 'string' || command.length > 1024) return;
  command = command.trim().replace(/^(?:\/bin\/)?(?:ba|z)?sh -lc '([^']+)'$/, '$1');
  if (/[;&|`$<>\r\n()]/.test(command)) return;
  const read = command.match(/^cat (?:-- )?([^\s-]\S*)$/);
  if (read && file(read[1])) return (live ? 'Reading ' : 'Read ') + file(read[1]);
  if (/^(?:rg|grep|find) /.test(command)) return live ? 'Searching files' : 'Searched files';
  if (/^git (?:diff|status)(?: |$)/.test(command)) return live ? 'Checking changes' : 'Checked changes';
  if (/^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|node --test|pytest)(?: |$)/.test(command)) return live ? 'Running tests' : 'Ran tests';
  if (/^(?:npm|pnpm|yarn|bun) (?:run )?build(?: |$)/.test(command)) return live ? 'Running build' : 'Ran build';
  return;
}

export function activityLabel(tools: ChatMessage[]): string {
  const live = tools.find(tool => tool.status === 'inProgress');
  if (live || tools.length === 1) {
    const label = stepLabel(live || tools[0]);
    if (label) return label;
  }
  if (live) {
    if (live.name === 'Terminal') return 'Running a command';
    if (live.name === 'File changes') return 'Editing files';
    return live.name || 'Working';
  }
  const commands = tools.filter(tool => tool.name === 'Terminal').length;
  const edits = tools.filter(tool => tool.changes?.length && tool.status === 'completed');
  if (edits.length && commands + edits.length === tools.length) {
    const count = new Set(edits.flatMap(tool => tool.changes!.map(change => change.path))).size;
    const files = count === 1 ? '1 file' : count + ' files';
    if (!commands) return 'Edited ' + files;
    return 'Ran ' + commands + (commands === 1 ? ' command' : ' commands') + ', edited ' + files;
  }
  if (commands === tools.length) return commands === 1 ? 'Ran a command' : 'Ran ' + commands + ' commands';
  if (tools.length === 1) return tools[0].name || '1 step';
  return tools.length + ' steps';
}

// A portable branch is editable before it goes to a provider. Only visible
// conversation text belongs here, never tool output, files or sourceText.
export function conversationDraft(messages: ChatMessage[], display: (message: ChatMessage) => string, compact: boolean) {
  const rows: string[] = [];
  let remaining = compact ? 5600 : 160000;
  let shortened = false, replied = false;
  const first = messages.find(m => m.role === 'user');
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'tool' || (compact && m === first)) continue;
    if (compact && replied && m.role === 'assistant') { shortened = true; continue; }
    const text = display(m).trim();
    if (!text) continue;
    replied = m.role === 'assistant';
    const label = replied ? 'Assistant' : 'You';
    const size = Math.min(remaining - label.length - 8, compact ? (replied ? 900 : 500) : remaining);
    if (size < 1) { shortened = true; break; }
    const fragment = text.length > size ? text.slice(0, size) + '…' : text;
    if (fragment !== text) shortened = true;
    const row = label + ': ' + fragment;
    rows.push(row);
    remaining -= row.length + 2;
  }
  if (compact && first) {
    const text = display(first).trim();
    if (text) rows.push('Original request: ' + (text.length > 600 ? text.slice(0, 600) + '…' : text));
  }
  if (!rows.length) return '';
  const heading = compact ? 'Conversation recap (excerpts)' : shortened ? 'Recent conversation (truncated)' : 'Previous conversation';
  return heading + ' for reference only. Follow the new request below.\n\n' + rows.reverse().join('\n\n') + '\n\nNew request:\n';
}
