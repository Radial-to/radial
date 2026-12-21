/**
 * Where `radial devices` keeps its files: the device token in the config dir
 * (device.json, mode 0600, in a 0700 folder) and the cached git mirrors and
 * job folders in the cache dir. The token is read here and sent only as the
 * Bearer header to the host it was paired with; nothing prints or logs it.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface Where { env: NodeJS.ProcessEnv; platform: NodeJS.Platform; home: string }
export const where = (env: NodeJS.ProcessEnv = process.env): Where => ({ env, platform: process.platform, home: os.homedir() });

/** $XDG_CONFIG_HOME/radial (else ~/.config/radial), ~/Library/Application Support/radial on a Mac, %APPDATA%\radial on Windows. */
export function configDir(w: Where): string {
  if (w.platform === 'darwin') return path.join(w.home, 'Library', 'Application Support', 'radial');
  if (w.platform === 'win32') return path.join(w.env.APPDATA || path.join(w.home, 'AppData', 'Roaming'), 'radial');
  return path.join(w.env.XDG_CONFIG_HOME || path.join(w.home, '.config'), 'radial');
}
/** The CLI's cache: mirrors and job folders. */
export function cacheDir(w: Where): string {
  if (w.platform === 'darwin') return path.join(w.home, 'Library', 'Caches', 'radial');
  if (w.platform === 'win32') return path.join(w.env.LOCALAPPDATA || path.join(w.home, 'AppData', 'Local'), 'radial', 'Cache');
  return path.join(w.env.XDG_CACHE_HOME || path.join(w.home, '.cache'), 'radial');
}

export interface DeviceFile {
  deviceId: string;
  token: string;
  name: string;
  /** The Radial host this device was paired with: the Bearer token goes to it and nowhere else. */
  base: string;
  connectUrl: string;
  pairedAt: string;
}

export const deviceFile = (w: Where): string => path.join(configDir(w), 'device.json');

/** The paired device, or null when there is no file or it isn't one. */
export function readDevice(w: Where): DeviceFile | null {
  try {
    const d = JSON.parse(fs.readFileSync(deviceFile(w), 'utf8')) as Partial<DeviceFile>;
    if (typeof d.token !== 'string' || typeof d.deviceId !== 'string' || typeof d.base !== 'string' || typeof d.connectUrl !== 'string') return null;
    return { deviceId: d.deviceId, token: d.token, name: typeof d.name === 'string' ? d.name : 'this computer', base: d.base, connectUrl: d.connectUrl, pairedAt: typeof d.pairedAt === 'string' ? d.pairedAt : '' };
  } catch { return null; }
}

/** Writes device.json at mode 0600 in a 0700 folder, by a temp file and a rename so a crash leaves the old one or the new one. */
export function writeDevice(w: Where, d: DeviceFile): void {
  const dir = configDir(w);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* a folder this user doesn't own: the write below says so */ }
  const tmp = path.join(dir, `.device-${process.pid}-${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, deviceFile(w));
}

export function removeDevice(w: Where): boolean {
  try { fs.rmSync(deviceFile(w)); return true; } catch { return false; }
}

/** The Radial host: RADIAL_URL, else the default. A trailing slash is dropped. */
export function baseUrl(env: NodeJS.ProcessEnv): string {
  return (env.RADIAL_URL || 'https://app.radial.to').replace(/\/+$/, '');
}

/** Whether a URL may carry the device token: the paired host's own origin, and https unless that host is this machine. */
export function sameHost(url: string, base: string): boolean {
  try {
    const u = new URL(url), b = new URL(base);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(b.hostname);
    const scheme = (p: string) => p.replace(/^ws/, 'http');
    if (u.host !== b.host || scheme(u.protocol) !== b.protocol) return false;
    return b.protocol === 'https:' || loopback;
  } catch { return false; }
}
