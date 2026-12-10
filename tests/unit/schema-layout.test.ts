import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadTemplate, TEMPLATES_DIR, TemplateError } from '../../src/render/pptx/template.ts';
import { contrastRatio } from '../../src/render/pptx/themes.ts';
import {
  displayWidth,
  effectiveFontSize,
  hardCharLimit,
  parseTemplate,
  slotFitsBox,
  type Slot,
} from '../../src/schema/layout.ts';

describe('模板全量校验与对比度检查', () => {
  const templateIds = readdirSync(TEMPLATES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  it.each(templateIds)(
    '模板 %s 加载合法，全部槽位契合框体且色板通过 WCAG AA 对比度',
    async (id) => {
      const t = await loadTemplate(id);
      expect(t.id).toBe(id);
      for (const layout of t.layouts) {
        for (const slot of layout.slots) {
          expect(slotFitsBox(slot), `${id}.${layout.id}.${slot.id}`).toBeUndefined();
        }
      }
      const c = t.theme.colors;
      expect(contrastRatio(c.white!, c.primary!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.text!, c.white!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.text!, c.light!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.muted!, c.white!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.accent!, c.white!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.accent!, c.light!)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('默认模板包含核心版式且首张为 cover', async () => {
    const t = await loadTemplate('default');
    expect(t.id).toBe('default');
    expect(t.firstLayout).toBe('cover');
    const ids = new Set(t.layouts.map((l) => l.id));
    for (const core of [
      'cover',
      'objectives',
      'scenario',
      'explain',
      'image-text',
      'compare',
      'steps',
      'exercise',
      'summary',
    ]) {
      expect(ids.has(core), `默认模板缺少核心版式 ${core}`).toBe(true);
    }
  });
});

describe('displayWidth', () => {
  it('汉字和全角标点算 1，ASCII 算 0.5', () => {
    expect(displayWidth('浮力')).toBe(2);
    expect(displayWidth('浮力。')).toBe(3);
    expect(displayWidth('F=ma')).toBe(2);
    expect(displayWidth('G - F')).toBe(2.5);
    expect(displayWidth('称重法：F浮 = G − F示')).toBe(11);
  });

  it('带声调拼音、扩展拉丁、IPA 音标与修饰字母算半角，组合变音符不占宽', () => {
    expect(displayWidth('dǎsuàn')).toBe(3);
    expect(displayWidth('nǚ')).toBe(1);
    expect(displayWidth('lǜ')).toBe(1);
    expect(displayWidth('yōumò')).toBe(2.5);
    expect(displayWidth('ɑ̌')).toBe(0.5);
    expect(displayWidth('a\u0301')).toBe(0.5);
  });

  it('软弹性上限与 1–2pt 字号微调计算正确且不低于 16pt', () => {
    expect(hardCharLimit(20)).toBe(22);
    expect(hardCharLimit(30)).toBe(33);
    expect(effectiveFontSize(24, 30, 30)).toBe(24);
    expect(effectiveFontSize(24, 31.5, 30)).toBe(23);
    expect(effectiveFontSize(24, 33, 30)).toBe(22);
    expect(effectiveFontSize(17, 33, 30)).toBe(16);
    expect(effectiveFontSize(14, 16, 15)).toBe(14);
  });

  it('行内 LaTeX 公式按渲染后的可读宽度估算，不惩罚反斜杠和花括号', () => {
    const formula = '公式：$F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}$';
    expect(displayWidth(formula)).toBeLessThan(15);
    expect(displayWidth('$\\frac{1}{2}$')).toBe(1.5);
  });
});

describe('slotFitsBox', () => {
  const box = { x: 0, y: 0, w: 5.2, h: 1, fontSize: 24 };
  it('文字超出文本框时指出原因', () => {
    const fits: Slot = { id: 'a', label: 'a', kind: 'text', required: true, maxChars: 22, box };
    const tooLong: Slot = { ...fits, maxChars: 23 };
    expect(slotFitsBox(fits)).toBeUndefined();
    expect(slotFitsBox(tooLong)).toContain('需要 3 行');
  });

  it('placeholder 计入"此处放置："前缀宽度', () => {
    const placeholder: Slot = {
      id: 'img',
      label: '图',
      kind: 'text',
      required: true,
      maxChars: 18,
      box: { ...box, style: 'placeholder' },
    };
    expect(slotFitsBox(placeholder)).toContain('需要 3 行');
  });

  it('image 槽位校验占位说明能装进图片框', () => {
    const imgSlot: Slot = {
      id: 'img',
      label: '配图',
      kind: 'image',
      required: true,
      maxCaptionChars: 30,
      box: { x: 0, y: 0, w: 5.6, h: 5.0, fontSize: 18 },
    };
    expect(slotFitsBox(imgSlot)).toBeUndefined();
    expect(slotFitsBox({ ...imgSlot, maxCaptionChars: 300 })).toContain('图片框只有');
  });

  it('list 计入项目符号缩进', () => {
    const list: Slot = {
      id: 'items',
      label: '条目',
      kind: 'list',
      required: true,
      maxItems: 3,
      maxItemChars: 10,
      box: { ...box, h: 1.8 },
    };
    expect(slotFitsBox({ ...list, bullet: false })).toBeUndefined();
    expect(slotFitsBox(list)).toContain('3 条 × 2 行');
  });

  it('表格列太窄时指出是哪一列', () => {
    const slot: Slot = {
      id: 't',
      label: 't',
      kind: 'table',
      required: true,
      maxRows: 2,
      columns: [
        { id: 'a', label: '宽列', maxChars: 4, required: true, width: 0.8 },
        { id: 'b', label: '窄列', maxChars: 4, required: true, width: 0.2 },
      ],
      box: { ...box, h: 3, fontSize: 20 },
    };
    expect(slotFitsBox(slot)).toContain('列"窄列"');
  });
});

describe('parseTemplate', () => {
  const base = {
    id: 'x',
    name: 'x',
    slide: { width: 10, height: 5 },
    theme: {
      fontFace: 'f',
      colors: {
        primary: '000000',
        accent: '000000',
        text: '000000',
        muted: '000000',
        light: '000000',
        white: 'FFFFFF',
        line: 'BFBFBF',
      },
    },
    layouts: [
      {
        id: 'a',
        name: 'a',
        purpose: 'p',
        master: 'content',
        slots: [
          {
            id: 'title',
            label: 't',
            kind: 'text',
            required: true,
            maxChars: 5,
            box: { x: 0, y: 0, w: 4, h: 1, fontSize: 20 },
          },
        ],
      },
    ],
  };
  it('合法的最小模板', () => {
    expect(parseTemplate(base).ok).toBe(true);
  });
  it.each([
    ['文本框超出页面', (t: any) => (t.layouts[0].slots[0].box.x = 8), '超出页面'],
    ['未知颜色', (t: any) => (t.layouts[0].slots[0].box.color = 'red'), '没有颜色'],
    ['缺少必备主题色', (t: any) => delete t.theme.colors.primary, '缺少必备主题色'],
    ['版式重复', (t: any) => t.layouts.push(structuredClone(t.layouts[0])), '版式 id "a" 重复'],
    ['首页版式不存在', (t: any) => (t.firstLayout = 'cover'), '没有版式 "cover"'],
    ['上屏槽位没有 box', (t: any) => delete t.layouts[0].slots[0].box, '必须有 box'],
    [
      'minItems 大于 maxItems',
      (t: any) =>
        t.layouts[0].slots.push({
          id: 'items',
          label: 'i',
          kind: 'list',
          required: true,
          minItems: 4,
          maxItems: 2,
          maxItemChars: 5,
          box: { x: 0, y: 1, w: 4, h: 2, fontSize: 16 },
        }),
      'minItems 不能大于 maxItems',
    ],
  ])('%s', (_label, mutate, expected) => {
    const t = structuredClone(base);
    mutate(t);
    const r = parseTemplate(t);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.message).join('\n')).toContain(expected);
  });
});

describe('loadTemplate', () => {
  it('槽位容量装不下文本框时拒绝加载', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-tpl-'));
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'bad'));
    writeFileSync(
      join(dir, 'bad', 'template.json'),
      JSON.stringify({
        id: 'bad',
        name: 'bad',
        slide: { width: 10, height: 5 },
        theme: {
          fontFace: 'f',
          colors: {
            primary: '000000',
            accent: '000000',
            text: '000000',
            muted: '000000',
            light: '000000',
            white: 'FFFFFF',
            line: 'BFBFBF',
          },
        },
        layouts: [
          {
            id: 'a',
            name: 'a',
            purpose: 'p',
            master: 'content',
            slots: [
              {
                id: 'title',
                label: 't',
                kind: 'text',
                required: true,
                maxChars: 100,
                box: { x: 0, y: 0, w: 2, h: 0.5, fontSize: 20 },
              },
            ],
          },
        ],
      }),
    );
    await expect(loadTemplate('bad', dir)).rejects.toThrow(TemplateError);
  });
});
