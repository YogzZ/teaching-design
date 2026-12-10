import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { OpenAICompatibleConfig } from '../../src/llm/config.ts';
import { createProvider, LlmConfigError, loadLlmConfig } from '../../src/llm/index.ts';
import { FakeProvider } from '../../src/llm/fake.ts';
import { OpenAICompatibleProvider } from '../../src/llm/openai-compatible.ts';
import { isRetryableNetworkError, withNetworkRetry } from '../../src/llm/retry.ts';
import { generateStructured, GenerationFailedError, totalUsage } from '../../src/llm/structured.ts';
import { addUsage, emptyTotal, formatUsage, sumTotals } from '../../src/llm/usage.ts';
import { checkConstraints } from '../../src/methods/constraints.ts';
import { parseConstraints } from '../../src/schema/constraints.ts';
import {
  LessonPlanSchema,
  parseLessonPlan,
  type LessonPlan,
} from '../../src/schema/lesson-plan.ts';
import { loadFixture } from '../helpers.ts';

const completeConfig = {
  OPENAI_COMPAT_BASE_URL: 'https://api.example.com/v1',
  OPENAI_COMPAT_API_KEY: 'sk-test',
  OPENAI_COMPAT_MODEL: 'some-model',
};

describe('loadLlmConfig', () => {
  it('默认 openai-compatible，读取三项配置', () => {
    expect(loadLlmConfig(completeConfig)).toEqual({
      provider: 'openai-compatible',
      baseURL: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'some-model',
      responseFormat: 'none',
    });
  });

  it('缺少的配置一次列全且报错不含密钥', () => {
    expect(() => loadLlmConfig({ OPENAI_COMPAT_BASE_URL: '  ' })).toThrow(LlmConfigError);
    try {
      loadLlmConfig({ ...completeConfig, OPENAI_COMPAT_MODEL: '' });
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('缺少 OPENAI_COMPAT_MODEL');
      expect(message).not.toContain('sk-test');
    }
  });

  it('拒绝非 http(s) 地址、未知 provider 和非法取值', () => {
    expect(() => loadLlmConfig({ LLM_PROVIDER: 'other' })).toThrow('LLM_PROVIDER');
    expect(() =>
      loadLlmConfig({
        ...completeConfig,
        OPENAI_COMPAT_BASE_URL: 'file:///etc/passwd',
        OPENAI_COMPAT_RESPONSE_FORMAT: 'xml',
        OPENAI_COMPAT_TIMEOUT_MS: '-1',
      }),
    ).toThrow(
      /必须是 http\(s\) 地址[\s\S]*OPENAI_COMPAT_RESPONSE_FORMAT[\s\S]*OPENAI_COMPAT_TIMEOUT_MS/,
    );
  });

  it('chatgpt-plan 需要模型名，暂未实现；openai-compatible id 不含密钥', () => {
    expect(() => loadLlmConfig({ LLM_PROVIDER: 'chatgpt-plan' })).toThrow('CHATGPT_PLAN_MODEL');
    const cgpt = loadLlmConfig({ LLM_PROVIDER: 'chatgpt-plan', CHATGPT_PLAN_MODEL: 'm' });
    expect(() => createProvider(cgpt)).toThrow('M7');
    expect(createProvider(loadLlmConfig(completeConfig)).id).toBe('openai-compatible:some-model');
  });
});

