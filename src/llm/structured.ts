import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { renderPrompt } from '../prompts/load.ts';
import { formatIssues, safeParseZh, type Issue, type ParseResult } from '../schema/issues.ts';
import { parseJsonResponse } from './json-repair.ts';
import { withNetworkRetry, type NetworkRetryEvent, type NetworkRetryOptions } from './retry.ts';
import type { ChatMessage, LlmProvider } from './types.ts';
import { addUsage, emptyTotal, type Usage, type UsageTotal } from './usage.ts';

/**
 * 通用的"生成-校验-重试"循环。
 *
 * 每一轮：调用模型（网络错误由 {@link withNetworkRetry} 单独退避重试）→ 取出 JSON（必要时修复）
 * → schema 校验 → 规则检查。不通过时把上一轮输出和具体错误发回给模型重写，最多 `maxAttempts` 轮；
 * 仍不通过就抛出 {@link GenerationFailedError}。每一轮的原始输出都写进 `attemptsDir`。
 */

export const DEFAULT_MAX_ATTEMPTS = 3;

export interface RetryPatchPlan {
  userMessage: string;
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  merge: (patchJson: unknown) => unknown;
}

export interface GenerateOptions<T> {
  provider: LlmProvider;
  /** 这一步的名字，用于文件名和报错，如 `lesson-plan`。只能含字母、数字、-、_。 */
  label: string;
  system: string;
  user: string;
  /** 期望的输出结构。同一份定义生成给 provider 的 JSON Schema，也是默认的校验。 */
  schema: z.ZodType<T>;
  /** 自定义解析（如先规范化再校验）；默认直接用 `schema` 校验。 */
  parse?: (value: unknown) => ParseResult<T>;
  /** schema 通过之后的规则检查，返回空数组表示通过。 */
  check?: (value: T) => Issue[];
  /** 可选：根据上一轮解析出的 JSON 与报错规划局部修正（patch）重试；返回 undefined 则退回全量重试。 */
  planRetry?: (ctx: { lastJson: unknown; issues: Issue[] }) => RetryPatchPlan | undefined;
  /** 校验失败时最多生成几轮（含第一轮）。 */
  maxAttempts?: number;
  /** 每一轮的原始输出写到这里；不给就不写。 */
  attemptsDir?: string;
  network?: Omit<NetworkRetryOptions, 'signal' | 'onRetry'>;
  signal?: AbortSignal;
  onEvent?: (event: GenerateEvent) => void;
}

export { formatIssues } from '../schema/issues.ts';

export type GenerateEvent =
  | { type: 'attempt'; attempt: number; maxAttempts: number }
  | { type: 'network-retry'; attempt: number; retry: NetworkRetryEvent }
  | { type: 'rejected'; attempt: number; issues: Issue[] };

/** 把生成过程事件格式化成终端或日志行（含尾部换行）。 */
export function formatGenerateEvent(what: string, event: GenerateEvent): string {
  switch (event.type) {
    case 'attempt':
      return `生成${what}：第 ${String(event.attempt)}/${String(event.maxAttempts)} 轮……\n`;
    case 'network-retry': {
      const { retry } = event;
      return `  网络错误（${retry.reason}），${String(Math.round(retry.nextDelayMs / 1000))} 秒后重试（${String(retry.attempt)}/${String(retry.maxAttempts - 1)}）\n`;
    }
    case 'rejected':
      return `  未通过校验（${String(event.issues.length)} 处）：\n${formatIssues(event.issues)}\n`;
  }
}

export interface AttemptRecord {
  attempt: number;
  /** 模型原始输出。 */
  raw: string;
  issues: Issue[];
  rawPath?: string;
  /** 这一轮的 token 用量；厂商未返回时省略。 */
  usage?: Usage;
}

/** 所有轮次的用量合计，包括未通过校验被退回的轮次。 */
export function totalUsage(attempts: readonly AttemptRecord[]): UsageTotal {
  return attempts.reduce((total, a) => addUsage(total, a.usage), emptyTotal());
}

export interface GenerateResult<T> {
  value: T;
  attempts: AttemptRecord[];
}

export class GenerationFailedError extends Error {
  override name = 'GenerationFailedError';
  readonly label: string;
  readonly attempts: AttemptRecord[];
  readonly attemptsDir: string | undefined;
  /** 失败之前已经花掉的用量。 */
  readonly usage: UsageTotal;

  constructor(label: string, attempts: AttemptRecord[], attemptsDir: string | undefined) {
    const last = attempts.at(-1)?.issues ?? [];
    const where = attemptsDir ? `，每轮原始输出见 ${attemptsDir}` : '';
    super(
      `${label} 生成 ${String(attempts.length)} 轮仍未通过校验${where}。最后一轮的问题：\n` +
        formatIssues(last),
    );
    this.label = label;
    this.attempts = attempts;
    this.attemptsDir = attemptsDir;
    this.usage = totalUsage(attempts);
  }
}

const ATTEMPTS_KEY = Symbol('attempts');

interface ErrorWithAttempts {
  [ATTEMPTS_KEY]?: AttemptRecord[];
  usage?: UsageTotal;
}

/** 从抛出的错误（包括中途网络失败）里取出已完成轮次的记录。 */
export function attemptsFromError(error: unknown): AttemptRecord[] | undefined {
  if (error instanceof GenerationFailedError) return error.attempts;
  if (typeof error === 'object' && error !== null) {
    return (error as ErrorWithAttempts)[ATTEMPTS_KEY];
  }
  return undefined;
}

