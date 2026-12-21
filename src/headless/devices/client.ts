/**
 * The connection to Radial: connect with the device token as a Bearer header
 * (never in the URL), say hello with what this computer can run, send a ping
 * every 25 s, treat 70 s of silence as offline, and reconnect with backoff
 * (1, 2, 4 … 60 s, ±20%). Close codes 4401, 4409 and 4426 stop it for good.
 */
import * as agents from './agents';
import { Runner } from './runner';
import type { Job } from './runner';
import { removeDevice, sameHost } from './store';
import type { DeviceFile, Where } from './store';

export interface Timing { burst: number; perSec: number; connectFloorMs: number; pingMs: number; idleMs: number; recheckMs: number; backoffBaseMs: number; backoffMaxMs: number; stableMs: number; jitter: number; random: () => number }
export const TIMING: Timing = { burst: 100, perSec: 2, connectFloorMs: 6000, pingMs: 25000, idleMs: 70000, recheckMs: 5 * 60 * 1000, backoffBaseMs: 1000, backoffMaxMs: 60000, stableMs: 60000, jitter: 0.2, random: Math.random };

/** The wait before reconnect attempt n (0 is the first). */
export function backoffMs(n: number, t: Pick<Timing, 'backoffBaseMs' | 'backoffMaxMs' | 'jitter' | 'random'>): number {
  const base = Math.min(t.backoffMaxMs, t.backoffBaseMs * 2 ** Math.min(n, 20));
  return Math.round(base * (1 + (t.random() * 2 - 1) * t.jitter));
}

/** Radial takes at most 300 steps for a job and 4,000 characters of text in one. */
export const MAX_STEPS = 300;
const MAX_TEXT = 4000;

export const STOP_MESSAGES: Record<number, string> = {
  4401: 'This device was removed. Pair it again with a new code from Radial (Account, Devices, Add device).',
  4409: 'This device connected again from another place, so this one stopped. It will not reconnect.',
  4426: 'Update radial-cli: run `npm install -g radial-cli@latest` (or `npx -y radial-cli@latest devices start`), then start again.',
};
export const PROTOCOL = 1;
export const PROTOCOL_MESSAGE = `This radial-cli speaks Device protocol ${PROTOCOL} and Radial answered with a different one. Update radial-cli: run \`npm install -g radial-cli@latest\`.`;

type Socket = { send(data: string): void; close(code?: number, reason?: string): void; onopen: any; onmessage: any; onclose: any; onerror: any; readyState: number };

export interface ClientOpts {
  w: Where; device: DeviceFile; cliVersion: string; name: string;
  log(line: string): void;
  detect(): Promise<agents.AgentInfo[]>;
  timing?: Partial<Timing>;
  newSocket?(url: string, token: string): Socket;
  fetch?: typeof fetch;
  graceMs?: number;
}

export class DeviceClient {
  private t: Timing;
  private ws: Socket | null = null;
  /** Answers and errors, ahead of steps; both wait here when the connection is down or the send budget is spent. */
  private control: { jobId?: string; text: string }[] = [];
  private steps: { jobId: string; step: Record<string, any> }[] = [];
  private emitted = new Map<string, number>();
  private tokens: number;
  private tokensAt = Date.now();
  private pump: NodeJS.Timeout | null = null;
  /** Jobs whose last word (a result or an error) is still waiting for a connection: hello keeps saying they are running, or Radial fails them as lost. */
  private unsent = new Set<string>();
  private list: agents.AgentInfo[] = [];
  private stopping = false;
  private attempt = 0;
  private openedAt = 0;
  private lastSeen = 0;
  private timers: NodeJS.Timeout[] = [];
  private retry: NodeJS.Timeout | null = null;
  private finish!: (code: number) => void;
  private ended: Promise<number>;
  readonly runner: Runner;

  private o: ClientOpts;
  constructor(o: ClientOpts) {
    this.o = o;
    this.t = { ...TIMING, ...(o.timing || {}) };
    this.tokens = this.t.burst;
    this.ended = new Promise((r) => { this.finish = r; });
    this.runner = new Runner({ w: o.w, device: o.device, agents: () => this.list, send: (m) => this.send(m), log: o.log, fetch: o.fetch, pending: (id) => this.unsent.has(id), graceMs: o.graceMs });
  }

  /** Connects and takes jobs until stopped; the exit code: 0 for a stop the person asked for, 1 when Radial ended it. */
  async run(): Promise<number> {
    this.list = await this.o.detect();
    if (!sameHost(this.o.device.connectUrl, this.o.device.base)) { this.o.log('This device was paired with a different address than it would now connect to. Remove it and pair it again.'); return 1; }
    this.connect();
    this.timers.push(setInterval(() => { void this.recheck(); }, this.t.recheckMs));
    return this.ended;
  }

