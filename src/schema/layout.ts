import { z } from 'zod';
import { stripMathMarkup } from '../render/math/latex-to-omml.ts';
import { safeParseZh, type ParseResult } from './issues.ts';

/**
 * PPT 模板与版式 Layout（`templates/<id>/template.json`）。
 *
 * 版式声明槽位（slot）和每个槽位的容量；模型只按槽位填文字，坐标、字号、颜色都在这里，
 * 由模板决定。容量与文本框尺寸是否匹配由 {@link slotFitsBox} 检验（见 tests/layout.test.ts）。
 *
 * 长度单位是英寸，字号单位是磅。
 */

const id = z.string().regex(/^[a-z][a-z0-9-]*$/, '只能含小写字母、数字和 -，以字母开头');
/** 槽位、表格列的 id 会成为 JSON 字段名，用 camelCase。 */
const fieldId = z.string().regex(/^[a-z][A-Za-z0-9]*$/, '用 camelCase，如 leftTitle');
const count = z.number().int().positive();

export const BoxSchema = z.strictObject({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  w: z.number().positive(),
  h: z.number().positive(),
  fontSize: z.number().positive(),
  bold: z.boolean().optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  valign: z.enum(['top', 'middle', 'bottom']).optional(),
  /** 主题色名，见 theme.colors。 */
  color: z.string().optional(),
  /** 底色（主题色名）。 */
  fill: z.string().optional(),
  /** placeholder：画虚线框并写"此处放置：…"。 */
  style: z.enum(['placeholder']).optional(),
});
export type Box = z.output<typeof BoxSchema>;

const slotBase = {
  id: fieldId,
  label: z.string().min(1),
  /** 给模型看的填写说明。 */
  hint: z.string().min(1).optional(),
  required: z.boolean(),
};

export const SlotSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...slotBase,
    kind: z.literal('text'),
    maxChars: count,
    /** notes：不上屏，写进备注（如练习的参考答案）。 */
    target: z.literal('notes').optional(),
    box: BoxSchema.optional(),
  }),
  z.strictObject({
    ...slotBase,
    kind: z.literal('list'),
    minItems: count.optional(),
    maxItems: count,
    maxItemChars: count,
    /** 列表前加序号而不是圆点。 */
    numbered: z.boolean().optional(),
    /** false 时不加项目符号（如本身带 A. B. C. D. 的选择题选项）。 */
    bullet: z.boolean().optional(),
    box: BoxSchema,
  }),
  z.strictObject({
    ...slotBase,
    kind: z.literal('table'),
    columns: z
      .array(
        z.strictObject({
          id: fieldId,
          label: z.string().min(1),
          maxChars: count,
          required: z.boolean(),
          /** 列宽占表格宽度的比例。 */
          width: z.number().positive(),
        }),
      )
      .min(1),
    maxRows: count,
    box: BoxSchema,
  }),
]);
export type Slot = z.output<typeof SlotSchema>;

export const LayoutSchema = z.strictObject({
  id,
  name: z.string().min(1),
  /** 给模型看的用途说明：什么内容用这个版式。 */
  purpose: z.string().min(1),
  /** 母版：cover 是满版底色的封面，content 是带标题栏的内容页。 */
  master: z.enum(['cover', 'content']),
  /** 允许不对应任何教学目标（如封面）。 */
  objectivesOptional: z.boolean().optional(),
  slots: z.array(SlotSchema).min(1),
});
export type Layout = z.output<typeof LayoutSchema>;

export const PLACEHOLDER_PREFIX = '此处放置：';

export const REQUIRED_THEME_COLORS = [
  'primary',
  'accent',
  'text',
  'muted',
  'light',
  'white',
  'line',
] as const;

export const TemplateSchema = z
  .strictObject({
    id,
    name: z.string().min(1),
    slide: z.strictObject({ width: z.number().positive(), height: z.number().positive() }),
    theme: z.strictObject({
      fontFace: z.string().min(1),
      colors: z.record(z.string(), z.string().regex(/^[0-9A-Fa-f]{6}$/, '颜色写 6 位十六进制')),
    }),
    /** 第一页必须使用的版式。 */
    firstLayout: id.optional(),
    layouts: z.array(LayoutSchema).min(1),
  })
  .superRefine((t, ctx) => {
    const missingColors = REQUIRED_THEME_COLORS.filter((c) => !(c in t.theme.colors));
    if (missingColors.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['theme', 'colors'],
        message: `缺少必备主题色：${missingColors.join('、')}`,
      });
    }
    if (t.firstLayout !== undefined && !t.layouts.some((l) => l.id === t.firstLayout)) {
      ctx.addIssue({
        code: 'custom',
        path: ['firstLayout'],
        message: `没有版式 "${t.firstLayout}"`,
      });
    }
    const seen = new Set<string>();
    t.layouts.forEach((layout, i) => {
      if (seen.has(layout.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['layouts', i, 'id'],
          message: `版式 id "${layout.id}" 重复`,
        });
      }
      seen.add(layout.id);
      const slotIds = new Set<string>();
      layout.slots.forEach((slot, j) => {
        const path = ['layouts', i, 'slots', j];
        if (slotIds.has(slot.id)) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'id'],
            message: `槽位 id "${slot.id}" 重复`,
          });
        }
        slotIds.add(slot.id);
        if (slot.kind === 'list' && slot.minItems !== undefined && slot.minItems > slot.maxItems) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'minItems'],
            message: 'minItems 不能大于 maxItems',
          });
        }
        if (slot.kind === 'table') {
          const colIds = new Set<string>();
          slot.columns.forEach((c, k) => {
            if (colIds.has(c.id)) {
              ctx.addIssue({
                code: 'custom',
                path: [...path, 'columns', k, 'id'],
                message: `列 id "${c.id}" 重复`,
              });
            }
            colIds.add(c.id);
          });
        }
        if (slot.kind === 'text' && slot.target !== 'notes' && !slot.box) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'box'],
            message: '上屏的文字槽位必须有 box',
          });
        }
        if (slot.kind === 'text' && slot.target === 'notes' && slot.box) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'box'],
            message: '写进备注的槽位不能有 box',
          });
        }
        const boxes = slot.box ? [slot.box] : [];
        for (const box of boxes) {
          if (box.x + box.w > t.slide.width + 1e-9 || box.y + box.h > t.slide.height + 1e-9) {
            ctx.addIssue({ code: 'custom', path: [...path, 'box'], message: '文本框超出页面' });
          }
          for (const color of [box.color, box.fill]) {
            if (color !== undefined && !(color in t.theme.colors)) {
              ctx.addIssue({
                code: 'custom',
                path: [...path, 'box'],
                message: `主题里没有颜色 "${color}"`,
              });
            }
          }
        }
      });
    });
  });
