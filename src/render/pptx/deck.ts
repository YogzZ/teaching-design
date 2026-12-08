import { unzipSync, zipSync } from 'fflate';
import pptxgenjsModule from 'pptxgenjs';
import type { DeckPlan, SlidePlan } from '../../schema/deck-plan.ts';
import {
  BOX_INSET,
  LINE_HEIGHT,
  LIST_PARA_SPACE,
  PLACEHOLDER_PREFIX,
  type Box,
  type Layout,
  type Slot,
  type Template,
} from '../../schema/layout.ts';
import {
  latexToPptxOmml,
  latexToReadableText,
  replaceMathWithReadable,
  splitInlineMath,
} from '../math/latex-to-omml.ts';

/**
 * 页计划 DeckPlan + 模板 → .pptx。
 *
 * 位置、字号、颜色全部来自模板；这里只把槽位内容放进对应的框。不缩小字号、不截断文字：
 * 容量在 checkSlides 里已经检查过。讲稿与写进备注的槽位（如练习答案）放进演讲者备注。
 */

export const DECK_PPTX_FILE = 'deck.pptx';

// pptxgenjs 的类型声明被当作 CommonJS，默认导入在类型上是模块对象（类在 .default 上）；
// 而 Node 实际加载的是它的 ESM 构建，默认导出就是类本身。两种情况都兼容。
const PptxGenJS = ((pptxgenjsModule as unknown as { default?: unknown }).default ??
  pptxgenjsModule) as typeof pptxgenjsModule.default;

const MASTER = { cover: 'TD_COVER', content: 'TD_CONTENT' } as const;
const INSET_PT = BOX_INSET * 72;

type Pptx = InstanceType<typeof PptxGenJS>;
type PptxSlide = ReturnType<Pptx['addSlide']>;
type TextProps = Parameters<PptxSlide['addText']>[0] extends infer T
  ? T extends (infer U)[]
    ? U
    : never
  : never;

interface MathEntry {
  omml: string;
  fallback: string;
}

class MathCollector {
  readonly entries = new Map<string, MathEntry>();
  private nextId = 0;

  register(latex: string, fontSize: number, colorHex: string): string | null {
    const omml = latexToPptxOmml(latex, fontSize, colorHex);
    if (!omml) return null;
    const token = `__TD_MATH_${String(this.nextId)}__`;
    this.nextId += 1;
    this.entries.set(token, { omml, fallback: latexToReadableText(latex) });
    return token;
  }
}

