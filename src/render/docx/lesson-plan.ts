import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImportedXmlComponent,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlignTable,
  WidthType,
  type ITableCellOptions,
  type ParagraphChild,
} from 'docx';
import { PHASE_KINDS, type LessonPlan, type Phase } from '../../schema/lesson-plan.ts';
import { latexToDocxOmml, splitInlineMath } from '../math/latex-to-omml.ts';
import { DOCX_STYLE as S } from './style.ts';

/**
 * 教案 LessonPlan → Word 文档。只做排版，不改内容：每个字段原样呈现，
 * 可选分组没有填写时整节省略。目标 id（O1…）显示为"目标1…"。
 */

export const LESSON_PLAN_DOCX_FILE = 'lesson-plan.docx';

type Block = Paragraph | Table;

const CHINESE_NUMERALS = [
  '一',
  '二',
  '三',
  '四',
  '五',
  '六',
  '七',
  '八',
  '九',
  '十',
  '十一',
  '十二',
  '十三',
  '十四',
  '十五',
];

const CONTENT_WIDTH = S.page.width - S.page.margin.left - S.page.margin.right;

/** 按页面可用宽度把百分比列宽换算成 twip（DXA），保证各列之和精确等于内容宽度。 */
function dxaWidths(percents: readonly number[]): number[] {
  if (percents.length === 0) return [];
  const widths = percents.slice(0, -1).map((p) => Math.round((CONTENT_WIDTH * p) / 100));
  const used = widths.reduce((sum, w) => sum + w, 0);
  return [...widths, CONTENT_WIDTH - used];
}

const run = (text: string, options: { bold?: boolean; size?: number } = {}) =>
  new TextRun({ text, ...options });

function inlineChildren(
  text: string,
  options: { bold?: boolean; size?: number; breakBefore?: boolean } = {},
): ParagraphChild[] {
  const { breakBefore = false, ...style } = options;
  if (!text) {
    return [new TextRun({ text: '', ...(breakBefore ? { break: 1 } : {}), ...style })];
  }
  if (!text.includes('$')) {
    return [new TextRun({ text, ...(breakBefore ? { break: 1 } : {}), ...style })];
  }
  const segments = splitInlineMath(text);
  const children: ParagraphChild[] = [];
  let pendingBreak = breakBefore;
  for (const seg of segments) {
    if (seg.kind === 'text') {
      children.push(
        new TextRun({ text: seg.value, ...(pendingBreak ? { break: 1 } : {}), ...style }),
      );
      pendingBreak = false;
      continue;
    }
    const omml = latexToDocxOmml(seg.latex);
    if (omml) {
      if (pendingBreak) {
        children.push(new TextRun({ text: '', break: 1, ...style }));
        pendingBreak = false;
      }
      children.push(ImportedXmlComponent.fromXmlString(omml) as unknown as ParagraphChild);
    } else {
      children.push(
        new TextRun({ text: seg.raw, ...(pendingBreak ? { break: 1 } : {}), ...style }),
      );
      pendingBreak = false;
    }
  }
  return children.length > 0 ? children : [new TextRun({ text, ...style })];
}

/** 单个段落内用软换行保留换行符（用于列表项、目标等带前缀的条目）。 */
function runsWithBreaks(
  text: string,
  options: { bold?: boolean; size?: number } = {},
): ParagraphChild[] {
  return text
    .split(/\r?\n/)
    .flatMap((line, i) => inlineChildren(line, { ...options, breakBefore: i > 0 }));
}

/** 一段文字；文字里的换行拆成多个段落。 */
function paragraphs(text: string, options: { bold?: boolean; size?: number } = {}): Paragraph[] {
  return text
    .split(/\r?\n/)
    .map((line) => new Paragraph({ children: inlineChildren(line, options) }));
}

function bullets(items: readonly string[], size?: number): Paragraph[] {
  const options = size === undefined ? {} : { size };
  return items.map(
    (item) =>
      new Paragraph({
        indent: { left: 360, hanging: 240 },
        children: runsWithBreaks(`${S.bullet} ${item}`, options),
      }),
  );
}

