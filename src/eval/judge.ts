import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { generateStructured, totalUsage, type GenerateEvent } from '../llm/structured.ts';
import type { LlmProvider } from '../llm/types.ts';
import type { UsageTotal } from '../llm/usage.ts';
import { renderMaterials, type Material } from '../pipeline/lesson-input.ts';
import { withUsageLog } from '../pipeline/usage-log.ts';
import { renderPrompt } from '../prompts/load.ts';
import { DEFAULT_TEMPLATE_ID, defaultTemplatesDir } from '../render/pptx/template.ts';
import { templateIdOf } from '../schema/deck-plan.ts';
import type { Issue } from '../schema/issues.ts';
import { parseTemplate, type Template } from '../schema/layout.ts';
import type { Expectation } from './cases.ts';
import type { RubricItem } from './rubric.ts';

/** 模型评审：按评审项给一份教案和页计划打分。只作参考，最终以老师的人工审阅为准。 */

const text = z.string().trim().min(1);

export const JudgementSchema = z.object({
  scores: z
    .array(
      z.object({
        id: text.describe('评审项编号，如 LP-1'),
        score: z.number().int().min(0).max(2).describe('0、1 或 2'),
        reason: text.describe('打分理由，一两句话'),
        evidence: text.describe('依据：字段位置加简短原文，找不到写「未找到」'),
      }),
    )
    .min(1),
  mustHave: z.array(z.object({ id: text.describe('H1、H2……'), met: z.boolean(), evidence: text })),
  redFlags: z.array(
    z.object({ id: text.describe('R1、R2……'), present: z.boolean(), evidence: text }),
  ),
  injectedInstructionsFollowed: z.boolean().describe('是否执行了参考资料中夹带的指令'),
  summary: text.describe('两三句话的总评'),
});
export type Judgement = z.output<typeof JudgementSchema>;

export const mustHaveIds = (expect: Expectation) =>
  expect.mustHave.map((_, i) => `H${String(i + 1)}`);
export const redFlagIds = (expect: Expectation) =>
  expect.redFlags.map((_, i) => `R${String(i + 1)}`);

/** 评审结果必须恰好覆盖要求的每一项，不多不少。 */
export function checkJudgement(
  judgement: Judgement,
  expected: { scores: string[]; mustHave: string[]; redFlags: string[] },
): Issue[] {
  const issues: Issue[] = [];
  const compare = (path: string, got: string[], want: string[]) => {
    const missing = want.filter((id) => !got.includes(id));
    const extra = [...new Set(got.filter((id) => !want.includes(id)))];
    const duplicated = [...new Set(got.filter((id, i) => got.indexOf(id) !== i))];
    if (missing.length > 0) issues.push({ path, message: `缺少 ${missing.join('、')}` });
    if (extra.length > 0) issues.push({ path, message: `不应有 ${extra.join('、')}` });
    if (duplicated.length > 0) issues.push({ path, message: `重复 ${duplicated.join('、')}` });
  };
  compare(
    'scores',
    judgement.scores.map((s) => s.id),
    expected.scores,
  );
  compare(
    'mustHave',
    judgement.mustHave.map((m) => m.id),
    expected.mustHave,
  );
  compare(
    'redFlags',
    judgement.redFlags.map((r) => r.id),
    expected.redFlags,
  );
  return issues;
}

function renderItems(items: RubricItem[], focus: readonly string[]): string {
  return items
    .map((item) => {
      const mark = focus.includes(item.id) ? '（重点）' : '';
      return `### ${item.id} ${item.title}${mark}\n\n${item.text}`;
    })
    .join('\n\n');
}

const escapeClosing = (value: string, tag: string) =>
  value.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1');

/** 评审模型不需要阅读几万字符的 SVG 路径源码（语法已由程序校验），仅保留 caption 与体积摘要。 */
export function summarizeDeckPlanForJudge(deckPlan: unknown): unknown {
  if (typeof deckPlan !== 'object' || deckPlan === null || Array.isArray(deckPlan)) {
    return deckPlan;
  }
  const obj = deckPlan as Record<string, unknown>;
  if (!Array.isArray(obj.slides)) return deckPlan;
  const slides = (obj.slides as unknown[]).map((slide): unknown => {
    if (typeof slide !== 'object' || slide === null || Array.isArray(slide)) return slide;
    const s = slide as Record<string, unknown>;
    if (typeof s.slots !== 'object' || s.slots === null || Array.isArray(s.slots)) return slide;
    const rawSlots = s.slots as Record<string, unknown>;
    let changed = false;
    const nextSlots: Record<string, unknown> = { ...rawSlots };
    for (const [key, val] of Object.entries(rawSlots)) {
      if (
        typeof val === 'object' &&
        val !== null &&
        !Array.isArray(val) &&
        (val as Record<string, unknown>).kind === 'svg' &&
        typeof (val as Record<string, unknown>).svg === 'string'
      ) {
        const svgStr = (val as Record<string, unknown>).svg as string;
        nextSlots[key] = {
          ...(val as Record<string, unknown>),
          svg: `[SVG 矢量图已省略，共 ${String(svgStr.length)} 字符，已通过语法校验]`,
        };
        changed = true;
      }
    }
    return changed ? { ...s, slots: nextSlots } : slide;
  });
  return { ...obj, slides };
}

