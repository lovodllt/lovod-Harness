const hidden = '[已隐藏]';

export function redactTelemetry(value: string): string {
  return value
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, hidden)
    .replace(/\b(?:sk-[\w-]{12,}|AIza[\w-]{20,}|gh[pousr]_[\w]{12,}|AKIA[A-Z0-9]{16}|xox[a-z]-[\w-]{10,}|eyJ[\w.-]{20,})\b/g, hidden)
    .replace(/(\b(?:Bearer|Basic)\s+)[\w.+/=-]{6,}/gi, '$1' + hidden)
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1' + hidden + '@')
    .replace(/([?&](?:access_token|api[_-]?key|key|password|signature|token)=)[^&\s"'<>]+/gi, '$1' + hidden)
    .replace(/(\b[a-z0-9_-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|client[_-]?secret|credential)[a-z0-9_-]*["']?\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^&\s;,}]+)/gi, '$1' + hidden)
    .replace(/(--(?:api[-_]key|token|password|secret|credential)(?:\s+|=))(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi, '$1' + hidden);
}
