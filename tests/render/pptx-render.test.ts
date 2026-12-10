import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { FakeImageProvider, makeTestPng } from '../../src/image/index.ts';
import { materializeDeckImages } from '../../src/pipeline/deck-images.ts';
import { assembleDeckPlan } from '../../src/pipeline/deck-plan.ts';
import { auditPptxBuffer } from '../../src/render/pptx/audit.ts';
import { renderDeckPptx } from '../../src/render/pptx/deck.ts';
import { loadTemplate } from '../../src/render/pptx/template.ts';
import { contrastRatio, THEME_PRESET_IDS, THEME_PRESETS } from '../../src/render/pptx/themes.ts';
import { checkSlides, parseSlides, type DeckPlan } from '../../src/schema/deck-plan.ts';
import { parseLessonPlan } from '../../src/schema/lesson-plan.ts';
import { loadFixture } from '../helpers.ts';

type Json = any; // 测试里按结构随意改样例

const template = await loadTemplate('default');

function sampleDeck(edit: (s: Json) => void = () => undefined): DeckPlan {
  const plan = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
  const raw = loadFixture('buoyancy.slides.json');
  edit(raw);
  const slides = parseSlides(template, raw);
  if (!plan.ok || !slides.ok) throw new Error('fixture');
  return assembleDeckPlan(plan.value, template, slides.value.slides);
}

/** 解开 .pptx：每页的文字、每页备注的文字。 */
function inspect(buffer: Uint8Array) {
  const files = unzipSync(buffer);
  const xml = (name: string) => strFromU8(files[name] ?? new Uint8Array());
  const text = (s: string) =>
    [...s.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('');
  const numbered = (re: RegExp) =>
    Object.keys(files)
      .filter((f) => re.test(f))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]));
  const slides = numbered(/^ppt\/slides\/slide\d+\.xml$/);
  const notes = numbered(/^ppt\/notesSlides\/notesSlide\d+\.xml$/);
  return {
    files,
    slideXml: slides.map(xml),
    slideText: slides.map((f) => text(xml(f))),
    notesText: notes.map((f) => text(xml(f))),
  };
}

