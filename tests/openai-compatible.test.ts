import { describe, expect, it } from 'vitest';
import type { OpenAICompatibleConfig } from '../src/llm/config.ts';
import { OpenAICompatibleProvider } from '../src/llm/openai-compatible.ts';
import { withNetworkRetry } from '../src/llm/retry.ts';

// 用假的 fetch 检查请求格式与响应解析，不访问网络。
function fakeFetch(respond: (body: any) => { status?: number; json: unknown }) {
  const calls: { url: string; body: any; headers: Headers }[] = [];
  const fetchFn = (input: string | URL, init?: RequestInit) => {
    const body = JSON.parse(init?.body as string);
    calls.push({ url: input.toString(), body, headers: new Headers(init?.headers) });
    const { status = 200, json } = respond(body);
    return Promise.resolve(
      new Response(JSON.stringify(json), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { fetchFn: fetchFn as typeof fetch, calls };
}

const completion = (content: string, finish_reason = 'stop') => ({
  id: 'x',
  object: 'chat.completion',
  created: 0,
  model: 'm',
  choices: [{ index: 0, finish_reason, message: { role: 'assistant', content } }],
});

const config = (
  responseFormat: OpenAICompatibleConfig['responseFormat'],
): OpenAICompatibleConfig => ({
  provider: 'openai-compatible',
  baseURL: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'some-model',
  responseFormat,
});

const request = {
  messages: [
    { role: 'system' as const, content: '系统' },
    { role: 'user' as const, content: '用户' },
  ],
  jsonSchema: { name: 'demo', schema: { type: 'object' } },
};

describe('OpenAICompatibleProvider', () => {
  it('发送模型、消息与密钥，返回文本', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ json: completion('{"a":1}') }));
    const provider = new OpenAICompatibleProvider(config('none'), { fetch: fetchFn });
    await expect(provider.complete(request)).resolves.toEqual({
      text: '{"a":1}',
      truncated: false,
    });
    expect(calls[0]?.url).toBe('https://api.example.com/v1/chat/completions');
    expect(calls[0]?.body).toEqual({ model: 'some-model', messages: request.messages });
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer sk-test');
  });

  it('按配置开启 json_object 或 json_schema', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ json: completion('{}') }));
    await new OpenAICompatibleProvider(config('json_object'), { fetch: fetchFn }).complete(request);
    await new OpenAICompatibleProvider(config('json_schema'), { fetch: fetchFn }).complete(request);
    expect(calls[0]?.body.response_format).toEqual({ type: 'json_object' });
    expect(calls[1]?.body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'demo', schema: { type: 'object' }, strict: false },
    });
  });

  it('finish_reason=length 标记为截断', async () => {
    const { fetchFn } = fakeFetch(() => ({ json: completion('{"a":', 'length') }));
    const provider = new OpenAICompatibleProvider(config('none'), { fetch: fetchFn });
    await expect(provider.complete(request)).resolves.toMatchObject({ truncated: true });
  });

  it('SDK 不自行重试；429 交给网络重试层', async () => {
    let n = 0;
    const { fetchFn, calls } = fakeFetch(() =>
      ++n === 1
        ? { status: 429, json: { error: { message: 'rate limited' } } }
        : { json: completion('ok') },
    );
    const provider = new OpenAICompatibleProvider(config('none'), { fetch: fetchFn });
    await expect(provider.complete(request)).rejects.toMatchObject({ status: 429 });
    expect(calls).toHaveLength(1);
    const result = await withNetworkRetry(() => provider.complete(request), {
      sleep: () => Promise.resolve(),
    });
    expect(result.text).toBe('ok');
  });
});
