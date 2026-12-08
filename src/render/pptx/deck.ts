import pptxgenjsModule from 'pptxgenjs';
import type { DeckPlan, SlidePlan } from '../../schema/deck-plan.ts';
import {
  BOX_INSET,
  LINE_HEIGHT,
  LIST_PARA_SPACE,
  type Box,
  type Layout,
  type Slot,
  type Template,
} from '../../schema/layout.ts';

/**
 * 页计划 DeckPlan + 模板 → .pptx。
 *
 * 位置、字号、颜色全部来自模板；这里只把槽位内容放进对应的框。不缩小字号、不截断文字：
 * 容量在 checkSlides 里已经检查过。讲稿与写进备注的槽位（如练习答案）放进演讲者备注。
 */

// pptxgenjs 的类型声明被当作 CommonJS，默认导入在类型上是模块对象（类在 .default 上）；
// 而 Node 实际加载的是它的 ESM 构建，默认导出就是类本身。两种情况都兼容。
const PptxGenJS = ((pptxgenjsModule as unknown as { default?: unknown }).default ??
  pptxgenjsModule) as typeof pptxgenjsModule.default;

const MASTER = { cover: 'TD_COVER', content: 'TD_CONTENT' } as const;
const INSET_PT = BOX_INSET * 72;

type Pptx = InstanceType<typeof PptxGenJS>;
type PptxSlide = ReturnType<Pptx['addSlide']>;

function color(template: Template, name: string | undefined, fallback = 'text'): string {
  return template.theme.colors[name ?? fallback] ?? template.theme.colors[fallback] ?? '000000';
}

function defineMasters(pptx: Pptx, template: Template): void {
  const { width, height } = template.slide;
  const c = (name: string) => color(template, name);
  pptx.defineSlideMaster({
    title: MASTER.cover,
    background: { color: c('primary') },
    objects: [{ rect: { x: 0, y: height - 0.6, w: width, h: 0.6, fill: { color: c('accent') } } }],
  });
  pptx.defineSlideMaster({
    title: MASTER.content,
    background: { color: c('white') },
    objects: [
      { rect: { x: 0, y: 0.45, w: 0.25, h: 0.75, fill: { color: c('primary') } } },
      { line: { x: 0.6, y: 1.38, w: width - 1.2, h: 0, line: { color: c('line'), width: 1 } } },
    ],
    slideNumber: {
      x: width - 1.1,
      y: height - 0.5,
      w: 0.8,
      h: 0.35,
      fontSize: 12,
      color: c('muted'),
      align: 'right',
    },
  });
}

function boxOptions(template: Template, box: Box) {
  return {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    fontSize: box.fontSize,
    fontFace: template.theme.fontFace,
    color: color(template, box.color),
    bold: box.bold ?? false,
    align: box.align ?? 'left',
    valign: box.valign ?? 'top',
    margin: INSET_PT,
    fit: 'none' as const,
    lineSpacingMultiple: LINE_HEIGHT,
    ...(box.fill ? { fill: { color: color(template, box.fill) } } : {}),
  };
}

function addSlot(
  slide: PptxSlide,
  template: Template,
  slot: Slot,
  value: SlidePlan['slots'][string],
): void {
  if (!slot.box) return; // 写进备注的槽位
  const box = slot.box;
  const options = boxOptions(template, box);

  if (slot.kind === 'text' && typeof value === 'string') {
    if (box.style === 'placeholder') {
      slide.addText(`此处放置：${value}`, {
        ...options,
        fill: { color: color(template, 'light') },
        line: { color: color(template, 'line'), width: 1.5, dashType: 'dash' },
      });
      return;
    }
    slide.addText(value, options);
    return;
  }

  if (slot.kind === 'list' && Array.isArray(value)) {
    const items = value.filter((v): v is string => typeof v === 'string');
    slide.addText(
      items.map((text) => ({
        text,
        options: {
          bullet: slot.numbered ? { type: 'number' as const } : { indent: box.fontSize * 0.9 },
          paraSpaceAfter: LIST_PARA_SPACE,
          breakLine: true,
        },
      })),
      options,
    );
    return;
  }

  if (slot.kind === 'table' && Array.isArray(value)) {
    const total = slot.columns.reduce((sum, c) => sum + c.width, 0);
    const cellText = { fontSize: box.fontSize, fontFace: template.theme.fontFace };
    const header = slot.columns.map((c) => ({
      text: c.label,
      options: {
        ...cellText,
        bold: true,
        color: color(template, 'white'),
        fill: { color: color(template, 'primary') },
      },
    }));
    const rows = value
      .filter((row): row is Record<string, string> => typeof row === 'object')
      .map((row) =>
        slot.columns.map((c) => ({
          text: row[c.id] ?? '',
          options: { ...cellText, color: color(template, box.color) },
        })),
      );
    slide.addTable([header, ...rows], {
      x: box.x,
      y: box.y,
      w: box.w,
      colW: slot.columns.map((c) => (box.w * c.width) / total),
      rowH: (box.fontSize * LINE_HEIGHT + 2 * INSET_PT) / 72,
      margin: BOX_INSET,
      valign: 'middle',
      border: { type: 'solid', pt: 0.75, color: color(template, 'line') },
      autoPage: false,
    });
  }
}

/** 备注：环节信息 + 讲稿 + 写进备注的槽位（如参考答案）。 */
export function slideNotes(deck: DeckPlan, layout: Layout, slide: SlidePlan): string {
  const phase = deck.phases.find((p) => p.id === slide.phaseId);
  const objectiveLabels = slide.objectiveIds
    .map((id) => deck.objectives.findIndex((o) => o.id === id))
    .filter((i) => i >= 0)
    .map((i) => `目标${String(i + 1)}`);
  const header = phase
    ? `【${phase.name}｜${String(phase.durationMinutes)} 分钟${objectiveLabels.length > 0 ? `｜${objectiveLabels.join('、')}` : ''}】`
    : '';
  const extra = layout.slots
    .filter((s) => s.kind === 'text' && s.target === 'notes')
    .flatMap((s) => {
      const value = slide.slots[s.id];
      return typeof value === 'string' ? [`【${s.label}】\n${value}`] : [];
    });
  return [header, slide.notes, ...extra].filter((part) => part !== '').join('\n\n');
}

export async function renderDeckPptx(deck: DeckPlan, template: Template): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'TD', width: template.slide.width, height: template.slide.height });
  pptx.layout = 'TD';
  pptx.title = deck.lessonTitle;
  pptx.author = 'teaching-design';
  pptx.theme = { headFontFace: template.theme.fontFace, bodyFontFace: template.theme.fontFace };
  defineMasters(pptx, template);

  const layouts = new Map(template.layouts.map((l) => [l.id, l]));
  for (const plan of deck.slides) {
    const layout = layouts.get(plan.layout);
    if (!layout) throw new Error(`模板 ${template.id} 没有版式 "${plan.layout}"`);
    const slide = pptx.addSlide({ masterName: MASTER[layout.master] });
    for (const slot of layout.slots) {
      const value = plan.slots[slot.id];
      if (value !== undefined) addSlot(slide, template, slot, value);
    }
    slide.addNotes(slideNotes(deck, layout, plan));
  }

  const output = await pptx.write({ outputType: 'nodebuffer' });
  if (typeof output === 'string' || output instanceof Blob)
    throw new Error('pptxgenjs 没有返回二进制数据');
  return Buffer.from(output instanceof ArrayBuffer ? new Uint8Array(output) : output);
}
