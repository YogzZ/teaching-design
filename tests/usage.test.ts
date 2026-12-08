import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAll } from '../src/cli/all.ts';
import { runDeck } from '../src/cli/deck.ts';
import { runPlan } from '../src/cli/plan.ts';
import { FakeProvider } from '../src/llm/fake.ts';
import type { OpenAICompatibleConfig } from '../src/llm/config.ts';
import { OpenAICompatibleProvider } from '../src/llm/openai-compatible.ts';
import { generateStructured, GenerationFailedError, totalUsage } from '../src/llm/structured.ts';
import { addUsage, emptyTotal, formatUsage, sumTotals } from '../src/llm/usage.ts';
import { readRunRecord } from '../src/pipeline/run-record.ts';
import { z } from 'zod';
import { captureIo, fixturePath, loadFixture } from './helpers.ts';

const planText = () => JSON.stringify(loadFixture('buoyancy.lesson-plan.json'));
const slidesText = () => JSON.stringify(loadFixture('buoyancy.slides.json'));
const tempDir = () => mkdtempSync(join(tmpdir(), 'td-usage-'));
const readLog = (cwd: string) =>
  readFileSync(join(cwd, 'out', 'usage.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe('用量合计', () => {
  it('逐项相加，记录调用次数', () => {
    let t = emptyTotal();
    t = addUsage(t, {
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 0,
      reasoningTokens: 5,
    });
    t = addUsage(t, {
      inputTokens: 50,
      outputTokens: 10,
      cachedInputTokens: 30,
      reasoningTokens: 0,
    });
    expect(t).toEqual({
      calls: 2,
      unknownCalls: 0,
      inputTokens: 150,
      outputTokens: 30,
      cachedInputTokens: 30,
      reasoningTokens: 5,
    });
  });

  it('有一次未返回某项时，合计的该项为未知，不当作 0', () => {
    const t = addUsage(addUsage(emptyTotal(), { inputTokens: 100, outputTokens: 20 }), undefined);
    expect(t).toEqual({ calls: 2, unknownCalls: 1 });
    expect(formatUsage(t)).toBe(
      '输入 未知 / 输出 未知 token，共 2 次调用，其中 1 次厂商未返回用量',
    );
  });

  it('只返回输入输出、不返回细分时，细分项为未知但输入输出照常合计', () => {
    const t = addUsage(emptyTotal(), { inputTokens: 1234, outputTokens: 567 });
    expect(t).toEqual({ calls: 1, unknownCalls: 0, inputTokens: 1234, outputTokens: 567 });
    expect(formatUsage(t)).toBe('输入 1,234 / 输出 567 token，共 1 次调用');
  });

  it('显示缓存命中和推理', () => {
    const t = addUsage(emptyTotal(), {
      inputTokens: 12000,
      outputTokens: 4000,
      cachedInputTokens: 8000,
      reasoningTokens: 1500,
    });
    expect(formatUsage(t)).toBe(
      '输入 12,000 / 输出 4,000 token（缓存命中 8,000，推理 1,500），共 1 次调用',
    );
  });

  it('多步合计', () => {
    const a = addUsage(emptyTotal(), { inputTokens: 10, outputTokens: 1 });
    const b = addUsage(emptyTotal(), { inputTokens: 20, outputTokens: 2 });
    expect(sumTotals([a, b])).toEqual({
      calls: 2,
      unknownCalls: 0,
      inputTokens: 30,
      outputTokens: 3,
    });
  });
});

describe('openai-compatible 解析用量', () => {
  const config: OpenAICompatibleConfig = {
    provider: 'openai-compatible',
    baseURL: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'm',
    responseFormat: 'none',
  };
  const respond = (usage: unknown) =>
    (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'x',
            object: 'chat.completion',
            created: 0,
            model: 'm',
            choices: [
              { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{}' } },
            ],
            ...(usage === undefined ? {} : { usage }),
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      )) as unknown as typeof fetch;
  const request = { messages: [{ role: 'user' as const, content: 'x' }] };

  it('读取输入、输出、缓存命中和推理 token', async () => {
    const provider = new OpenAICompatibleProvider(config, {
      fetch: respond({
        prompt_tokens: 1000,
        completion_tokens: 300,
        total_tokens: 1300,
        prompt_tokens_details: { cached_tokens: 600 },
        completion_tokens_details: { reasoning_tokens: 120 },
      }),
    });
    expect((await provider.complete(request)).usage).toEqual({
      inputTokens: 1000,
      outputTokens: 300,
      cachedInputTokens: 600,
      reasoningTokens: 120,
    });
  });

  it('兼容接口只返回基本字段时，其余省略', async () => {
    const provider = new OpenAICompatibleProvider(config, {
      fetch: respond({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }),
    });
    expect((await provider.complete(request)).usage).toEqual({ inputTokens: 10, outputTokens: 2 });
  });

  it('支持 DeepSeek 等顶层 prompt_cache_hit_tokens 字段', async () => {
    const provider = new OpenAICompatibleProvider(config, {
      fetch: respond({
        prompt_tokens: 1000,
        completion_tokens: 100,
        prompt_cache_hit_tokens: 768,
      }),
    });
    expect((await provider.complete(request)).usage).toEqual({
      inputTokens: 1000,
      outputTokens: 100,
      cachedInputTokens: 768,
    });
  });

  it('没有返回 usage 时为 undefined', async () => {
    const provider = new OpenAICompatibleProvider(config, { fetch: respond(undefined) });
    const result = await provider.complete(request);
    expect(result).not.toHaveProperty('usage');
  });
});