  /** Stops cleanly: the running job is stopped and answered first. */
  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    if (this.retry) clearTimeout(this.retry);
    await this.runner.stop('stopped');
    this.end(0, 1000);
  }

  private end(code: number, wsCode?: number): void {
    this.stopping = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.retry) clearTimeout(this.retry);
    if (this.pump) clearTimeout(this.pump);
    const ws = this.ws; this.ws = null;
    if (ws) { try { ws.close(wsCode ?? 1000); } catch { /* already closed */ } }
    this.finish(code);
  }

  /**
   * Everything goes through a budget below Radial's (about 100 at once, then 2 a second), so a busy agent can't make
   * Radial close the connection. What doesn't fit waits: answers and errors first, never dropped; steps after them,
   * with neighbouring text merged, and none past 300 for a job.
   */
  private send(m: Record<string, unknown>): void {
    if (m.type === 'step' && typeof m.jobId === 'string') {
      const step = m.step as Record<string, any>;
      const last = this.steps[this.steps.length - 1];
      if (step && step.kind === 'text' && last && last.jobId === m.jobId && last.step.kind === 'text' && String(last.step.text).length + 1 + String(step.text).length <= MAX_TEXT) {
        last.step = { ...last.step, text: `${last.step.text}\n${step.text}` }; return;
      }
      const queued = this.steps.filter((x) => x.jobId === m.jobId).length;
      if ((this.emitted.get(m.jobId) || 0) + queued >= MAX_STEPS) return;
      this.steps.push({ jobId: m.jobId, step: step }); this.drain(); return;
    }
    const jobId = typeof m.jobId === 'string' ? m.jobId : undefined;
    if ((m.type === 'result' || m.type === 'error') && jobId && m.code !== 'busy') this.unsent.add(jobId);
    this.control.push({ jobId, text: JSON.stringify(m) });
    this.drain();
  }

  private refill(): void {
    const now = Date.now();
    this.tokens = Math.min(this.t.burst, this.tokens + ((now - this.tokensAt) / 1000) * this.t.perSec); this.tokensAt = now;
  }

  /** Sends what the budget allows, answers first; whatever is left waits for the next token. */
  private drain(): void {
    if (this.pump) { clearTimeout(this.pump); this.pump = null; }
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    this.refill();
    while (this.tokens >= 1 && (this.control.length || this.steps.length)) {
      let text: string, jobId: string | undefined, isStep = false;
      if (this.control.length) { const c = this.control.shift()!; text = c.text; jobId = c.jobId; }
      else {
        const x = this.steps.shift()!;
        const n = (this.emitted.get(x.jobId) || 0) + 1; this.emitted.set(x.jobId, n);
        text = JSON.stringify({ type: 'step', jobId: x.jobId, seq: n, step: x.step }); isStep = true;
      }
      try { ws.send(text); } catch { if (isStep) { /* the close handler reconnects; this step is lost with the connection */ } else this.control.unshift({ jobId, text }); return; }
      this.tokens -= 1;
      if (!isStep && jobId) {
        const m = JSON.parse(text) as { type: string };
        if (m.type === 'result' || m.type === 'error') { this.unsent.delete(jobId); this.steps = this.steps.filter((x) => x.jobId !== jobId); this.emitted.delete(jobId); }
      }
    }
    if (this.control.length || this.steps.length) {
      this.pump = setTimeout(() => { this.pump = null; this.drain(); }, Math.max(10, Math.ceil(((1 - this.tokens) / this.t.perSec) * 1000)));
    }
  }

  private hello(): void {
    this.sendNow({ type: 'hello', os: process.platform, arch: process.arch, cliVersion: this.o.cliVersion, name: this.o.name, agents: this.list.map((a) => ({ id: a.id, version: a.version, signedIn: a.signedIn })), running: this.runner.running ?? [...this.unsent][0] ?? null });
  }
  private sendNow(m: Record<string, unknown>): void { if (this.ws && this.ws.readyState === 1) { this.refill(); this.tokens = Math.max(0, this.tokens - 1); this.ws.send(JSON.stringify(m)); } }

  private async recheck(): Promise<void> {
    const next = await this.o.detect();
    const changed = JSON.stringify(next) !== JSON.stringify(this.list);
    this.list = next;
    if (changed) this.hello();
  }

  private connect(): void {
    if (this.stopping) return;
    let ws: Socket;
    try { ws = (this.o.newSocket || defaultSocket)(this.o.device.connectUrl, this.o.device.token); } catch { this.scheduleReconnect('', this.t.connectFloorMs); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.openedAt = Date.now(); this.lastSeen = Date.now();
      this.tokens = this.t.burst; this.tokensAt = Date.now(); // a new connection has a new budget on Radial's side
      this.hello();
      this.drain();
      const pinger = setInterval(() => { try { ws.send('{"type":"ping"}'); } catch { /* the close handler reconnects */ } }, this.t.pingMs);
      const watch = setInterval(() => { if (Date.now() - this.lastSeen > this.t.idleMs) this.dropped(ws, 4000); }, Math.max(10, Math.min(5000, this.t.idleMs / 4)));
      this.timers.push(pinger, watch);
      (ws as any).__timers = [pinger, watch];
    };
    ws.onmessage = (ev: { data: unknown }) => { this.lastSeen = Date.now(); this.message(String(ev.data)); };
    // A refused upgrade (such as HTTP 429) reports an error and may never report a close: a connection that never opened is over.
    ws.onerror = () => { if (ws.readyState === 0) this.dropped(ws, 1000); }; // only a connection that never opened; a close code is left to onclose
    ws.onclose = (ev: { code: number; retryAfter?: number }) => this.closed(ws, ev && typeof ev.code === 'number' ? ev.code : 1006, ev && typeof ev.retryAfter === 'number' ? ev.retryAfter : 0);
  }

  /** The connection went quiet: treat it as closed. */
  private dropped(ws: Socket, code: number): void {
    ws.onclose = null; ws.onmessage = null; ws.onopen = null; ws.onerror = null;
    try { ws.close(code); } catch { /* gone already */ }
    this.closed(ws, 1006);
  }

  private closed(ws: Socket, code: number, retryAfter = 0): void {
    for (const t of ((ws as any).__timers as NodeJS.Timeout[] | undefined) || []) { clearInterval(t); this.timers = this.timers.filter((x) => x !== t); }
    if (this.ws !== ws) return;
    this.ws = null;
    if (this.stopping) return;
    if (STOP_MESSAGES[code]) {
      if (code === 4401) removeDevice(this.o.w);
      this.o.log(STOP_MESSAGES[code]);
      void this.runner.stop('removed').finally(() => this.end(1));
      return;
    }
    if (this.pump) { clearTimeout(this.pump); this.pump = null; }
    // A connection that never opened may have been turned away for connecting too often (HTTP 429, wait `retry-after`
    // seconds). The WebSocket here doesn't say which, so every failed attempt waits at least that long.
    const refused = !this.openedAt;
    if (this.openedAt && Date.now() - this.openedAt >= this.t.stableMs) this.attempt = 0;
    this.openedAt = 0;
    this.scheduleReconnect(code === 4429 ? 'Radial closed the connection because too many messages were sent.' : '', refused ? Math.max(this.t.connectFloorMs, retryAfter * 1000) : 0);
  }

  private scheduleReconnect(why = '', atLeastMs = 0): void {
    if (this.stopping) return;
    const wait = Math.max(backoffMs(this.attempt++, this.t), atLeastMs);
    this.o.log(`${why || 'Disconnected.'} Trying again in ${Math.max(1, Math.round(wait / 1000))} s.`.trim());
    this.retry = setTimeout(() => this.connect(), wait);
  }

  private message(text: string): void {
    let m: Record<string, any>;
    try { m = JSON.parse(text); } catch { return; }
    switch (m && m.type) {
      case 'welcome':
        if (m.protocol !== PROTOCOL) { this.o.log(PROTOCOL_MESSAGE); void this.runner.stop('removed').finally(() => this.end(1)); return; }
        if (typeof m.minCliVersion === 'string' && !agents.versionAtLeast(this.o.cliVersion, m.minCliVersion)) { this.o.log(STOP_MESSAGES[4426]); void this.runner.stop('removed').finally(() => this.end(1)); return; }
        this.o.log(`Connected as ${this.o.name}. Waiting for jobs.`);
        return;
      case 'job': this.runner.handleJob(m as Job); return;
      case 'cancel': if (typeof m.jobId === 'string') void this.runner.cancel(m.jobId, String(m.reason || 'stopped')); return;
      default: return; // pong, and anything this version doesn't know
    }
  }
}

function defaultSocket(url: string, token: string): Socket {
  const WS = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => Socket;
  return new WS(url, { headers: { Authorization: `Bearer ${token}` } });
}
