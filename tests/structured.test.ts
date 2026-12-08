import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FakeProvider } from '../src/llm/fake.ts';
import { generateStructured, GenerationFailedError } from '../src/llm/structured.ts';
import { checkConstraints } from '../src/methods/constraints.ts';
import { parseConstraints } from '../src/schema/constraints.ts';
import { LessonPlanSchema, parseLessonPlan, type LessonPlan } from '../src/schema/lesson-plan.ts';
import { loadFixture } from './helpers.ts';

const sampleText = () => JSON.stringify(loadFixture('buoyancy.lesson-plan.json'));
const constraints = (() => {
  const r = parseConstraints(loadFixture('constraints.json'));
  if (!r.ok) throw new Error('fixture');
  return r.value;
})();

const tempDir = () => mkdtempSync(join(tmpdir(), 'td-attempts-'));

function lessonPlanOptions(provider: FakeProvider, attemptsDir?: string) {
  return {
    provider,
    label: 'lesson-plan',
    system: '系统提示词',
    user: '用户提示词',
    schema: LessonPlanSchema,
    parse: parseLessonPlan,
    check: (plan: LessonPlan) => checkConstraints(plan, constraints),
    network: { sleep: () => Promise.resolve() },
    ...(attemptsDir ? { attemptsDir } : {}),
  };
}

describe('generateStructured', () => {
  it('第一次输出残缺 JSON → 修复后通过，只调用一次', async () => {
    const truncated = sampleText().replace(/\}$/, ''); // 少了最后一个 }
    const provider = new FakeProvider(['好的，教案如下：\n' + truncated]);
    const result = await generateStructured(lessonPlanOptions(provider));
    expect(result.value.meta.title).toBe('浮力');
    expect(result.attempts).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);
  });

  it('第一次违反规则 → 带着错误重试 → 第二次通过', async () => {
    const bad: any = loadFixture('buoyancy.lesson-plan.json');
    bad.objectives[0].statement = '了解浮力';
    bad.phases[0].durationMinutes = 8;
    const firstOutput = JSON.stringify(bad);
    const provider = new FakeProvider([firstOutput, sampleText()]);
    const dir = tempDir();

    const result = await generateStructured(lessonPlanOptions(provider, dir));
    expect(result.attempts.map((a) => a.issues.length)).toEqual([2, 0]);

    const retry = provider.requests[1]?.messages ?? [];
    expect(retry.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(retry[2]?.content).toBe(firstOutput);
    expect(retry[3]?.content).toContain('objectives[0].statement：目标 O1 使用了禁用词 "了解"');
    expect(retry[3]?.content).toContain('各环节时长之和为 48 分钟');
    expect(readdirSync(dir).sort()).toEqual([
      'lesson-plan-1.issues.json',
      'lesson-plan-1.txt',
      'lesson-plan-2.txt',
    ]);
  });

  it('schema 错误同样带着错误重试', async () => {
    const provider = new FakeProvider(['{"meta":{}}', sampleText()]);
    const result = await generateStructured(lessonPlanOptions(provider));
    expect(result.attempts).toHaveLength(2);
    expect(provider.requests[1]?.messages[3]?.content).toContain('meta.title：缺少必填字段');
  });

  it('始终失败 → 报错并保留每一轮的原始输出', async () => {
    const provider = new FakeProvider(['不是 JSON', '{"meta":{}}', '依然不行']);
    const dir = tempDir();
    const error: unknown = await generateStructured({
      ...lessonPlanOptions(provider, dir),
      maxAttempts: 3,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GenerationFailedError);
    const failed = error as GenerationFailedError;
    expect(failed.attempts).toHaveLength(3);
    expect(failed.message).toContain('3 轮仍未通过校验');
    expect(failed.message).toContain(dir);
    expect(failed.message).toContain('输出不是合法的 JSON');
    for (const n of [1, 2, 3]) {
      expect(existsSync(join(dir, `lesson-plan-${String(n)}.txt`))).toBe(true);
      expect(existsSync(join(dir, `lesson-plan-${String(n)}.issues.json`))).toBe(true);
    }
    expect(readFileSync(join(dir, 'lesson-plan-2.txt'), 'utf8')).toBe('{"meta":{}}');
    expect(provider.requests).toHaveLength(3);
  });

  it('网络错误单独退避重试，不占用校验重试次数', async () => {
    const rateLimited = Object.assign(new Error('rate limited'), { status: 429 });
    const provider = new FakeProvider([rateLimited, rateLimited, sampleText()]);
    const events: string[] = [];
    const result = await generateStructured({
      ...lessonPlanOptions(provider),
      maxAttempts: 1,
      onEvent: (e) => events.push(e.type),
    });
    expect(result.attempts).toHaveLength(1);
    expect(events).toEqual(['attempt', 'network-retry', 'network-retry']);
  });

  it('不可重试的网络错误直接抛出', async () => {
    const unauthorized = Object.assign(new Error('401 Unauthorized'), { status: 401 });
    const provider = new FakeProvider([unauthorized]);
    await expect(generateStructured(lessonPlanOptions(provider))).rejects.toThrow('401');
  });

  it('把 schema 转成 JSON Schema 传给 provider', async () => {
    const provider = new FakeProvider(['{"n":1}']);
    const result = await generateStructured({
      provider,
      label: 'demo',
      system: 's',
      user: 'u',
      schema: z.object({ n: z.number() }),
    });
    expect(result.value).toEqual({ n: 1 });
    expect(provider.requests[0]?.jsonSchema?.name).toBe('demo');
    expect(provider.requests[0]?.jsonSchema?.schema).toMatchObject({
      type: 'object',
      required: ['n'],
    });
  });

  it('截断的输出给出明确提示，不被 jsonrepair 静默补全', async () => {
    const provider = {
      id: 'fake',
      complete: () => Promise.resolve({ text: '{"n": [1, 2', truncated: true }),
    };
    const error = await generateStructured({
      provider,
      label: 'demo',
      system: 's',
      user: 'u',
      schema: z.object({ n: z.array(z.number()) }),
      maxAttempts: 1,
    }).catch((e: unknown) => e);
    expect((error as Error).message).toContain('截断');
  });

  it('参数不合法时在调用模型之前报错', async () => {
    const provider = new FakeProvider([]);
    const base = { provider, system: 's', user: 'u', schema: z.object({}) };
    await expect(generateStructured({ ...base, label: '../x' })).rejects.toThrow('label');
    await expect(generateStructured({ ...base, label: 'x', maxAttempts: 0 })).rejects.toThrow(
      'maxAttempts',
    );
    expect(provider.requests).toHaveLength(0);
  });
});
