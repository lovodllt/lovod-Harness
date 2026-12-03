export function readModelSelection(model: unknown, effort?: unknown) {
  const id = typeof model === 'string' && /^[a-z0-9][\w./:+-]{0,119}$/i.test(model) ? model : undefined;
  const strength = typeof effort === 'string' && /^[a-z][a-z0-9_-]{0,24}$/i.test(effort) ? effort : undefined;
  return id || strength ? { model: id, effort: strength } : undefined;
}

export function antigravityModelVariant(id: string) {
  return /^(.+)-(minimal|low|medium|high|xhigh|max)$/.exec(id);
}
