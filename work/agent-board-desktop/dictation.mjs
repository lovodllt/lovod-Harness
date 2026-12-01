import { execFile } from 'node:child_process';
import { access, readFile, rename, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const bus = 'com.canonical.Myna.Dictation';
const busPath = '/com/canonical/Myna/Dictation';
const options = { timeout: 5000, windowsHide: true };

export function desktopDictation(stateDirectory, { platform = process.platform, osRelease = release(), command = run } = {}) {
  const preference = join(stateDirectory, 'dictation.json');
  let enabled = false;
  const loaded = readFile(preference, 'utf8').then(value => { enabled = JSON.parse(value).enabled === true; }).catch(() => {});
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const windowsHelper = fileURLToPath(new URL('./windows-dictation.exe', import.meta.url));
  const windowsLauncher = platform === 'win32' && Number(osRelease.split('.')[2]) >= 22000
    ? access(windowsHelper).then(() => windowsHelper, () => access(powershell).then(() => powershell, () => undefined))
    : undefined;

  async function status() {
    await loaded;
    if (platform === 'win32') {
      return { provider: 'windows', available: !!(await windowsLauncher), enabled };
    }
    if (platform === 'linux') {
      const available = await command('gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus',
        '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner', bus], options)
        .then(({ stdout }) => /^\(true,\)\s*$/.test(stdout), () => false);
      return { provider: 'myna', available, enabled };
    }
    return { provider: 'unsupported', available: false, enabled };
  }

  return {
    status,
    async setEnabled(value) {
      const current = await status();
      if (value && !current.available) throw new Error('本机系统听写暂不可用。');
      const temporary = preference + '.' + process.pid + '.tmp';
      await writeFile(temporary, JSON.stringify({ enabled: value }), { mode: 0o600 });
      await rename(temporary, preference);
      enabled = value;
      return { ...current, enabled };
    },
    async start(nativeHandle) {
      const current = await status();
      if (!current.enabled || !current.available) throw new Error('请先在会话设置中启用系统听写。');
      if (current.provider === 'myna') {
        await command('gdbus', ['call', '--session', '--dest', bus, '--object-path', busPath, '--method', bus + '.Toggle'], options)
          .catch(() => { throw new Error('无法开启 Myna，请检查桌面听写工具是否正在运行。'); });
        return {};
      }
      const handle = nativeHandle.length === 8 ? nativeHandle.readBigUInt64LE() : BigInt(nativeHandle.readUInt32LE());
      try {
        if (await windowsLauncher === windowsHelper) {
          await command(windowsHelper, [handle.toString()], options);
        } else {
          const script = await readFile(new URL('./windows-dictation.ps1', import.meta.url), 'utf8');
          await command(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
            ...options, env: {
              ...process.env,
              LOOKOUT_DICTATION_SOURCE: fileURLToPath(new URL('./windows-dictation.cs', import.meta.url)),
              LOOKOUT_DICTATION_HWND: handle.toString(),
            },
          });
        }
      } catch {
        throw new Error('无法开启 Windows 听写。请聚焦消息框后手动按 Win + H。');
      }
      return {};
    },
  };
}
