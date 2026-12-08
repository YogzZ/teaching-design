import OpenAI from 'openai';
import type { OpenAICompatibleConfig } from './config.ts';
import type { CompletionRequest, CompletionResult, LlmProvider } from './types.ts';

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
    return {
      text: choice?.message.content ?? '',
      truncated: choice?.finish_reason === 'length',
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