describe('generateStructured 汇总每一轮的用量', () => {
  const base = { label: 'demo', system: 's', user: 'u', schema: z.object({ n: z.number() }) };

  it('被退回的轮次也计入', async () => {
    const provider = new FakeProvider([
      { text: '{"n": "x"}', usage: { inputTokens: 100, outputTokens: 10 } },
      { text: '{"n": 1}', usage: { inputTokens: 150, outputTokens: 12 } },
    ]);
    const result = await generateStructured({ ...base, provider });
    expect(result.attempts.map((a) => a.usage)).toEqual([
      { inputTokens: 100, outputTokens: 10 },
      { inputTokens: 150, outputTokens: 12 },
    ]);
    expect(totalUsage(result.attempts)).toMatchObject({
      calls: 2,
      inputTokens: 250,
      outputTokens: 22,
    });
  });

  it('始终失败时，错误里带上已经花掉的用量', async () => {
    const provider = new FakeProvider([
      { text: '不是 JSON', usage: { inputTokens: 80, outputTokens: 5 } },
    ]);
    const error = await generateStructured({ ...base, provider, maxAttempts: 1 }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GenerationFailedError);
    expect((error as GenerationFailedError).usage).toMatchObject({
      calls: 1,
      inputTokens: 80,
      outputTokens: 5,
    });
  });
});

