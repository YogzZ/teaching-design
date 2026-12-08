import { z } from 'zod';
import { findBrokenLatexControlChars } from '../render/math/latex-to-omml.ts';
import { safeParseZh, withoutNulls, type Issue, type ParseResult } from './issues.ts';
import {
  boxLineInfo,
  displayWidth,
  linesFor,
  PLACEHOLDER_PREFIX,
  type Layout,
  type Slot,
  type Template,
} from './layout.ts';

/**
 * 页计划 DeckPlan。
 *
 * 每页的结构由所选版式决定，所以 schema 按模板动态生成：每个版式一个分支，
 * 以 `layout` 区分。同一份定义生成给模型看的 JSON Schema，也做运行时校验。
 * 字数容量（汉字算 1、ASCII 算 0.5）由 {@link checkSlides} 逐条检查。
 */

export type SlotValue = string | string[] | Record<string, string>[];

export interface SlidePlan {
  layout: string;
  phaseId: string;
  objectiveIds: string[];
  slots: Record<string, SlotValue>;
  /** 讲稿，写进备注。 */
  notes: string;
}

export interface DeckPhase {
  id: string;
  name: string;
  durationMinutes: number;
}

/** deck-plan.json：模型生成 `slides`，其余字段由代码从教案复制。 */
export interface DeckPlan {
  template: string;
  lessonTitle: string;
  phases: DeckPhase[];
  objectives: { id: string; statement: string }[];
  slides: SlidePlan[];
}

const nonEmpty = z.string().trim().min(1);

function slotSchema(slot: Slot): z.ZodType {
  let schema: z.ZodType;
  switch (slot.kind) {
    case 'text':
      schema = nonEmpty.describe(
        `${slot.label}，最多 ${String(slot.maxChars)} 字${slot.target === 'notes' ? '，不上屏，写进备注' : ''}${slot.hint ? `。${slot.hint}` : ''}`,
      );
      break;
    case 'list':
      schema = z
        .array(nonEmpty)
        .min(slot.minItems ?? 1)
        .max(slot.maxItems)
        .describe(
          `${slot.label}，${String(slot.minItems ?? 1)}–${String(slot.maxItems)} 条，每条最多 ${String(slot.maxItemChars)} 字${slot.hint ? `。${slot.hint}` : ''}`,
        );
      break;
    case 'table': {
      const shape: Record<string, z.ZodType> = {};
      for (const c of slot.columns) {
        const cell = nonEmpty.describe(`${c.label}，最多 ${String(c.maxChars)} 字`);
        shape[c.id] = c.required ? cell : cell.optional();
      }
      schema = z
        .array(z.object(shape))
        .min(1)
        .max(slot.maxRows)
        .describe(`${slot.label}，每行一项，最多 ${String(slot.maxRows)} 行`);
      break;
    }
  }
  return slot.required ? schema : schema.optional();
}

function slideSchema(layout: Layout) {
  const slots: Record<string, z.ZodType> = {};
  for (const slot of layout.slots) slots[slot.id] = slotSchema(slot);
  const refs = z.array(z.string().trim());
  return z
    .object({
      layout: z.literal(layout.id).describe(`版式：${layout.name}`),
      phaseId: nonEmpty.describe('所属教学环节的 id'),
      objectiveIds: (layout.objectivesOptional ? refs : refs.min(1)).describe(
        layout.objectivesOptional ? '对应的教学目标 id，可为空' : '本页服务的教学目标 id',
      ),
      slots: z.object(slots).describe('槽位内容'),
      notes: nonEmpty.describe('讲稿：老师讲这一页时说的话，写进备注'),
    })
    .describe(`${layout.name}：${layout.purpose}`);
}

export const MAX_SLIDES = 60;

/** 模型输出：`{ slides: [...] }`。 */
export function slidesSchema(template: Template) {
  const variants = template.layouts.map(slideSchema);
  const [first, ...rest] = variants;
  if (!first) throw new Error('模板没有版式');
  const slide = rest.length === 0 ? first : z.discriminatedUnion('layout', [first, ...rest]);
  return z.object({
    slides: z.array(slide).min(1).max(MAX_SLIDES).describe('按上课顺序排列的每一页'),
  });
}

/** deck-plan.json 文件本身（老师可能手改，读回时用）。 */
export function deckPlanSchema(template: Template) {
  return z.object({
    template: z.literal(template.id),
    lessonTitle: nonEmpty,
    phases: z
      .array(
        z.object({ id: nonEmpty, name: nonEmpty, durationMinutes: z.number().int().positive() }),
      )
      .min(1),
    objectives: z.array(z.object({ id: nonEmpty, statement: nonEmpty })).min(1),
    slides: slidesSchema(template).shape.slides,
  });
}

export function parseSlides(
  template: Template,
  value: unknown,
): ParseResult<{ slides: SlidePlan[] }> {
  return safeParseZh(slidesSchema(template), withoutNulls(value)) as ParseResult<{
    slides: SlidePlan[];
  }>;
}

export function parseDeckPlan(template: Template, value: unknown): ParseResult<DeckPlan> {
  return safeParseZh(deckPlanSchema(template), withoutNulls(value)) as ParseResult<DeckPlan>;
}

/** 读 deck-plan.json 前只看 `template` 字段，用来决定加载哪个模板。 */
export function templateIdOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const id = (value as Record<string, unknown>).template;
  return typeof id === 'string' ? id : undefined;
}

