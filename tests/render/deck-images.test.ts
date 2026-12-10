import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeImageProvider, ImagePermanentError, makeTestPng } from '../../src/image/index.ts';
import {
  copyMaterialImagesToOutDir,
  materializeDeckImages,
} from '../../src/pipeline/deck-images.ts';
import { loadLessonInput } from '../../src/pipeline/lesson-input.ts';
import { loadTemplate } from '../../src/render/pptx/template.ts';
import type { DeckPlan, ImageSlotValue } from '../../src/schema/deck-plan.ts';

const template = await loadTemplate('default');

function makeDeck(images: ImageSlotValue[]): DeckPlan {
  return {
    template: 'default',
    lessonTitle: '测试课',
    phases: [{ id: 'P1', name: '导入', durationMinutes: 5 }],
    objectives: [{ id: 'O1', statement: '目标' }],
    slides: images.map((img, i) => ({
      layout: 'image-text',
      phaseId: 'P1',
      objectiveIds: ['O1'],
      slots: {
        title: `第${String(i + 1)}页`,
        image: img,
        points: ['要点一'],
      },
      notes: '讲稿',
    })),
  };
}

describe('materializeDeckImages', () => {
  it('按本地 src 覆盖、svg、generate 缓存、降级占位依次处理且命中缓存不重复调用模型', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-imgs-'));
    const overridePath = join(dir, 'teacher-photo.png');
    writeFileSync(overridePath, makeTestPng(80, 60));

    const deck = makeDeck([
      {
        kind: 'generate',
        caption: '被老师本地图覆盖',
        prompt: 'A sunny classroom',
        src: 'teacher-photo.png',
      },
      {
        kind: 'svg',
        caption: '受力图',
        svg: '<svg viewBox="0 0 200 100"><rect width="200" height="100" fill="#EAF1FB"/></svg>',
      },
      {
        kind: 'generate',
        caption: '轮船插图',
        prompt: 'A large ship floating on calm blue sea',
        aspectRatio: '4:3',
      },
      {
        kind: 'placeholder',
        caption: '老师实拍实验台',
      },
    ]);

    const provider = new FakeImageProvider();
    const logPath = join(dir, 'usage.jsonl');
    const first = await materializeDeckImages({
      deck,
      template,
      deckDir: dir,
      mode: 'full',
      imageProvider: provider,
      usageLogPath: logPath,
    });

    expect(first.counts).toEqual({
      local: 1,
      svg: 1,
      generated: 1,
      cached: 0,
      placeholder: 1,
      failed: 0,
      skippedOffline: 0,
    });
    expect(provider.requests).toHaveLength(1);
    expect(first.images.get('0:image')?.source).toBe('local');
    expect(first.images.get('1:image')?.source).toBe('svg');
    expect(first.images.get('2:image')?.source).toBe('generated');
    expect(first.images.get('3:image')).toBeUndefined();
    expect(existsSync(join(dir, 'images', 'manifest.json'))).toBe(true);

    const second = await materializeDeckImages({
      deck,
      template,
      deckDir: dir,
      mode: 'offline',
    });
    expect(second.counts).toEqual({
      local: 1,
      svg: 0,
      generated: 0,
      cached: 2,
      placeholder: 1,
      failed: 0,
      skippedOffline: 0,
    });
    expect(provider.requests).toHaveLength(1);

    const usageLines = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(usageLines).toHaveLength(1);
    expect(usageLines[0]).toMatchObject({ step: 'deck-images', images: 1, passed: true });
    expect(JSON.stringify(usageLines)).not.toContain('calm blue sea');
  });

  it('单张生图失败时降级为占位框继续导出，同时保留前序已生成缓存', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-imgs-fail-'));
    const deck = makeDeck([
      { kind: 'generate', caption: '图一', prompt: 'First diagram scene' },
      { kind: 'generate', caption: '图二', prompt: 'Blocked scene' },
    ]);
    const provider = new FakeImageProvider([
      {},
      new ImagePermanentError('content_policy_violation', 400),
    ]);

    const warnings: string[] = [];
    const res = await materializeDeckImages({
      deck,
      template,
      deckDir: dir,
      mode: 'full',
      imageProvider: provider,
      onLog: (m) => warnings.push(m),
    });

    expect(res.counts.generated).toBe(1);
    expect(res.counts.failed).toBe(1);
    expect(res.images.has('0:image')).toBe(true);
    expect(res.images.has('1:image')).toBe(false);
    expect(warnings.join('')).toContain('第 2 页 AI 生图失败，已降级为占位框');

    const provider2 = new FakeImageProvider([{}]);
    const res2 = await materializeDeckImages({
      deck,
      template,
      deckDir: dir,
      mode: 'full',
      imageProvider: provider2,
    });
    expect(res2.counts.cached).toBe(1);
    expect(res2.counts.generated).toBe(1);
    expect(provider2.requests).toHaveLength(1);
    expect(provider2.requests[0]?.prompt).toBe('Blocked scene');
  });

  it('未配置生图 provider 时平滑降级 AI 图，同时正常渲染 SVG 与本地图', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-imgs-smooth-'));
    const deck = makeDeck([
      {
        kind: 'svg',
        caption: '矢量图',
        svg: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="30"/></svg>',
      },
      { kind: 'generate', caption: '故事插图', prompt: 'Storybook illustration of a fox' },
    ]);
    const warnings: string[] = [];
    const res = await materializeDeckImages({
      deck,
      template,
      deckDir: dir,
      mode: 'full',
      onLog: (m) => warnings.push(m),
    });
    expect(res.counts.svg).toBe(1);
    expect(res.counts.placeholder).toBe(1);
    expect(warnings.join('')).toContain('IMAGE_API_KEY');
  });

  it('从 Markdown 资料中提取本地图片并复制到输出目录（copy-on-use）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-mat-imgs-'));
    const matDir = join(dir, 'lesson', 'assets');
    const outDir = join(dir, 'out');
    mkdirSync(matDir, { recursive: true });
    writeFileSync(join(matDir, 'fig1.png'), makeTestPng(120, 90));
    writeFileSync(
      join(dir, 'lesson', 'notes.md'),
      [
        '# 教材片段',
        '![实验装置图](assets/fig1.png "图1")',
        '![网络图忽略](https://example.com/a.png)',
        '![不存在忽略](assets/missing.png)',
      ].join('\n'),
    );
    writeFileSync(
      join(dir, 'lesson', 'lesson.yml'),
      [
        'title: 浮力实验',
        'stage: 初中',
        'grade: 八年级',
        'subject: 物理',
        'durationMinutes: 45',
        'materials:',
        '  - notes.md',
      ].join('\n'),
    );

    const loaded = await loadLessonInput(join(dir, 'lesson', 'lesson.yml'));
    expect(loaded.materialImages).toHaveLength(1);
    expect(loaded.materialImages[0]?.alt).toBe('实验装置图');

    const available = await copyMaterialImagesToOutDir(outDir, loaded.materialImages);
    expect(available).toEqual([
      {
        src: 'images/materials/mat_img_1.png',
        alt: '实验装置图',
        sourceFile: 'notes.md',
      },
    ]);
    expect(existsSync(join(outDir, 'images', 'materials', 'mat_img_1.png'))).toBe(true);
  });

  it('拦截越界本地图片路径、绝对路径、符号链接逃逸及 Markdown 越界引用', async () => {
    const root = mkdtempSync(join(tmpdir(), 'td-img-guard-'));
    const deckDir = join(root, 'deck');
    const lessonDir = join(root, 'lesson');
    mkdirSync(deckDir, { recursive: true });
    mkdirSync(lessonDir, { recursive: true });

    const outsideImg = join(root, 'secret.png');
    writeFileSync(outsideImg, makeTestPng(80, 60));
    symlinkSync(outsideImg, join(deckDir, 'symlink-escape.png'));

    const deck = makeDeck([
      { kind: 'local', caption: '上级越界', src: '../secret.png' },
      { kind: 'local', caption: '绝对路径', src: outsideImg },
      { kind: 'local', caption: '软链逃逸', src: 'symlink-escape.png' },
    ]);

    const warnings: string[] = [];
    const res = await materializeDeckImages({
      deck,
      template,
      deckDir,
      mode: 'full',
      onLog: (m) => warnings.push(m),
    });

    expect(res.counts.local).toBe(0);
    expect(res.counts.failed).toBe(3);
    expect(res.images.size).toBe(0);
    expect(warnings.join('')).toContain('超出当前目录范围');

    writeFileSync(join(lessonDir, 'notes.md'), '![越界图](../secret.png)\n');
    writeFileSync(
      join(lessonDir, 'lesson.yml'),
      'title: 越界测试\nstage: 初中\ngrade: 八年级\nsubject: 物理\nmaterials:\n  - notes.md\n',
    );
    const loaded = await loadLessonInput(join(lessonDir, 'lesson.yml'));
    expect(loaded.materialImages).toEqual([]);
  });
});