function subheading(text: string): Paragraph {
  return new Paragraph({ heading: HeadingLevel.HEADING_2, children: [run(text)] });
}

const border = { style: BorderStyle.SINGLE, size: 4, color: S.table.borderColor };
const borders = {
  top: border,
  bottom: border,
  left: border,
  right: border,
  insideHorizontal: border,
  insideVertical: border,
};

function cell(
  content: string | Paragraph[],
  widthDxa: number,
  options: { header?: boolean; columnSpan?: number } = {},
): TableCell {
  const children =
    typeof content === 'string'
      ? paragraphs(content, { size: S.size.table, ...(options.header ? { bold: true } : {}) })
      : content;
  const cellOptions: ITableCellOptions = {
    children: children.length > 0 ? children : [new Paragraph('')],
    width: { size: widthDxa, type: WidthType.DXA },
    verticalAlign: VerticalAlignTable.CENTER,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    ...(options.columnSpan === undefined ? {} : { columnSpan: options.columnSpan }),
    ...(options.header
      ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: S.table.headerShading } }
      : {}),
  };
  return new TableCell(cellOptions);
}

function table(rows: TableRow[], columnWidthsDxa: readonly number[]): Table {
  return new Table({
    rows,
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    columnWidths: [...columnWidthsDxa],
    borders,
  });
}

/** 目标 id → "目标1"；找不到时原样显示（schema 已保证引用存在，这里只是兜底显示）。 */
function objectiveLabels(plan: LessonPlan): (ids: readonly string[]) => string {
  const labels = new Map(plan.objectives.map((o, i) => [o.id, `目标${String(i + 1)}`]));
  return (ids) => ids.map((id) => labels.get(id) ?? id).join('、');
}

function infoTable(plan: LessonPlan): Table {
  const widths = dxaWidths(S.table.infoColumns);
  const [a = 0, b = 0, c = 0, d = 0] = widths;
  const { meta, language } = plan;
  const pair = (l1: string, v1: string, l2: string, v2: string) =>
    new TableRow({
      children: [
        cell(l1, a, { header: true }),
        cell(v1, b),
        cell(l2, c, { header: true }),
        cell(v2, d),
      ],
    });
  const wide = (label: string, value: string) =>
    new TableRow({
      children: [cell(label, a, { header: true }), cell(value, b + c + d, { columnSpan: 3 })],
    });
  const uniform = language.lessonPlan === language.slides && language.slides === language.notes;
  const languageSummary = uniform
    ? language.lessonPlan
    : `教案：${language.lessonPlan}｜PPT 画面：${language.slides}｜讲稿：${language.notes}`;
  const languageText = language.terminology
    ? `${languageSummary}；${uniform ? '' : '术语与标注：'}${language.terminology}`
    : languageSummary;
  return table(
    [
      pair('课题', meta.title, '学科', meta.subject),
      pair('学段', meta.stage, '年级', meta.grade),
      pair(
        '课时',
        `${String(meta.durationMinutes)} 分钟`,
        '环节数',
        `${String(plan.phases.length)} 个`,
      ),
      ...(meta.textbook ? [wide('教材', meta.textbook)] : []),
      wide('授课语言', languageText),
    ],
    widths,
  );
}

