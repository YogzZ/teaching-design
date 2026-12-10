import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { formatGenerateEvent } from '../llm/structured.ts';
import type { LlmProvider } from '../llm/types.ts';
import { addUsage, emptyTotal, type UsageTotal } from '../llm/usage.ts';
import { runLessonPipeline } from '../pipeline/all.ts';
import { DECK_PLAN_FILE } from '../pipeline/deck-plan.ts';
import { loadLessonInput } from '../pipeline/lesson-input.ts';
import { LESSON_PLAN_FILE } from '../pipeline/lesson-plan.ts';
import { auditPptxBuffer } from '../render/pptx/audit.ts';
import { DECK_PPTX_FILE } from '../render/pptx/deck.ts';
import { runCheck, type EvalCase } from './cases.ts';
import { judgeCase } from './judge.ts';
import { scoreCase, type CaseResult, type RunResults } from './results.ts';
import { itemsForMethod, type Rubric } from './rubric.ts';

export interface EvalLogSink {
  err: (text: string) => void;
}

/** 统计经过某个 provider 的全部调用的用量（只统计本次评测，不受已有文件的生成记录影响）。 */
function counting(inner: LlmProvider): { provider: LlmProvider; total: () => UsageTotal } {
  let total = emptyTotal();
  return {
    provider: {
      id: inner.id,
      complete: async (request) => {
        const result = await inner.complete(request);
        total = addUsage(total, result.usage);
        return result;
      },
    },
    total: () => total,
  };
}

/** 把子步骤的输出加上课题前缀转到 stderr，并保留一份用于报错。 */
function prefixed(io: EvalLogSink, prefix: string): EvalLogSink & { captured: () => string } {
  let captured = '';
  const err = (text: string) => {
    captured += text;
    for (const line of text.split('\n')) if (line !== '') io.err(`[${prefix}] ${line}\n`);
  };
  return { err, captured: () => captured };
}

const tail = (text: string, lines = 12) => text.trim().split('\n').slice(-lines).join('\n');

export interface EvalCaseInput {
  evalCase: EvalCase;
  method: string;
}

export interface RunEvalOptions {
  cases: EvalCaseInput[];
  rubric: Rubric;
  runDir: string;
  cwd: string;
  provider: LlmProvider;
  judgeProvider: LlmProvider;
  usageLogPath: string;
  maxAttempts?: number;
  io: EvalLogSink;
  now?: () => Date;
}

/** 依次对每个课题：生成（沿用 td all 的规则）→ 程序检查 → 模型评审。一个课题失败不影响其他课题。 */
export async function runEval(options: RunEvalOptions): Promise<RunResults> {
  const { io } = options;
  const results: CaseResult[] = [];
  for (const [index, { evalCase, method }] of options.cases.entries()) {
    const { id, expect } = evalCase;
    io.err(`\n== ${String(index + 1)}/${String(options.cases.length)} ${id} ==\n`);
    const caseDir = join(options.runDir, id);
    const sub = prefixed(io, id);
    const counted = counting(options.provider);
    const base = { id, method, expect, checks: [] };

    const pipeline = await runLessonPipeline({
      inputPath: evalCase.lessonPath,
      cwd: options.cwd,
      outDir: caseDir,
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
      getProvider: () => counted.provider,
      getImageProvider: () => undefined,
      usageLogPath: options.usageLogPath,
      onLog: (msg) => {
        sub.err(msg);
      },
      onEvent: (step, event) => {
        sub.err(formatGenerateEvent(step, event));
      },
    });
    const generation = counted.total();
    if (!pipeline.ok) {
      sub.err(`${pipeline.error}\n`);
      results.push({
        ...base,
        status: 'generation-failed',
        error: tail(sub.captured()),
        usage: { generation },
      });
      continue;
    }

    const checks = (expect.checks ?? []).map((c) =>
      runCheck(c, { lessonPlan: pipeline.plan, deckPlan: pipeline.deck }),
    );
    const pptxPath = join(caseDir, DECK_PPTX_FILE);
    if (existsSync(pptxPath)) {
      const pptxIssues = auditPptxBuffer(await readFile(pptxPath));
      checks.push({
        description: 'PPTX 渲染结构与内容自检',
        ok: pptxIssues.length === 0,
        actual:
          pptxIssues.length === 0
            ? '通过（0 项异常）'
            : pptxIssues.map((issue) => `${issue.part}: ${issue.message}`).join('；'),
      });
    }

    const groups = itemsForMethod(options.rubric, method);
    const items = [...groups.lessonPlan, ...groups.method, ...groups.deckPlan];
    try {
      const { materials } = await loadLessonInput(evalCase.lessonPath);
      const { judgement, usage } = await judgeCase({
        provider: options.judgeProvider,
        items,
        expect,
        lessonInputText: await readFile(evalCase.lessonPath, 'utf8'),
        materials,
        lessonPlan: pipeline.plan,
        deckPlan: pipeline.deck,
        caseDir,
        usageLogPath: options.usageLogPath,
        onEvent: (event) => {
          sub.err(formatGenerateEvent('评审', event));
        },
        ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
        ...(options.now ? { now: options.now } : {}),
      });
      const score = scoreCase(judgement, {
        lessonPlan: groups.lessonPlan.map((i) => i.id),
        method: groups.method.map((i) => i.id),
        deckPlan: groups.deckPlan.map((i) => i.id),
      });
      results.push({
        ...base,
        status: 'ok',
        checks,
        judgement,
        score,
        usage: { generation, judge: usage },
      });
    } catch (error) {
      const usage = (error as { usage?: UsageTotal }).usage;
      results.push({
        ...base,
        status: 'judge-failed',
        checks,
        error: (error as Error).message,
        usage: { generation, ...(usage ? { judge: usage } : {}) },
      });
    }
  }

  return {
    at: (options.now?.() ?? new Date()).toISOString(),
    generatorModel: options.provider.id,
    judgeModel: options.judgeProvider.id,
    cases: results,
  };
}

/** 估算将调用模型的次数：已有教案、页计划的课题只需评审。 */
export function estimateCalls(
  runDir: string,
  ids: string[],
): { generation: number; judge: number } {
  let generation = 0;
  for (const id of ids) {
    const hasPlan = existsSync(join(runDir, id, LESSON_PLAN_FILE));
    const hasDeck = existsSync(join(runDir, id, DECK_PLAN_FILE));
    generation += (hasPlan ? 0 : 1) + (hasPlan && hasDeck ? 0 : 1);
  }
  return { generation, judge: ids.length };
}