describe('页计划渲染为 PPT', () => {
  it('页数、备注数与页计划一致', async () => {
    const deck = sampleDeck();
    const pptx = inspect(await renderDeckPptx(deck, template));
    expect(pptx.slideXml).toHaveLength(deck.slides.length);
    expect(pptx.notesText).toHaveLength(deck.slides.length);
    expect(Object.keys(pptx.files)).toEqual(
      expect.arrayContaining(['[Content_Types].xml', 'ppt/presentation.xml']),
    );
  });

  it('槽位内容上屏，讲稿进备注', async () => {
    const deck = sampleDeck();
    const pptx = inspect(await renderDeckPptx(deck, template));
    expect(pptx.slideText[0]).toContain('浮力');
    expect(pptx.slideText[1]).toContain('沉在水底的石块，受到浮力了吗？');
    expect(pptx.slideText[4]).toContain('称重法：F浮 = G − F示');
    expect(pptx.slideText[1]).not.toContain('先不急着回答');
    expect(pptx.notesText[1]).toContain('先不急着回答');
  });

  it('备注带环节和目标；练习答案只进备注', async () => {
    const pptx = inspect(await renderDeckPptx(sampleDeck(), template));
    expect(pptx.notesText[3]).toContain('【称重法测浮力｜10 分钟｜目标1】');
    expect(pptx.notesText[7]).toContain('【参考答案与解析】');
    expect(pptx.notesText[7]).toContain('它下沉是因为浮力小于重力');
    expect(pptx.slideText[7]).not.toContain('它下沉是因为浮力小于重力');
    expect(pptx.slideText[7]).toContain('A. 受浮力');
  });

  it('图片槽位支持虚线占位框与真实位图等比居中嵌入（无负值 srcRect）', async () => {
    const deck = sampleDeck();
    const placeholderPptx = inspect(await renderDeckPptx(deck, template));
    expect(placeholderPptx.slideText[5]).toContain('此处放置：浸没在水中的立方体受力示意图');
    expect(placeholderPptx.slideXml[5]).toContain('prstDash val="dash"');

    const dir = mkdtempSync(join(tmpdir(), 'td-pptx-img-'));
    const materialized = await materializeDeckImages({
      deck,
      template,
      deckDir: dir,
      mode: 'full',
      imageProvider: new FakeImageProvider(),
    });
    const withImage = inspect(
      await renderDeckPptx(deck, template, { images: materialized.images }),
    );
    expect(Object.keys(withImage.files).some((k) => /^ppt\/media\/.+\.png$/.test(k))).toBe(true);
    const slide6Xml = withImage.slideXml[5] ?? '';
    expect(slide6Xml).toContain('<p:pic>');
    expect(slide6Xml).not.toContain('srcRect');
    expect(slide6Xml).not.toContain('此处放置：');

    const wideDeck = sampleDeck((s) => {
      s.slides[5].slots.image = { kind: 'local', caption: '宽图', src: 'wide.png' };
    });
    writeFileSync(join(dir, 'wide.png'), makeTestPng(160, 90));
    const wideMat = await materializeDeckImages({
      deck: wideDeck,
      template,
      deckDir: dir,
      mode: 'offline',
    });
    const widePptx = inspect(await renderDeckPptx(wideDeck, template, { images: wideMat.images }));
    const picMatch = (widePptx.slideXml[5] ?? '').match(/<p:pic>[\s\S]*?<\/p:pic>/)?.[0] ?? '';
    const cx = Number(/cx="(\d+)"/.exec(picMatch)?.[1] ?? 0);
    const cy = Number(/cy="(\d+)"/.exec(picMatch)?.[1] ?? 0);
    expect(cx / cy).toBeCloseTo(16 / 9, 2);
  });

  it('生词页渲染为表格，行数 = 生词数 + 表头，且使用磅级内边距', async () => {
    const deck = sampleDeck((s) =>
      s.slides.splice(5, 0, {
        layout: 'vocabulary',
        phaseId: 'P2',
        objectiveIds: ['O1'],
        slots: {
          title: '本课词语',
          words: [
            { term: '浮力', reading: 'fú lì', gloss: '液体向上托物体的力' },
            { term: '浸没', gloss: '完全浸入液体中' },
          ],
        },
        notes: '先读一读这两个词。',
      }),
    );
    const pptx = inspect(await renderDeckPptx(deck, template));
    const xml = pptx.slideXml[5] ?? '';
    expect(xml).toContain('<a:tbl>');
    expect(xml.match(/<a:tr /g)).toHaveLength(3);
    expect(xml).toContain('marL="91440"');
    expect(pptx.slideText[5]).toContain('词语读音释义浮力fú lì');
  });

  it('列表末项不生成多余空项目符号；选择题选项不加项目符号', async () => {
    const deck = sampleDeck();
    const pptx = inspect(await renderDeckPptx(deck, template));
    expect(pptx.slideXml[4]?.match(/<a:buChar /g)).toHaveLength(3);
    expect(pptx.slideXml[7]).not.toContain('<a:buChar ');
  });

  it('文字里的特殊字符被转义', async () => {
    const deck = sampleDeck((s) => (s.slides[4].slots.points[0] = 'F浮 < G & F浮 > 0'));
    const pptx = inspect(await renderDeckPptx(deck, template));
    expect(pptx.slideXml[4]).toContain('F浮 &lt; G &amp; F浮 &gt; 0');
  });

  it('行内 LaTeX 在文本框、列表和表格中转为 PPT 原生 OMML，讲稿备注转为易读纯文本', async () => {
    const deck = sampleDeck((s) => {
      s.slides[4].slots.title = '原理：$v = \\frac{s}{t}$';
      s.slides[4].slots.points[0] =
        '阿基米德：$F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}$';
      s.slides[4].slots.points[1] = '下沉条件：$F_{\\text{浮}} < G$';
      s.slides[4].notes =
        '提示学生记忆公式 $F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}$。';
      s.slides.splice(5, 0, {
        layout: 'vocabulary',
        phaseId: 'P2',
        objectiveIds: ['O1'],
        slots: {
          title: '公式表',
          words: [{ term: '$E_k = \\frac{1}{2} m v^2$', gloss: '动能' }],
        },
        notes: '回顾 $E_k = \\frac{1}{2} m v^2$。',
      });
    });
    const pptx = inspect(await renderDeckPptx(deck, template));
    const slide4 = pptx.slideXml[4] ?? '';
    expect(slide4).toContain('<mc:AlternateContent>');
    expect(slide4).toContain('<mc:Choice Requires="a14"><a14:m><m:oMath');
    expect(slide4).toContain('&lt;G');
    expect(slide4).toContain('Cambria Math');
    expect(slide4).toContain(
      'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
    );
    expect(slide4).toContain('xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"');
    expect(slide4).toContain(
      'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"',
    );
    expect(slide4).not.toContain('xmlns:w=');
    expect(slide4).not.toContain('<w:rPr');
    expect(slide4).toContain('v = s/t');
    expect(slide4).toContain('F浮 = ρ液 g V排');

    const slide5 = pptx.slideXml[5] ?? '';
    expect(slide5).toContain('<mc:AlternateContent>');
    expect(slide5).toContain('<m:f>');
    expect(pptx.notesText[4]).toContain('F浮 = ρ液 g V排');
    expect(pptx.notesText[4]).not.toContain('\\rho');
    expect(pptx.notesText[5]).toContain('Ek = 1/2 m v^2');
  });

  it('code-compare 保留等宽字体与缩进，passage 正常渲染，母版无多余装饰色条', async () => {
    const deck = sampleDeck((s) => {
      s.slides.splice(
        5,
        0,
        {
          layout: 'code-compare',
          phaseId: 'P2',
          objectiveIds: ['O1'],
          slots: {
            title: '对比两段代码的缩进差异',
            leftTitle: '甲：全缩进',
            leftCode: 'for i in range(3):\n    stamp()\n    forward(30)',
            rightTitle: '乙：末尾对齐',
            rightCode: 'for i in range(3):\n    stamp()\nforward(30)',
          },
          notes: '注意第三行缩进。',
        },
        {
          layout: 'passage',
          phaseId: 'P2',
          objectiveIds: ['O1'],
          slots: {
            title: '阅读材料并圈出关键词',
            body: '甲：周末去哪儿？\n乙：去公园散步。',
            prompt: '找出表达计划的句式',
          },
          notes: '默读一遍。',
        },
      );
    });
    const pptx = inspect(await renderDeckPptx(deck, template));
    const codeSlide = pptx.slideXml[5] ?? '';
    expect(codeSlide).toContain('Courier New');
    expect(codeSlide).toContain('    stamp()');
    expect(pptx.slideText[6]).toContain('甲：周末去哪儿？');

    const layoutByName = (masterName: string) =>
      Object.entries(pptx.files)
        .filter(([k]) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(k))
        .map(([, v]) => strFromU8(v))
        .find((xml) => xml.includes(`name="${masterName}"`)) ?? '';
    const coverMaster = layoutByName('TD_COVER');
    const contentMaster = layoutByName('TD_CONTENT');
    const closingMaster = layoutByName('TD_CLOSING');
    expect(coverMaster).not.toContain('B34F0B');
    expect(contentMaster).not.toContain('<a:ln');
    expect(closingMaster).toContain('<a:schemeClr val="accent1"/>');
    expect(closingMaster).toContain('<a:schemeClr val="bg1"/>');
  });

  it('10% 软弹性超限时字号自动下浮 1–2pt 且不低于 16pt', async () => {
    const deck = sampleDeck((s) => {
      // explain points 安全上限 30，baseFontSize 24；33 字超出 10% -> 下浮 2pt 至 22pt (sz="2200")
      s.slides[4].slots.points[0] =
        '称重法：物体在空气中重力减去它浸在液体中时弹簧测力计的读数示数啊';
      // steps.steps 安全上限 24，baseFontSize 24；25 字超出 ~4.2% -> 下浮 1pt 至 23pt (sz="2300")
      s.slides[3].slots.steps[0] = '先把弹簧测力计调零，再竖直挂好铝块准备记录初始读数';
    });
    const pptx = inspect(await renderDeckPptx(deck, template));
    expect(pptx.slideXml[4]).toContain('sz="2200"');
    expect(pptx.slideXml[3]).toContain('sz="2300"');

    // code-compare baseFontSize=16；10% 内超限仍守住 16pt 下限 (sz="1600")
    const codeDeck = sampleDeck((s) => {
      s.slides.splice(5, 0, {
        layout: 'code-compare',
        phaseId: 'P2',
        objectiveIds: ['O1'],
        slots: {
          title: '代码字号下限验证',
          leftTitle: '甲',
          leftCode: 'x = 1\n'.repeat(55) + 'y = 2',
          rightTitle: '乙',
          rightCode: 'z = 3',
        },
        notes: '检查 16pt 下限。',
      });
    });
    const codePptx = inspect(await renderDeckPptx(codeDeck, template));
    expect(codePptx.slideXml[5]).toContain('sz="1600"');
    expect(codePptx.slideXml[5]).not.toContain('sz="1400"');
    expect(codePptx.slideXml[5]).not.toContain('sz="1500"');
  });

  it('所有主题预设满足 WCAG AA 对比度，并写入 OOXML 主题、分节、isTextBox 与空白保留', async () => {
    for (const [id, preset] of Object.entries(THEME_PRESETS)) {
      const c = preset.colors;
      expect(contrastRatio(c.white, c.primary), `${id}: white/primary`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.text, c.white), `${id}: text/white`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.text, c.light), `${id}: text/light`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.muted, c.white), `${id}: muted/white`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.accent, c.white), `${id}: accent/white`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.accent, c.light), `${id}: accent/light`).toBeGreaterThanOrEqual(4.5);
    }

    const deck = sampleDeck((s) => {
      s.slides.splice(5, 0, {
        layout: 'code-compare',
        phaseId: 'P2',
        objectiveIds: ['O1'],
        slots: {
          title: '缩进保留',
          leftTitle: '左栏',
          leftCode: 'if True:\n    stamp()',
          rightTitle: '右栏',
          rightCode: 'if True:\nstamp()',
        },
        notes: '检查缩进属性。',
      });
    });
    deck.themePreset = 'elementary';
    const buffer = await renderDeckPptx(deck, template);
    expect(auditPptxBuffer(buffer)).toEqual([]);

    const pptx = inspect(buffer);
    const presentationXml = strFromU8(pptx.files['ppt/presentation.xml'] ?? new Uint8Array());
    for (const phase of deck.phases) {
      expect(presentationXml).toContain(
        `name="${phase.name}（${String(phase.durationMinutes)} 分钟）"`,
      );
    }
    const themeXml = strFromU8(pptx.files['ppt/theme/theme1.xml'] ?? new Uint8Array());
    expect(themeXml).toContain('0F4C81');
    expect(themeXml).toContain('C2410C');
    expect(pptx.slideXml[1]).toContain('txBox="1"');
    expect(pptx.slideXml[1]).toContain('<a:schemeClr val="accent1"/>');
    expect(pptx.slideXml[5]).toContain('<a:t xml:space="preserve">    stamp()</a:t>');
  });

  it('原生图表与大图版式正常渲染并修复 crossesAt，auditPptxBuffer 检出残留标记', async () => {
    const deck = sampleDeck((s) => {
      s.slides.splice(
        5,
        0,
        {
          layout: 'full-image',
          phaseId: 'P2',
          objectiveIds: ['O1'],
          slots: {
            title: '实验室阿基米德场景全览',
            image: { kind: 'placeholder', caption: '浸没实验装置全景图' },
            caption: '重点关注弹簧测力计读数变化',
          },
          notes: '大图导览。',
        },
        {
          layout: 'chart',
          phaseId: 'P3',
          objectiveIds: ['O1'],
          slots: {
            title: '各阶段浮力测量折线趋势',
            chart: {
              chartType: 'line',
              categories: ['入水 1cm', '入水 3cm', '浸没 5cm', '深水 8cm'],
              series: [
                { name: '实测浮力', values: [0.3, 0.7, 1.0, 1.0] },
                { name: '理论估算', values: [0.3, 0.7, 1.0, 1.0] },
              ],
              unit: 'N',
            },
            points: ['完全浸没前读数上升', '完全浸没后读数保持不变'],
          },
          notes: '引导读折线图。',
        },
        {
          layout: 'chart',
          phaseId: 'P3',
          objectiveIds: ['O1'],
          slots: {
            title: '班级实验误差来源占比',
            chart: {
              chartType: 'pie',
              categories: ['读数偏读', '擦干未净', '器壁碰触'],
              series: [{ name: '占比', values: [50, 30, 20] }],
              unit: '%',
            },
          },
          notes: '分析实验误差构成。',
        },
      );
    });
    const buffer = await renderDeckPptx(deck, template);
    expect(auditPptxBuffer(buffer)).toEqual([]);

    const pptx = inspect(buffer);
    expect(pptx.slideText[5]).toContain('此处放置：浸没实验装置全景图');
    expect(pptx.slideText[5]).toContain('重点关注弹簧测力计读数变化');
    const chartXmls = Object.keys(pptx.files)
      .filter((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k))
      .sort((a, b) => Number(/(\d+)/.exec(a)?.[1]) - Number(/(\d+)/.exec(b)?.[1]))
      .map((k) => strFromU8(pptx.files[k] ?? new Uint8Array()));
    expect(chartXmls).toHaveLength(2);
    expect(chartXmls[0]).toContain('<c:lineChart>');
    expect(chartXmls[0]).not.toContain('<c:crossesAt');
    expect(chartXmls[1]).toContain('<c:pieChart>');

    // auditPptxBuffer 检出残留标记
    const badDeck = sampleDeck((s) => {
      s.slides[1].slots.title = 'TODO 需要补充 \\frac{1}{2}';
    });
    const badBuf = await renderDeckPptx(badDeck, template);
    const badIssues = auditPptxBuffer(badBuf);
    expect(badIssues.some((i) => i.message.includes('未替换的占位符'))).toBe(true);
    expect(badIssues.some((i) => i.message.includes('未转换的公式标记'))).toBe(true);
  });

  describe('全量版式 × 4 主题预设全量渲染矩阵', () => {
    it.each(THEME_PRESET_IDS)(
      '%s：全量版式含 3 类图表渲染合法且 theme1.xml 与 audit 全部通过',
      async (preset) => {
        const plan = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
        const raw = loadFixture('buoyancy.slides.json') as Json;
        if (!plan.ok) throw new Error('fixture');

        const p2Extras = [
          {
            layout: 'vocabulary',
            phaseId: 'P2',
            objectiveIds: ['O1'],
            slots: {
              title: '核心物理术语表',
              words: [{ term: '浮力', reading: 'F浮', gloss: '液体对物体的托力' }],
            },
            notes: '对照术语。',
          },
          {
            layout: 'pattern',
            phaseId: 'P2',
            objectiveIds: ['O1'],
            slots: {
              title: '称重法表达式句型',
              pattern: 'F浮 = G − F示',
              explanation: '空气重力减水中拉力',
              examples: ['若 G = 5N，F示 = 3N，则 F浮 = 2N'],
            },
            notes: '梳理公式句型。',
          },
          {
            layout: 'passage',
            phaseId: 'P2',
            objectiveIds: ['O1'],
            slots: {
              title: '阅读阿基米德实验短文',
              body: '甲：铝块入水后示数变小。\n乙：说明水给了它向上的力。',
              prompt: '划出体现向上的力的句子',
            },
            notes: '学生默读片段。',
          },
          {
            layout: 'code-compare',
            phaseId: 'P2',
            objectiveIds: ['O1'],
            slots: {
              title: '实验脚本缩进正误对照',
              leftTitle: '正确缩进',
              leftCode: 'for x in [1, 2]:\n    print(x)',
              rightTitle: '缺少缩进',
              rightCode: 'for x in [1, 2]:\nprint(x)',
            },
            notes: '提醒代码块格式。',
          },
          {
            layout: 'full-image',
            phaseId: 'P2',
            objectiveIds: ['O1'],
            slots: {
              title: '装置全景大图观察',
              image: { kind: 'placeholder', caption: '浸没深度对比示意图' },
              caption: '观察液面高度差',
            },
            notes: '引导学生看大图。',
          },
          {
            layout: 'chart',
            phaseId: 'P2',
            objectiveIds: ['O1'],
            slots: {
              title: '不同物体浸没浮力柱状图',
              chart: {
                chartType: 'bar',
                categories: ['木块', '铝块', '铁块'],
                series: [{ name: '浮力', values: [0.5, 1.0, 1.0] }],
                unit: 'N',
              },
              points: ['同体积浸没时铝块与铁块浮力相同'],
            },
            notes: '柱状图对比。',
          },
          {
            layout: 'chart',
            phaseId: 'P2',
            objectiveIds: ['O1'],
            slots: {
              title: '浸入深度变化折线图',
              chart: {
                chartType: 'line',
                categories: ['2cm', '4cm', '6cm'],
                series: [{ name: '测得浮力', values: [0.4, 0.8, 0.8] }],
                unit: 'N',
              },
            },
            notes: '折线图趋势。',
          },
          {
            layout: 'chart',
            phaseId: 'P2',
            objectiveIds: ['O1'],
            slots: {
              title: '课堂讨论耗时饼图',
              chart: {
                chartType: 'pie',
                categories: ['猜想', '实验', '汇报'],
                series: [{ name: '时长占比', values: [25, 50, 25] }],
                unit: '%',
              },
            },
            notes: '饼图分布。',
          },
        ];
        // 插在已有 P2 幻灯片（索引 2）后、P3（索引 3）前，严格保持 phaseId 单调递增
        raw.slides.splice(3, 0, ...p2Extras);

        const parsed = parseSlides(template, raw);
        expect(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.issues)).toBe(true);
        if (!parsed.ok) return;

        expect(
          checkSlides(
            parsed.value.slides,
            template,
            plan.value.phases,
            plan.value.objectives.map((o) => o.id),
          ),
        ).toEqual([]);

        const deck = assembleDeckPlan(plan.value, template, parsed.value.slides);
        deck.themePreset = preset;

        const usedLayouts = new Set(deck.slides.map((s) => s.layout));
        expect([...usedLayouts].sort()).toEqual(template.layouts.map((l) => l.id).sort());

        const buf = await renderDeckPptx(deck, template);
        expect(auditPptxBuffer(buf)).toEqual([]);

        const pptx = inspect(buf);
        const themeXml = strFromU8(pptx.files['ppt/theme/theme1.xml'] ?? new Uint8Array());
        for (const hex of Object.values(THEME_PRESETS[preset].colors)) {
          expect(themeXml).toContain(`val="${hex}"`);
        }

        const presXml = strFromU8(pptx.files['ppt/presentation.xml'] ?? new Uint8Array());
        for (const phase of deck.phases) {
          expect(presXml).toContain(
            `name="${phase.name}（${String(phase.durationMinutes)} 分钟）"`,
          );
        }

        const chartXmls = Object.keys(pptx.files)
          .filter((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k))
          .sort((a, b) => Number(/(\d+)/.exec(a)?.[1]) - Number(/(\d+)/.exec(b)?.[1]))
          .map((k) => strFromU8(pptx.files[k] ?? new Uint8Array()));
        expect(chartXmls).toHaveLength(3);
        expect(chartXmls[0]).toContain('<c:barChart>');
        expect(chartXmls[1]).toContain('<c:lineChart>');
        expect(chartXmls[2]).toContain('<c:pieChart>');
        for (const c of chartXmls) {
          expect(c).not.toContain('<c:crossesAt');
        }
      },
    );
  });

  it('auditPptxBuffer 检出幻灯片与讲稿备注中的大写普通拼音，放行小写与专有名词', async () => {
    const cleanDeck = sampleDeck((s) => {
      s.slides[0].slots.title = '爱好（àihào）';
      s.slides[0].notes = '北京（Běijīng）和我想画画。（wǒ xiǎng huà huà.）';
    });
    const cleanBuf = await renderDeckPptx(cleanDeck, template);
    expect(auditPptxBuffer(cleanBuf)).toEqual([]);

    const badDeck = sampleDeck((s) => {
      s.slides[0].slots.title = '爱好（Àihào）';
      s.slides[1].notes = '请跟读：我想滑冰。（Wǒ xiǎng huá bīng.）';
    });
    const badBuf = await renderDeckPptx(badDeck, template);
    const issues = auditPptxBuffer(badBuf);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          part: 'ppt/slides/slide1.xml',
          message: expect.stringContaining('Àihào'),
        }),
        expect.objectContaining({
          part: 'ppt/notesSlides/notesSlide2.xml',
          message: expect.stringContaining('Wǒ'),
        }),
      ]),
    );
  });
});