function buildMathRuns(
  text: string,
  fontSize: number,
  colorHex: string,
  collector: MathCollector,
): TextProps[] | null {
  if (!text.includes('$')) return null;
  const lines = text.split(/\r?\n/);
  const runs: TextProps[] = [];
  let hasMath = false;

  for (const [lineIdx, line] of lines.entries()) {
    const segs = splitInlineMath(line);
    const lineRuns: TextProps[] = [];
    for (const seg of segs) {
      if (seg.kind === 'text') {
        lineRuns.push({ text: seg.value });
        continue;
      }
      const token = collector.register(seg.latex, fontSize, colorHex);
      if (token) {
        hasMath = true;
        lineRuns.push({ text: token });
      } else {
        lineRuns.push({ text: seg.raw });
      }
    }
    if (lineRuns.length === 0) lineRuns.push({ text: '' });
    if (lineIdx < lines.length - 1) {
      const last = lineRuns[lineRuns.length - 1];
      if (last) last.options = { ...last.options, breakLine: true };
    }
    runs.push(...lineRuns);
  }

  return hasMath ? runs : null;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const SLIDE_NAMESPACES: readonly [string, string][] = [
  ['xmlns:mc', 'http://schemas.openxmlformats.org/markup-compatibility/2006'],
  ['xmlns:a14', 'http://schemas.microsoft.com/office/drawing/2010/main'],
  ['xmlns:m', 'http://schemas.openxmlformats.org/officeDocument/2006/math'],
];

function ensureSlideNamespaces(xml: string): string {
  return xml.replace(/<p:sld\b([^>]*)>/, (_match, attrs: string) => {
    let next = attrs;
    for (const [name, uri] of SLIDE_NAMESPACES) {
      if (!next.includes(`${name}=`)) next += ` ${name}="${uri}"`;
    }
    return `<p:sld${next}>`;
  });
}

function injectOmmlIntoPptx(buffer: Buffer, entries: ReadonlyMap<string, MathEntry>): Buffer {
  const files = unzipSync(new Uint8Array(buffer));
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const mathRunRe =
    /<a:r>((?:(?!<\/a:r>)[\s\S])*?<a:t(?:\s[^>]*)?>)(__TD_MATH_\d+__)(<\/a:t>)<\/a:r>/g;

  for (const [name, data] of Object.entries(files)) {
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue;
    const xml = decoder.decode(data);
    if (!xml.includes('__TD_MATH_')) continue;
    const nextXml = xml.replace(
      mathRunRe,
      (full, prefix: string, token: string, suffix: string) => {
        const entry = entries.get(token);
        if (!entry) return full;
        const fallbackRun = `<a:r>${prefix}${escapeXml(entry.fallback)}${suffix}</a:r>`;
        return (
          '<mc:AlternateContent>' +
          `<mc:Choice Requires="a14"><a14:m>${entry.omml}</a14:m></mc:Choice>` +
          `<mc:Fallback>${fallbackRun}</mc:Fallback>` +
          '</mc:AlternateContent>'
        );
      },
    );
    if (nextXml !== xml) files[name] = encoder.encode(ensureSlideNamespaces(nextXml));
  }

  return Buffer.from(zipSync(files));
}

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
  collector: MathCollector,
): void {
  if (!slot.box) return; // 写进备注的槽位
  const box = slot.box;
  const options = boxOptions(template, box);
  const textColor = color(template, box.color);

  if (slot.kind === 'text' && typeof value === 'string') {
    if (box.style === 'placeholder') {
      const placeholderText = `${PLACEHOLDER_PREFIX}${value}`;
      const mathRuns = buildMathRuns(placeholderText, box.fontSize, textColor, collector);
      slide.addText(mathRuns ?? placeholderText, {
        ...options,
        fill: { color: color(template, 'light') },
        line: { color: color(template, 'line'), width: 1.5, dashType: 'dash' },
      });
      return;
    }
    const mathRuns = buildMathRuns(value, box.fontSize, textColor, collector);
    slide.addText(mathRuns ?? value, options);
    return;
  }

  if (slot.kind === 'list' && Array.isArray(value)) {
    const items = value.filter((v): v is string => typeof v === 'string');
    if (items.length === 0) return;
    const bulletOpt =
      slot.bullet === false
        ? {}
        : {
            bullet: slot.numbered ? { type: 'number' as const } : { indent: box.fontSize * 0.9 },
          };
    const runs = items.flatMap((item, i) => {
      const hasBreak = i < items.length - 1;
      const mathRuns = buildMathRuns(item, box.fontSize, textColor, collector);
      if (!mathRuns) {
        return [
          {
            text: item,
            options: {
              ...bulletOpt,
              paraSpaceAfter: LIST_PARA_SPACE,
              breakLine: hasBreak,
            },
          },
        ];
      }
      return mathRuns.map((r, j) => ({
        text: r.text ?? '',
        options: {
          ...r.options,
          ...(j === 0 ? bulletOpt : {}),
          paraSpaceAfter: LIST_PARA_SPACE,
          ...(j === mathRuns.length - 1 ? { breakLine: hasBreak } : {}),
        },
      }));
    });
    slide.addText(runs, options);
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
        slot.columns.map((c) => {
          const raw = row[c.id] ?? '';
          const mathRuns = buildMathRuns(raw, box.fontSize, textColor, collector);
          if (!mathRuns) {
            return { text: raw, options: { ...cellText, color: textColor } };
          }
          return {
            text: mathRuns.map((r) => ({
              text: r.text ?? '',
              options: { ...cellText, color: textColor, ...r.options },
            })),
            options: { ...cellText, color: textColor },
          };
        }),
      );
    slide.addTable([header, ...rows], {
      x: box.x,
      y: box.y,
      w: box.w,
      colW: slot.columns.map((c) => (box.w * c.width) / total),
      rowH: (box.fontSize * LINE_HEIGHT + 2 * INSET_PT) / 72,
      margin: INSET_PT,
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
      return typeof value === 'string' ? [`【${s.label}】\n${replaceMathWithReadable(value)}`] : [];
    });
  return [header, replaceMathWithReadable(slide.notes), ...extra]
    .filter((part) => part !== '')
    .join('\n\n');
}

export async function renderDeckPptx(deck: DeckPlan, template: Template): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'TD', width: template.slide.width, height: template.slide.height });
  pptx.layout = 'TD';
  pptx.title = deck.lessonTitle;
  pptx.author = 'teaching-design';
  pptx.theme = { headFontFace: template.theme.fontFace, bodyFontFace: template.theme.fontFace };
  defineMasters(pptx, template);

  const collector = new MathCollector();
  const layouts = new Map(template.layouts.map((l) => [l.id, l]));
  for (const plan of deck.slides) {
    const layout = layouts.get(plan.layout);
    if (!layout) throw new Error(`模板 ${template.id} 没有版式 "${plan.layout}"`);
    const slide = pptx.addSlide({ masterName: MASTER[layout.master] });
    for (const slot of layout.slots) {
      const value = plan.slots[slot.id];
      if (value !== undefined) addSlot(slide, template, slot, value, collector);
    }
    slide.addNotes(slideNotes(deck, layout, plan));
  }

  const output = await pptx.write({ outputType: 'nodebuffer' });
  if (typeof output === 'string' || output instanceof Blob)
    throw new Error('pptxgenjs 没有返回二进制数据');
  const buf = Buffer.from(output instanceof ArrayBuffer ? new Uint8Array(output) : output);
  return collector.entries.size > 0 ? injectOmmlIntoPptx(buf, collector.entries) : buf;
}
