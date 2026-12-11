import { z } from 'zod';
import { validateSvgMarkup } from '../image/svg-validate.ts';
import { findBrokenLatexControlChars } from '../render/math/latex-to-omml.ts';
import { safeParseZh, withoutNulls, type Issue, type ParseResult } from './issues.ts';
import { isSafeRelativeAssetPath } from './path.ts';
import {
  collectContextualProperNouns,
  extractVocabReadingTokens,
  findCapitalizedPinyin,
  formatPinyinCasingMessage,
  isProperNounVocabRow,
  PINYIN_CASING_ISSUE_CODE,
} from './pinyin.ts';
import {
  ASPECT_RATIOS,
  boxLineInfo,
  displayWidth,
  effectiveFontSize,
  hardCharLimit,
  linesFor,
  PLACEHOLDER_PREFIX,
  THEME_PRESET_IDS,
  type AspectRatio,
  type Layout,
  type Slot,
  type Template,
  type ThemePresetId,
} from './layout.ts';

/**
 * 页计划 DeckPlan。
 *
 * 每页的结构由所选版式决定，所以 schema 按模板动态生成：每个版式一个分支，
 * 以 `layout` 区分。同一份定义生成给模型看的 JSON Schema，也做运行时校验。
 * 字数容量（汉字算 1、ASCII 算 0.5）由 {@link checkSlides} 逐条检查。
 */

export const MAX_GENERATED_IMAGES = 6;
export const MIN_IMAGE_PROMPT_CHARS = 6;
export const MAX_IMAGE_PROMPT_CHARS = 800;

export type ImageSlotValue =
  | { kind: 'svg'; caption: string; svg: string; src?: string }
  | {
      kind: 'generate';
      caption: string;
      prompt: string;
      aspectRatio?: AspectRatio;
      style?: string;
      src?: string;
    }
  | { kind: 'local'; caption: string; src: string }
  | { kind: 'placeholder'; caption: string; src?: string };

export const CHART_TYPES = ['bar', 'line', 'pie'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export interface ChartSeries {
  name: string;
  values: number[];
}

export interface ChartSlotValue {
  chartType: ChartType;
  categories: string[];
  series: ChartSeries[];
  unit?: string;
}

export type SlotValue =
  string | string[] | Record<string, string>[] | ImageSlotValue | ChartSlotValue;

export function isImageSlotValue(value: unknown): value is ImageSlotValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const kind = (value as Record<string, unknown>).kind;
  return kind === 'svg' || kind === 'generate' || kind === 'local' || kind === 'placeholder';
}

export function imageSlotKey(slideIndex: number, slotId: string): string {
  return `${String(slideIndex)}:${slotId}`;
}

export function isChartSlotValue(value: unknown): value is ChartSlotValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.chartType === 'string' && Array.isArray(obj.categories) && Array.isArray(obj.series)
  );
}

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
  themePreset?: ThemePresetId;
  lessonTitle: string;
  phases: DeckPhase[];
  objectives: { id: string; statement: string }[];
  slides: SlidePlan[];
}

const nonEmpty = z.string().trim().min(1);
const nonEmptyPreserveIndent = z.string().refine((s) => s.trim().length > 0, '不能为空');