// ── 规则检查 ───────────────────────────────────────────────────────────

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/**
 * 页计划的结构规则：首页版式、环节与目标引用、页序跟随环节顺序、每个环节至少一页、
 * 文字不超过槽位容量。
 */
export function checkSlides(
  slides: SlidePlan[],
  template: Template,
  phases: readonly { id: string; name: string }[],
  objectiveIds: readonly string[],
): Issue[] {
  const issues: Issue[] = [];
  const layouts = new Map(template.layouts.map((l) => [l.id, l]));
  const phaseIndex = new Map(phases.map((p, i) => [p.id, i]));
  const objectives = new Set(objectiveIds);

  if (template.firstLayout !== undefined && slides[0]?.layout !== template.firstLayout) {
    const name = layouts.get(template.firstLayout)?.name ?? template.firstLayout;
    issues.push({
      path: 'slides[0].layout',
      message: `第一页必须使用"${name}"版式（${template.firstLayout}）`,
    });
  }

  let lastPhase = -1;
  slides.forEach((slide, i) => {
    const at = `slides[${String(i)}]`;
    const page = `第 ${String(i + 1)} 页`;
    const index = phaseIndex.get(slide.phaseId);
    if (index === undefined) {
      issues.push({
        path: `${at}.phaseId`,
        message: `${page}引用了不存在的环节 "${slide.phaseId}"`,
      });
    } else {
      if (index < lastPhase) {
        issues.push({
          path: `${at}.phaseId`,
          message: `${page}属于环节 ${slide.phaseId}，排在了后面环节的页之后；页面顺序必须跟随教学环节顺序`,
        });
      }
      lastPhase = Math.max(lastPhase, index);
    }
    slide.objectiveIds.forEach((id, j) => {
      if (!objectives.has(id)) {
        issues.push({
          path: `${at}.objectiveIds[${String(j)}]`,
          message: `${page}引用了不存在的目标 "${id}"`,
        });
      }
    });

    const checkLatex = (path: string, label: string, text: string) => {
      for (const hit of findBrokenLatexControlChars(text)) {
        issues.push({ path, message: `${label}：${hit}` });
      }
    };
    checkLatex(`${at}.notes`, `${page}讲稿备注`, slide.notes);

    const layout = layouts.get(slide.layout);
    if (!layout) return; // schema 已保证版式存在
    for (const slot of layout.slots) {
      const value = slide.slots[slot.id];
      if (value === undefined) continue;
      const where = `${page}（${layout.name}）${slot.label}`;
      const over = (path: string, label: string, text: string, max: number) => {
        checkLatex(path, label, text);
        const width = displayWidth(text);
        if (width > max) {
          issues.push({
            path,
            message: `${label}共 ${fmt(width)} 字，超过上限 ${String(max)} 字，请精简`,
          });
        }
      };
      if (slot.kind === 'text' && typeof value === 'string') {
        const slotPath = `${at}.slots.${slot.id}`;
        over(slotPath, where, value, slot.maxChars);
        if (slot.box && /\r?\n/.test(value)) {
          const { cpl, lines } = boxLineInfo(slot.box);
          const prefix = slot.box.style === 'placeholder' ? displayWidth(PLACEHOLDER_PREFIX) : 0;
          const neededLines = value
            .split(/\r?\n/)
            .reduce(
              (sum, line, idx) =>
                sum + linesFor(displayWidth(line) + (idx === 0 ? prefix : 0), cpl),
              0,
            );
          if (neededLines > lines) {
            issues.push({
              path: slotPath,
              message: `${where}换行后需要 ${String(neededLines)} 行，文本框最多容 ${String(lines)} 行，请减少换行或精简`,
            });
          }
        }
      } else if (slot.kind === 'list' && Array.isArray(value)) {
        value.forEach((item, j) => {
          if (typeof item === 'string') {
            const itemPath = `${at}.slots.${slot.id}[${String(j)}]`;
            over(itemPath, `${where}第 ${String(j + 1)} 条`, item, slot.maxItemChars);
            if (/\r?\n/.test(item)) {
              issues.push({
                path: itemPath,
                message: `${where}第 ${String(j + 1)} 条不能包含换行符，请拆成多条或合并成一行`,
              });
            }
          }
        });
      } else if (slot.kind === 'table' && Array.isArray(value)) {
        value.forEach((row, j) => {
          if (typeof row !== 'object') return;
          for (const c of slot.columns) {
            const cell = row[c.id];
            if (cell !== undefined) {
              const cellPath = `${at}.slots.${slot.id}[${String(j)}].${c.id}`;
              over(cellPath, `${where}第 ${String(j + 1)} 行"${c.label}"`, cell, c.maxChars);
              if (/\r?\n/.test(cell)) {
                issues.push({
                  path: cellPath,
                  message: `${where}第 ${String(j + 1)} 行"${c.label}"不能包含换行符`,
                });
              }
            }
          }
        });
      }
    }
  });

  const covered = new Set(slides.map((s) => s.phaseId));
  for (const phase of phases) {
    if (!covered.has(phase.id)) {
      issues.push({
        path: 'slides',
        message: `环节 ${phase.id}"${phase.name}"没有任何页面，每个环节至少一页`,
      });
    }
  }
  return issues;
}
