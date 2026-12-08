import type { CompletionRequest, CompletionResult, LlmProvider } from './types.ts';
import type { Usage } from './usage.ts';

export type FakeReply =
  string | Error | ((request: CompletionRequest) => string) | { text: string; usage?: Usage };

/**
 * 测试用的假 provider：按顺序返回预先给定的回复（字符串原样作为模型输出，Error 则抛出，
 * `{ text, usage }` 同时返回用量）。
 * 回复用完后再调用会抛错，便于发现多余的调用。收到的请求记在 `requests` 里。
 */
export class FakeProvider implements LlmProvider {
  readonly id = 'fake';
  readonly requests: CompletionRequest[] = [];
  private readonly replies: FakeReply[];

  constructor(replies: FakeReply[]) {
    this.replies = [...replies];
  }

  complete(request: CompletionRequest): Promise<CompletionResult> {
    this.requests.push(structuredClone({ ...request, signal: undefined }));
    const reply = this.replies.shift();
    if (reply === undefined) {
      return Promise.reject(
        new Error(`FakeProvider：第 ${String(this.requests.length)} 次调用没有预设回复`),
      );
    }
    if (reply instanceof Error) return Promise.reject(reply);
    if (typeof reply === 'function') return Promise.resolve({ text: reply(request) });
    if (typeof reply === 'string') return Promise.resolve({ text: reply });
    return Promise.resolve(
      reply.usage ? { text: reply.text, usage: reply.usage } : { text: reply.text },
    );
  }
}
