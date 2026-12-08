import type { Usage } from './usage.ts';

/**
 * 与厂商无关的模型接口。pipeline 只依赖这里的类型。
 *
 * provider 只负责"发出消息、拿回文字"；解析、校验、带错误重试由 structured.ts 统一处理，
 * 所以真实 provider 和测试用的假 provider 走同一条路径。
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionRequest {
  messages: ChatMessage[];
  /**
   * 期望输出的 JSON Schema。provider 可以用它开启原生结构化输出，也可以忽略；
   * 无论哪种，输出都会再经过 schema 校验。
   */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  signal?: AbortSignal | undefined;
}

export interface CompletionResult {
  text: string;
  /** 模型因长度上限截断了输出。 */
  truncated?: boolean;
  /** 这次调用的 token 用量；厂商没有返回时省略。各厂商字段差异在 provider 内处理。 */
  usage?: Usage;
}

export interface LlmProvider {
  /** 用于日志与运行记录，如 `openai-compatible:<model>`。不含密钥。 */
  readonly id: string;
  complete(request: CompletionRequest): Promise<CompletionResult>;
}

/** 配置错误：缺少必填项或取值不合法。在调用模型之前抛出。 */
export class LlmConfigError extends Error {
  override name = 'LlmConfigError';
}
