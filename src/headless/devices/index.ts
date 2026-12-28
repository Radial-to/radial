/**
 * `radial devices pair | start | status | remove`: this computer takes requests
 * made in Radial and runs them with the agent the person is already signed in
 * to (Claude Code or Codex), in a throwaway checkout, and sends back only the
 * change. The sign-in never leaves this computer. Device protocol v1.
 */
import fs from 'fs';
import os from 'os';
import * as agents from './agents';
import { DeviceClient } from './client';
import { killAllNow } from './runner';
import { plain } from './text';
import { baseUrl, readDevice, removeDevice, sameHost, where, writeDevice, deviceFile } from './store';
import type { DeviceFile, Where } from './store';
import type { CliIo, Flags } from '../../main/cli';

type DevIo = Pick<CliIo, 'stdout' | 'stderr' | 'env'>;

/** What the commands reach for outside this module; tests replace them. */
export const deps = {
  fetch: ((...a: Parameters<typeof fetch>) => fetch(...a)) as typeof fetch,
  detect: (env: NodeJS.ProcessEnv): Promise<agents.AgentInfo[]> => agents.detectAgents(env),
  hostname: (): string => os.hostname(),
  where: (env: NodeJS.ProcessEnv): Where => where(env),
  newSocket: undefined as undefined | ((url: string, token: string) => any),
  timing: undefined as undefined | Record<string, number>,
  /** Where Ctrl-C comes from. */
  exit: (code: number): never => process.exit(code),
  onInterrupt: (fn: () => void): (() => void) => { for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, fn); return () => { for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(s, fn); }; },
};

export const cliVersion = (): string => { try { return (require('../../../package.json') as { version: string }).version; } catch { return 'unknown'; } };

const LABEL: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor' };
const TOKEN = /^rdt_[A-Za-z0-9_-]{43}$/;

/** The computer's name, as a person would call it: no `.local` or domain. */
export function defaultName(): string { return (deps.hostname() || 'This computer').replace(/\.(local|lan|home|localdomain)$/i, '') || 'This computer'; }

/** A pairing code as typed, shown the way the server prints it: XXXX-XXXX in capitals. */
export function formatCode(raw: string): string {
  const c = raw.replace(/[\s-]/g, '').toUpperCase();
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : raw.trim();
}

/** The Radial address to pair with: --url, else RADIAL_URL, else production. An origin only, https unless it is this machine. */
export function chosenBase(flags: Flags, env: NodeJS.ProcessEnv): string {
  const fromFlag = typeof flags.url === 'string' && flags.url;
  const raw = fromFlag ? flags.url as string : baseUrl(env);
  const from = fromFlag ? '--url' : 'RADIAL_URL';
  if (!fromFlag && raw === baseUrl({})) return raw; // production
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`${from} takes the address Radial runs at, like https://app.radial.to, not "${raw}".`); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error(`${from} must be an https address (http only for this computer).`);
  return u.origin;
}

const oneLine = (s: unknown): string => plain(s);