export type Template = z.output<typeof TemplateSchema>;

export function parseTemplate(value: unknown): ParseResult<Template> {
  return safeParseZh(TemplateSchema, value);
}

// ── 容量 ─────────────────────────────────────────────────────────────

/** 文本框四边内边距（英寸），渲染时用同一个值。 */
export const BOX_INSET = 0.1;
/** 行高 = 字号 × 1.2。 */
export const LINE_HEIGHT = 1.2;
/** 列表项之间的段后距（磅）。 */
export const LIST_PARA_SPACE = 6;
/** 实际使用不超过每行字数的 75%。 */
export const SAFE_RATIO = 0.75;

/**
 * 显示宽度，以一个汉字为 1：ASCII、带声调拼音及扩展拉丁、IPA 音标与修饰字母算半个字，
 * 组合变音符号占 0 宽，其余（汉字、全角标点等）算 1 个字。
 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of stripMathMarkup(text)) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x0300 && code <= 0x036f) continue;
    width += code < 0x0300 || (code >= 0x1e00 && code <= 0x1eff) ? 0.5 : 1;
  }
  return width;
}

function charsPerLine(widthIn: number, fontSize: number): number {
  return Math.floor(((widthIn - 2 * BOX_INSET) * 72) / fontSize);
}

function lineCount(heightIn: number, fontSize: number): number {
  return Math.floor(((heightIn - 2 * BOX_INSET) * 72) / (fontSize * LINE_HEIGHT));
}

export function boxLineInfo(box: Box, extraIndentIn = 0): { cpl: number; lines: number } {
  return {
    cpl: Math.max(1, charsPerLine(box.w - extraIndentIn, box.fontSize)),
    lines: lineCount(box.h, box.fontSize),
  };
}

/** 按 75% 利用率，一段 chars 字需要几行（至少 1 行）。 */
export function linesFor(chars: number, cpl: number): number {
  return Math.max(1, Math.ceil(chars / Math.max(1, Math.floor(cpl * SAFE_RATIO))));
}

/** 槽位声明的容量能否装进它的文本框；返回不匹配的原因，装得下时返回 undefined。 */
export function slotFitsBox(slot: Slot): string | undefined {
  if (!slot.box) return undefined;
  const { w, h, fontSize } = slot.box;
  const lines = lineCount(h, fontSize);
  switch (slot.kind) {
    case 'text': {
      const cpl = charsPerLine(w, fontSize);
      const extra = slot.box.style === 'placeholder' ? displayWidth(PLACEHOLDER_PREFIX) : 0;
      const need = linesFor(slot.maxChars + extra, cpl);
      return need <= lines
        ? undefined
        : `${String(slot.maxChars)} 字需要 ${String(need)} 行，文本框只有 ${String(lines)} 行（每行 ${String(cpl)} 字）`;
    }
    case 'list': {
      const indentIn = slot.bullet === false ? 0 : (fontSize * 1.2) / 72;
      const cpl = charsPerLine(w - indentIn, fontSize);
      const perItem = linesFor(slot.maxItemChars, cpl);
      const heightPt =
        slot.maxItems * perItem * fontSize * LINE_HEIGHT + (slot.maxItems - 1) * LIST_PARA_SPACE;
      const available = (h - 2 * BOX_INSET) * 72;
      return heightPt <= available
        ? undefined
        : `${String(slot.maxItems)} 条 × ${String(perItem)} 行需要 ${heightPt.toFixed(0)} 磅高，文本框只有 ${available.toFixed(0)} 磅`;
    }
    case 'table': {
      const total = slot.columns.reduce((sum, c) => sum + c.width, 0);
      for (const c of slot.columns) {
        const colCpl = charsPerLine((w * c.width) / total, fontSize);
        if (c.maxChars > Math.floor(colCpl * SAFE_RATIO)) {
          return `列"${c.label}"最多 ${String(c.maxChars)} 字，列宽只容 ${String(Math.floor(colCpl * SAFE_RATIO))} 字`;
        }
      }
      const rowHeight = (fontSize * LINE_HEIGHT + 2 * BOX_INSET * 72) / 72;
      const need = (slot.maxRows + 1) * rowHeight;
      return need <= h + 1e-9
        ? undefined
        : `${String(slot.maxRows)} 行加表头需要 ${need.toFixed(2)} 英寸高，表格区域只有 ${String(h)} 英寸`;
    }
  }
}
