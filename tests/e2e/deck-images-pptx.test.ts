import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { runDeck, runImages, runPptx } from '../../src/cli/deck.ts';
import { FakeImageProvider } from '../../src/image/index.ts';
import { FakeProvider } from '../../src/llm/fake.ts';
import { assembleDeckPlan } from '../../src/pipeline/deck-plan.ts';
import { loadTemplate } from '../../src/render/pptx/template.ts';
import { parseSlides, type DeckPlan } from '../../src/schema/deck-plan.ts';
import { parseLessonPlan } from '../../src/schema/lesson-plan.ts';
import { captureIo, fixturePath, loadFixture } from '../helpers.ts';

type Json = Record<string, any>;

const template = await loadTemplate('default');
const slidesText = () => JSON.stringify(loadFixture('buoyancy.slides.json'));

function sampleDeck(edit: (s: Json) => void = () => undefined): DeckPlan {
  const plan = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
  const raw = loadFixture('buoyancy.slides.json') as Json;
  edit(raw);
  const slides = parseSlides(template, raw);
  if (!plan.ok || !slides.ok) throw new Error('fixture');
  return assembleDeckPlan(plan.value, template, slides.value.slides);
}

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
    slideText: slides.map((s) => text(xml(s))),
    notesText: notes.map((n) => text(xml(n))),
  };
}

function setup() {
  const d = mkdtempSync(join(tmpdir(), 'td-deck-e2e-'));
  const planPath = join(d, 'lesson-plan.json');
  writeFileSync(planPath, readFileSync(fixturePath('buoyancy.lesson-plan.json')));
  return { d, planPath, deckPath: join(d, 'deck-plan.json'), pptxPath: join(d, 'deck.pptx') };
}

