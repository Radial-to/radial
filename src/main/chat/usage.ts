import type { ChatUsage, ChatLimit } from '../../shared/radialApi';

// Provider replies are untrusted and vary by CLI version. Keep missing values
// distinct from zero, and never pass the account response through to the UI.
function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function limit(out: ChatLimit[], percent: unknown, minutes: unknown, reset: unknown) {
  if (typeof percent !== 'number' || !(percent >= 0 && percent <= 100)) return;
  const resetsAt = count(reset);
  if (resetsAt !== undefined && (resetsAt * 1000 <= Date.now() || resetsAt > 8640000000000)) return;
  out.push({ percent, minutes: count(minutes), resetsAt });
}

export function codexUsage(tokens: unknown, account?: unknown): ChatUsage {
  const report = fields(tokens), total = fields(report.total), last = fields(report.last);
  const limits: ChatLimit[] = [];
  const bucket = fields(fields(fields(account).rateLimitsByLimitId).codex ?? fields(account).rateLimits);
  for (const window of [bucket.primary, bucket.secondary]) {
    const row = fields(window);
    limit(limits, row.usedPercent, row.windowDurationMins, row.resetsAt);
  }
  return { limits, input: count(total.inputTokens), output: count(total.outputTokens),
    cached: count(total.cachedInputTokens), total: count(total.totalTokens),
    context: count(last.totalTokens), capacity: count(report.modelContextWindow) || undefined };
}

export function claudeUsage(snapshot: unknown, threadId: string, latest?: number): ChatUsage {
  const report = fields(snapshot);
  if (report.session !== threadId) return { limits: [], context: latest };
  const limits: ChatLimit[] = [];
  for (const [key, minutes] of [['five_hour', 300], ['seven_day', 10080]] as const) {
    const row = fields(report[key]);
    limit(limits, row.used, minutes, row.reset);
  }
  const cost = report.cost;
  return { limits, asOf: count(report.at), context: count(report.context) ?? latest, capacity: count(report.capacity) || undefined,
    cost: typeof cost === 'number' && cost >= 0 && Number.isFinite(cost) ? cost : undefined };
}

// A Claude message may occupy multiple transcript lines. Only the last
// request's input is a context reading. Adding lines would double count.
export function claudeInput(usage: unknown): number | undefined {
  const row = fields(usage);
  const input = count(row.input_tokens);
  if (input === undefined) return;
  return count(input + (count(row.cache_read_input_tokens) ?? 0) + (count(row.cache_creation_input_tokens) ?? 0));
}
