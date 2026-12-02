import { execFile, spawn } from 'node:child_process';
import { constants, rmSync } from 'node:fs';
import { access, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const recordingLimitMs = 60_000;
const recognitionLimitMs = 30_000;

function pipeWireEnvironment() {
  // Some desktop launchers omit XDG_RUNTIME_DIR even though the user audio service is running.
  if (process.env.PIPEWIRE_RUNTIME_DIR || process.env.XDG_RUNTIME_DIR || !process.getuid) return process.env;
  return { ...process.env, PIPEWIRE_RUNTIME_DIR: `/run/user/${process.getuid()}` };
}

function recognitionText(stderr) {
  const result = stderr.split('\n').find(line => line.startsWith('{"lang":'));
  if (!result) throw new Error('本地听写没有返回识别结果。');
  try { return JSON.parse(result).text.trim(); }
  catch { throw new Error('本地听写返回了无法读取的识别结果。'); }
}

async function discard(session) {
  const directory = session.directory;
  session.directory = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
}

export function linuxDictation(stateDirectory, {
  command = run, record = spawn, maxRecordingMs = recordingLimitMs,
} = {}) {
  const directory = join(stateDirectory, 'offline-dictation');
  const executable = join(directory, 'bin', 'sherpa-onnx-offline');
  const model = join(directory, 'model.int8.onnx');
  const tokens = join(directory, 'tokens.txt');
  let current;

  async function available() {
    return Promise.all([
      access(executable, constants.X_OK),
      access(model, constants.R_OK),
      access(tokens, constants.R_OK),
      command('pw-record', ['--version'], { timeout: 2000 }),
    ]).then(() => true, () => false);
  }

  async function begin(session) {
    try {
      if (!(await available())) throw new Error('本机缺少离线听写引擎或录音工具。');
      if (session.abort.signal.aborted) return { recording: false };
      session.directory = await mkdtemp(join(tmpdir(), 'lookout-dictation-'));
      if (session.abort.signal.aborted) return { recording: false };
      session.audio = join(session.directory, 'speech.wav');
      const recorder = record('pw-record', ['--media-role', 'Communication', '--rate', '16000',
        '--channels', '1', '--format', 's16', session.audio], { stdio: 'ignore', env: pipeWireEnvironment() });
      session.recorder = recorder;
      session.closed = new Promise(resolve => recorder.once('close', resolve));
      await new Promise((resolve, reject) => {
        recorder.once('spawn', resolve);
        recorder.once('error', reject);
      });
      if (session.abort.signal.aborted) {
        await session.closed;
        return { recording: false };
      }
      session.timer = setTimeout(() => {
        session.expired = true;
        recorder.kill('SIGKILL');
        void session.closed.then(() => discard(session)).catch(() => {});
      }, maxRecordingMs).unref();
      session.recording = true;
      return { recording: true };
    } catch {
      if (session.abort.signal.aborted) return { recording: false };
      throw new Error('无法开始本地录音，请检查麦克风和 PipeWire 服务。');
    } finally {
      if (!session.recording) {
        if (current === session) current = undefined;
        await discard(session);
      }
    }
  }

  async function finish(session) {
    session.recording = false;
    clearTimeout(session.timer);
    try {
      if (session.expired) throw new Error('录音已超过一分钟，请重新录制。');
      session.recorder.kill('SIGTERM');
      const killTimer = setTimeout(() => session.recorder.kill('SIGKILL'), 1000).unref();
      const code = await session.closed.finally(() => clearTimeout(killTimer));
      if (session.abort.signal.aborted) return { recording: false };
      if (code !== 0) throw new Error('录音已中断，请检查麦克风后重试。');
      const audio = await stat(session.audio).catch(() => undefined);
      if (session.abort.signal.aborted) return { recording: false };
      if (!audio || audio.size < 1600) throw new Error('没有录到语音，请重试。');
      const { stderr } = await command(executable, [
        `--tokens=${tokens}`, `--sense-voice-model=${model}`, '--sense-voice-language=auto',
        '--sense-voice-use-itn=true', '--num-threads=2', '--debug=false', session.audio,
      ], { signal: session.abort.signal, timeout: recognitionLimitMs, maxBuffer: 1024 * 1024 })
        .catch(() => { throw new Error('本地语音识别失败，请重试。'); });
      if (session.abort.signal.aborted) return { recording: false };
      const text = recognitionText(stderr);
      if (!text) throw new Error('没有识别到文字，请重试。');
      return { recording: false, text };
    } catch (error) {
      if (session.abort.signal.aborted) return { recording: false };
      throw error;
    } finally {
      try { await discard(session); }
      finally { if (current === session) current = undefined; }
    }
  }

  return {
    available,
    async toggle() {
      if (current?.recording) return finish(current);
      if (current) throw new Error('正在处理本次听写。');
      const session = { abort: new AbortController() };
      current = session;
      return begin(session);
    },
    cancel() {
      const session = current;
      if (!session) return;
      current = undefined;
      session.abort.abort();
      clearTimeout(session.timer);
      session.recorder?.kill('SIGKILL');
      // This also runs during app shutdown, when asynchronous cleanup may be cut short.
      if (session.directory) {
        try {
          rmSync(session.directory, { recursive: true, force: true });
          session.directory = undefined;
        } catch {}
      }
    },
  };
}