function slotSchema(slot: Slot, compact = false): z.ZodType {
  const desc = <T extends z.ZodType>(s: T, text: string): T => (compact ? s : s.describe(text));
  let schema: z.ZodType;
  switch (slot.kind) {
    case 'text':
      schema = desc(
        slot.preserveIndent ? nonEmptyPreserveIndent : nonEmpty,
        `${slot.label}，最多 ${String(slot.maxChars)} 字${slot.target === 'notes' ? '，不上屏，写进备注' : ''}${slot.hint ? `。${slot.hint}` : ''}`,
      );
      break;
    case 'list':
      schema = desc(
        z
          .array(nonEmpty)
          .min(slot.minItems ?? 1)
          .max(slot.maxItems),
        `${slot.label}，${String(slot.minItems ?? 1)}–${String(slot.maxItems)} 条，每条最多 ${String(slot.maxItemChars)} 字${slot.hint ? `。${slot.hint}` : ''}`,
      );
      break;
    case 'table': {
      const shape: Record<string, z.ZodType> = {};
      for (const c of slot.columns) {
        const cell = desc(nonEmpty, `${c.label}，最多 ${String(c.maxChars)} 字`);
        shape[c.id] = c.required ? cell : cell.optional();
      }
      schema = desc(
        z.array(z.object(shape)).min(1).max(slot.maxRows),
        `${slot.label}，每行一项，最多 ${String(slot.maxRows)} 行`,
      );
      break;
    }
    case 'image': {
      const caption = desc(
        nonEmpty,
        `${slot.label}的简短说明（用于无障碍文本与降级占位），最多 ${String(slot.maxCaptionChars)} 字`,
      );
      const ratioHint = slot.preferredAspectRatio ? `，推荐 "${slot.preferredAspectRatio}"` : '';
      const overrideSrc = desc(nonEmpty.optional(), '可选：老师手填本地图片路径以覆盖');
      schema = desc(
        z.discriminatedUnion('kind', [
          desc(
            z.object({
              kind: desc(z.literal('svg'), '矢量示意图（理科受力、光路、电路、函数、流程图优先）'),
              caption,
              svg: desc(nonEmpty, '完整自包含 <svg viewBox="0 0 W H">...</svg> 代码'),
              src: overrideSrc,
            }),
            '矢量图',
          ),
          desc(
            z.object({
              kind: desc(
                z.literal('generate'),
                'AI 生图（情境插图、人物故事、风景，单课最多 6 张）',
              ),
              caption,
              prompt: desc(nonEmpty, '详细的生图提示词（明确主体、构图、风格；避免乱码文字）'),
              aspectRatio: desc(z.enum(ASPECT_RATIOS).optional(), `宽高比${ratioHint}`),
              style: desc(nonEmpty.optional(), '可选画风提示，如 watercolor, flat illustration'),
              src: overrideSrc,
            }),
            'AI 生图',
          ),
          desc(
            z.object({
              kind: desc(z.literal('local'), '引用教材/资料中的本地图片路径'),
              caption,
              src: desc(nonEmpty, '本地图片路径（如 <material-images> 中列出的路径）'),
            }),
            '本地/资料图片',
          ),
          desc(
            z.object({
              kind: desc(z.literal('placeholder'), '仅保留虚线占位框，由老师自行替换实拍或专用图'),
              caption,
              src: overrideSrc,
            }),
            '占位框',
          ),
        ]),
        `${slot.label}${slot.hint ? `。${slot.hint}` : ''}`,
      );
      break;
    }
    case 'chart': {
      schema = desc(
        z.object({
          chartType: desc(
            z.enum(CHART_TYPES),
            '图表类型：bar（柱状对比）、line（折线趋势）、pie（饼图占比，仅 1 个系列且数值非负）',
          ),
          categories: desc(
            z.array(nonEmpty).min(2).max(slot.maxCategories),
            `分类标签，2–${String(slot.maxCategories)} 项，每项最多 ${String(slot.maxCategoryChars)} 字`,
          ),
          series: desc(
            z
              .array(
                z.object({
                  name: desc(nonEmpty, `系列名称，最多 ${String(slot.maxSeriesNameChars)} 字`),
                  values: desc(
                    z.array(z.number()).min(2).max(slot.maxCategories),
                    '与 categories 一一对应的数值数组',
                  ),
                }),
              )
              .min(1)
              .max(slot.maxSeries),
            `数据系列，1–${String(slot.maxSeries)} 个（pie 只能 1 个）`,
          ),
          unit: desc(nonEmpty.optional(), '可选数值单位，如 %、cm、℃'),
        }),
        `${slot.label}${slot.hint ? `。${slot.hint}` : ''}`,
      );
      break;
    }
  }
  return slot.required ? schema : schema.optional();
}

