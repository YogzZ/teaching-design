import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { runAll } from '../../src/cli/all.ts';
import { runDeck, runImages } from '../../src/cli/deck.ts';
import { runPlan } from '../../src/cli/plan.ts';
import { FakeImageProvider } from '../../src/image/index.ts';
import { FakeProvider } from '../../src/llm/fake.ts';
import { readRunRecord, sha256 } from '../../src/pipeline/run-record.ts';
import { captureIo, fixturePath, loadFixture } from '../helpers.ts';

type Json = Record<string, any>;

const planText = () => JSON.stringify(loadFixture('buoyancy.lesson-plan.json'));
const slidesText = () => JSON.stringify(loadFixture('buoyancy.slides.json'));
const readLog = (cwd: string) =>
  readFileSync(join(cwd, 'out', 'usage.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'td-all-e2e-'));
  cpSync(fixturePath('buoyancy'), join(dir, 'lesson'), { recursive: true });
  const out = join(dir, 'out');
  const files = {
    plan: join(out, 'lesson-plan.json'),
    docx: join(out, 'lesson-plan.docx'),
    deck: join(out, 'deck-plan.json'),
    pptx: join(out, 'deck.pptx'),
  };
  const run = async (provider: FakeProvider, ...extra: string[]) => {
    const io = captureIo();
    const code = await runAll(
      [join(dir, 'lesson', 'lesson.yml'), '-o', out, '--no-images', ...extra],
      io,
      { provider, cwd: dir },
    );
    return { code, ...io, calls: provider.requests.length };
  };
  return { dir, out, files, run };
}

const slideText = (pptx: string, n: number) => {
  const xml = strFromU8(
    unzipSync(readFileSync(pptx))[`ppt/slides/slide${String(n)}.xml`] ?? new Uint8Array(),
  );
  return [...xml.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('');
};

function editJson(path: string, edit: (j: Json) => void) {
  const json = JSON.parse(readFileSync(path, 'utf8')) as Json;
  edit(json);
  writeFileSync(path, JSON.stringify(json, null, 2) + '\n');
}

describe('td all（假 provider 端到端）', () => {
  it('首次运行与无改动重跑：记录 run.json，沿用时不需模型配置', async () => {
    const { dir, files, out, run } = setup();
    const r = await run(new FakeProvider([planText(), slidesText()]));
    expect(r.code).toBe(0);
    expect(r.calls).toBe(2);
    for (const f of Object.values(files)) expect(existsSync(f)).toBe(true);
    expect(r.stdout).toContain('教案：已生成');
    expect(r.stdout).toContain('页计划：已生成');
    expect(r.stdout).toContain('PPT：已导出');

    const record = await readRunRecord(out);
    expect(record.lessonPlan).toMatchObject({
      model: 'fake',
      method: 'core-literacy',
      attempts: 1,
    });
    expect(record.deckPlan).toMatchObject({ model: 'fake', template: 'default', attempts: 1 });
    expect(record.lessonPlan?.outputSha256).toBe(sha256(readFileSync(files.plan, 'utf8')));
    expect(record.deckPlan?.outputSha256).toBe(sha256(readFileSync(files.deck, 'utf8')));
    expect(readFileSync(join(out, 'run.json'), 'utf8')).not.toMatch(/apiKey|sk-/);
    expect(readFileSync(join(dir, 'out', 'usage.jsonl'), 'utf8')).not.toMatch(
      /apiKey|sk-|系统提示词/i,
    );
    const attemptsRoot = join(out, 'attempts');
    for (const stamp of readdirSync(attemptsRoot)) {
      for (const file of readdirSync(join(attemptsRoot, stamp))) {
        expect(readFileSync(join(attemptsRoot, stamp, file), 'utf8')).not.toMatch(/apiKey|sk-/);
      }
    }

    const io = captureIo();
    const code = await runAll([join(dir, 'lesson', 'lesson.yml'), '-o', out, '--no-images'], io, {
      env: {},
      cwd: dir,
    });
    expect(code).toBe(0);
    expect(io.stdout).toContain('教案：沿用');
    expect(io.stdout).toContain('页计划：沿用');
  });

  it('老师改教案、改页计划、双改冲突、缺记录与 --force', async () => {
    const { run, files, out } = setup();
    await run(new FakeProvider([planText(), slidesText()]));

    editJson(files.plan, (p) => (p.boardDesign = '浮力（老师改过）'));
    const p1 = new FakeProvider([slidesText()]);
    const r1 = await run(p1);
    expect(r1.code).toBe(0);
    expect(r1.calls).toBe(1);
    expect(p1.requests[0]?.messages[1]?.content).toContain('浮力（老师改过）');

    editJson(files.deck, (d) => (d.slides[1].slots.title = '老师改过的标题。'));
    const r2 = await run(new FakeProvider([]));
    expect(r2.code).toBe(0);
    expect(r2.calls).toBe(0);
    expect(slideText(files.pptx, 2)).toContain('老师改过的标题。');
    expect(r2.stderr).toContain('⚠ 页计划提示');
    expect(r2.stderr).toContain('末尾带句号');

    editJson(files.plan, (p) => (p.boardDesign = '再改'));
    editJson(files.deck, (d) => (d.slides[1].slots.title = '也改过'));
    const before = readFileSync(files.deck, 'utf8');
    const rConflict = await run(new FakeProvider([slidesText()]));
    expect(rConflict.code).toBe(2);
    expect(rConflict.stderr).toContain('都被改动过');
    expect(readFileSync(files.deck, 'utf8')).toBe(before);

    const rForce = await run(new FakeProvider([planText(), slidesText()]), '--force');
    expect(rForce.code).toBe(0);
    expect(rForce.calls).toBe(2);
    expect(slideText(files.pptx, 2)).not.toContain('也改过');

    writeFileSync(join(out, 'run.json'), '{}');
    const rNoRec = await run(new FakeProvider([]));
    expect(rNoRec.code).toBe(0);
    expect(rNoRec.stderr).toContain('没有生成记录');
  });

  it('修改输入时自动重生成；同时改输入与教案报冲突', async () => {
    const { dir, run, files } = setup();
    await run(new FakeProvider([planText(), slidesText()]));

    writeFileSync(join(dir, 'lesson', 'notes.md'), '更新后的实验备课笔记');
    const rAuto = await run(new FakeProvider([planText(), slidesText()]));
    expect(rAuto.code).toBe(0);
    expect(rAuto.calls).toBe(2);
    expect(rAuto.stderr).toContain('课题信息或资料已改动，教案未手改，重新生成');

    writeFileSync(join(dir, 'lesson', 'notes.md'), '第三次资料');
    editJson(files.plan, (p) => (p.boardDesign = '老师手改的板书'));
    const before = readFileSync(files.plan, 'utf8');
    const rBoth = await run(new FakeProvider([planText(), slidesText()]));
    expect(rBoth.code).toBe(2);
    expect(rBoth.calls).toBe(0);
    expect(readFileSync(files.plan, 'utf8')).toBe(before);
  });

  it('失败边界：页计划失败仍导出 Word；缺配置报 2；超容报 1', async () => {
    const { dir, out, run, files } = setup();
    const ioMissing = captureIo();
    expect(
      await runAll([join(dir, 'lesson', 'lesson.yml'), '-o', out, '--no-images'], ioMissing, {
        env: {},
        cwd: dir,
      }),
    ).toBe(2);
    expect(ioMissing.stderr).toContain('缺少 OPENAI_COMPAT_BASE_URL');

    const rFail = await run(new FakeProvider([planText(), '不是 JSON']), '--max-attempts', '1');
    expect(rFail.code).toBe(1);
    expect(existsSync(files.docx)).toBe(true);
    expect(existsSync(files.deck)).toBe(false);

    await run(new FakeProvider([planText(), slidesText()]), '--force');
    editJson(
      files.deck,
      (d) => (d.slides[1].slots.title = '一个被老师改得特别特别特别特别特别特别长长的标题'),
    );
    const rOver = await run(new FakeProvider([]));
    expect(rOver.code).toBe(1);
    expect(rOver.stderr).toContain('超过上限 20 字');
  });

  it('td deck -o 到其他文件名不覆盖 run.json；promptSha256 只随方法变化', async () => {
    const { dir, run, files, out } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    const before = await readRunRecord(out);

    const other = join(out, 'deck-plan-试验.json');
    expect(
      await runDeck([files.plan, '-o', other], captureIo(), {
        provider: new FakeProvider([slidesText()]),
        cwd: dir,
      }),
    ).toBe(0);
    expect((await readRunRecord(out)).deckPlan).toEqual(before.deckPlan);

    editJson(files.plan, (p) => (p.boardDesign = '改过'));
    expect((await run(new FakeProvider([slidesText()]))).code).toBe(0);

    const rdir = mkdtempSync(join(tmpdir(), 'td-record-'));
    const runOne = async (target: string, lessonPath: string) => {
      expect(
        await runPlan([lessonPath, '-o', target], captureIo(), {
          provider: new FakeProvider([planText()]),
          cwd: rdir,
        }),
      ).toBe(0);
      return readRunRecord(target);
    };
    const recA = await runOne(join(rdir, 'a'), fixturePath('buoyancy/lesson.yml'));
    const lesson2 = join(rdir, 'lesson2');
    cpSync(fixturePath('buoyancy'), lesson2, { recursive: true });
    writeFileSync(join(lesson2, 'notes.md'), '换了一份资料');
    const recC = await runOne(join(rdir, 'c'), join(lesson2, 'lesson.yml'));
    expect(recA.lessonPlan?.promptSha256).toBe(recC.lessonPlan?.promptSha256);
    expect(recA.lessonPlan?.inputSha256).not.toBe(recC.lessonPlan?.inputSha256);
  });

  it('td all 用量合计、静默重跑及部分失败合计', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'td-all-usage-'));
    const yml = fixturePath('buoyancy/lesson.yml');
    const provider = new FakeProvider([
      { text: planText(), usage: { inputTokens: 10000, outputTokens: 3000 } },
      { text: slidesText(), usage: { inputTokens: 8000, outputTokens: 2000 } },
    ]);
    const io = captureIo();
    expect(await runAll([yml, '-o', 'out/b', '--no-images'], io, { provider, cwd })).toBe(0);
    expect(io.stderr).toContain('用量（教案）：输入 10,000 / 输出 3,000 token，共 1 次调用');
    expect(io.stderr).toContain('用量（页计划）：输入 8,000 / 输出 2,000 token，共 1 次调用');
    expect(io.stderr).toContain('用量（合计）：输入 18,000 / 输出 5,000 token，共 2 次调用');

    const again = captureIo();
    expect(
      await runAll([yml, '-o', 'out/b', '--no-images'], again, {
        provider: new FakeProvider([]),
        cwd,
      }),
    ).toBe(0);
    expect(again.stderr).not.toContain('用量');
    expect(readLog(cwd)).toHaveLength(2);

    const ioFail = captureIo();
    expect(
      await runAll([yml, '-o', 'out/c', '--max-attempts', '1', '--no-images'], ioFail, {
        provider: new FakeProvider([
          { text: planText(), usage: { inputTokens: 10000, outputTokens: 3000 } },
          { text: '不是 JSON', usage: { inputTokens: 8000, outputTokens: 50 } },
        ]),
        cwd,
      }),
    ).toBe(1);
    expect(ioFail.stderr).toContain('用量（合计）：输入 18,000 / 输出 3,050 token，共 2 次调用');
  });

  it('td all + FakeImageProvider 嵌入图片并在重跑时命中缓存，td images --force 重建', async () => {
    const { dir, out, files } = setup();
    const slidesWithGen = loadFixture('buoyancy.slides.json') as Json;
    slidesWithGen.slides[5].slots.image = {
      kind: 'generate',
      caption: '轮船浮力插图',
      prompt: 'A large ship floating on calm blue sea, educational illustration',
      aspectRatio: '4:3',
    };

    const imgProvider = new FakeImageProvider();
    const io1 = captureIo();
    expect(
      await runAll([join(dir, 'lesson', 'lesson.yml'), '-o', out], io1, {
        provider: new FakeProvider([planText(), JSON.stringify(slidesWithGen)]),
        imageProvider: imgProvider,
        cwd: dir,
      }),
    ).toBe(0);
    expect(imgProvider.requests).toHaveLength(1);
    expect(io1.stdout).toContain('AI 生成 1 张');
    const zip1 = unzipSync(readFileSync(files.pptx));
    expect(Object.keys(zip1).some((k) => /^ppt\/media\/.+\.png$/.test(k))).toBe(true);

    editJson(files.deck, (d) => (d.slides[1].slots.title = '只改文字'));
    const io2 = captureIo();
    expect(
      await runAll([join(dir, 'lesson', 'lesson.yml'), '-o', out], io2, {
        provider: new FakeProvider([]),
        imageProvider: imgProvider,
        cwd: dir,
      }),
    ).toBe(0);
    expect(imgProvider.requests).toHaveLength(1);
    expect(io2.stdout).toContain('复用缓存 1 张');

    const io3 = captureIo();
    expect(
      await runImages([files.deck, '--force'], io3, {
        imageProvider: imgProvider,
        cwd: dir,
      }),
    ).toBe(0);
    expect(imgProvider.requests).toHaveLength(2);
    expect(io3.stdout).toContain('AI 生成 1 张');
  });
});