function phaseRow(
  phase: Phase,
  label: (ids: readonly string[]) => string,
  widths: readonly number[],
): TableRow {
  const [wName = 0, wTime = 0, wTeacher = 0, wStudent = 0, wIntent = 0] = widths;
  const small = { size: S.size.table };
  const intent = [
    ...paragraphs(phase.designIntent, small),
    ...phase.assessments.map(
      (a) =>
        new Paragraph({
          children: [
            run('评价：', { ...small, bold: true }),
            ...runsWithBreaks(`${a.method}（${label(a.objectiveIds)}）`, small),
          ],
        }),
    ),
  ];
  const teacher = [
    ...bullets(phase.teacherActivities, S.size.table),
    ...(phase.resources && phase.resources.length > 0
      ? [
          new Paragraph({
            children: [
              run('资源：', { ...small, bold: true }),
              ...inlineChildren(phase.resources.join('、'), small),
            ],
          }),
        ]
      : []),
  ];
  return new TableRow({
    children: [
      cell(
        [
          new Paragraph({ children: inlineChildren(phase.name, { ...small, bold: true }) }),
          new Paragraph({ children: [run(`（${PHASE_KINDS[phase.kind]}）`, small)] }),
        ],
        wName,
      ),
      cell(`${String(phase.durationMinutes)} 分钟`, wTime),
      cell(teacher, wTeacher),
      cell(bullets(phase.studentActivities, S.size.table), wStudent),
      cell(intent, wIntent),
    ],
  });
}

export const PROCESS_TABLE_HEADERS = [
  '教学环节',
  '时长',
  '教师活动',
  '学生活动',
  '设计意图',
] as const;

function processTable(plan: LessonPlan): Table {
  const label = objectiveLabels(plan);
  const widths = dxaWidths(S.table.processColumns);
  const header = new TableRow({
    tableHeader: true,
    children: PROCESS_TABLE_HEADERS.map((h, i) => cell(h, widths[i] ?? 0, { header: true })),
  });
  return table([header, ...plan.phases.map((p) => phaseRow(p, label, widths))], widths);
}

function teachingContent(plan: LessonPlan): Block[] {
  const content = plan.teachingContent;
  if (!content) return [];
  const blocks: Block[] = [
    new Paragraph({
      children: [
        run(
          content.source === 'materials'
            ? '（内容来自老师提供的资料）'
            : '（注意：以下内容为自拟，未依据教材原文，请对照教材核对）',
          { bold: content.source === 'designed' },
        ),
      ],
    }),
  ];
  if (content.vocabulary) {
    const widths = dxaWidths(S.table.vocabularyColumns);
    blocks.push(
      subheading('生词'),
      table(
        [
          new TableRow({
            tableHeader: true,
            children: ['词语', '读音', '释义', '例句'].map((h, i) =>
              cell(h, widths[i] ?? 0, { header: true }),
            ),
          }),
          ...content.vocabulary.map(
            (v) =>
              new TableRow({
                children: [v.term, v.reading ?? '', v.gloss ?? '', v.example ?? ''].map((t, i) =>
                  cell(t, widths[i] ?? 0),
                ),
              }),
          ),
        ],
        widths,
      ),
    );
  }
  if (content.grammar) {
    blocks.push(subheading('语法点与句型'));
    content.grammar.forEach((g, i) => {
      blocks.push(
        new Paragraph({ children: inlineChildren(`${String(i + 1)}. ${g.point}`, { bold: true }) }),
        ...(g.explanation ? paragraphs(g.explanation) : []),
        ...bullets(g.examples.map((e) => `例：${e}`)),
      );
    });
  }
  if (content.textPoints) blocks.push(subheading('课文要点'), ...bullets(content.textPoints));
  return blocks;
}

function boardDesign(text: string): Table {
  return table(
    [new TableRow({ children: [cell(paragraphs(text), CONTENT_WIDTH)] })],
    [CONTENT_WIDTH],
  );
}

