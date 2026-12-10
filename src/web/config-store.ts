import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { RESPONSE_FORMATS, type ResponseFormat } from '../llm/config.ts';

const CONFIG_FILE = 'config.json';
const RUNTIME_FILE = 'runtime.json';

export function defaultConfigDir(): string {
  const override = process.env.TD_CONFIG_DIR?.trim();
  return override || join(homedir(), '.config', 'teaching-design');
}

export function defaultWorkspaceDir(): string {
  return join(homedir(), 'Documents', '教学设计');
}

export const AppConfigSchema = z.object({
  llm: z.object({
    baseURL: z.string().trim().default(''),
    apiKey: z.string().trim().default(''),
    model: z.string().trim().default(''),
    responseFormat: z.enum(RESPONSE_FORMATS).default('none'),
    timeoutMs: z.number().int().positive().optional(),
  }),
  image: z.object({
    enabled: z.boolean().default(false),
    baseURL: z.string().trim().default(''),
    apiKey: z.string().trim().default(''),
    model: z.string().trim().default(''),
  }),
  workspaceDir: z.string().trim().min(1).default(defaultWorkspaceDir),
});

export type AppConfig = z.output<typeof AppConfigSchema>;

export interface PublicAppConfig {
  llm: {
    baseURL: string;
    hasApiKey: boolean;
    maskedApiKey: string;
    model: string;
    responseFormat: ResponseFormat;
    timeoutMs?: number;
  };
  image: {
    enabled: boolean;
    baseURL: string;
    hasApiKey: boolean;
    maskedApiKey: string;
    model: string;
  };
  workspaceDir: string;
}

export interface AppConfigPatch {
  llm?: {
    baseURL?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model?: string;
    responseFormat?: ResponseFormat;
    timeoutMs?: number | null;
  };
  image?: {
    enabled?: boolean;
    baseURL?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model?: string;
  };
  workspaceDir?: string;
}

export const RuntimeInfoSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().positive(),
  startedAt: z.string(),
});

export type RuntimeInfo = z.output<typeof RuntimeInfoSchema>;

export function defaultAppConfig(): AppConfig {
  return AppConfigSchema.parse({
    llm: {},
    image: {},
    workspaceDir: defaultWorkspaceDir(),
  });
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed === '') return '';
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

export function toPublicConfig(config: AppConfig): PublicAppConfig {
  return {
    llm: {
      baseURL: config.llm.baseURL,
      hasApiKey: config.llm.apiKey.trim() !== '',
      maskedApiKey: maskApiKey(config.llm.apiKey),
      model: config.llm.model,
      responseFormat: config.llm.responseFormat,
      ...(config.llm.timeoutMs !== undefined ? { timeoutMs: config.llm.timeoutMs } : {}),
    },
    image: {
      enabled: config.image.enabled,
      baseURL: config.image.baseURL,
      hasApiKey: config.image.apiKey.trim() !== '',
      maskedApiKey: maskApiKey(config.image.apiKey),
      model: config.image.model,
    },
    workspaceDir: config.workspaceDir,
  };
}

export function mergeConfigPatch(current: AppConfig, patch: AppConfigPatch): AppConfig {
  const nextLlmKey = patch.llm?.clearApiKey
    ? ''
    : patch.llm?.apiKey !== undefined
      ? patch.llm.apiKey.trim()
      : current.llm.apiKey;
  const nextImageKey = patch.image?.clearApiKey
    ? ''
    : patch.image?.apiKey !== undefined
      ? patch.image.apiKey.trim()
      : current.image.apiKey;
  const nextTimeoutMs =
    patch.llm?.timeoutMs === null
      ? undefined
      : patch.llm?.timeoutMs !== undefined
        ? patch.llm.timeoutMs
        : current.llm.timeoutMs;

  return AppConfigSchema.parse({
    llm: {
      baseURL: patch.llm?.baseURL ?? current.llm.baseURL,
      apiKey: nextLlmKey,
      model: patch.llm?.model ?? current.llm.model,
      responseFormat: patch.llm?.responseFormat ?? current.llm.responseFormat,
      ...(nextTimeoutMs !== undefined ? { timeoutMs: nextTimeoutMs } : {}),
    },
    image: {
      enabled: patch.image?.enabled ?? current.image.enabled,
      baseURL: patch.image?.baseURL ?? current.image.baseURL,
      apiKey: nextImageKey,
      model: patch.image?.model ?? current.image.model,
    },
    workspaceDir:
      patch.workspaceDir !== undefined && patch.workspaceDir.trim() !== ''
        ? patch.workspaceDir.trim()
        : current.workspaceDir,
  });
}

