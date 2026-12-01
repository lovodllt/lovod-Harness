import assert from 'node:assert/strict';
import test from 'node:test';
import { commandPaths, windowsProcessNames, windowsShortcutPaths } from './tools.ts';

test('Windows Workers can find executables using a mixed-case Path key', () => {
  const first = String.raw`C:\Program Files\Codex`;
  const second = String.raw`D:\npm`;
  const env = { Path: `"${first}";;${second}` };
  assert.deepEqual(commandPaths('codex', env, 'win32'), [
    first + '\\codex.exe', first + '\\codex.cmd', first + '\\codex.bat',
    second + '\\codex.exe', second + '\\codex.cmd', second + '\\codex.bat',
  ]);
  assert.deepEqual(commandPaths('codex', { PATH: '/usr/bin:/usr/local/bin' }, 'linux'), [
    '/usr/bin/codex', '/usr/local/bin/codex',
  ]);
});

test('tasklist CSV retains desktop process names with spaces and normalizes .exe', () => {
  const csv = [
    '"Codex.EXE","1400","Console","1","57,912 K"',
    '"DSH NEXT.exe","1450","Console","1","137,408 K"',
    '"DSH NEXT.exe","1500","Console","1","42,420 K"',
    '"Antigravity.exe","1550","Console","1","21,497 K"',
    '',
  ].join('\r\n');
  assert.deepEqual([...windowsProcessNames(csv)], ['codex', 'dsh next', 'antigravity']);
});

test('Windows can look for a closed desktop app in the Start menu', () => {
  const appData = String.raw`C:\Users\example\AppData\Roaming`;
  const programs = appData + String.raw`\Microsoft\Windows\Start Menu\Programs`;
  assert.deepEqual(windowsShortcutPaths(['Antigravity'], { AppData: appData }), [
    programs + String.raw`\Antigravity.lnk`,
    programs + String.raw`\Antigravity\Antigravity.lnk`,
  ]);
});
