import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_ENTRIES = 1024;

function validEntry(id, at) {
  return typeof id === 'string' && id.length > 0 && id.length <= 512 && Number.isSafeInteger(at) && at >= 0;
}

export function failureAcknowledgements(stateDirectory) {
  const path = join(stateDirectory, 'viewed-failures.json');
  let pending = Promise.resolve();

  async function load() {
    const contents = await readFile(path, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '{}';
      throw error;
    });
    let saved;
    try { saved = JSON.parse(contents); } catch { return new Map(); }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return new Map();
    return new Map(Object.entries(saved).filter(([id, at]) => validEntry(id, at)).slice(-MAX_ENTRIES));
  }

  return {
    async read() {
      await pending;
      return Object.fromEntries(await load());
    },
    async mark(id, at) {
      if (!validEntry(id, at)) throw new TypeError('Invalid failure acknowledgement');
      const writing = pending.then(async () => {
        const viewed = await load();
        if (viewed.get(id) === at) return;
        viewed.delete(id);
        viewed.set(id, at);
        if (viewed.size > MAX_ENTRIES) viewed.delete(viewed.keys().next().value);
        const temporary = path + '.tmp';
        await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
        await writeFile(temporary, JSON.stringify(Object.fromEntries(viewed)), { mode: 0o600 });
        await rename(temporary, path);
      });
      pending = writing.catch(() => {});
      await writing;
    },
  };
}