describe('命令行：显示、run.json、usage.jsonl', () => {
  it('td plan：显示用量，写进 run.json 和 usage.jsonl', async () => {
    const cwd = tempDir();
    const provider = new FakeProvider([
      { text: '{"meta":{}}', usage: { inputTokens: 9000, outputTokens: 800 } },
      { text: planText(), usage: { inputTokens: 9500, outputTokens: 3000, reasoningTokens: 400 } },
    ]);
    const io = captureIo();
    expect(
      await runPlan([fixturePath('buoyancy/lesson.yml'), '-o', 'out/浮力'], io, { provider, cwd }),
    ).toBe(0);
    expect(io.stderr).toContain('用量（教案）：输入 18,500 / 输出 3,800 token，共 2 次调用');

    const record = await readRunRecord(join(cwd, 'out', '浮力'));
    expect(record.lessonPlan?.usage).toEqual({
      calls: 2,
      unknownCalls: 0,
      inputTokens: 18500,
      outputTokens: 3800,
    });

    const log = readLog(cwd);
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({
      step: 'lesson-plan',
      model: 'fake',
      attempt: 1,
      passed: false,
      inputTokens: 9000,
    });
    expect(log[1]).toMatchObject({
      attempt: 2,
      passed: true,
      outputTokens: 3000,
      reasoningTokens: 400,
    });
    // 不记录提示词、输出内容
    const raw = readFileSync(join(cwd, 'out', 'usage.jsonl'), 'utf8');
    expect(raw).not.toContain('浮力的影响因素');
    expect(raw).not.toContain('meta');
  });

  it('生成失败时也记录并显示已花掉的用量', async () => {
    const cwd = tempDir();
    const provider = new FakeProvider([
      { text: '不是 JSON', usage: { inputTokens: 9000, outputTokens: 100 } },
    ]);
    const io = captureIo();
    expect(
      await runPlan(
        [fixturePath('buoyancy/lesson.yml'), '-o', 'out/x', '--max-attempts', '1'],
        io,
        { provider, cwd },
      ),
    ).toBe(1);
    expect(io.stderr).toContain('用量（教案）：输入 9,000 / 输出 100 token，共 1 次调用');
    expect(readLog(cwd)).toEqual([expect.objectContaining({ passed: false, inputTokens: 9000 })]);
  });

  it('首轮校验失败后第 2 轮遇到网络错误，仍记录并显示首轮已花费的用量', async () => {
    const cwd = tempDir();
    const unauthorized = Object.assign(new Error('401 Unauthorized'), { status: 401 });
    const provider = new FakeProvider([
      { text: '不是 JSON', usage: { inputTokens: 5000, outputTokens: 80 } },
      unauthorized,
    ]);
    const io = captureIo();
    expect(
      await runPlan([fixturePath('buoyancy/lesson.yml'), '-o', 'out/neterr'], io, {
        provider,
        cwd,
      }),
    ).toBe(1);
    expect(io.stderr).toContain('用量（教案）：输入 5,000 / 输出 80 token，共 1 次调用');
    expect(readLog(cwd)).toEqual([
      expect.objectContaining({ step: 'lesson-plan', passed: false, inputTokens: 5000 }),
    ]);
  });

  it('td deck：显示用量并追加到同一个 usage.jsonl', async () => {
    const cwd = tempDir();
    const provider = new FakeProvider([
      { text: planText(), usage: { inputTokens: 1, outputTokens: 1 } },
      { text: slidesText(), usage: { inputTokens: 7000, outputTokens: 2500 } },
    ]);
    expect(
      await runPlan([fixturePath('buoyancy/lesson.yml'), '-o', 'out/a'], captureIo(), {
        provider,
        cwd,
      }),
    ).toBe(0);
    const io = captureIo();
    expect(await runDeck(['out/a/lesson-plan.json'], io, { provider, cwd })).toBe(0);
    expect(io.stderr).toContain('用量（页计划）：输入 7,000 / 输出 2,500 token');
    expect(readLog(cwd).map((l) => l.step)).toEqual(['lesson-plan', 'deck-plan']);
    expect((await readRunRecord(join(cwd, 'out', 'a'))).deckPlan?.usage).toMatchObject({
      inputTokens: 7000,
    });
  });

  it('td all：列出每一步和合计；不调用模型时不显示用量', async () => {
    const cwd = tempDir();
    const yml = fixturePath('buoyancy/lesson.yml');
    const provider = new FakeProvider([
      { text: planText(), usage: { inputTokens: 10000, outputTokens: 3000 } },
      { text: slidesText(), usage: { inputTokens: 8000, outputTokens: 2000 } },
    ]);
    const io = captureIo();
    expect(await runAll([yml, '-o', 'out/b'], io, { provider, cwd })).toBe(0);
    expect(io.stderr).toContain('用量（教案）：输入 10,000 / 输出 3,000 token，共 1 次调用');
    expect(io.stderr).toContain('用量（页计划）：输入 8,000 / 输出 2,000 token，共 1 次调用');
    expect(io.stderr).toContain('用量（合计）：输入 18,000 / 输出 5,000 token，共 2 次调用');

    const again = captureIo();
    expect(await runAll([yml, '-o', 'out/b'], again, { provider: new FakeProvider([]), cwd })).toBe(
      0,
    );
    expect(again.stderr).not.toContain('用量');
    expect(readLog(cwd)).toHaveLength(2);
  });

  it('td all：页计划失败时仍显示两步的用量', async () => {
    const cwd = tempDir();
    const provider = new FakeProvider([
      { text: planText(), usage: { inputTokens: 10000, outputTokens: 3000 } },
      { text: '不是 JSON', usage: { inputTokens: 8000, outputTokens: 50 } },
    ]);
    const io = captureIo();
    expect(
      await runAll([fixturePath('buoyancy/lesson.yml'), '-o', 'out/c', '--max-attempts', '1'], io, {
        provider,
        cwd,
      }),
    ).toBe(1);
    expect(io.stderr).toContain('用量（页计划）：输入 8,000 / 输出 50 token');
    expect(io.stderr).toContain('用量（合计）：输入 18,000 / 输出 3,050 token，共 2 次调用');
  });

  it('厂商未返回用量时显示"未知"', async () => {
    const cwd = tempDir();
    const io = captureIo();
    expect(
      await runPlan([fixturePath('buoyancy/lesson.yml'), '-o', 'out/d'], io, {
        provider: new FakeProvider([planText()]),
        cwd,
      }),
    ).toBe(0);
    expect(io.stderr).toContain(
      '用量（教案）：输入 未知 / 输出 未知 token，共 1 次调用，其中 1 次厂商未返回用量',
    );
    expect(existsSync(join(cwd, 'out', 'usage.jsonl'))).toBe(true);
  });
});
