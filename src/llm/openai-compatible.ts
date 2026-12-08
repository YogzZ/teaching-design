import OpenAI from 'openai';
import type { OpenAICompatibleConfig } from './config.ts';
import type { CompletionRequest, CompletionResult, LlmProvider } from './types.ts';
import type { Usage } from './usage.ts';

/**
 * OpenAI 兼容的 Chat Completions 接口（DeepSeek、Kimi、通义、GLM 等）。
 * SDK 自带的重试关掉，网络重试统一由 retry.ts 处理。
 */
export class OpenAICompatibleProvider implements LlmProvider {
  readonly id: string;
  private readonly client: OpenAI;
  private readonly config: OpenAICompatibleConfig;

  constructor(config: OpenAICompatibleConfig, options: { fetch?: typeof fetch } = {}) {
    this.config = config;
    this.id = `openai-compatible:${config.model}`;
    this.client = new OpenAI({
      baseURL: config.baseURL,
      apiKey: config.apiKey,
      maxRetries: 0,
      ...(config.timeoutMs === undefined ? {} : { timeout: config.timeoutMs }),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const response = await this.client.chat.completions.create(
      {
        model: this.config.model,
        messages: request.messages,
        ...this.responseFormat(request),
      },
      request.signal ? { signal: request.signal } : {},
    );
    const choice = response.choices[0];
    const usage = toUsage(response.usage);
    return {
      text: choice?.message.content ?? '',
      truncated: choice?.finish_reason === 'length',
      ...(usage ? { usage } : {}),
    };
  }

  private responseFormat(request: CompletionRequest) {
    switch (this.config.responseFormat) {
      case 'json_object':
        return { response_format: { type: 'json_object' as const } };
      case 'json_schema':
        return request.jsonSchema
          ? {
              response_format: {
                type: 'json_schema' as const,
                json_schema: { ...request.jsonSchema, strict: false },
              },
            }
          : {};
      case 'none':
        return {};
    }
  }
}

const count = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;

/** Chat Completions 的 `usage` → {@link Usage}。兼容接口常省略细分字段，缺什么就省略什么。 */
function toUsage(raw: OpenAI.CompletionUsage | null | undefined): Usage | undefined {
  if (!raw) return undefined;
  const usage: Usage = {};
  const set = (key: keyof Usage, value: unknown) => {
    const v = count(value);
    if (v !== undefined) usage[key] = v;
  };
  const rawRecord = raw as unknown as Record<string, unknown>;
  set('inputTokens', raw.prompt_tokens);
  set('outputTokens', raw.completion_tokens);
  set(
    'cachedInputTokens',
    raw.prompt_tokens_details?.cached_tokens ?? rawRecord['prompt_cache_hit_tokens'],
  );
  set('reasoningTokens', raw.completion_tokens_details?.reasoning_tokens);
  return Object.keys(usage).length > 0 ? usage : undefined;
}
