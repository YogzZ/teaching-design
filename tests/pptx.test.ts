import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/main.ts';
import { runDeck } from '../src/cli/deck.ts';
import { FakeProvider } from '../src/llm/fake.ts';
import { assembleDeckPlan } from '../src/pipeline/deck-plan.ts';
import { renderDeckPptx } from '../src/render/pptx/deck.ts';
import { loadTemplate } from '../src/render/pptx/template.ts';
import { parseSlides, type DeckPlan } from '../src/schema/deck-plan.ts';
import { parseLessonPlan } from '../src/schema/lesson-plan.ts';
import { captureIo, fixturePath, loadFixture } from './helpers.ts';

type Json = any; // 测试里按结构随意改样例

const template = await loadTemplate('default');
const slidesText = () => JSON.stringify(loadFixture('buoyancy.slides.json'));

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
  const text = (s: string) => [...s.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('');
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
    // 讲稿不上屏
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

  it('图片槽位画占位框', async () => {
    const pptx = inspect(await renderDeckPptx(sampleDeck(), template));
    expect(pptx.slideText[5]).toContain('此处放置：浸没在水中的立方体受力示意图');
    expect(pptx.slideXml[5]).toContain('prstDash val="dash"');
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
    // 第 5 页（explain）有 3 条 points，不应有第 4 个空 buChar
    expect(pptx.slideXml[4]?.match(/<a:buChar /g)).toHaveLength(3);
    // 第 8 页（exercise）options 配置了 bullet: false，不应有 buChar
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
});

describe('td deck → td pptx（假 provider 端到端）', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'td-deck-'));

  function setup() {
    const d = dir();
    const planPath = join(d, 'lesson-plan.json');
    writeFileSync(planPath, readFileSync(fixturePath('buoyancy.lesson-plan.json')));
    return { d, planPath, deckPath: join(d, 'deck-plan.json'), pptxPath: join(d, 'deck.pptx') };
  }

  it('教案 → 页计划 → PPT：页数、版式、备注正确', async () => {
    const { planPath, deckPath, pptxPath } = setup();
    const provider = new FakeProvider([slidesText()]);
    const io = captureIo();
    expect(await runDeck([planPath], io, { provider })).toBe(0);
    expect(io.stdout).toContain('已生成页计划');
    expect(io.stdout).toContain('9 页');

    const deck = JSON.parse(readFileSync(deckPath, 'utf8'));
    expect(deck.template).toBe('default');
    expect(deck.lessonTitle).toBe('浮力');
    expect(deck.slides.map((s: Json) => s.layout)).toEqual([
      'cover',
      'scenario',
      'objectives',
      'steps',
      'explain',
      'image-text',
      'compare',
      'exercise',
      'summary',
    ]);

    // 提示词里有教案和版式说明
    const [system, user] = provider.requests[0]?.messages.map((m) => m.content) ?? [];
    expect(system).toContain('### `vocabulary`：生词');
    expect(user).toContain('"title": "浮力"');

    const out = captureIo();
    expect(await main(['pptx', deckPath], out)).toBe(0);
    expect(out.stdout).toContain('9 页');
    const pptx = inspect(readFileSync(pptxPath));
    expect(pptx.slideXml).toHaveLength(9);
    expect(pptx.notesText.every((n) => n.length > 0)).toBe(true);
  });

  it('违反规则时带着错误重试', async () => {
    const { planPath } = setup();
    const bad = loadFixture('buoyancy.slides.json') as Json;
    bad.slides.splice(6, 1); // 删掉环节 P4 唯一的一页
    const provider = new FakeProvider([JSON.stringify(bad), slidesText()]);
    const io = captureIo();
    expect(await runDeck([planPath], io, { provider })).toBe(0);
    expect(io.stderr).toContain('环节 P4"探究浮力大小的影响因素"没有任何页面');
    expect(provider.requests[1]?.messages[3]?.content).toContain('没有任何页面');
  });

  it('始终失败时返回 1，不写 deck-plan.json', async () => {
    const { planPath, deckPath, d } = setup();
    const provider = new FakeProvider(['{"slides": []}']);
    const io = captureIo();
    expect(await runDeck([planPath, '--max-attempts', '1'], io, { provider })).toBe(1);
    expect(io.stderr).toContain(join(d, 'attempts'));
    expect(() => readFileSync(deckPath)).toThrow();
  });

  it('不覆盖已有的 deck-plan.json，除非加 --force', async () => {
    const { planPath, deckPath } = setup();
    writeFileSync(deckPath, '{"老师改过": true}');
    const provider = new FakeProvider([slidesText()]);
    expect(await runDeck([planPath], captureIo(), { provider })).toBe(2);
    expect(provider.requests).toHaveLength(0);
    expect(await runDeck([planPath, '--force'], captureIo(), { provider })).toBe(0);
  });

  it('教案结构不合法、模板不存在时不调用模型', async () => {
    const { d, planPath } = setup();
    const bad = join(d, 'bad.json');
    writeFileSync(bad, '{"meta":{}}');
    const provider = new FakeProvider([]);
    expect(await runDeck([bad], captureIo(), { provider })).toBe(1);
    expect(await runDeck([planPath, '-t', 'nope'], captureIo(), { provider })).toBe(2);
    expect(provider.requests).toHaveLength(0);
  });

  it('td pptx：手改后超出容量报错，不缩小字号', async () => {
    const { deckPath } = setup();
    const deck: Json = sampleDeck();
    deck.slides[4].slots.title = '这是一个被老师手动改得非常非常长的页面标题';
    writeFileSync(deckPath, JSON.stringify(deck));
    const io = captureIo();
    expect(await main(['pptx', deckPath], io)).toBe(1);
    expect(io.stderr).toContain('超过上限 20 字');
  });

  it('td pptx：-o 自动创建不存在的父目录', async () => {
    const { d, deckPath } = setup();
    writeFileSync(deckPath, JSON.stringify(sampleDeck()));
    const nested = join(d, 'nested', 'out.pptx');
    expect(await main(['pptx', deckPath, '-o', nested], captureIo())).toBe(0);
    expect(readFileSync(nested).subarray(0, 2).toString()).toBe('PK');
  });

  it('td pptx：参数和文件错误', async () => {
    const { d, deckPath } = setup();
    writeFileSync(deckPath, JSON.stringify(sampleDeck()));
    expect(await main(['pptx'], captureIo())).toBe(2);
    expect(await main(['pptx', join(d, 'missing.json')], captureIo())).toBe(2);
    expect(await main(['pptx', deckPath, '-o', join(d, 'x.ppt')], captureIo())).toBe(2);
    writeFileSync(deckPath, JSON.stringify({ ...sampleDeck(), template: 'nope' }));
    expect(await main(['pptx', deckPath], captureIo())).toBe(2);
  });
});
