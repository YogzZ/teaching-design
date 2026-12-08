// Adapted from OpenMAIC (MIT, THU-MAIC) lib/usage/normalize.ts@91929c1

import { z } from 'zod';

/**
 * 一次调用或多次调用合计的 token 用量。
 *
 * 与 OpenMAIC 不同：厂商没有返回某项用量时记为 undefined（未知），不记为 0，
 * 避免把"没返回"当成"没花"。合计时只要有一次调用的某项未知，合计的该项也未知，
 * 并用 `unknownCalls` 记下有几次调用完全没有返回用量。
 */
export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  /** 输入中命中缓存的部分（包含在 inputTokens 内）。 */
  cachedInputTokens: z.number().int().nonnegative().optional(),
  /** 输出中用于推理的部分（包含在 outputTokens 内）。 */
  reasoningTokens: z.number().int().nonnegative().optional(),
});
export type Usage = z.output<typeof UsageSchema>;

export const UsageTotalSchema = UsageSchema.extend({
  calls: z.number().int().nonnegative(),
  /** 完全没有返回用量的调用次数。 */
  unknownCalls: z.number().int().nonnegative(),
});
export type UsageTotal = z.output<typeof UsageTotalSchema>;

const KEYS = ['inputTokens', 'outputTokens', 'cachedInputTokens', 'reasoningTokens'] as const;

export const emptyTotal = (): UsageTotal => ({
  calls: 0,
  unknownCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  reasoningTokens: 0,
});

/** 两个用量逐项相加；任一方未知的项，结果也未知。 */
function addTokens(a: Usage, b: Usage): Usage {
  const out: Usage = {};
  for (const key of KEYS) {
    const x = a[key];
    const y = b[key];
    if (x !== undefined && y !== undefined) out[key] = x + y;
  }
  return out;
}

/** 把一次调用的用量（可能为 undefined）累加进合计。 */
export function addUsage(total: UsageTotal, usage: Usage | undefined): UsageTotal {
  const unknown = usage === undefined || KEYS.every((k) => usage[k] === undefined);
  return {
    calls: total.calls + 1,
    unknownCalls: total.unknownCalls + (unknown ? 1 : 0),
    ...addTokens(total, usage ?? {}),
  };
}

export function sumTotals(totals: UsageTotal[]): UsageTotal {
  return totals.reduce<UsageTotal>(
    (acc, t) => ({
      calls: acc.calls + t.calls,
      unknownCalls: acc.unknownCalls + t.unknownCalls,
      ...addTokens(acc, t),
    }),
    emptyTotal(),
  );
}

const n = (v: number | undefined) => (v === undefined ? '未知' : v.toLocaleString('en-US'));

/** 给人看的一行，如"输入 12,345 / 输出 4,321 token（其中推理 1,200），共 1 次调用"。 */
export function formatUsage(total: UsageTotal): string {
  const extras: string[] = [];
  if (total.cachedInputTokens) extras.push(`缓存命中 ${n(total.cachedInputTokens)}`);
  if (total.reasoningTokens) extras.push(`推理 ${n(total.reasoningTokens)}`);
  const unknown =
    total.unknownCalls > 0 ? `，其中 ${String(total.unknownCalls)} 次厂商未返回用量` : '';
  return (
    `输入 ${n(total.inputTokens)} / 输出 ${n(total.outputTokens)} token` +
    (extras.length > 0 ? `（${extras.join('，')}）` : '') +
    `，共 ${String(total.calls)} 次调用${unknown}`
  );
}
