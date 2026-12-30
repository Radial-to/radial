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