/** 依次排出各节；可选分组为空时跳过，节号随之顺延。 */
function sections(plan: LessonPlan): [string, Block[]][] {
  const label = objectiveLabels(plan);
  const list: [string, Block[] | undefined][] = [
    ['学情分析', paragraphs(plan.learnerAnalysis)],
    [
      '教学目标',
      plan.objectives.map(
        (o, i) =>
          new Paragraph({
            children: [
              run(`目标${String(i + 1)}：`, { bold: true }),
              ...runsWithBreaks(o.statement),
              ...(o.competency ? inlineChildren(`（${o.competency}）`) : []),
            ],
          }),
      ),
    ],
    [
      '教学重点与难点',
      [
        subheading('教学重点'),
        ...bullets(plan.keyPoints.map((k) => `${k.statement}（${label(k.objectiveIds)}）`)),
        subheading('教学难点'),
        ...bullets(plan.difficulties.map((d) => `${d.statement}（${label(d.objectiveIds)}）`)),
      ],
    ],
    ['教学内容', plan.teachingContent ? teachingContent(plan) : undefined],
    [
      '大概念与基本问题',
      plan.bigIdeas || plan.essentialQuestions
        ? [
            ...(plan.bigIdeas ? [subheading('大概念'), ...bullets(plan.bigIdeas)] : []),
            ...(plan.essentialQuestions
              ? [subheading('基本问题'), ...bullets(plan.essentialQuestions)]
              : []),
          ]
        : undefined,
    ],
    [
      '真实情境与表现性任务',
      plan.authenticContext || plan.performanceTask
        ? [
            ...(plan.authenticContext
              ? [subheading('真实情境'), ...paragraphs(plan.authenticContext.description)]
              : []),
            ...(plan.performanceTask
              ? [
                  subheading('表现性任务'),
                  ...paragraphs(
                    `${plan.performanceTask.description}（${label(plan.performanceTask.objectiveIds)}）`,
                  ),
                  new Paragraph({ children: [run('评价标准：', { bold: true })] }),
                  ...bullets(plan.performanceTask.criteria),
                ]
              : []),
          ]
        : undefined,
    ],
    ['教学过程', [processTable(plan)]],
    ['板书设计', [boardDesign(plan.boardDesign)]],
    ['作业', bullets(plan.homework.map((h) => (h.tier ? `【${h.tier}】${h.content}` : h.content)))],
    [
      '差异化支持',
      plan.differentiation &&
      (plan.differentiation.scaffolds?.length || plan.differentiation.extensions?.length)
        ? [
            ...(plan.differentiation.scaffolds?.length
              ? [subheading('学习支架'), ...bullets(plan.differentiation.scaffolds)]
              : []),
            ...(plan.differentiation.extensions?.length
              ? [subheading('拓展'), ...bullets(plan.differentiation.extensions)]
              : []),
          ]
        : undefined,
    ],
  ];
  return list.filter((s): s is [string, Block[]] => s[1] !== undefined);
}

export function buildLessonPlanDocument(plan: LessonPlan): Document {
  const children: Block[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [run(`《${plan.meta.title}》教学设计`)],
    }),
    infoTable(plan),
  ];
  sections(plan).forEach(([title, blocks], i) => {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [run(`${CHINESE_NUMERALS[i] ?? String(i + 1)}、${title}`)],
      }),
      ...blocks,
    );
  });

  return new Document({
    creator: 'teaching-design',
    title: `${plan.meta.title} 教学设计`,
    styles: {
      default: {
        document: {
          run: { font: S.font.body, size: S.size.body },
          paragraph: { spacing: { line: S.lineSpacing, after: S.paragraphAfter } },
        },
        title: {
          run: { font: S.font.heading, size: S.size.title, bold: true, color: '000000' },
          paragraph: { alignment: AlignmentType.CENTER, spacing: { after: S.headingAfter * 2 } },
        },
        heading1: {
          run: { font: S.font.heading, size: S.size.heading, bold: true, color: '000000' },
          paragraph: { spacing: { before: S.headingBefore, after: S.headingAfter } },
        },
        heading2: {
          run: { font: S.font.heading, size: S.size.subheading, bold: true, color: '000000' },
          paragraph: { spacing: { before: S.headingAfter, after: S.paragraphAfter } },
        },
      },
    },
    sections: [{ properties: { page: { margin: S.page.margin } }, children }],
  });
}

export async function renderLessonPlanDocx(plan: LessonPlan): Promise<Buffer> {
  return Packer.toBuffer(buildLessonPlanDocument(plan));
}
