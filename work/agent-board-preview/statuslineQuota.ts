import { readStatuslineQuotaFile } from './statuslineQuotaBridge.mjs';
import type { SubscriptionQuota } from './types.ts';

export async function readStatuslineQuotas(now = Date.now(), env = process.env) {
  const providers = ['gemini', 'claude'] as const;
  const readings = await Promise.all(providers.map(provider => readStatuslineQuotaFile(provider, now, env)));
  const result: Partial<Record<typeof providers[number], SubscriptionQuota>> = {};
  for (const [i, provider] of providers.entries()) {
    if (readings[i]) result[provider] = readings[i];
  }
  return result;
}
