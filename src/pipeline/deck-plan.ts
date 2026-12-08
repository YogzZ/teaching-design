import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import {
  generateStructured,
  totalUsage,
  type GenerateEvent,
  type GenerateResult,
} from '../llm/structured.ts';
import type { LlmProvider } from '../llm/types.ts';
import { renderPrompt } from '../prompts/load.ts';
import {
  checkSlides,
  parseSlides,
  slidesSchema,
  type DeckPlan,
  type SlidePlan,
} from '../schema/deck-plan.ts';
import type { Layout, Slot, Template } from '../schema/layout.ts';
import type { LessonPlan } from '../schema/lesson-plan.ts';
import { sha256, updateRunRecord } from './run-record.ts';
import { withUsageLog, type UsageLogContext } from './usage-log.ts';

/** 步骤②：教案 → 页计划 deck-plan.json。 */

export const DECK_PLAN_FILE = 'deck-plan.json';

function describeSlot(slot: Slot): string {
  const required = slot.required ? '必填' : '可选';
  const hint = slot.hint ? `：${slot.hint}` : '';
  switch (slot.kind) {
    case 'text':
      return `- \`${slot.id}\`（${slot.label}，文字，${required}，最多 ${String(slot.maxChars)} 字${slot.target === 'notes' ? '，不上屏，写进备注' : ''}）${hint}`;
    case 'list':
      return `- \`${slot.id}\`（${slot.label}，列表，${required}，${String(slot.minItems ?? 1)}–${String(slot.maxItems)} 条，每条最多 ${String(slot.maxItemChars)} 字）${hint}`;
    case 'table': {
      const columns = slot.columns
        .map(
          (c) =>
            `\`${c.id}\` ${c.label}${c.required ? '（必填）' : '（可选）'}最多 ${String(c.maxChars)} 字`,
        )
        .join('；');
      return `- \`${slot.id}\`（${slot.label}，表格，${required}，最多 ${String(slot.maxRows)} 行；每行的列：${columns}）${hint}`;
    }
  }
}

function describeLayout(layout: Layout): string {
  return [
    `### \`${layout.id}\`：${layout.name}`,
    '',
    `用途：${layout.purpose}${layout.objectivesOptional ? '。本版式的 `objectiveIds` 可以为空' : ''}`,
    '',
    '槽位：',
    ...layout.slots.map(describeSlot),
  ].join('\n');
}

/** 教案放进 `<lesson-plan>` 标记；内容里出现的结束标记被转义。 */
function renderLessonPlan(plan: LessonPlan): string {
  return JSON.stringify(plan, null, 2).replace(/<\/(lesson-plan)/gi, '<\\/$1');
}

export function buildDeckPlanPrompts(
  plan: LessonPlan,
  template: Template,
): { system: string; user: string } {
  const first =
    template.firstLayout !== undefined
      ? template.layouts.find((l) => l.id === template.firstLayout)
      : undefined;
  const firstLayoutRule = first ? `第一页使用"${first.name}（${first.id}）"版式。` : '';
  return {
    system: renderPrompt('deck-plan/system', {
      firstLayoutRule,
      layouts: template.layouts.map(describeLayout).join('\n\n'),
      schema: JSON.stringify(z.toJSONSchema(slidesSchema(template), { io: 'input' }), null, 2),
    }),
    user: renderPrompt('deck-plan/user', { lessonPlan: renderLessonPlan(plan) }),
  };
}

/** 由教案和模型生成的页面组装 deck-plan.json；教案信息由代码复制，不经模型。 */
export function assembleDeckPlan(
  plan: LessonPlan,
  template: Template,
  slides: SlidePlan[],
): DeckPlan {
  return {
    template: template.id,
    lessonTitle: plan.meta.title,
    phases: plan.phases.map((p) => ({
      id: p.id,
      name: p.name,
      durationMinutes: p.durationMinutes,
    })),
    objectives: plan.objectives.map((o) => ({ id: o.id, statement: o.statement })),
    slides,
  };
}

/** 对 deck-plan.json 做与生成时相同的规则检查（老师手改后用）。 */
export function checkDeckPlan(deck: DeckPlan, template: Template) {
  return checkSlides(
    deck.slides,
    template,
    deck.phases,
    deck.objectives.map((o) => o.id),
  );
}

export interface GenerateDeckPlanOptions {
  plan: LessonPlan;
  template: Template;
  provider: LlmProvider;
  /** 写到这个文件；每轮原始输出写进同目录的 attempts/<时间>/。 */
  outPath: string;
  /** 教案文件内容的指纹，记进 run.json，用于判断页计划是否过期。 */
  lessonPlanSha256?: string;
  maxAttempts?: number;
  signal?: AbortSignal;
  onEvent?: (event: GenerateEvent) => void;
  now?: () => Date;
  /** 用量日志（usage.jsonl）的路径；不给就不写。 */
  usageLogPath?: string;
}

export interface GenerateDeckPlanResult extends GenerateResult<{ slides: SlidePlan[] }> {
  deck: DeckPlan;
  attemptsDir: string;
}

export async function generateDeckPlan(
  options: GenerateDeckPlanOptions,
): Promise<GenerateDeckPlanResult> {
  const { plan, template, outPath } = options;
  const { system, user } = buildDeckPlanPrompts(plan, template);
  const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const attemptsDir = join(outPath, '..', 'attempts', stamp);
  const objectiveIds = plan.objectives.map((o) => o.id);

  const log: UsageLogContext | undefined = options.usageLogPath
    ? {
        path: options.usageLogPath,
        step: 'deck-plan',
        outDir: join(outPath, '..'),
        model: options.provider.id,
        ...(options.now ? { now: options.now } : {}),
      }
    : undefined;

  const result = await withUsageLog(log, () =>
    generateStructured({
      provider: options.provider,
      label: 'deck-plan',
      system,
      user,
      schema: slidesSchema(template) as z.ZodType<{ slides: SlidePlan[] }>,
      parse: (value) => parseSlides(template, value),
      check: ({ slides }) => checkSlides(slides, template, plan.phases, objectiveIds),
      attemptsDir,
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    }),
  );

  const deck = assembleDeckPlan(plan, template, result.value.slides);
  const dir = join(outPath, '..');
  await mkdir(dir, { recursive: true });
  const text = JSON.stringify(deck, null, 2) + '\n';
  await writeFile(outPath, text);
  // run.json 的 deckPlan 记录描述的是该目录下的 deck-plan.json（td all 据此判断是否过期）。
  // 用 -o 写到其他文件名时不更新它，否则 td all 会拿别的文件的指纹去比对。用量照常写进 usage.jsonl。
  if (basename(outPath) === DECK_PLAN_FILE) {
    await updateRunRecord(dir, {
      deckPlan: {
        generatedAt: (options.now?.() ?? new Date()).toISOString(),
        model: options.provider.id,
        template: template.id,
        promptSha256: sha256(system),
        ...(options.lessonPlanSha256 === undefined
          ? {}
          : { lessonPlanSha256: options.lessonPlanSha256 }),
        attempts: result.attempts.length,
        usage: totalUsage(result.attempts),
        outputSha256: sha256(text),
      },
    });
  }
  return { ...result, deck, attemptsDir };
}