describe('network retry', () => {
  const httpError = (status: number) =>
    Object.assign(new Error(`HTTP ${String(status)}`), { status });
  const noSleep = () => Promise.resolve();

  it.each([408, 409, 425, 429, 500, 503])('HTTP %i 可重试', (status) => {
    expect(isRetryableNetworkError(httpError(status))).toBe(true);
  });

  it.each([400, 401, 403, 404, 422])('HTTP %i 不重试', (status) => {
    expect(isRetryableNetworkError(httpError(status))).toBe(false);
  });

  it('连接错误、超时可重试；取消与普通错误不重试', () => {
    expect(isRetryableNetworkError(new Error('Connection error.'))).toBe(true);
    expect(isRetryableNetworkError(new Error('Request timed out.'))).toBe(true);
    expect(isRetryableNetworkError(new Error('wrap', { cause: new Error('ECONNRESET') }))).toBe(
      true,
    );
    expect(isRetryableNetworkError(new DOMException('Aborted', 'AbortError'))).toBe(false);
    expect(isRetryableNetworkError(new Error('输出不合法'))).toBe(false);
  });

  it('可重试错误指数退避后成功，有上限；不可重试与取消立即结束', async () => {
    const opOk = vi.fn().mockRejectedValueOnce(httpError(429)).mockResolvedValueOnce('ok');
    const sleepOk = vi.fn(noSleep);
    await expect(withNetworkRetry(opOk, { sleep: sleepOk, random: () => 0 })).resolves.toBe('ok');
    expect(sleepOk).toHaveBeenCalledWith(1000, undefined);

    const opFail = vi.fn().mockRejectedValue(httpError(503));
    const sleepCap = vi.fn<(ms: number, signal?: AbortSignal) => Promise<void>>(() =>
      Promise.resolve(),
    );
    await expect(
      withNetworkRetry(opFail, {
        sleep: sleepCap,
        maxRetries: 4,
        maxDelayMs: 5000,
        random: () => 0,
      }),
    ).rejects.toThrow('HTTP 503');
    expect(sleepCap.mock.calls.map((c) => c[0])).toEqual([1000, 2000, 4000, 5000]);

    const op401 = vi.fn().mockRejectedValue(httpError(401));
    await expect(withNetworkRetry(op401, { sleep: noSleep })).rejects.toThrow('HTTP 401');
    expect(op401).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    controller.abort();
    const opAborted = vi.fn();
    await expect(withNetworkRetry(opAborted, { signal: controller.signal })).rejects.toThrow(
      'Aborted',
    );
    expect(opAborted).not.toHaveBeenCalled();
  });
});

describe('OpenAICompatibleProvider 与用量解析', () => {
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

  const cfg = (
    responseFormat: OpenAICompatibleConfig['responseFormat'],
  ): OpenAICompatibleConfig => ({
    provider: 'openai-compatible',
    baseURL: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'some-model',
    responseFormat,
  });

  const req = {
    messages: [
      { role: 'system' as const, content: '系统' },
      { role: 'user' as const, content: '用户' },
    ],
    jsonSchema: { name: 'demo', schema: { type: 'object' } },
  };

  it('发送请求、开启 response_format、识别截断并交由外部重试', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      json: {
        id: 'x',
        object: 'chat.completion',
        created: 0,
        model: 'm',
        choices: [
          { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"a":1}' } },
        ],
      },
    }));
    const provider = new OpenAICompatibleProvider(cfg('none'), { fetch: fetchFn });
    await expect(provider.complete(req)).resolves.toEqual({ text: '{"a":1}', truncated: false });
    expect(calls[0]?.url).toBe('https://api.example.com/v1/chat/completions');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer sk-test');

    await new OpenAICompatibleProvider(cfg('json_object'), { fetch: fetchFn }).complete(req);
    await new OpenAICompatibleProvider(cfg('json_schema'), { fetch: fetchFn }).complete(req);
    expect(calls[1]?.body.response_format).toEqual({ type: 'json_object' });
    expect(calls[2]?.body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'demo', schema: { type: 'object' }, strict: false },
    });

    const trunc = fakeFetch(() => ({
      json: {
        id: 'x',
        object: 'chat.completion',
        created: 0,
        model: 'm',
        choices: [
          { index: 0, finish_reason: 'length', message: { role: 'assistant', content: '{"a":' } },
        ],
      },
    }));
    await expect(
      new OpenAICompatibleProvider(cfg('none'), { fetch: trunc.fetchFn }).complete(req),
    ).resolves.toMatchObject({ truncated: true });

    let n = 0;
    const rateLimited = fakeFetch(() =>
      ++n === 1
        ? { status: 429, json: { error: { message: 'rate limited' } } }
        : {
            json: {
              id: 'x',
              object: 'chat.completion',
              created: 0,
              model: 'm',
              choices: [
                { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } },
              ],
            },
          },
    );
    const p429 = new OpenAICompatibleProvider(cfg('none'), { fetch: rateLimited.fetchFn });
    await expect(p429.complete(req)).rejects.toMatchObject({ status: 429 });
    expect(rateLimited.calls).toHaveLength(1);
    const retried = await withNetworkRetry(() => p429.complete(req), {
      sleep: () => Promise.resolve(),
    });
    expect(retried.text).toBe('ok');
  });

  it('解析 OpenAI 与 DeepSeek 用量字段，缺失时为 undefined', async () => {
    const make = (usage: unknown) =>
      new OpenAICompatibleProvider(cfg('none'), {
        fetch: fakeFetch(() => ({
          json: {
            id: 'x',
            object: 'chat.completion',
            created: 0,
            model: 'm',
            choices: [
              { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{}' } },
            ],
            ...(usage === undefined ? {} : { usage }),
          },
        })).fetchFn,
      });

    expect(
      (
        await make({
          prompt_tokens: 1000,
          completion_tokens: 300,
          prompt_tokens_details: { cached_tokens: 600 },
          completion_tokens_details: { reasoning_tokens: 120 },
        }).complete(req)
      ).usage,
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 300,
      cachedInputTokens: 600,
      reasoningTokens: 120,
    });
    expect(
      (
        await make({
          prompt_tokens: 1000,
          completion_tokens: 100,
          prompt_cache_hit_tokens: 768,
        }).complete(req)
      ).usage,
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 100,
      cachedInputTokens: 768,
    });
    expect(await make(undefined).complete(req)).not.toHaveProperty('usage');
  });
});