function slideSchema(layout: Layout, compact = false) {
  const desc = <T extends z.ZodType>(s: T, text: string): T => (compact ? s : s.describe(text));
  const slots: Record<string, z.ZodType> = {};
  for (const slot of layout.slots) slots[slot.id] = slotSchema(slot, compact);
  const refs = z.array(z.string().trim());
  return desc(
    z.object({
      layout: desc(z.literal(layout.id), `版式：${layout.name}`),
      phaseId: desc(nonEmpty, '所属教学环节的 id'),
      objectiveIds: desc(
        layout.objectivesOptional ? refs : refs.min(1),
        layout.objectivesOptional ? '对应的教学目标 id，可为空' : '本页服务的教学目标 id',
      ),
      slots: desc(z.object(slots), '槽位内容'),
      notes: desc(nonEmpty, '讲稿：老师讲这一页时说的话，写进备注'),
    }),
    `${layout.name}：${layout.purpose}`,
  );
}

export const MAX_SLIDES = 60;

export interface SlidesSchemaOptions {
  /** 为 true 时精简已在提示词 {{layouts}} 中展开的冗余中文描述，大幅压缩 JSON Schema 体积。 */
  compactDescriptions?: boolean;
}

/** 模型输出：`{ slides: [...] }`。 */
export function slidesSchema(template: Template, options: SlidesSchemaOptions = {}) {
  const compact = options.compactDescriptions ?? false;
  const variants = template.layouts.map((l) => slideSchema(l, compact));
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
    themePreset: z.enum(THEME_PRESET_IDS).optional(),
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

/** 兼容历史 deck-plan.json：旧版图片槽位写的是纯字符串说明，转为 placeholder 对象。 */
function normalizeLegacyImageSlots(template: Template, value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const obj = value as Record<string, unknown>;
  if (!Array.isArray(obj.slides)) return value;
  const imageSlotIdsByLayout = new Map<string, string[]>();
  for (const layout of template.layouts) {
    const ids = layout.slots.filter((s) => s.kind === 'image').map((s) => s.id);
    if (ids.length > 0) imageSlotIdsByLayout.set(layout.id, ids);
  }
  if (imageSlotIdsByLayout.size === 0) return value;

  const slides: unknown[] = obj.slides.map((slide: unknown): unknown => {
    if (typeof slide !== 'object' || slide === null) return slide;
    const s = slide as Record<string, unknown>;
    if (typeof s.layout !== 'string' || typeof s.slots !== 'object' || s.slots === null)
      return slide;
    const imageSlotIds = imageSlotIdsByLayout.get(s.layout);
    if (!imageSlotIds) return slide;
    const slots = { ...(s.slots as Record<string, unknown>) };
    let changed = false;
    for (const id of imageSlotIds) {
      if (typeof slots[id] === 'string') {
        slots[id] = { kind: 'placeholder', caption: slots[id] };
        changed = true;
      }
    }
    return changed ? { ...s, slots } : slide;
  });
  return { ...obj, slides };
}

export function parseDeckPlan(template: Template, value: unknown): ParseResult<DeckPlan> {
  return safeParseZh(
    deckPlanSchema(template),
    normalizeLegacyImageSlots(template, withoutNulls(value)),
  ) as ParseResult<DeckPlan>;
}

/** 读 deck-plan.json 前只看 `template` 字段，用来决定加载哪个模板。 */
export function templateIdOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const id = (value as Record<string, unknown>).template;
  return typeof id === 'string' ? id : undefined;
}

// ── 规则检查 ───────────────────────────────────────────────────────────

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export interface CheckSlidesOptions {
  /** 生成阶段限制 kind: "local" 只能选用资料附图清单中的 src；手动编辑后检查不传此项。 */
  allowedLocalImageSrcs?: ReadonlySet<string>;
  /** 本课是否处于汉语/拼音教学语境（开启后会对不含汉字的纯拼音字段也执行检查）。 */
  pinyinContext?: boolean;
}

/**
 * 页计划的结构规则：首页版式、环节与目标引用、页序跟随环节顺序、每个环节至少一页、
 * 文字不超过槽位容量。
 */
