import { arr, obj } from './traceFields.ts';

type Wire = ReturnType<typeof obj>;

export function replayGeminiMessages(rows: Wire[], truncated: boolean): Map<string, Wire> {
  const messages = new Map<string, Wire>();
  let sequence = 0;
  let complete = !truncated;

  function add(value: unknown) {
    const row = obj(value);
    if (typeof row.type !== 'string') return;
    const id = typeof row.id === 'string' && row.id ? row.id : `sequence:${++sequence}`;
    messages.set(id, row);
  }

  function update(value: unknown) {
    const change = obj(value);
    const existing = messages.get(change.id);
    if (!existing) return;
    for (const key of ['content', 'toolCalls', 'tokens', 'model'] as const) {
      if (Object.hasOwn(change, key)) existing[key] = change[key];
    }
  }

  for (const row of rows) {
    if (typeof row.$rewindTo === 'string') {
      if (!messages.has(row.$rewindTo)) {
        messages.clear();
        continue;
      }
      let discard = false;
      for (const id of messages.keys()) {
        discard ||= id === row.$rewindTo;
        if (discard) messages.delete(id);
      }
      continue;
    }
    if (row.$patch && typeof row.$patch === 'object') {
      const patch = obj(row.$patch);
      update(patch);
      for (const item of arr(patch.updates)) update(item);
      for (const id of arr(patch.removeIds)) if (typeof id === 'string') messages.delete(id);
      if (Array.isArray(patch.orderIds)) {
        const moved = new Map<string, Wire>();
        for (const id of patch.orderIds) {
          const value = messages.get(id);
          if (value) {
            moved.set(id, value);
            messages.delete(id);
          }
        }
        for (const [id, value] of moved) messages.set(id, value);
      }
      continue;
    }
    if (Array.isArray(row.messages)) for (const message of row.messages) add(message);
    if (['user', 'gemini', 'error', 'info', 'warning'].includes(row.type)) add(row);
    const set = obj(row.$set);
    if (Array.isArray(set.messages)) {
      messages.clear();
      complete = true;
      for (const message of set.messages) add(message);
    }
    for (const [key, value] of Object.entries(set)) {
      if (key === 'messages') continue;
      const match = /^messages\.(\d+)\.(toolCalls|content|tokens|model)$/.exec(key);
      if (match) {
        if (complete) {
          const message = [...messages.values()][Number(match[1])];
          if (message) message[match[2]] = value;
        }
      } else if (obj(value).id && obj(value).type) add(value);
    }
  }
  return messages;
}
