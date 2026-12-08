import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { runAll } from '../src/cli/all.ts';
import { runDeck } from '../src/cli/deck.ts';
import { runPlan } from '../src/cli/plan.ts';
import { FakeProvider } from '../src/llm/fake.ts';
import { readRunRecord, sha256 } from '../src/pipeline/run-record.ts';
import { captureIo, fixturePath, loadFixture } from './helpers.ts';

type Json = any; // 测试里按结构随意改样例

const planText = () => JSON.stringify(loadFixture('buoyancy.lesson-plan.json'));
const slidesText = () => JSON.stringify(loadFixture('buoyancy.slides.json'));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'td-all-'));
  cpSync(join(fixturePath('buoyancy'), '..', 'buoyancy'), join(dir, 'lesson'), { recursive: true });
  const out = join(dir, 'out');
  const files = {
    plan: join(out, 'lesson-plan.json'),
    docx: join(out, 'lesson-plan.docx'),
    deck: join(out, 'deck-plan.json'),
    pptx: join(out, 'deck.pptx'),
  };
  const run = async (provider: FakeProvider, ...extra: string[]) => {
    const io = captureIo();
    const code = await runAll([join(dir, 'lesson', 'lesson.yml'), '-o', out, ...extra], io, {
      provider,
    });
    return { code, ...io, calls: provider.requests.length };
  };
  return { dir, out, files, run };
}