/** 从抛出的错误里取出已累计的 token 用量。 */
export function usageFromError(error: unknown): UsageTotal | undefined {
  if (error instanceof GenerationFailedError) return error.usage;
  if (typeof error === 'object' && error !== null) {
    const usage = (error as { usage?: UsageTotal }).usage;
    if (usage !== undefined) return usage;
  }
  const attempts = attemptsFromError(error);
  return attempts && attempts.length > 0 ? totalUsage(attempts) : undefined;
}

type EvaluateResult<T> =
  { ok: true; value: T; json: unknown } | { ok: false; issues: Issue[]; json?: unknown };

/** 校验一轮输出，返回解析好的值或错误列表。 */
function evaluate<T>(
  raw: string,
  truncated: boolean,
  options: GenerateOptions<T>,
  merge?: (patchJson: unknown) => unknown,
): EvaluateResult<T> {
  if (raw.trim() === '') {
    return { ok: false, issues: [{ path: '(输出)', message: '输出为空' }] };
  }
  if (truncated) {
    return {
      ok: false,
      issues: [
        { path: '(输出)', message: '输出因长度上限被截断，内容不完整；请精简内容后完整输出' },
      ],
    };
  }
  const rawJson = parseJsonResponse(raw);
  if (rawJson === undefined) {
    return {
      ok: false,
      issues: [{ path: '(输出)', message: '输出不是合法的 JSON，修复后仍无法解析' }],
    };
  }
  const candidate = merge ? merge(rawJson) : rawJson;
  if (candidate === undefined) {
    return {
      ok: false,
      issues: [
        {
          path: '(输出)',
          message:
            '局部修正格式不正确，请严格返回 { "patches": [{ "index": 序号, "slide": {...} }] }',
        },
      ],
    };
  }
  const parsed = options.parse ? options.parse(candidate) : safeParseZh(options.schema, candidate);
  if (!parsed.ok) return { ok: false, issues: parsed.issues, json: candidate };
  const violations = options.check?.(parsed.value) ?? [];
  return violations.length > 0
    ? { ok: false, issues: violations, json: candidate }
    : { ok: true, value: parsed.value, json: candidate };
}

export async function generateStructured<T>(
  options: GenerateOptions<T>,
): Promise<GenerateResult<T>> {
  const { provider, label, attemptsDir, signal } = options;
  if (!/^[A-Za-z0-9_-]+$/.test(label)) throw new Error(`label 不合法：${label}`);
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`maxAttempts 必须是正整数，实际为 ${String(maxAttempts)}`);
  }
  const baseJsonSchema = {
    name: label.replace(/-/g, '_'),
    schema: z.toJSONSchema(options.schema, { io: 'input' }) as Record<string, unknown>,
  };
  if (attemptsDir) await mkdir(attemptsDir, { recursive: true });

  const base: ChatMessage[] = [
    { role: 'system', content: options.system },
    { role: 'user', content: options.user },
  ];
  let messages = base;
  let activeJsonSchema = baseJsonSchema;
  let activeMerge: ((patchJson: unknown) => unknown) | undefined;
  const attempts: AttemptRecord[] = [];

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      options.onEvent?.({ type: 'attempt', attempt, maxAttempts });
      const result = await withNetworkRetry(
        () => provider.complete({ messages, jsonSchema: activeJsonSchema, signal }),
        {
          ...options.network,
          signal,
          onRetry: (retry) => options.onEvent?.({ type: 'network-retry', attempt, retry }),
        },
      );

      const record: AttemptRecord = {
        attempt,
        raw: result.text,
        issues: [],
        ...(result.usage ? { usage: result.usage } : {}),
      };
      attempts.push(record);
      if (attemptsDir) {
        record.rawPath = join(attemptsDir, `${label}-${String(attempt)}.txt`);
        await writeFile(record.rawPath, result.text);
      }

      const evaluated = evaluate(result.text, result.truncated === true, options, activeMerge);
      if (evaluated.ok) return { value: evaluated.value, attempts };

      record.issues = evaluated.issues;
      if (attemptsDir) {
        await writeFile(
          join(attemptsDir, `${label}-${String(attempt)}.issues.json`),
          JSON.stringify(evaluated.issues, null, 2) + '\n',
        );
      }
      options.onEvent?.({ type: 'rejected', attempt, issues: evaluated.issues });

      const retryPlan =
        options.planRetry && evaluated.json !== undefined
          ? options.planRetry({ lastJson: evaluated.json, issues: evaluated.issues })
          : undefined;

      if (retryPlan) {
        messages = [...base, { role: 'user', content: retryPlan.userMessage }];
        activeJsonSchema = retryPlan.jsonSchema ?? baseJsonSchema;
        activeMerge = retryPlan.merge;
      } else {
        // 只带上最近一轮的输出和错误，避免对话随轮数增长。
        const assistantContent =
          evaluated.json !== undefined ? JSON.stringify(evaluated.json) : result.text;
        messages = [
          ...base,
          ...(activeMerge && evaluated.json === undefined
            ? []
            : [{ role: 'assistant' as const, content: assistantContent }]),
          {
            role: 'user',
            content: renderPrompt('retry-feedback', { issues: formatIssues(evaluated.issues) }),
          },
        ];
        activeJsonSchema = baseJsonSchema;
        activeMerge = undefined;
      }
    }

    throw new GenerationFailedError(label, attempts, attemptsDir);
  } catch (error) {
    if (
      attempts.length > 0 &&
      !(error instanceof GenerationFailedError) &&
      typeof error === 'object' &&
      error !== null &&
      Object.isExtensible(error)
    ) {
      const target = error as ErrorWithAttempts;
      if (target[ATTEMPTS_KEY] === undefined) target[ATTEMPTS_KEY] = attempts;
      if (target.usage === undefined) target.usage = totalUsage(attempts);
    }
    throw error;
  }
}