async function writeSecureFile(filePath: string, content: string): Promise<void> {
  const tempPath = `${filePath}.tmp-${String(process.pid)}-${String(Date.now())}`;
  await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  await rename(tempPath, filePath);
  await chmod(filePath, 0o600);
}

export async function readAppConfig(configDir = defaultConfigDir()): Promise<AppConfig> {
  const path = join(configDir, CONFIG_FILE);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return defaultAppConfig();
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return defaultAppConfig();
  }
  const result = AppConfigSchema.safeParse(parsed);
  return result.success ? result.data : defaultAppConfig();
}

export async function writeAppConfig(
  config: AppConfig,
  configDir = defaultConfigDir(),
): Promise<void> {
  const normalized = AppConfigSchema.parse(config);
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await chmod(configDir, 0o700).catch(() => undefined);
  await writeSecureFile(join(configDir, CONFIG_FILE), JSON.stringify(normalized, null, 2) + '\n');
}

export async function deleteAppConfig(configDir = defaultConfigDir()): Promise<void> {
  await rm(join(configDir, CONFIG_FILE), { force: true });
}

export async function removeConfigDir(configDir = defaultConfigDir()): Promise<void> {
  await rm(configDir, { recursive: true, force: true });
}

export async function readRuntimeInfo(
  configDir = defaultConfigDir(),
): Promise<RuntimeInfo | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(configDir, RUNTIME_FILE), 'utf8'));
    const parsed = RuntimeInfoSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export async function writeRuntimeInfo(
  info: RuntimeInfo,
  configDir = defaultConfigDir(),
): Promise<void> {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeSecureFile(join(configDir, RUNTIME_FILE), JSON.stringify(info, null, 2) + '\n');
}

export async function removeRuntimeInfo(configDir = defaultConfigDir()): Promise<void> {
  await rm(join(configDir, RUNTIME_FILE), { force: true });
}

/** 构造仅传入本次调用的纯对象配置，不污染 `process.env`。 */
export function toLlmEnv(config: AppConfig): Record<string, string | undefined> {
  return {
    LLM_PROVIDER: 'openai-compatible',
    OPENAI_COMPAT_BASE_URL: config.llm.baseURL,
    OPENAI_COMPAT_API_KEY: config.llm.apiKey,
    OPENAI_COMPAT_MODEL: config.llm.model,
    OPENAI_COMPAT_RESPONSE_FORMAT: config.llm.responseFormat,
    ...(config.llm.timeoutMs !== undefined
      ? { OPENAI_COMPAT_TIMEOUT_MS: String(config.llm.timeoutMs) }
      : {}),
  };
}

export function toImageEnv(config: AppConfig): Record<string, string | undefined> | undefined {
  if (!config.image.enabled || config.image.apiKey.trim() === '') {
    return undefined;
  }
  return {
    IMAGE_PROVIDER: 'openai-compatible',
    IMAGE_API_KEY: config.image.apiKey,
    ...(config.image.baseURL.trim() !== '' ? { IMAGE_BASE_URL: config.image.baseURL.trim() } : {}),
    ...(config.image.model.trim() !== '' ? { IMAGE_MODEL: config.image.model.trim() } : {}),
  };
}
