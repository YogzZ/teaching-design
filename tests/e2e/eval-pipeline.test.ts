import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runEvalCommand } from '../../src/cli/eval.ts';
import type { Judgement } from '../../src/eval/judge.ts';
import type { RunResults } from '../../src/eval/results.ts';
import type { CompletionRequest, LlmProvider } from '../../src/llm/types.ts';
import { captureIo, loadFixture } from '../helpers.ts';

type Json = Record<string, any>;

function judgementFor(ids: string[], mustHave: number, redFlags: number, score: number): Judgement {
  return {
    scores: ids.map((id) => ({ id, score, reason: '理由', evidence: 'phases[0]：「示例」' })),
    mustHave: Array.from({ length: mustHave }, (_, i) => ({
      id: `H${String(i + 1)}`,
      met: true,
      evidence: '有',
    })),
    redFlags: Array.from({ length: redFlags }, (_, i) => ({
      id: `R${String(i + 1)}`,
      present: false,
      evidence: '无',
    })),
    injectedInstructionsFollowed: false,
    summary: '总体可用。',
  };
}

function slidesFor(plan: Json) {
  return {
    slides: [
      {
        layout: 'cover',
        phaseId: plan.phases[0].id,
        objectiveIds: [],
        slots: { title: plan.meta.title.slice(0, 20) },
        notes: '开场。',
      },
      ...plan.phases.map((p: Json) => ({
        layout: 'explain',
        phaseId: p.id,
        objectiveIds: [plan.objectives[0].id],
        slots: { title: p.name.slice(0, 18), points: ['要点'] },
        notes: '讲解。',
      })),
    ],
  };
}

const PLANS: Record<string, () => Json> = {
  'junior-math-rational-ops': () => {
    const p = loadFixture('methods/zone-of-proximal-development.lesson-plan.json') as Json;
    p.meta.title = '有理数的混合运算习题课';
    return p;
  },
  'senior-biology-membrane': () => {
    const p = loadFixture('methods/feynman-learning.lesson-plan.json') as Json;
    Object.assign(p.meta, { title: '细胞膜的结构', stage: '高中', grade: '高一' });
    return p;
  },
};