describe('usage 汇总与格式化', () => {
  it('相加、处理未知项与格式化显示', () => {
    let t = emptyTotal();
    t = addUsage(t, {
      inputTokens: 12000,
      outputTokens: 4000,
      cachedInputTokens: 8000,
      reasoningTokens: 1500,
    });
    expect(formatUsage(t)).toBe(
      '输入 12,000 / 输出 4,000 token（缓存命中 8,000，推理 1,500），共 1 次调用',
    );
    const partial = addUsage(
      addUsage(emptyTotal(), { inputTokens: 100, outputTokens: 20 }),
      undefined,
    );
    expect(formatUsage(partial)).toBe(
      '输入 未知 / 输出 未知 token，共 2 次调用，其中 1 次厂商未返回用量',
    );
    const basic = addUsage(emptyTotal(), { inputTokens: 1234, outputTokens: 567 });
    expect(formatUsage(basic)).toBe('输入 1,234 / 输出 567 token，共 1 次调用');
    expect(sumTotals([basic, addUsage(emptyTotal(), { inputTokens: 6, outputTokens: 3 })])).toEqual(
      {
        calls: 2,
        unknownCalls: 0,
        inputTokens: 1240,
        outputTokens: 570,
      },
    );
  });
});

describe('generateStructured', () => {
  const sampleText = () => JSON.stringify(loadFixture('buoyancy.lesson-plan.json'));
  const constraints = (() => {
    const r = parseConstraints(loadFixture('constraints.json'));
    if (!r.ok) throw new Error('fixture');
    return r.value;
  })();
  const tempDir = () => mkdtempSync(join(tmpdir(), 'td-attempts-'));
  const lessonPlanOptions = (provider: FakeProvider, attemptsDir?: string) => ({
    provider,
    label: 'lesson-plan',
    system: '系统提示词',
    user: '用户提示词',
    schema: LessonPlanSchema,
    parse: parseLessonPlan,
    check: (plan: LessonPlan) => checkConstraints(plan, constraints),
    network: { sleep: () => Promise.resolve() },
    ...(attemptsDir ? { attemptsDir } : {}),
  });

  it('残缺 JSON 修复后通过；违反规则与 schema 时带着错误重试并写出 attempts', async () => {
    const truncated = sampleText().replace(/\}$/, '');
    const p1 = new FakeProvider(['好的，教案如下：\n' + truncated]);
    const r1 = await generateStructured(lessonPlanOptions(p1));
    expect(r1.value.meta.title).toBe('浮力');
    expect(r1.attempts).toHaveLength(1);

    const bad: any = loadFixture('buoyancy.lesson-plan.json');
    bad.objectives[0].statement = '了解浮力';
    bad.phases[0].durationMinutes = 8;
    const dir = tempDir();
    const p2 = new FakeProvider([JSON.stringify(bad), sampleText()]);
    const r2 = await generateStructured(lessonPlanOptions(p2, dir));
    expect(r2.attempts.map((a) => a.issues.length)).toEqual([2, 0]);
    expect(p2.requests[1]?.messages[3]?.content).toContain('目标 O1 使用了禁用词 "了解"');
    expect(readdirSync(dir).sort()).toEqual([
      'lesson-plan-1.issues.json',
      'lesson-plan-1.txt',
      'lesson-plan-2.txt',
    ]);
  });

  it('始终失败保留每轮输出与已花用量；截断不静默修复；参数非法调用前报错', async () => {
    const dir = tempDir();
    const provider = new FakeProvider([
      { text: '不是 JSON', usage: { inputTokens: 80, outputTokens: 5 } },
      { text: '{"meta":{}}', usage: { inputTokens: 90, outputTokens: 10 } },
    ]);
    const error = await generateStructured({
      ...lessonPlanOptions(provider, dir),
      maxAttempts: 2,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GenerationFailedError);
    expect((error as GenerationFailedError).usage).toMatchObject({
      calls: 2,
      inputTokens: 170,
      outputTokens: 15,
    });
    expect(existsSync(join(dir, 'lesson-plan-1.issues.json'))).toBe(true);
    expect(readFileSync(join(dir, 'lesson-plan-2.txt'), 'utf8')).toBe('{"meta":{}}');

    const truncProvider = {
      id: 'fake',
      complete: () => Promise.resolve({ text: '{"n": [1, 2', truncated: true }),
    };
    await expect(
      generateStructured({
        provider: truncProvider,
        label: 'demo',
        system: 's',
        user: 'u',
        schema: z.object({ n: z.array(z.number()) }),
        maxAttempts: 1,
      }),
    ).rejects.toThrow('截断');

    const idle = new FakeProvider([]);
    await expect(
      generateStructured({
        provider: idle,
        label: '../x',
        system: 's',
        user: 'u',
        schema: z.object({}),
      }),
    ).rejects.toThrow('label');
    await expect(
      generateStructured({
        provider: idle,
        label: 'x',
        maxAttempts: 0,
        system: 's',
        user: 'u',
        schema: z.object({}),
      }),
    ).rejects.toThrow('maxAttempts');
    expect(idle.requests).toHaveLength(0);
  });

  it('网络退避重试不占校验次数，并把 JSON Schema 传给 provider', async () => {
    const rateLimited = Object.assign(new Error('rate limited'), { status: 429 });
    const provider = new FakeProvider([rateLimited, sampleText()]);
    const events: string[] = [];
    const res = await generateStructured({
      ...lessonPlanOptions(provider),
      maxAttempts: 1,
      onEvent: (e) => events.push(e.type),
    });
    expect(res.attempts).toHaveLength(1);
    expect(events).toEqual(['attempt', 'network-retry']);

    const schemaProvider = new FakeProvider(['{"n":1}']);
    const r = await generateStructured({
      provider: schemaProvider,
      label: 'demo',
      system: 's',
      user: 'u',
      schema: z.object({ n: z.number() }),
    });
    expect(totalUsage(r.attempts).calls).toBe(1);
    expect(schemaProvider.requests[0]?.jsonSchema?.name).toBe('demo');
  });
});