export function checkSlides(
  slides: SlidePlan[],
  template: Template,
  phases: readonly { id: string; name: string }[],
  objectiveIds: readonly string[],
  options?: CheckSlidesOptions,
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

  const defaultPinyinContext = options?.pinyinContext === true;
  const collectedForContext: { text: string; isSvg?: boolean; forcePinyinContext: boolean }[] = [];
  const extraProperNouns = new Set<string>();
  for (const slide of slides) {
    if (typeof slide.notes === 'string') {
      collectedForContext.push({ text: slide.notes, forcePinyinContext: defaultPinyinContext });
    }
    const layout = layouts.get(slide.layout);
    if (!layout) continue;
    for (const slot of layout.slots) {
      const value = slide.slots[slot.id];
      if (value === undefined) continue;
      if (slot.kind === 'text' && typeof value === 'string') {
        if (!slot.preserveIndent) {
          collectedForContext.push({ text: value, forcePinyinContext: defaultPinyinContext });
        }
      } else if (slot.kind === 'list' && Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string') {
            collectedForContext.push({ text: item, forcePinyinContext: defaultPinyinContext });
          }
        }
      } else if (slot.kind === 'table' && Array.isArray(value)) {
        for (const row of value) {
          const rowObj: unknown = row;
          if (typeof rowObj !== 'object' || rowObj === null) continue;
          const record = rowObj as Record<string, unknown>;
          const properNounRow = isProperNounVocabRow(record);
          if (properNounRow && typeof record.reading === 'string') {
            for (const tok of extractVocabReadingTokens(record.reading)) {
              extraProperNouns.add(tok);
            }
          }
          for (const c of slot.columns) {
            const cell = record[c.id];
            if (typeof cell !== 'string') continue;
            if (c.id === 'reading' && properNounRow) continue;
            const forceCtx =
              c.id === 'reading' && typeof record.term === 'string'
                ? /[\u4e00-\u9fff]/.test(record.term)
                : defaultPinyinContext;
            collectedForContext.push({ text: cell, forcePinyinContext: forceCtx });
          }
        }
      } else if (slot.kind === 'image' && isImageSlotValue(value)) {
        if (typeof value.caption === 'string') {
          collectedForContext.push({
            text: value.caption,
            forcePinyinContext: defaultPinyinContext,
          });
        }
        if (value.kind === 'svg' && typeof value.svg === 'string') {
          collectedForContext.push({
            text: value.svg,
            isSvg: true,
            forcePinyinContext: defaultPinyinContext,
          });
        }
      } else if (slot.kind === 'chart' && isChartSlotValue(value)) {
        for (const cat of value.categories) {
          if (typeof cat === 'string') {
            collectedForContext.push({ text: cat, forcePinyinContext: defaultPinyinContext });
          }
        }
        for (const series of value.series) {
          if (typeof series.name === 'string') {
            collectedForContext.push({
              text: series.name,
              forcePinyinContext: defaultPinyinContext,
            });
          }
        }
      }
    }
  }
  for (const token of collectContextualProperNouns(collectedForContext)) {
    extraProperNouns.add(token);
  }

  let lastPhase = -1;
  let generatedImages = 0;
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
    const objectiveList = Array.isArray(slide.objectiveIds) ? slide.objectiveIds : [];
    objectiveList.forEach((id, j) => {
      if (typeof id === 'string' && !objectives.has(id)) {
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
    const checkPinyin = (
      path: string,
      label: string,
      text: string,
      opts?: { isSvg?: boolean; forcePinyinContext?: boolean },
    ) => {
      const hits = findCapitalizedPinyin(text, {
        ...(opts?.isSvg ? { isSvg: true } : {}),
        forcePinyinContext: opts?.forcePinyinContext ?? defaultPinyinContext,
        extraProperNouns,
      });
      if (hits.length > 0) {
        issues.push({
          path,
          message: `${label}：${formatPinyinCasingMessage(hits)}`,
          code: PINYIN_CASING_ISSUE_CODE,
        });
      }
    };
    if (typeof slide.notes === 'string') {
      checkLatex(`${at}.notes`, `${page}讲稿备注`, slide.notes);
      checkPinyin(`${at}.notes`, `${page}讲稿备注`, slide.notes);
    }

    const layout = layouts.get(slide.layout);
    if (!layout) return; // schema 已保证版式存在
    const slideSlots = slide.slots;
    for (const slot of layout.slots) {
      const value = slideSlots[slot.id];
      if (value === undefined) continue;
      const where = `${page}（${layout.name}）${slot.label}`;
      const over = (path: string, label: string, text: string, max: number) => {
        checkLatex(path, label, text);
        const width = displayWidth(text);
        const hardMax = hardCharLimit(max);
        if (width > hardMax) {
          issues.push({
            path,
            message: `${label}共 ${fmt(width)} 字，超过上限 ${String(max)} 字（弹性上限 ${String(hardMax)} 字），请精简`,
          });
        }
      };
      if (slot.kind === 'text' && typeof value === 'string') {
        const slotPath = `${at}.slots.${slot.id}`;
        over(slotPath, where, value, slot.maxChars);
        if (!slot.preserveIndent) {
          checkPinyin(slotPath, where, value);
        }
        if (slot.box && /\r?\n/.test(value)) {
          if (slot.multiline !== true) {
            issues.push({
              path: slotPath,
              message: `${where}不能包含换行符，请合并成一行或拆分到列表/讲稿`,
            });
          } else {
            const fontSize = effectiveFontSize(
              slot.box.fontSize,
              displayWidth(value),
              slot.maxChars,
            );
            const { cpl, lines } = boxLineInfo({ ...slot.box, fontSize });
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
        }
      } else if (slot.kind === 'list' && Array.isArray(value)) {
        value.forEach((item, j) => {
          if (typeof item === 'string') {
            const itemPath = `${at}.slots.${slot.id}[${String(j)}]`;
            over(itemPath, `${where}第 ${String(j + 1)} 条`, item, slot.maxItemChars);
            checkPinyin(itemPath, `${where}第 ${String(j + 1)} 条`, item);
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
          const rowObj: unknown = row;
          if (typeof rowObj !== 'object' || rowObj === null) return;
          const record = rowObj as Record<string, unknown>;
          const properNounRow = isProperNounVocabRow(record);
          for (const c of slot.columns) {
            const cell = record[c.id];
            if (typeof cell === 'string') {
              const cellPath = `${at}.slots.${slot.id}[${String(j)}].${c.id}`;
              over(cellPath, `${where}第 ${String(j + 1)} 行"${c.label}"`, cell, c.maxChars);
              if (!(c.id === 'reading' && properNounRow)) {
                const rowTerm = record.term;
                const cellPinyinOpts =
                  c.id === 'reading' && typeof rowTerm === 'string'
                    ? { forcePinyinContext: /[\u4e00-\u9fff]/.test(rowTerm) }
                    : undefined;
                checkPinyin(
                  cellPath,
                  `${where}第 ${String(j + 1)} 行"${c.label}"`,
                  cell,
                  cellPinyinOpts,
                );
              }
              if (/\r?\n/.test(cell)) {
                issues.push({
                  path: cellPath,
                  message: `${where}第 ${String(j + 1)} 行"${c.label}"不能包含换行符`,
                });
              }
            }
          }
        });
      } else if (slot.kind === 'image' && isImageSlotValue(value)) {
        const slotPath = `${at}.slots.${slot.id}`;
        if (typeof value.caption === 'string') {
          over(`${slotPath}.caption`, `${where}说明`, value.caption, slot.maxCaptionChars);
          checkPinyin(`${slotPath}.caption`, `${where}说明`, value.caption);
          if (/\r?\n/.test(value.caption)) {
            issues.push({
              path: `${slotPath}.caption`,
              message: `${where}说明不能包含换行符`,
            });
          }
        }
        if (typeof value.src === 'string') {
          const trimmedSrc = value.src.trim();
          if (/^(?:https?:|data:|file:)/i.test(trimmedSrc)) {
            issues.push({
              path: `${slotPath}.src`,
              message: `${where}的 src 只允许本地文件路径，不能使用 URL`,
            });
          } else if (!isSafeRelativeAssetPath(trimmedSrc)) {
            issues.push({
              path: `${slotPath}.src`,
              message: `${where}的 src 只允许相对路径且不能包含上级目录（..）`,
            });
          }
        }
        if (
          value.kind === 'local' &&
          options?.allowedLocalImageSrcs !== undefined &&
          typeof value.src === 'string'
        ) {
          const src = value.src.trim();
          if (!options.allowedLocalImageSrcs.has(src)) {
            issues.push({
              path: `${slotPath}.src`,
              message:
                options.allowedLocalImageSrcs.size === 0
                  ? `${where}选用了 local 模式，但资料中没有可用的本地图片，请改用 svg、generate 或 placeholder`
                  : `${where}选用了不存在于资料附图清单的 src "${src}"，只能从 <material-images> 中选用`,
            });
          }
        }
        if (value.kind === 'svg' && typeof value.svg === 'string') {
          const svgError = validateSvgMarkup(value.svg);
          if (svgError) {
            issues.push({ path: `${slotPath}.svg`, message: `${where}：${svgError}` });
          } else {
            checkPinyin(`${slotPath}.svg`, `${where} SVG 标注`, value.svg, { isSvg: true });
          }
        } else if (value.kind === 'generate' && typeof value.prompt === 'string') {
          checkLatex(`${slotPath}.prompt`, `${where}生图提示词`, value.prompt);
          const promptLen = value.prompt.trim().length;
          if (promptLen < MIN_IMAGE_PROMPT_CHARS) {
            issues.push({
              path: `${slotPath}.prompt`,
              message: `${where}生图提示词过短（至少 ${String(MIN_IMAGE_PROMPT_CHARS)} 字符）`,
            });
          } else if (promptLen > MAX_IMAGE_PROMPT_CHARS) {
            issues.push({
              path: `${slotPath}.prompt`,
              message: `${where}生图提示词共 ${String(promptLen)} 字符，超过上限 ${String(MAX_IMAGE_PROMPT_CHARS)} 字符`,
            });
          }
          if (!value.src) generatedImages += 1;
        }
      } else if (slot.kind === 'chart' && isChartSlotValue(value)) {
        const slotPath = `${at}.slots.${slot.id}`;
        if (value.categories.length < 2 || value.categories.length > slot.maxCategories) {
          issues.push({
            path: `${slotPath}.categories`,
            message: `${where}分类数量须在 2–${String(slot.maxCategories)} 之间`,
          });
        }
        value.categories.forEach((cat, j) => {
          if (typeof cat === 'string') {
            const catPath = `${slotPath}.categories[${String(j)}]`;
            over(catPath, `${where}第 ${String(j + 1)} 个分类`, cat, slot.maxCategoryChars);
            checkPinyin(catPath, `${where}第 ${String(j + 1)} 个分类`, cat);
            if (/\r?\n/.test(cat)) {
              issues.push({
                path: catPath,
                message: `${where}第 ${String(j + 1)} 个分类不能包含换行符`,
              });
            }
          }
        });
        if (value.series.length < 1 || value.series.length > slot.maxSeries) {
          issues.push({
            path: `${slotPath}.series`,
            message: `${where}系列数量须在 1–${String(slot.maxSeries)} 之间`,
          });
        }
        if (value.chartType === 'pie' && value.series.length !== 1) {
          issues.push({
            path: `${slotPath}.series`,
            message: `${where}饼图（pie）只能有 1 个数据系列`,
          });
        }
        value.series.forEach((series, j) => {
          const sPath = `${slotPath}.series[${String(j)}]`;
          if (typeof series.name === 'string') {
            over(
              `${sPath}.name`,
              `${where}第 ${String(j + 1)} 个系列名称`,
              series.name,
              slot.maxSeriesNameChars,
            );
            checkPinyin(`${sPath}.name`, `${where}第 ${String(j + 1)} 个系列名称`, series.name);
            if (/\r?\n/.test(series.name)) {
              issues.push({
                path: `${sPath}.name`,
                message: `${where}第 ${String(j + 1)} 个系列名称不能包含换行符`,
              });
            }
          }
          if (Array.isArray(series.values)) {
            if (series.values.length !== value.categories.length) {
              issues.push({
                path: `${sPath}.values`,
                message: `${where}系列"${series.name}"有 ${String(series.values.length)} 个数值，必须与 categories 数量（${String(value.categories.length)}）一致`,
              });
            }
            if (series.values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
              issues.push({
                path: `${sPath}.values`,
                message: `${where}系列"${series.name}"包含非有限数字`,
              });
            }
            if (value.chartType === 'pie') {
              const hasNeg = series.values.some((v) => v < 0);
              const total = series.values.reduce((sum, v) => sum + v, 0);
              if (hasNeg || !(total > 0)) {
                issues.push({
                  path: `${sPath}.values`,
                  message: `${where}饼图（pie）所有数值必须非负且总和大于 0`,
                });
              }
            }
          }
        });
        if (typeof value.unit === 'string' && /\r?\n/.test(value.unit)) {
          issues.push({
            path: `${slotPath}.unit`,
            message: `${where}单位不能包含换行符`,
          });
        }
      }
    }
  });

  if (generatedImages > MAX_GENERATED_IMAGES) {
    issues.push({
      path: 'slides',
      message: `全课共有 ${String(generatedImages)} 处 AI 生图（kind: "generate"），超过单课上限 ${String(MAX_GENERATED_IMAGES)} 张，请将部分示意图改用 svg 或精简配图页`,
    });
  }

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

/**
 * 单趟合并校验：即便 Zod schema 因局部字段缺失（如某页漏写 notes）未通过，
 * 仍继续运行 {@link checkSlides} 并合并报错，避免容量/换行错误拖到下一轮才暴露。
 */
export function validateSlidesSinglePass(
  template: Template,
  value: unknown,
  phases: readonly { id: string; name: string }[],
  objectiveIds: readonly string[],
  options?: CheckSlidesOptions,
): ParseResult<{ slides: SlidePlan[] }> {
  const parsed = parseSlides(template, value);
  if (parsed.ok) {
    const violations = checkSlides(parsed.value.slides, template, phases, objectiveIds, options);
    return violations.length > 0 ? { ok: false, issues: violations } : parsed;
  }

  const cleaned = withoutNulls(value);
  if (
    typeof cleaned !== 'object' ||
    cleaned === null ||
    !Array.isArray((cleaned as Record<string, unknown>).slides)
  ) {
    return parsed;
  }
  const rawSlides = (cleaned as Record<string, unknown>).slides as unknown[];
  if (rawSlides.length === 0) return parsed;

  const safeSlides: SlidePlan[] = rawSlides.map((item) => {
    const obj = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {};
    return {
      layout: typeof obj.layout === 'string' ? obj.layout : '',
      phaseId: typeof obj.phaseId === 'string' ? obj.phaseId : '',
      objectiveIds: Array.isArray(obj.objectiveIds)
        ? obj.objectiveIds.filter((x): x is string => typeof x === 'string')
        : [],
      slots:
        typeof obj.slots === 'object' && obj.slots !== null && !Array.isArray(obj.slots)
          ? (obj.slots as Record<string, SlotValue>)
          : {},
      notes: typeof obj.notes === 'string' ? obj.notes : '',
    };
  });

  const extraIssues = checkSlides(safeSlides, template, phases, objectiveIds, options);
  const seenPaths = new Set(parsed.issues.map((i) => i.path));
  const merged = [...parsed.issues];
  for (const iss of extraIssues) {
    if (!seenPaths.has(iss.path)) {
      merged.push(iss);
    }
  }
  return { ok: false, issues: merged };
}

/**
 * 非阻塞质量提示（不拦截生成，供 `td check` / `td pptx` 提示人工或后续优化）：
 * - 页标题末尾带句号（。 / ．）
 * - 连续 3 页以上使用 `explain` 纯文字版式
 */
export function warnSlides(slides: readonly SlidePlan[]): Issue[] {
  const warnings: Issue[] = [];
  slides.forEach((slide, i) => {
    const title = slide.slots.title;
    if (typeof title === 'string' && /[。．]\s*$/.test(title)) {
      warnings.push({
        path: `slides[${String(i)}].slots.title`,
        message: `第 ${String(i + 1)} 页标题末尾带句号，建议删去末尾句号`,
      });
    }
  });

  let i = 0;
  while (i < slides.length) {
    if (slides[i]?.layout !== 'explain') {
      i += 1;
      continue;
    }
    let end = i + 1;
    while (end < slides.length && slides[end]?.layout === 'explain') {
      end += 1;
    }
    const runLength = end - i;
    if (runLength >= 3) {
      warnings.push({
        path: `slides[${String(i)}].layout`,
        message: `第 ${String(i + 1)}–${String(end)} 页连续 ${String(runLength)} 页使用"讲解（explain）"版式，建议穿插图文、对比、步骤或图表增强视觉节奏`,
      });
    }
    i = end;
  }
  return warnings;
}