describe('td deck → td images → td pptx（假 provider 端到端）', () => {
  it('教案 → 页计划 → PPT（--no-images）：页数、版式、备注与提示词正确', async () => {
    const { d, planPath, deckPath, pptxPath } = setup();
    const provider = new FakeProvider([slidesText()]);
    const io = captureIo();
    expect(await runDeck([planPath], io, { provider, cwd: d })).toBe(0);
    expect(io.stdout).toContain('已生成页计划');
    expect(io.stdout).toContain('9 页');

    const deck = JSON.parse(readFileSync(deckPath, 'utf8')) as DeckPlan;
    expect(deck.template).toBe('default');
    expect(deck.lessonTitle).toBe('浮力');
    expect(deck.slides.map((s) => s.layout)).toEqual([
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

    const [system, user] = provider.requests[0]?.messages.map((m) => m.content) ?? [];
    expect(system).toContain('### `vocabulary`：生词');
    expect(user).toContain('"title": "浮力"');

    const out = captureIo();
    expect(await runPptx([deckPath, '--no-images'], out, d)).toBe(0);
    expect(out.stdout).toContain('9 页');
    const pptx = inspect(readFileSync(pptxPath));
    expect(pptx.slideXml).toHaveLength(9);
    expect(pptx.notesText.every((n) => n.length > 0)).toBe(true);
    expect(pptx.slideText[5]).toContain('此处放置：');
  });

  it('td images 独立准备图片后 td pptx 离线嵌入 PNG', async () => {
    const { d, deckPath, pptxPath } = setup();
    const deck = sampleDeck((raw) => {
      raw.slides[5].slots.image = {
        kind: 'generate',
        caption: '浮力示意',
        prompt: 'Buoyancy educational diagram',
        aspectRatio: '4:3',
      };
    });
    writeFileSync(deckPath, JSON.stringify(deck, null, 2));

    const imgProvider = new FakeImageProvider();
    const ioImg = captureIo();
    expect(await runImages([deckPath], ioImg, { imageProvider: imgProvider, cwd: d })).toBe(0);
    expect(ioImg.stdout).toContain('AI 生成 1 张');

    const ioPptx = captureIo();
    expect(await runPptx([deckPath], ioPptx, d)).toBe(0);
    const pptx = inspect(readFileSync(pptxPath));
    expect(Object.keys(pptx.files).some((k) => /^ppt\/media\/.+\.png$/.test(k))).toBe(true);
  });

  it('违反规则时带着错误重试；始终失败时不写 deck-plan.json', async () => {
    const { d, planPath } = setup();
    const bad = loadFixture('buoyancy.slides.json') as Json;
    bad.slides.splice(6, 1);
    const provider = new FakeProvider([JSON.stringify(bad), slidesText()]);
    const io = captureIo();
    expect(await runDeck([planPath], io, { provider, cwd: d })).toBe(0);
    expect(io.stderr).toContain('环节 P4"探究浮力大小的影响因素"没有任何页面');
    expect(provider.requests[1]?.messages[3]?.content).toContain('没有任何页面');

    const { d: dPatch, planPath: planPatch, deckPath: deckPatch } = setup();
    const oneBadSlide = loadFixture('buoyancy.slides.json') as Json;
    oneBadSlide.slides[4].slots.points[0] = '换行第一行\n换行第二行';
    const fixedSlide4 = structuredClone((loadFixture('buoyancy.slides.json') as Json).slides[4]);
    const patchProvider = new FakeProvider([
      JSON.stringify(oneBadSlide),
      JSON.stringify({ patches: [{ index: 4, slide: fixedSlide4 }] }),
    ]);
    const patchIo = captureIo();
    expect(await runDeck([planPatch], patchIo, { provider: patchProvider, cwd: dPatch })).toBe(0);
    expect(patchProvider.requests).toHaveLength(2);
    const retryMsg = patchProvider.requests[1]?.messages[2]?.content ?? '';
    expect(retryMsg).toContain('"index": 4');
    expect(retryMsg).not.toContain('"index": 0');
    const patchedDeck = JSON.parse(readFileSync(deckPatch, 'utf8')) as DeckPlan;
    expect(patchedDeck.slides).toHaveLength(9);

    const { d: d2, planPath: plan2, deckPath: deck2 } = setup();
    const failIo = captureIo();
    expect(
      await runDeck([plan2, '--max-attempts', '1'], failIo, {
        provider: new FakeProvider(['{"slides": []}']),
        cwd: d2,
      }),
    ).toBe(1);
    expect(failIo.stderr).toContain(join(d2, 'attempts'));
    expect(() => readFileSync(deck2)).toThrow();
  });

  it('不覆盖已有的 deck-plan.json，除非加 --force；非法前置条件不调用模型', async () => {
    const { d, planPath, deckPath } = setup();
    writeFileSync(deckPath, '{"老师改过": true}');
    const provider = new FakeProvider([slidesText()]);
    expect(await runDeck([planPath], captureIo(), { provider, cwd: d })).toBe(2);
    expect(provider.requests).toHaveLength(0);
    expect(await runDeck([planPath, '--force'], captureIo(), { provider, cwd: d })).toBe(0);

    const bad = join(d, 'bad.json');
    writeFileSync(bad, '{"meta":{}}');
    const unused = new FakeProvider([]);
    expect(await runDeck([bad], captureIo(), { provider: unused, cwd: d })).toBe(1);
    expect(await runDeck([planPath, '-t', 'nope'], captureIo(), { provider: unused, cwd: d })).toBe(
      2,
    );
    expect(unused.requests).toHaveLength(0);
  });

  it('td pptx：手改后超出容量报错；-o 创建父目录；参数和文件错误', async () => {
    const { d, deckPath } = setup();
    const over = sampleDeck();
    (over.slides[4]!.slots as Json).title = '这是一个被老师手动改得非常非常长的页面标题超过字数';
    writeFileSync(deckPath, JSON.stringify(over));
    const io = captureIo();
    expect(await runPptx([deckPath, '--no-images'], io, d)).toBe(1);
    expect(io.stderr).toContain('超过上限 20 字（弹性上限 22 字）');

    writeFileSync(deckPath, JSON.stringify(sampleDeck()));
    const nested = join(d, 'nested', 'out.pptx');
    expect(await runPptx([deckPath, '--no-images', '-o', nested], captureIo(), d)).toBe(0);
    expect(readFileSync(nested).subarray(0, 2).toString()).toBe('PK');

    expect(await runPptx([], captureIo(), d)).toBe(2);
    expect(await runPptx([join(d, 'missing.json'), '--no-images'], captureIo(), d)).toBe(2);
    expect(await runPptx([deckPath, '--no-images', '-o', join(d, 'x.ppt')], captureIo(), d)).toBe(
      2,
    );
    writeFileSync(deckPath, JSON.stringify({ ...sampleDeck(), template: 'nope' }));
    expect(await runPptx([deckPath, '--no-images'], captureIo(), d)).toBe(2);
  });
});
