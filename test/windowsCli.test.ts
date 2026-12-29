// Radial on Windows starts the program behind an installed CLI's .cmd file, never
// cmd.exe. The files are laid out as the installers leave them, so this runs anywhere.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { cliCommand, windowsBinDirs } from '../src/main/env';
import { windowsHook } from '../src/main/chat/interactive';

const ARGS = ['--append-system-prompt', 'line one\nline "two" & calc | %PATH% ^ ü\\', ''];
function folder(t: TestContext): { root: string; put(file: string, text?: string): string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radial win cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, put(file, text = '') { const full = path.join(root, file); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, text); return full; } };
}
const npmShim = (target: string, flags = '') => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" ${flags} "%dp0%\\${target}" %*\r\n`;

test('an npm .cmd becomes node and its script, with every argument as it was', (t) => {
  const { root, put } = folder(t);
  const node = put('nodejs/node.exe'), script = put('npm/node_modules/@openai/codex/bin/codex.js');
  put('npm/codex', '#!/bin/sh'); put('npm/codex.cmd', npmShim('node_modules\\@openai\\codex\\bin\\codex.js'));
  const dirs = [path.join(root, 'npm'), path.join(root, 'nodejs')];
  assert.deepEqual(cliCommand('codex', ARGS, 'win32', dirs), { bin: node, args: [script, ...ARGS] });
  put('npm/codex.cmd', npmShim('node_modules\\@openai\\codex\\bin\\codex.js', '--no-warnings --enable-source-maps'));
  assert.deepEqual(cliCommand('codex', [], 'win32', dirs).args, ['--no-warnings', '--enable-source-maps', script]);
});

test('an npm .cmd for a native program starts that program, no Node needed', (t) => {
  const { root, put } = folder(t);
  const exe = put('node_modules/@anthropic-ai/claude-code/bin/claude.exe');
  const shim = put('claude.cmd', '@ECHO off\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
  assert.deepEqual(cliCommand(shim, ARGS, 'win32', [root]), { bin: exe, args: ARGS });
});

test('pnpm\'s .cmd is read too', (t) => {
  const { root, put } = folder(t);
  const node = put('nodejs/node.exe'), script = put('global/5/codex.js');
  put('bin/codex.cmd', '@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\global\\5\\codex.js" %*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\..\\global\\5\\codex.js" %*\r\n)\r\n');
  assert.deepEqual(cliCommand('codex', ARGS, 'win32', [path.join(root, 'bin'), path.join(root, 'nodejs')]), { bin: node, args: [script, ...ARGS] });
});

test('Cursor starts its newest installed version', (t) => {
  const { root, put } = folder(t);
  put('cursor-agent.cmd', 'powershell.exe -File "%SCRIPT_DIR%\\cursor-agent.ps1" %*');
  for (const v of ['2026.9.30-aaa111', '2026.12.29-c9d2c23', '2026.12.30-bad.new']) { put(`versions/${v}/node.exe`); put(`versions/${v}/index.js`); }
  const latest = path.join(root, 'versions', '2026.12.29-c9d2c23');
  assert.deepEqual(cliCommand('cursor-agent', ['acp'], 'win32', [root]), { bin: path.join(latest, 'node.exe'), args: [path.join(latest, 'index.js'), 'acp'] });
});

test('a .cmd Radial can\'t read is passed over for one it can, and refused alone', (t) => {
  const { root, put } = folder(t);
  put('a/codex.cmd', '@echo off\r\nvolta run codex %*\r\n');
  const exe = put('b/codex.exe');
  assert.equal(cliCommand('codex', [], 'win32', [path.join(root, 'a'), path.join(root, 'b')]).bin, exe);
  assert.throws(() => cliCommand('codex', [], 'win32', [path.join(root, 'a')]), /couldn’t start codex on Windows/);
  assert.throws(() => cliCommand('codex', [], 'win32', ['.']), /couldn’t start codex/);
});

test('Mac and Linux run the CLI as it is', () => {
  assert.deepEqual(cliCommand('/usr/local/bin/codex', ARGS, 'darwin'), { bin: '/usr/local/bin/codex', args: ARGS });
  assert.deepEqual(cliCommand('codex', ARGS, 'linux'), { bin: 'codex', args: ARGS });
});

test('Windows looks where npm, Claude Code and Cursor install', () => {
  const dirs = windowsBinDirs({ APPDATA: '/roaming', LOCALAPPDATA: '/local' }, '/home/ana');
  for (const dir of [path.join('/roaming', 'npm'), path.join('/local', 'cursor-agent'), path.join('/home/ana', '.local', 'bin')]) assert.ok(dirs.includes(dir), dir);
});

test('the hook on Windows needs no Git Bash', () => {
  assert.deepEqual(windowsHook('claude', 'C:\\n\\node.exe', ['C:\\a b\\o.cjs']), { command: 'C:\\n\\node.exe', args: ['C:\\a b\\o.cjs'] });
  assert.deepEqual(windowsHook('cursor', 'C:\\n\\node.exe', ["C:\\O'Neil\\o.cjs"]), { command: "& 'C:\\n\\node.exe' 'C:\\O''Neil\\o.cjs'" });
});
