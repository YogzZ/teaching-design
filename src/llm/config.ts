import { LlmConfigError } from './types.ts';

/** 模型接入配置。来自环境变量（`.env`），字段说明见 `.env.example`。 */
export type LlmConfig = OpenAICompatibleConfig | ChatGptPlanConfig;

export const RESPONSE_FORMATS = ['none', 'json_object', 'json_schema'] as const;
export type ResponseFormat = (typeof RESPONSE_FORMATS)[number];

export interface OpenAICompatibleConfig {
  provider: 'openai-compatible';
  baseURL: string;
  apiKey: string;
  model: string;
  /** 是否开启原生结构化输出。默认 none：各厂商支持不一，靠提示词 + 校验保证格式。 */
  responseFormat: ResponseFormat;
  timeoutMs?: number;
}

export interface ChatGptPlanConfig {
  provider: 'chatgpt-plan';
  model: string;
}

type Env = Record<string, string | undefined>;

const value = (env: Env, key: string) => {
  const v = env[key]?.trim();
  return v === undefined || v === '' ? undefined : v;
};

/**
 * 读取并检查配置。所有问题一次列全后抛出 {@link LlmConfigError}，在调用模型之前失败。
 */
export function loadLlmConfig(env: Env = process.env): LlmConfig {
  const provider = value(env, 'LLM_PROVIDER') ?? 'openai-compatible';
  const problems: string[] = [];
  const required = (key: string) => {
    const v = value(env, key);
    if (v === undefined) problems.push(`缺少 ${key}`);
    return v ?? '';
  };
  const fail = () =>
    new LlmConfigError(
      `模型配置不完整（见 .env.example）：\n${problems.map((p) => `- ${p}`).join('\n')}`,
    );

  if (provider === 'chatgpt-plan') {
    const model = required('CHATGPT_PLAN_MODEL');
    if (problems.length > 0) throw fail();
    return { provider, model };
  }
  if (provider !== 'openai-compatible') {
    problems.push(`LLM_PROVIDER 只能是 openai-compatible 或 chatgpt-plan，实际为 "${provider}"`);
    throw fail();
  }

  const baseURL = required('OPENAI_COMPAT_BASE_URL');
  if (baseURL !== '') {
    let url: URL | undefined;
    try {
      url = new URL(baseURL);
    } catch {
      url = undefined;
    }
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
      problems.push(`OPENAI_COMPAT_BASE_URL 必须是 http(s) 地址，实际为 "${baseURL}"`);
    }
  }
  const apiKey = required('OPENAI_COMPAT_API_KEY');
  const model = required('OPENAI_COMPAT_MODEL');

  const format = value(env, 'OPENAI_COMPAT_RESPONSE_FORMAT') ?? 'none';
  if (!(RESPONSE_FORMATS as readonly string[]).includes(format)) {
    problems.push(
      `OPENAI_COMPAT_RESPONSE_FORMAT 只能是 ${RESPONSE_FORMATS.join('、')}，实际为 "${format}"`,
    );
  }

  const timeout = value(env, 'OPENAI_COMPAT_TIMEOUT_MS');
  const timeoutMs = timeout === undefined ? undefined : Number(timeout);
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) {
    problems.push(`OPENAI_COMPAT_TIMEOUT_MS 必须是正整数（毫秒），实际为 "${String(timeout)}"`);
  }

  if (problems.length > 0) throw fail();
  return {
    provider,
    baseURL,
    apiKey,
    model,
    responseFormat: format as ResponseFormat,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}
