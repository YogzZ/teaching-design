import { ImageConfigError } from './types.ts';

/**
 * 生图接入配置。来自环境变量（`.env`），字段说明见 `.env.example`。
 *
 * 默认平滑兼容：未配置任何 `IMAGE_*` 变量且非强制模式时返回 `undefined`，
 * 允许流水线无密钥降级为占位框（`svg` 与 `local` 本地图仍正常嵌入）。
 */

export const DEFAULT_IMAGE_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_IMAGE_MODEL = 'gpt-image-1';
export const DEFAULT_IMAGE_TIMEOUT_MS = 120_000;

export interface OpenAIImageConfig {
  provider: 'openai-compatible';
  baseURL: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  minPixels?: number;
}

type Env = Record<string, string | undefined>;

const value = (env: Env, key: string) => {
  const v = env[key]?.trim();
  return v === undefined || v === '' ? undefined : v;
};

export interface LoadImageConfigOptions {
  /** 为 true 时（如用户显式启用检查），未配置 IMAGE_API_KEY 也直接报错。 */
  required?: boolean;
}

export function loadImageConfig(
  env: Env = process.env,
  options: LoadImageConfigOptions = {},
): OpenAIImageConfig | undefined {
  const providerRaw = value(env, 'IMAGE_PROVIDER');
  const baseURLRaw = value(env, 'IMAGE_BASE_URL');
  const apiKey = value(env, 'IMAGE_API_KEY');
  const modelRaw = value(env, 'IMAGE_MODEL');
  const timeoutRaw = value(env, 'IMAGE_TIMEOUT_MS');
  const minPixelsRaw = value(env, 'IMAGE_MIN_PIXELS');

  const hasAny =
    providerRaw !== undefined ||
    baseURLRaw !== undefined ||
    apiKey !== undefined ||
    modelRaw !== undefined ||
    timeoutRaw !== undefined ||
    minPixelsRaw !== undefined;

  if (!hasAny && !options.required) return undefined;

  const problems: string[] = [];
  const provider = providerRaw ?? 'openai-compatible';
  if (provider !== 'openai-compatible') {
    problems.push(`IMAGE_PROVIDER 目前只支持 openai-compatible，实际为 "${provider}"`);
  }
  if (apiKey === undefined) {
    problems.push('缺少 IMAGE_API_KEY');
  }

  const baseURL = baseURLRaw ?? DEFAULT_IMAGE_BASE_URL;
  let url: URL | undefined;
  try {
    url = new URL(baseURL);
  } catch {
    url = undefined;
  }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    problems.push(`IMAGE_BASE_URL 必须是 http(s) 地址，实际为 "${baseURL}"`);
  }

  const timeoutMs = timeoutRaw === undefined ? DEFAULT_IMAGE_TIMEOUT_MS : Number(timeoutRaw);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    problems.push(`IMAGE_TIMEOUT_MS 必须是正整数（毫秒），实际为 "${String(timeoutRaw)}"`);
  }

  const minPixels = minPixelsRaw === undefined ? undefined : Number(minPixelsRaw);
  if (minPixels !== undefined && (!Number.isInteger(minPixels) || minPixels <= 0)) {
    problems.push(`IMAGE_MIN_PIXELS 必须是正整数，实际为 "${String(minPixelsRaw)}"`);
  }

  if (problems.length > 0) {
    throw new ImageConfigError(
      `生图配置不完整（见 .env.example）：\n${problems.map((p) => `- ${p}`).join('\n')}`,
    );
  }

  return {
    provider: 'openai-compatible',
    baseURL: baseURL.replace(/\/+$/, ''),
    apiKey: apiKey ?? '',
    model: modelRaw ?? DEFAULT_IMAGE_MODEL,
    timeoutMs,
    ...(minPixels === undefined ? {} : { minPixels }),
  };
}
