import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { attemptsFromError, type AttemptRecord, type GenerateResult } from '../llm/structured.ts';

/**
 * 用量日志：每次模型调用追加一行 JSON 到 `out/usage.jsonl`，便于累计。
 * 只记录时间、步骤、模型、轮次和 token 数，不记录提示词、输出内容和密钥。
 */
export const USAGE_LOG_FILE = 'usage.jsonl';

export interface UsageLogContext {
  /** 日志文件路径。 */
  path: string;
  /** 生成步骤，如 lesson-plan、deck-plan。 */
  step: string;
  /** 输出目录（相对路径更好读，由调用方决定）。 */
  outDir: string;
  model: string;
  now?: () => Date;
}

export async function appendUsageLog(
  ctx: UsageLogContext,
  attempts: readonly AttemptRecord[],
  passed: boolean,
): Promise<void> {
  if (attempts.length === 0) return;
  const at = (ctx.now?.() ?? new Date()).toISOString();
  const lines = attempts.map((a, i) =>
    JSON.stringify({
      at,
      step: ctx.step,
      outDir: ctx.outDir,
      model: ctx.model,
      attempt: a.attempt,
      passed: passed && i === attempts.length - 1,
      ...(a.usage ?? {}),
    }),
  );
  await mkdir(dirname(ctx.path), { recursive: true });
  await appendFile(ctx.path, lines.join('\n') + '\n');
}

export interface ImageUsageLogEntry {
  path: string;
  outDir: string;
  model: string;
  passed: boolean;
  cached: boolean;
  now?: () => Date;
}

/** 记录一次生图步骤的用量与缓存命中情况（不记录提示词或密钥）。 */
export async function appendImageUsageLog(entry: ImageUsageLogEntry): Promise<void> {
  const at = (entry.now?.() ?? new Date()).toISOString();
  const line = JSON.stringify({
    at,
    step: 'deck-images',
    outDir: entry.outDir,
    model: entry.model,
    images: 1,
    cached: entry.cached,
    passed: entry.passed,
  });
  await mkdir(dirname(entry.path), { recursive: true });
  await appendFile(entry.path, `${line}\n`);
}

/**
 * 运行生成，成功或校验失败都把每一轮的用量写进日志（失败的轮次同样花了 token）。
 * 后续轮次发生网络错误时，前面已完成轮次的用量同样记入。
 */
export async function withUsageLog<T>(
  log: UsageLogContext | undefined,
  run: () => Promise<GenerateResult<T>>,
): Promise<GenerateResult<T>> {
  try {
    const result = await run();
    if (log) await appendUsageLog(log, result.attempts, true);
    return result;
  } catch (error) {
    const attempts = attemptsFromError(error);
    if (log && attempts && attempts.length > 0) {
      await appendUsageLog(log, attempts, false);
    }
    throw error;
  }
}
