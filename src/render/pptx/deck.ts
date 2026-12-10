import { unzipSync, zipSync } from 'fflate';
import pptxgenjsModule from 'pptxgenjs';
import { fitImageBox } from '../../image/sizing.ts';
import type { ResolvedSlideImage } from '../../pipeline/deck-images.ts';
import {
  imageSlotKey,
  isChartSlotValue,
  isImageSlotValue,
  type ChartSlotValue,
  type DeckPlan,
  type SlidePlan,
} from '../../schema/deck-plan.ts';
import {
  BOX_INSET,
  displayWidth,
  effectiveFontSize,
  LINE_HEIGHT,
  LIST_PARA_SPACE,
  PLACEHOLDER_PREFIX,
  type Box,
  type ImageBox,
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
import { resolveDeckPalette, THEME_PRESETS } from './themes.ts';

/**
 * 页计划 DeckPlan + 模板 → .pptx。
 *
 * 位置、字号、颜色全部来自模板；这里只把槽位内容放进对应的框。容量在 checkSlides 中校验，
 * 10% 软弹性溢出时在 16pt 可读下限内自动微调字号（effectiveFontSize），不截断文字；
 * 讲稿与写进备注的槽位（如练习答案）放进演讲者备注。
 */

export const DECK_PPTX_FILE = 'deck.pptx';

// pptxgenjs 的类型声明被当作 CommonJS，默认导入在类型上是模块对象（类在 .default 上）；
// 而 Node 实际加载的是它的 ESM 构建，默认导出就是类本身。两种情况都兼容。
const PptxGenJS = ((pptxgenjsModule as unknown as { default?: unknown }).default ??
  pptxgenjsModule) as typeof pptxgenjsModule.default;

const MASTER = {
  cover: 'TD_COVER',
  content: 'TD_CONTENT',
  closing: 'TD_CLOSING',
} as const;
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
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function buildClrSchemeXml(themeName: string, palette: Record<string, string>): string {
  const c = (name: string, fallback = '262626') => colorHex(palette, name, fallback);
  const slot = (tag: string, hex: string) => `<a:${tag}><a:srgbClr val="${hex}"/></a:${tag}>`;
  return (
    `<a:clrScheme name="${escapeXml(themeName)}">` +
    slot('dk1', c('text', '262626')) +
    slot('lt1', c('white', 'FFFFFF')) +
    slot('dk2', c('muted', '595959')) +
    slot('lt2', c('light', 'EAF1FB')) +
    slot('accent1', c('primary', '1F4E79')) +
    slot('accent2', c('accent', 'C55A11')) +
    slot('accent3', c('line', 'BFBFBF')) +
    slot('accent4', c('primary', '1F4E79')) +
    slot('accent5', c('accent', 'C55A11')) +
    slot('accent6', c('muted', '595959')) +
    slot('hlink', c('primary', '1F4E79')) +
    slot('folHlink', c('muted', '595959')) +
    '</a:clrScheme>'
  );
}

function preserveWhitespaceInSlideXml(xml: string): string {
  return xml.replace(/<a:t>([\s\S]*?)<\/a:t>/g, (full, body: string) =>
    /(?:^\s|\s$|\s{2,})/.test(body) ? `<a:t xml:space="preserve">${body}</a:t>` : full,
  );
}

function postProcessPptx(
  buffer: Buffer,
  options: {
    palette: Record<string, string>;
    themeName: string;
    entries: ReadonlyMap<string, MathEntry>;
  },
): Buffer {
  const files = unzipSync(new Uint8Array(buffer));
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const mathRunRe =
    /<a:r>((?:(?!<\/a:r>)[\s\S])*?<a:t(?:\s[^>]*)?>)(__TD_MATH_\d+__)(<\/a:t>)<\/a:r>/g;

  for (const [name, data] of Object.entries(files)) {
    if (!name.endsWith('.xml')) continue;
    const xml = decoder.decode(data);
    let nextXml = xml;

    if (name === 'ppt/theme/theme1.xml') {
      const safeName = escapeXml(options.themeName);
      nextXml = nextXml
        .replace(/<a:theme([^>]*)\bname="[^"]*"/, `<a:theme$1name="${safeName}"`)
        .replace(
          /<a:clrScheme\b[^>]*>[\s\S]*?<\/a:clrScheme>/,
          buildClrSchemeXml(options.themeName, options.palette),
        );
    } else if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) {
      if (options.entries.size > 0 && nextXml.includes('__TD_MATH_')) {
        nextXml = nextXml.replace(
          mathRunRe,
          (full, prefix: string, token: string, suffix: string) => {
            const entry = options.entries.get(token);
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
        nextXml = ensureSlideNamespaces(nextXml);
      }
      nextXml = preserveWhitespaceInSlideXml(nextXml);
    } else if (/^ppt\/charts\/chart\d+\.xml$/.test(name)) {
      nextXml = nextXml.replace(/<c:crossesAt\s+val="autoZero"\/>/g, '<c:crosses val="autoZero"/>');
    }

    for (const match of nextXml.matchAll(/<a:srgbClr\b[^>]*\bval="([^"]*)"/g)) {
      const val = match[1] ?? '';
      if (!/^[0-9A-Fa-f]{6}$/.test(val)) {
        throw new Error(`PPTX 输出校验失败（${name}）：非法 srgbClr 值 "${val}"`);
      }
    }

    if (nextXml !== xml) {
      files[name] = encoder.encode(nextXml);
    }
  }

  return Buffer.from(zipSync(files));
}

function colorHex(
  palette: Record<string, string>,
  name: string | undefined,
  fallback = 'text',
): string {
  return palette[name ?? fallback] ?? palette[fallback] ?? '000000';
}

function pptxColor(
  pptx: Pptx,
  palette: Record<string, string>,
  name: string | undefined,
  fallback = 'text',
): string {
  const key = name ?? fallback;
  switch (key) {
    case 'text':
      return pptx.SchemeColor.text1;
    case 'white':
      return pptx.SchemeColor.background1;
    case 'muted':
      return pptx.SchemeColor.text2;
    case 'light':
      return pptx.SchemeColor.background2;
    case 'primary':
      return pptx.SchemeColor.accent1;
    case 'accent':
      return pptx.SchemeColor.accent2;
    case 'line':
      return pptx.SchemeColor.accent3;
    default:
      return colorHex(palette, key, fallback);
  }
}

function defineMasters(pptx: Pptx, template: Template, palette: Record<string, string>): void {
  const { width, height } = template.slide;
  const c = (name: string) => pptxColor(pptx, palette, name);
  const slideNumberPos = {
    x: width - 1.1,
    y: height - 0.5,
    w: 0.8,
    h: 0.35,
    fontSize: 12,
    align: 'right' as const,
  };
  pptx.defineSlideMaster({
    title: MASTER.cover,
    background: { color: c('primary') },
  });
  pptx.defineSlideMaster({
    title: MASTER.content,
    background: { color: c('white') },
    slideNumber: {
      ...slideNumberPos,
      color: c('muted'),
    },
  });
  pptx.defineSlideMaster({
    title: MASTER.closing,
    background: { color: c('primary') },
    slideNumber: {
      ...slideNumberPos,
      color: c('white'),
    },
  });
}

function boxOptions(
  pptx: Pptx,
  template: Template,
  palette: Record<string, string>,
  box: Box,
  fontSizeOverride?: number,
) {
  return {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    fontSize: fontSizeOverride ?? box.fontSize,
    fontFace: box.fontFace ?? template.theme.fontFace,
    color: pptxColor(pptx, palette, box.color),
    bold: box.bold ?? false,
    align: box.align ?? 'left',
    valign: box.valign ?? 'top',
    margin: INSET_PT,
    fit: 'none' as const,
    lineSpacingMultiple: LINE_HEIGHT,
    isTextBox: true,
    ...(box.fill ? { fill: { color: pptxColor(pptx, palette, box.fill) } } : {}),
  };
}

function renderPlaceholderBox(
  pptx: Pptx,
  slide: PptxSlide,
  template: Template,
  palette: Record<string, string>,
  box: Box | ImageBox,
  caption: string,
  collector: MathCollector,
  fontSizeOverride?: number,
): void {
  const fontSize = fontSizeOverride ?? box.fontSize ?? 18;
  const textColorHex = colorHex(palette, box.color, 'muted');
  const placeholderText = `${PLACEHOLDER_PREFIX}${caption}`;
  const mathRuns = buildMathRuns(placeholderText, fontSize, textColorHex, collector);
  slide.addText(mathRuns ?? placeholderText, {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    fontSize,
    fontFace: template.theme.fontFace,
    color: pptxColor(pptx, palette, box.color, 'muted'),
    bold: false,
    align: 'center',
    valign: 'middle',
    margin: INSET_PT,
    fit: 'none',
    lineSpacingMultiple: LINE_HEIGHT,
    isTextBox: true,
    fill: { color: pptxColor(pptx, palette, box.fill ?? 'light') },
    line: { color: colorHex(palette, 'line'), width: 1.5, dashType: 'dash' },
  });
}

function renderChartSlot(
  pptx: Pptx,
  slide: PptxSlide,
  palette: Record<string, string>,
  slot: Extract<Slot, { kind: 'chart' }>,
  value: ChartSlotValue,
): void {
  const box = slot.box;
  const basePalette = [
    colorHex(palette, 'primary', '1F4E79'),
    colorHex(palette, 'accent', 'C55A11'),
    colorHex(palette, 'muted', '595959'),
    colorHex(palette, 'line', 'BFBFBF'),
  ];
  const colorCount = value.chartType === 'pie' ? value.categories.length : value.series.length;
  const chartColors = Array.from(
    { length: Math.max(1, colorCount) },
    (_, i) => basePalette[i % basePalette.length] ?? '1F4E79',
  );
  const data = value.series.map((s) => ({
    name: s.name,
    labels: value.categories,
    values: s.values,
  }));
  const showValue = box.showValue ?? true;
  const showLegend = box.showLegend ?? (value.chartType === 'pie' || value.series.length > 1);
  const lineColor = colorHex(palette, 'line');

  if (value.chartType === 'pie') {
    slide.addChart(pptx.ChartType.pie, data, {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      chartColors,
      showValue,
      showPercent: true,
      showLegend,
      legendPos: 'b',
      dataLabelPosition: 'bestFit',
    });
    return;
  }

  slide.addChart(value.chartType === 'line' ? pptx.ChartType.line : pptx.ChartType.bar, data, {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    chartColors,
    showValue,
    showLegend,
    legendPos: 'b',
    ...(value.chartType === 'bar' ? { barDir: 'col', barGrouping: 'clustered' } : {}),
    ...(value.chartType === 'line'
      ? { lineSize: 2, lineDataSymbol: 'circle', lineDataSymbolSize: 6 }
      : {}),
    dataLabelPosition: value.chartType === 'line' ? 't' : 'outEnd',
    valGridLine: { color: lineColor, style: 'solid', size: 0.5 },
    catGridLine: { style: 'none' },
    ...(value.unit ? { showValAxisTitle: true, valAxisTitle: value.unit } : {}),
  });
}

function addSlot(
  pptx: Pptx,
  slide: PptxSlide,
  template: Template,
  palette: Record<string, string>,
  slot: Slot,
  value: SlidePlan['slots'][string],
  collector: MathCollector,
  slideIndex: number,
  images?: ReadonlyMap<string, ResolvedSlideImage>,
): void {
  if (slot.kind === 'chart') {
    if (isChartSlotValue(value)) {
      renderChartSlot(pptx, slide, palette, slot, value);
    }
    return;
  }

  if (slot.kind === 'image') {
    if (!isImageSlotValue(value)) return;
    const resolved = images?.get(imageSlotKey(slideIndex, slot.id));
    if (!resolved) {
      const fontSize = effectiveFontSize(
        slot.box.fontSize ?? 18,
        displayWidth(value.caption),
        slot.maxCaptionChars,
      );
      renderPlaceholderBox(
        pptx,
        slide,
        template,
        palette,
        slot.box,
        value.caption,
        collector,
        fontSize,
      );
      return;
    }
    const placement = fitImageBox(slot.box, resolved.width, resolved.height, slot.fit ?? 'contain');
    slide.addImage({
      data: `data:${resolved.mimeType};base64,${resolved.bytes.toString('base64')}`,
      x: placement.x,
      y: placement.y,
      w: placement.w,
      h: placement.h,
      ...(placement.sizing ? { sizing: placement.sizing } : {}),
      altText: resolved.altText,
    });
    return;
  }

  if (!slot.box) return; // 写进备注的槽位
  const box = slot.box;
  const textColorHex = colorHex(palette, box.color);
  const textSchemeColor = pptxColor(pptx, palette, box.color);

  if (slot.kind === 'text' && typeof value === 'string') {
    const fontSize = effectiveFontSize(box.fontSize, displayWidth(value), slot.maxChars);
    if (box.style === 'placeholder') {
      renderPlaceholderBox(pptx, slide, template, palette, box, value, collector, fontSize);
      return;
    }
    const mathRuns = buildMathRuns(value, fontSize, textColorHex, collector);
    slide.addText(mathRuns ?? value, boxOptions(pptx, template, palette, box, fontSize));
    return;
  }

  if (slot.kind === 'list' && Array.isArray(value)) {
    const items = value.filter((v): v is string => typeof v === 'string');
    if (items.length === 0) return;
    const maxItemWidth = items.reduce((m, item) => Math.max(m, displayWidth(item)), 0);
    const fontSize = effectiveFontSize(box.fontSize, maxItemWidth, slot.maxItemChars);
    const bulletOpt =
      slot.bullet === false
        ? {}
        : {
            bullet: slot.numbered ? { type: 'number' as const } : { indent: fontSize * 0.9 },
          };
    const runs = items.flatMap((item, i) => {
      const hasBreak = i < items.length - 1;
      const mathRuns = buildMathRuns(item, fontSize, textColorHex, collector);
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
    slide.addText(runs, boxOptions(pptx, template, palette, box, fontSize));
    return;
  }

  if (slot.kind === 'table' && Array.isArray(value)) {
    const total = slot.columns.reduce((sum, c) => sum + c.width, 0);
    const rowObjects = value.filter(
      (row): row is Record<string, string> => typeof row === 'object',
    );
    let bodyFontSize = box.fontSize;
    for (const row of rowObjects) {
      for (const c of slot.columns) {
        const raw = row[c.id];
        if (typeof raw === 'string') {
          bodyFontSize = Math.min(
            bodyFontSize,
            effectiveFontSize(box.fontSize, displayWidth(raw), c.maxChars),
          );
        }
      }
    }
    const headerText = {
      fontSize: box.fontSize,
      fontFace: box.fontFace ?? template.theme.fontFace,
    };
    const cellText = { fontSize: bodyFontSize, fontFace: box.fontFace ?? template.theme.fontFace };
    const header = slot.columns.map((c) => ({
      text: c.label,
      options: {
        ...headerText,
        bold: true,
        color: pptxColor(pptx, palette, 'white'),
        fill: { color: pptxColor(pptx, palette, 'primary') },
      },
    }));
    const rows = rowObjects.map((row) =>
      slot.columns.map((c) => {
        const raw = row[c.id] ?? '';
        const mathRuns = buildMathRuns(raw, bodyFontSize, textColorHex, collector);
        if (!mathRuns) {
          return { text: raw, options: { ...cellText, color: textSchemeColor } };
        }
        return {
          text: mathRuns.map((r) => ({
            text: r.text ?? '',
            options: { ...cellText, color: textSchemeColor, ...r.options },
          })),
          options: { ...cellText, color: textSchemeColor },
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
      border: { type: 'solid', pt: 0.75, color: colorHex(palette, 'line') },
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

export interface RenderDeckPptxOptions {
  images?: ReadonlyMap<string, ResolvedSlideImage>;
}

export async function renderDeckPptx(
  deck: DeckPlan,
  template: Template,
  options: RenderDeckPptxOptions = {},
): Promise<Buffer> {
  const palette = resolveDeckPalette(template, deck.themePreset);
  const themeName = deck.themePreset ? THEME_PRESETS[deck.themePreset].name : template.name;
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'TD', width: template.slide.width, height: template.slide.height });
  pptx.layout = 'TD';
  pptx.title = deck.lessonTitle;
  pptx.author = 'teaching-design';
  pptx.theme = { headFontFace: template.theme.fontFace, bodyFontFace: template.theme.fontFace };
  defineMasters(pptx, template, palette);

  const sectionTitles = new Map<string, string>(
    deck.phases.map((p) => [p.id, `${p.name}（${String(p.durationMinutes)} 分钟）`]),
  );
  const addedSections = new Set<string>();
  const collector = new MathCollector();
  const layouts = new Map(template.layouts.map((l) => [l.id, l]));

  for (const [slideIndex, plan] of deck.slides.entries()) {
    const layout = layouts.get(plan.layout);
    if (!layout) throw new Error(`模板 ${template.id} 没有版式 "${plan.layout}"`);
    const sectionTitle = sectionTitles.get(plan.phaseId);
    if (sectionTitle && !addedSections.has(sectionTitle)) {
      pptx.addSection({ title: sectionTitle });
      addedSections.add(sectionTitle);
    }
    const slide = pptx.addSlide({
      masterName: MASTER[layout.master],
      ...(sectionTitle ? { sectionTitle } : {}),
    });
    for (const slot of layout.slots) {
      const value = plan.slots[slot.id];
      if (value !== undefined) {
        addSlot(pptx, slide, template, palette, slot, value, collector, slideIndex, options.images);
      }
    }
    slide.addNotes(slideNotes(deck, layout, plan));
  }

  const output = await pptx.write({ outputType: 'nodebuffer' });
  if (typeof output === 'string' || output instanceof Blob)
    throw new Error('pptxgenjs 没有返回二进制数据');
  const rawBuffer = Buffer.from(output instanceof ArrayBuffer ? new Uint8Array(output) : output);
  return postProcessPptx(rawBuffer, { palette, themeName, entries: collector.entries });
}