const slideText = (pptx: string, n: number) => {
  const xml = strFromU8(
    unzipSync(readFileSync(pptx))[`ppt/slides/slide${String(n)}.xml`] ?? new Uint8Array(),
  );
  return [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('');
};

function editJson(path: string, edit: (j: Json) => void) {
  const json = JSON.parse(readFileSync(path, 'utf8'));
  edit(json);
  writeFileSync(path, JSON.stringify(json, null, 2) + '\n');
}

describe('td all（假 provider 端到端）', () => {
  it('首次运行：调用两次模型，生成四个文件和运行记录', async () => {
    const { files, out, run } = setup();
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
    expect(record.deckPlan?.lessonPlanSha256).toBe(sha256(readFileSync(files.plan, 'utf8')));
    expect(record.deckPlan?.outputSha256).toBe(sha256(readFileSync(files.deck, 'utf8')));
    expect(readFileSync(join(out, 'run.json'), 'utf8')).not.toMatch(/apiKey|sk-/);
  });

  it('没有改动时再运行：不调用模型，也不需要模型配置', async () => {
    const { run, dir, out } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    const io = captureIo();
    const code = await runAll([join(dir, 'lesson', 'lesson.yml'), '-o', out], io, { env: {} });
    expect(code).toBe(0);
    expect(io.stdout).toContain('教案：沿用');
    expect(io.stdout).toContain('页计划：沿用');
    expect(io.stdout).toContain('PPT：已导出');
  });

  it('老师改了教案：只重新生成页计划', async () => {
    const { run, files } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    editJson(files.plan, (p) => (p.boardDesign = '浮力（老师改过）'));
    const provider = new FakeProvider([slidesText()]);
    const r = await run(provider);
    expect(r.code).toBe(0);
    expect(r.calls).toBe(1);
    expect(r.stderr).toContain('教案已改动，页计划未手改，重新生成');
    expect(r.stdout).toContain('教案：沿用');
    expect(r.stdout).toContain('页计划：已生成');
    // 发给模型的是老师改过的教案，教案文件本身没被覆盖
    expect(provider.requests[0]?.messages[1]?.content).toContain('浮力（老师改过）');
    expect(JSON.parse(readFileSync(files.plan, 'utf8')).boardDesign).toBe('浮力（老师改过）');
  });

  it('老师只改了页计划：不调用模型，PPT 带上修改', async () => {
    const { run, files } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    editJson(files.deck, (d) => (d.slides[1].slots.title = '老师改过的标题'));
    const r = await run(new FakeProvider([]));
    expect(r.code).toBe(0);
    expect(r.calls).toBe(0);
    expect(slideText(files.pptx, 2)).toContain('老师改过的标题');
  });

  it('教案和页计划都改过：停下来，不调用模型、不覆盖', async () => {
    const { run, files } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    editJson(files.plan, (p) => (p.boardDesign = '改过'));
    editJson(files.deck, (d) => (d.slides[1].slots.title = '也改过'));
    const before = readFileSync(files.deck, 'utf8');
    const r = await run(new FakeProvider([slidesText()]));
    expect(r.code).toBe(2);
    expect(r.calls).toBe(0);
    expect(r.stderr).toContain('都被改动过');
    expect(readFileSync(files.deck, 'utf8')).toBe(before);
  });

  it('页计划没有生成记录：沿用并提示', async () => {
    const { run, files, out } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    writeFileSync(join(out, 'run.json'), '{}');
    const r = await run(new FakeProvider([]));
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('没有生成记录');
    expect(existsSync(files.pptx)).toBe(true);
  });

  it('--force：两步都重新生成', async () => {
    const { run, files } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    editJson(files.deck, (d) => (d.slides[1].slots.title = '会被覆盖'));
    const r = await run(new FakeProvider([planText(), slidesText()]), '--force');
    expect(r.code).toBe(0);
    expect(r.calls).toBe(2);
    expect(slideText(files.pptx, 2)).not.toContain('会被覆盖');
  });

  it('页计划生成失败：已导出 Word，返回 1，保留每轮输出', async () => {
    const { run, files, out } = setup();
    const r = await run(new FakeProvider([planText(), '不是 JSON']), '--max-attempts', '1');
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('Word：已导出');
    expect(existsSync(files.docx)).toBe(true);
    expect(existsSync(files.deck)).toBe(false);
    expect(r.stderr).toContain(join(out, 'attempts'));
  });

  it('需要生成时缺少模型配置：调用前报错', async () => {
    const { dir, out } = setup();
    const io = captureIo();
    expect(await runAll([join(dir, 'lesson', 'lesson.yml'), '-o', out], io, { env: {} })).toBe(2);
    expect(io.stderr).toContain('缺少 OPENAI_COMPAT_BASE_URL');
  });

  it('手改后的页计划超出容量：报错，不缩小字号', async () => {
    const { run, files } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    editJson(
      files.deck,
      (d) => (d.slides[1].slots.title = '一个被老师改得特别特别特别特别特别特别长长的标题'),
    );
    const r = await run(new FakeProvider([]));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('超过上限 20 字');
  });

  it('修改了 lesson.yml 或资料且教案未手改时，自动重生成教案和页计划', async () => {
    const { dir, run, files } = setup();
    await run(new FakeProvider([planText(), slidesText()]));

    writeFileSync(join(dir, 'lesson', 'notes.md'), '更新后的实验备课笔记');
    const r = await run(new FakeProvider([planText(), slidesText()]));
    expect(r.code).toBe(0);
    expect(r.calls).toBe(2);
    expect(r.stderr).toContain('课题信息或资料已改动，教案未手改，重新生成');
    expect(r.stdout).toContain('教案：已生成');
    expect(r.stdout).toContain('页计划：已生成');
    expect(existsSync(files.pptx)).toBe(true);
  });

  it('同时修改了输入和教案时停下来报冲突，不调用模型、不覆盖', async () => {
    const { dir, run, files } = setup();
    await run(new FakeProvider([planText(), slidesText()]));

    writeFileSync(join(dir, 'lesson', 'notes.md'), '更新后的资料');
    editJson(files.plan, (p) => (p.boardDesign = '老师手改的板书'));
    const before = readFileSync(files.plan, 'utf8');
    const r = await run(new FakeProvider([planText(), slidesText()]));
    expect(r.code).toBe(2);
    expect(r.calls).toBe(0);
    expect(r.stderr).toContain('都被改动过');
    expect(readFileSync(files.plan, 'utf8')).toBe(before);
  });
});

describe('运行记录', () => {
  it('td deck -o 写到其他文件名时不改动 run.json 的页计划记录，td all 仍判断正确', async () => {
    const { run, files, out } = setup();
    await run(new FakeProvider([planText(), slidesText()]));
    const before = await readRunRecord(out);

    const other = join(out, 'deck-plan-试验.json');
    const provider = new FakeProvider([slidesText()]);
    expect(await runDeck([files.plan, '-o', other], captureIo(), { provider })).toBe(0);
    expect(existsSync(other)).toBe(true);
    expect((await readRunRecord(out)).deckPlan).toEqual(before.deckPlan);

    // 改教案后，td all 应当判断"页计划未手改"并重新生成，而不是误报两者都改过
    editJson(files.plan, (p) => (p.boardDesign = '改过'));
    const r = await run(new FakeProvider([slidesText()]));
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('教案已改动，页计划未手改，重新生成');
  });

  it('td plan、td deck 单独运行也写 run.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-record-'));
    const out = join(dir, 'out');
    const provider = new FakeProvider([planText(), slidesText()]);
    expect(
      await runPlan([fixturePath('buoyancy/lesson.yml'), '-o', out], captureIo(), { provider }),
    ).toBe(0);
    expect((await readRunRecord(out)).lessonPlan?.method).toBe('core-literacy');
    expect(await runDeck([join(out, 'lesson-plan.json')], captureIo(), { provider })).toBe(0);
    const record = await readRunRecord(out);
    expect(record.lessonPlan).toBeDefined();
    expect(record.deckPlan?.lessonPlanSha256).toBe(
      sha256(readFileSync(join(out, 'lesson-plan.json'), 'utf8')),
    );
  });

  it('相同的方法和提示词得到相同的 promptSha256，资料变化只影响 inputSha256', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-record-'));
    const run = async (out: string) => {
      const provider = new FakeProvider([planText()]);
      const args = [fixturePath('buoyancy/lesson.yml'), '-o', out];
      expect(await runPlan(args, captureIo(), { provider })).toBe(0);
      return (await readRunRecord(out)).lessonPlan?.promptSha256;
    };
    const a = await run(join(dir, 'a'));
    const b = await run(join(dir, 'b'));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);

    const recordA = await readRunRecord(join(dir, 'a'));
    const other = join(dir, 'lesson2');
    cpSync(join(fixturePath('buoyancy'), '..', 'buoyancy'), other, { recursive: true });
    writeFileSync(join(other, 'notes.md'), '换了一份资料');
    const provider = new FakeProvider([planText()]);
    expect(
      await runPlan([join(other, 'lesson.yml'), '-o', join(dir, 'c')], captureIo(), { provider }),
    ).toBe(0);
    const recordC = await readRunRecord(join(dir, 'c'));
    expect(recordC.lessonPlan?.promptSha256).toBe(recordA.lessonPlan?.promptSha256);
    expect(recordC.lessonPlan?.inputSha256).not.toBe(recordA.lessonPlan?.inputSha256);
  });
});