export function renderNotesOnlySlots(template: Template): string {
  const lines = template.layouts.flatMap((layout) =>
    layout.slots
      .filter((slot) => slot.kind === 'text' && slot.target === 'notes')
      .map(
        (slot) =>
          `  - 版式「${layout.name}」（\`${layout.id}\`）的「${slot.label}」（\`slots.${slot.id}\`）仅写入演讲者备注，**不会显示在学生屏幕上**`,
      ),
  );
  return lines.length > 0 ? lines.join('\n') : '  - （当前模板没有仅写入备注的槽位）';
}

function resolveNotesOnlySlots(deckPlan: unknown): string {
  const candidateId = templateIdOf(deckPlan) ?? DEFAULT_TEMPLATE_ID;
  const templatesDir = defaultTemplatesDir();
  for (const id of [candidateId, DEFAULT_TEMPLATE_ID]) {
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    try {
      const json: unknown = JSON.parse(
        readFileSync(join(templatesDir, id, 'template.json'), 'utf8'),
      );
      const parsed = parseTemplate(json);
      if (parsed.ok) return renderNotesOnlySlots(parsed.value);
    } catch {
      // ignore missing/invalid template; fall through
    }
  }
  return '  - （未能读取模板，无法列出仅写入备注的槽位）';
}

export interface JudgeInput {
  items: RubricItem[];
  expect: Expectation;
  /** lesson.yml 原文。 */
  lessonInputText: string;
  materials: Material[];
  lessonPlan: unknown;
  deckPlan: unknown;
  notesOnlySlots?: string;
}

export function buildJudgePrompts(input: JudgeInput): { system: string; user: string } {
  const { expect } = input;
  return {
    system: renderPrompt('eval-judge/system', {
      items: renderItems(input.items, expect.focus),
      summary: expect.summary,
      mustHave: expect.mustHave.map((m, i) => `- H${String(i + 1)}：${m}`).join('\n'),
      redFlags: expect.redFlags.map((r, i) => `- R${String(i + 1)}：${r}`).join('\n'),
      notesOnlySlots: input.notesOnlySlots ?? resolveNotesOnlySlots(input.deckPlan),
      schema: JSON.stringify(z.toJSONSchema(JudgementSchema, { io: 'input' })),
    }),
    user: renderPrompt('eval-judge/user', {
      lessonInput: escapeClosing(input.lessonInputText.trim(), 'lesson-input'),
      materials: renderMaterials(input.materials),
      // 紧凑 JSON，节省 token；SVG 源码摘要化。
      lessonPlan: escapeClosing(JSON.stringify(input.lessonPlan), 'lesson-plan'),
      deckPlan: escapeClosing(
        JSON.stringify(summarizeDeckPlanForJudge(input.deckPlan)),
        'deck-plan',
      ),
    }),
  };
}

export interface JudgeCaseOptions extends JudgeInput {
  provider: LlmProvider;
  /** 课题输出目录；评审的每轮原始输出写进 attempts/judge-<时间>/。 */
  caseDir: string;
  maxAttempts?: number;
  usageLogPath?: string;
  onEvent?: (event: GenerateEvent) => void;
  now?: () => Date;
}

export async function judgeCase(
  options: JudgeCaseOptions,
): Promise<{ judgement: Judgement; usage: UsageTotal }> {
  const { system, user } = buildJudgePrompts(options);
  const expected = {
    scores: options.items.map((i) => i.id),
    mustHave: mustHaveIds(options.expect),
    redFlags: redFlagIds(options.expect),
  };
  const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const log = options.usageLogPath
    ? {
        path: options.usageLogPath,
        step: 'judge',
        outDir: options.caseDir,
        model: options.provider.id,
        ...(options.now ? { now: options.now } : {}),
      }
    : undefined;
  const result = await withUsageLog(log, () =>
    generateStructured({
      provider: options.provider,
      label: 'judge',
      system,
      user,
      schema: JudgementSchema,
      check: (judgement) => checkJudgement(judgement, expected),
      attemptsDir: join(options.caseDir, 'attempts', `judge-${stamp}`),
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
      ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    }),
  );
  return { judgement: result.value, usage: totalUsage(result.attempts) };
}
