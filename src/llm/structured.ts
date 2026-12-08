import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { renderPrompt } from '../prompts/load.ts';
import { safeParseZh, type Issue, type ParseResult } from '../schema/issues.ts';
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
  /** 校验失败时最多生成几轮（含第一轮）。 */
  maxAttempts?: number;
  /** 每一轮的原始输出写到这里；不给就不写。 */
  attemptsDir?: string;
  network?: Omit<NetworkRetryOptions, 'signal' | 'onRetry'>;
  signal?: AbortSignal;
  onEvent?: (event: GenerateEvent) => void;
}

export type GenerateEvent =
  | { type: 'attempt'; attempt: number; maxAttempts: number }
  | { type: 'network-retry'; attempt: number; retry: NetworkRetryEvent }
  | { type: 'rejected'; attempt: number; issues: Issue[] };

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

export function formatIssues(issues: Issue[]): string {
  return issues.map((i) => `- ${i.path}：${i.message}`).join('\n');
}

/** 校验一轮输出，返回解析好的值或错误列表。 */
function evaluate<T>(raw: string, truncated: boolean, options: GenerateOptions<T>): ParseResult<T> {
  if (raw.trim() === '') {
    return { ok: false, issues: [{ path: '(输出)', message: '输出为空' }] };
  }
  const json = parseJsonResponse(raw);
  if (json === undefined) {
    const message = truncated
      ? '输出因长度上限被截断，JSON 不完整；请精简内容后完整输出'
      : '输出不是合法的 JSON，修复后仍无法解析';
    return { ok: false, issues: [{ path: '(输出)', message }] };
  }
  const parsed = options.parse ? options.parse(json) : safeParseZh(options.schema, json);
  if (!parsed.ok) return parsed;
  const violations = options.check?.(parsed.value) ?? [];
  return violations.length > 0 ? { ok: false, issues: violations } : parsed;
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
  const jsonSchema = {
    name: label.replace(/-/g, '_'),
    schema: z.toJSONSchema(options.schema, { io: 'input' }) as Record<string, unknown>,
  };
  if (attemptsDir) await mkdir(attemptsDir, { recursive: true });

  const base: ChatMessage[] = [
    { role: 'system', content: options.system },
    { role: 'user', content: options.user },
  ];
  let messages = base;
  const attempts: AttemptRecord[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    options.onEvent?.({ type: 'attempt', attempt, maxAttempts });
    const result = await withNetworkRetry(
      () => provider.complete({ messages, jsonSchema, signal }),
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

    const evaluated = evaluate(result.text, result.truncated === true, options);
    if (evaluated.ok) return { value: evaluated.value, attempts };

    record.issues = evaluated.issues;
    if (attemptsDir) {
      await writeFile(
        join(attemptsDir, `${label}-${String(attempt)}.issues.json`),
        JSON.stringify(evaluated.issues, null, 2) + '\n',
      );
    }
    options.onEvent?.({ type: 'rejected', attempt, issues: evaluated.issues });

    // 只带上最近一轮的输出和错误，避免对话随轮数增长。
    messages = [
      ...base,
      { role: 'assistant', content: result.text },
      {
        role: 'user',
        content: renderPrompt('retry-feedback', { issues: formatIssues(evaluated.issues) }),
      },
    ];
  }

  throw new GenerationFailedError(label, attempts, attemptsDir);
}