async function pair(positional: string[], flags: Flags, io: DevIo): Promise<number> {
  const w = deps.where(io.env);
  if (!positional[0]) { io.stderr.write('radial devices pair needs the code Radial shows: radial devices pair ABCD-EFGH [--name <name>]\n'); return 2; }
  const existing = readDevice(w);
  if (existing) { io.stderr.write(`This computer is already paired as ${plain(existing.name, 60)}. Run \`radial devices remove\` first to pair it again.\n`); return 1; }
  let base: string;
  try { base = chosenBase(flags, io.env); } catch (e) { io.stderr.write(`${(e as Error).message}\n`); return 2; }
  const name = plain(typeof flags.name === 'string' && plain(flags.name) ? flags.name : defaultName(), 60) || 'computer';
  let res: Response;
  try {
    res = await deps.fetch(`${base}/api/devices/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: formatCode(positional[0]), name, os: process.platform, arch: process.arch, cliVersion: cliVersion() }), redirect: 'error' });
  } catch { io.stderr.write(`Couldn't reach ${new URL(base).host}. Check the connection and try again.\n`); return 1; }
  if (res.status === 429) { io.stderr.write('Too many tries. Wait a few minutes and try again.\n'); return 1; }
  let body: Record<string, unknown> = {};
  try { body = (await res.json()) as Record<string, unknown>; } catch { /* handled below */ }
  if (res.status === 413) { io.stderr.write("Radial couldn't read that pairing request. Update radial-cli and try again.\n"); return 1; }
  if (res.status === 409) { io.stderr.write(`${oneLine(body.message) || 'This account has too many computers paired. Remove one in Radial, then try again.'}\n`); return 1; }
  if (res.status === 400) { io.stderr.write(`That code didn't work${body.message ? `: ${oneLine(body.message)}` : '.'} Get a new code in Radial and try again.\n`); return 1; }
  if (!res.ok || typeof body.token !== 'string' || typeof body.deviceId !== 'string' || typeof body.connectUrl !== 'string') { io.stderr.write(`Radial didn't pair this computer (HTTP ${res.status}). Try again in a moment.\n`); return 1; }
  if (!TOKEN.test(body.token)) { io.stderr.write('Radial answered with something this version does not understand. Update radial-cli and try again.\n'); return 1; }
  if (!sameHost(body.connectUrl, base)) { io.stderr.write('Radial named a different address to connect to than the one it was asked at, so nothing was saved.\n'); return 1; }
  const d: DeviceFile = { deviceId: body.deviceId, token: body.token, name, base, connectUrl: body.connectUrl, pairedAt: new Date().toISOString() };
  try { writeDevice(w, d); } catch { io.stderr.write(`Couldn't save the pairing in ${w.platform === 'win32' ? 'the config folder' : 'the config folder'}. Check that this folder can be written, then try again.\n`); return 1; }
  io.stdout.write(`Paired as ${plain(name, 60)}. Run \`radial devices start\` to take requests.\n`);
  return 0;
}

async function start(io: DevIo): Promise<number> {
  const w = deps.where(io.env);
  const device = readDevice(w);
  if (!device) { io.stderr.write('This computer is not paired. Run `radial devices pair <code>` first.\n'); return 1; }
  if (typeof WebSocket === 'undefined' && !deps.newSocket) { io.stderr.write('radial devices needs Node 22.18 or newer. Update Node, then run it again.\n'); return 1; }
  const client = new DeviceClient({
    w, device, cliVersion: cliVersion(), name: device.name,
    log: (line) => { try { io.stdout.write(plain(line, 600) + '\n'); } catch { /* the terminal is gone */ } },
    detect: () => deps.detect(io.env),
    timing: deps.timing, newSocket: deps.newSocket, fetch: deps.fetch === undefined ? undefined : deps.fetch,
  });
  let interrupted = 0;
  const off = deps.onInterrupt(() => {
    if (++interrupted > 1) { killAllNow(); deps.exit(130); return; } // a second Ctrl-C does not wait: nothing it started outlives it
    io.stdout.write('Stopping…\n');
    void client.stop();
  });
  process.on('exit', killAllNow);
  try {
    const code = await client.run();
    return code;
  } finally { off(); process.off('exit', killAllNow); }
}

async function status(flags: Flags, io: DevIo): Promise<number> {
  const w = deps.where(io.env);
  const device = readDevice(w);
  if (!device) {
    if (flags.json) io.stdout.write(JSON.stringify({ paired: false }) + '\n'); else io.stdout.write('Not paired. Run `radial devices pair <code>` to pair this computer.\n');
    return 1;
  }
  const host = new URL(device.base).host;
  // Reaching the host is all this checks: connecting for real would take the place of a running `radial devices start`.
  let reachable = false;
  try { const r = await deps.fetch(device.base, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000) }); reachable = r.status > 0; } catch { reachable = false; }
  const list = await deps.detect(io.env);
  if (flags.json) { io.stdout.write(JSON.stringify({ paired: true, name: device.name, host, reachable, agents: list }) + '\n'); return 0; }
  const lines = [`Name:   ${plain(device.name, 60)}`, `Host:   ${host}`, `Reach:  ${reachable ? 'can reach it' : "can't reach it"}`, 'Agents:'];
  for (const a of list) lines.push(`  ${LABEL[a.id] || plain(a.id, 40)} ${plain(a.version, 60)}, ${a.signedIn === true ? 'signed in' : a.signedIn === false ? 'signed out' : 'sign-in unknown'}${a.id === 'cursor' ? ' (not used for jobs yet)' : ''}`);
  if (!list.length) lines.push('  none found: install Claude Code or Codex and sign in to it');
  io.stdout.write(lines.join('\n') + '\n');
  return 0;
}

async function remove(io: DevIo): Promise<number> {
  const w = deps.where(io.env);
  const device = readDevice(w);
  if (!device) { io.stdout.write('This computer is not paired.\n'); return 0; }
  let told = false;
  try {
    if (sameHost(`${device.base}/api/devices/unpair`, device.base)) {
      const r = await deps.fetch(`${device.base}/api/devices/unpair`, { method: 'POST', headers: { authorization: `Bearer ${device.token}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
      told = r.ok || r.status === 401;
    }
  } catch { told = false; }
  const gone = removeDevice(w) || !fs.existsSync(deviceFile(w));
  if (!gone) { io.stderr.write('Could not delete the pairing file. Check its permissions and try again.\n'); return 1; }
  io.stdout.write(told ? `Removed ${plain(device.name, 60)}. It no longer takes requests.\n` : `Removed ${plain(device.name, 60)} from this computer. Radial could not be reached, so remove it there too.\n`);
  return 0;
}

/** `radial devices <action>`: 0, 1 when it could not, 2 for a wrong command. */
export async function command(verb: string, positional: string[], flags: Flags, io: DevIo): Promise<number> {
  switch (verb) {
    case 'devices pair': return pair(positional, flags, io);
    case 'devices start': return start(io);
    case 'devices status': return status(flags, io);
    case 'devices remove': return remove(io);
    default: io.stderr.write('radial devices needs one of: pair <code>, start, status, remove\n'); return 2;
  }
}
