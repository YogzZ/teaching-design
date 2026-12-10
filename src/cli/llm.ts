import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  createImageProvider,
  loadImageConfig,
  type ImageProvider,
  type LoadImageConfigOptions,
} from '../image/index.ts';
import { createProvider, loadLlmConfig, type LlmProvider } from '../llm/index.ts';
import { formatGenerateEvent, type GenerateEvent } from '../llm/structured.ts';
import { formatUsage, type UsageTotal } from '../llm/usage.ts';
import { USAGE_LOG_FILE } from '../pipeline/usage-log.ts';
import type { Io } from './io.ts';

/** 需要调用模型的命令共用的依赖与辅助函数。 */
export interface LlmDeps {
  /** 测试时注入假 provider；不给时按环境变量创建。 */
  provider?: LlmProvider;
  /** 测试时注入假生图 provider；传 null 表示禁用，不给时按环境变量创建。 */
  imageProvider?: ImageProvider | null;
  env?: Record<string, string | undefined>;
  cwd?: string;
}

/** 读取 .env（如果有），已存在的环境变量不会被覆盖。 */
function envWithDotEnv(cwd: string): Record<string, string | undefined> {
  const path = join(cwd, '.env');
  if (existsSync(path)) process.loadEnvFile(path);
  return process.env;
}

export function resolveProvider(deps: LlmDeps, cwd: string): LlmProvider {
  return deps.provider ?? createProvider(loadLlmConfig(deps.env ?? envWithDotEnv(cwd)));
}

/** 按环境变量创建生图 provider；未配置生图环境变量时返回 undefined。 */
export function resolveImageProvider(
  deps: LlmDeps,
  cwd: string,
  options: LoadImageConfigOptions = {},
): ImageProvider | undefined {
  if (deps.imageProvider === null) return undefined;
  if (deps.imageProvider !== undefined) return deps.imageProvider;
  const config = loadImageConfig(deps.env ?? envWithDotEnv(cwd), options);
  return config ? createImageProvider(config) : undefined;
}

/** 用同一份配置、换一个模型名创建 provider（如评审用另一个模型）。 */
export function resolveProviderWithModel(deps: LlmDeps, cwd: string, model: string): LlmProvider {
  const config = loadLlmConfig(deps.env ?? envWithDotEnv(cwd));
  return createProvider({ ...config, model });
}

/** 解析 --max-attempts；不合法时返回错误信息。 */
export function parseMaxAttempts(
  raw: string | undefined,
): { ok: true; value: number | undefined } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1
    ? { ok: true, value }
    : { ok: false, message: `--max-attempts 必须是正整数，实际为 "${raw}"` };
}

export function progress(io: Io, what: string) {
  return (event: GenerateEvent) => {
    io.err(formatGenerateEvent(what, event));
  };
}

/** 用量日志放在当前目录的 out/usage.jsonl，不论 --out 指向哪里，都汇总在一处。 */
export function usageLogPath(cwd: string): string {
  return join(cwd, 'out', USAGE_LOG_FILE);
}

export function usageLine(label: string, usage: UsageTotal): string {
  return `用量（${label}）：${formatUsage(usage)}`;
}