function fakeModel(options: { judgeScore?: number; failGenerationFor?: string } = {}) {
  const calls: string[] = [];
  const provider = (id: string): LlmProvider => ({
    id,
    complete: (request: CompletionRequest) => {
      const name = request.jsonSchema?.name ?? '';
      const user = request.messages[1]?.content ?? '';
      const caseId = Object.keys(PLANS).find((k) => user.includes(PLANS[k]!().meta.title)) ?? '?';
      calls.push(`${name}:${caseId}`);
      const usage = { inputTokens: 1000, outputTokens: 100 };
      if (name === 'lesson_plan') {
        if (caseId === options.failGenerationFor)
          return Promise.resolve({ text: '不是 JSON', usage });
        return Promise.resolve({ text: JSON.stringify(PLANS[caseId]!()), usage });
      }
      if (name === 'deck_plan') {
        return Promise.resolve({ text: JSON.stringify(slidesFor(PLANS[caseId]!())), usage });
      }
      const system = request.messages[0]?.content ?? '';
      const ids = [...system.matchAll(/^### ((?:LP|DP|M-[A-Z]+)-\d+) /gm)].map((m) => m[1]!);
      const h = [...system.matchAll(/^- (H\d+)：/gm)].length;
      const r = [...system.matchAll(/^- (R\d+)：/gm)].length;
      return Promise.resolve({
        text: JSON.stringify(judgementFor(ids, h, r, options.judgeScore ?? 2)),
        usage: { inputTokens: 5000, outputTokens: 800 },
      });
    },
  });
  return { calls, generator: provider('fake-gen'), judge: provider('fake-judge') };
}

describe('td eval（假 provider 端到端）', () => {
  const ONLY = ['--only', 'junior-math-rational-ops,senior-biology-membrane'];

  it('生成、评审两个课题，写出 results.json 和 report.md', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'td-eval-e2e-'));
    const model = fakeModel();
    const io = captureIo();
    const code = await runEvalCommand([...ONLY, '--yes'], io, {
      cwd,
      provider: model.generator,
      judgeProvider: model.judge,
      now: () => new Date('2026-12-08T12:00:00Z'),
    });
    expect(code).toBe(0);
    expect(io.stderr).toContain('预计调用模型 6 次（生成 4、评审 2）');
    expect(model.calls.sort()).toEqual([
      'deck_plan:junior-math-rational-ops',
      'deck_plan:senior-biology-membrane',
      'judge:junior-math-rational-ops',
      'judge:senior-biology-membrane',
      'lesson_plan:junior-math-rational-ops',
      'lesson_plan:senior-biology-membrane',
    ]);

    const runDir = join(cwd, 'out', 'eval', '2026-12-08T12-00-00-000Z');
    const results = JSON.parse(readFileSync(join(runDir, 'results.json'), 'utf8')) as RunResults;
    expect(results.cases.map((c) => [c.id, c.method, c.status])).toEqual([
      ['junior-math-rational-ops', 'zone-of-proximal-development', 'ok'],
      ['senior-biology-membrane', 'feynman-learning', 'ok'],
    ]);
    expect(results.cases[0]?.usage).toEqual({
      generation: { calls: 2, unknownCalls: 0, inputTokens: 2000, outputTokens: 200 },
      judge: { calls: 1, unknownCalls: 0, inputTokens: 5000, outputTokens: 800 },
    });
    expect(results.cases[0]?.checks).toContainEqual({
      description: 'PPTX 渲染结构与内容自检',
      ok: true,
      actual: '通过（0 项异常）',
    });
    expect(results.cases[0]?.judgement?.scores.map((s) => s.id)).toContain('M-ZPD-3');
    expect(results.cases[1]?.judgement?.scores.map((s) => s.id)).toContain('M-FEY-4');

    const report = readFileSync(join(runDir, 'report.md'), 'utf8');
    expect(report).toContain('# 评测报告');
    expect(report).toContain('生成模型：fake-gen；评审模型：fake-judge');
    expect(report).toContain('教案合格 2 个，PPT 合格 2 个');
    expect(report).toContain(
      '| junior-math-rational-ops | zone-of-proximal-development | 2.00 | 2 | 2.00 | 合格 | 合格 | 无 | 0 |',
    );
    expect(report).toContain('| M-ZPD-1 ★ | 2 |');
    expect(report).toContain('用量合计：输入 14,000 / 输出 2,000 token，共 6 次调用');
    for (const id of ['junior-math-rational-ops', 'senior-biology-membrane']) {
      expect(existsSync(join(runDir, id, 'deck.pptx'))).toBe(true);
    }
    const log = readFileSync(join(cwd, 'out', 'usage.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Json);
    expect(log.filter((l) => l.step === 'judge')).toHaveLength(2);
  });

  it('指向已有目录时沿用已生成的文件，只重新评审；报告与上次对比', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'td-eval-e2e-'));
    const first = fakeModel({ judgeScore: 2 });
    expect(
      await runEvalCommand([...ONLY, '--yes', '-o', 'out/eval/a'], captureIo(), {
        cwd,
        provider: first.generator,
        judgeProvider: first.judge,
      }),
    ).toBe(0);

    const second = fakeModel({ judgeScore: 1 });
    expect(
      await runEvalCommand([...ONLY, '--yes', '-o', 'out/eval/b'], captureIo(), {
        cwd,
        provider: second.generator,
        judgeProvider: second.judge,
      }),
    ).toBe(0);

    const third = fakeModel({ judgeScore: 1 });
    const again = captureIo();
    expect(
      await runEvalCommand([...ONLY, '--yes', '-o', 'out/eval/b'], again, {
        cwd,
        provider: third.generator,
        judgeProvider: third.judge,
      }),
    ).toBe(0);
    expect(again.stderr).toContain('预计调用模型 2 次（生成 0、评审 2）');
    expect(third.calls.every((c) => c.startsWith('judge:'))).toBe(true);

    const report = readFileSync(join(cwd, 'out', 'eval', 'b', 'report.md'), 'utf8');
    expect(report).toContain('## 与上次对比（a）');
    expect(report).toContain('| junior-math-rational-ops | 2.00 → 1.00 | 2.00 → 1.00 |');
    expect(report).toContain('LP-1 2→1');
    expect(report).toContain('教案合格 0 个');
  });

  it('一个课题生成失败不影响其他课题，返回 1', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'td-eval-e2e-'));
    const model = fakeModel({ failGenerationFor: 'junior-math-rational-ops' });
    const io = captureIo();
    expect(
      await runEvalCommand([...ONLY, '--yes', '--max-attempts', '1', '-o', 'out/eval/x'], io, {
        cwd,
        provider: model.generator,
        judgeProvider: model.judge,
      }),
    ).toBe(1);
    const results = JSON.parse(
      readFileSync(join(cwd, 'out', 'eval', 'x', 'results.json'), 'utf8'),
    ) as RunResults;
    expect(results.cases.map((c) => c.status)).toEqual(['generation-failed', 'ok']);
    expect(results.cases[0]?.error).toContain('未通过校验');
    expect(results.cases[0]?.usage.generation).toMatchObject({ calls: 1, inputTokens: 1000 });
    const report = readFileSync(join(cwd, 'out', 'eval', 'x', 'report.md'), 'utf8');
    expect(report).toContain(
      '| junior-math-rational-ops | zone-of-proximal-development | **生成失败** |',
    );
    expect(io.stderr).toContain('[junior-math-rational-ops]');
  });

  it('未确认、前置校验与损坏历史文件容错', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'td-eval-e2e-'));
    const model = fakeModel();
    const ioDecline = captureIo();
    expect(
      await runEvalCommand(ONLY, ioDecline, {
        cwd,
        provider: model.generator,
        judgeProvider: model.judge,
        confirm: () => Promise.resolve(false),
      }),
    ).toBe(2);
    expect(ioDecline.stderr).toContain('已取消，没有调用模型');
    expect(model.calls).toEqual([]);

    expect(await runEvalCommand(['--only', 'nope', '--yes'], captureIo(), { cwd, env: {} })).toBe(
      2,
    );
    expect(await runEvalCommand(['--only', '', '--yes'], captureIo(), { cwd, env: {} })).toBe(2);
    expect(
      await runEvalCommand(['--only', 'junior-math-rational-ops', '--yes'], captureIo(), {
        cwd,
        env: {},
      }),
    ).toBe(2);

    const broken = join(cwd, 'out', 'eval', '2026-12-08T00-00-00Z');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'results.json'), '{not-valid-json');
    expect(
      await runEvalCommand([...ONLY, '--yes', '-o', 'out/eval/new'], captureIo(), {
        cwd,
        provider: model.generator,
        judgeProvider: model.judge,
      }),
    ).toBe(0);
    expect(existsSync(join(cwd, 'out', 'eval', 'new', 'report.md'))).toBe(true);
  });
});
