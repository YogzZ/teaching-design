import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadTemplate, TemplateError } from '../src/render/pptx/template.ts';
import { displayWidth, parseTemplate, slotFitsBox, type Slot } from '../src/schema/layout.ts';

describe('默认模板', () => {
  it('合法，包含计划中的版式与生词、句型', async () => {
    const t = await loadTemplate('default');
    expect(t.layouts.map((l) => l.id)).toEqual([
      'cover',
      'objectives',
      'scenario',
      'explain',
      'image-text',
      'compare',
      'steps',
      'exercise',
      'vocabulary',
      'pattern',
      'summary',
    ]);
    expect(t.firstLayout).toBe('cover');
  });

  it('每个槽位声明的容量都装得进它的文本框', async () => {
    const t = await loadTemplate('default');
    const misfits = t.layouts.flatMap((l) =>
      l.slots.flatMap((s) => {
        const reason = slotFitsBox(s);
        return reason ? [`${l.id}.${s.id}：${reason}`] : [];
      }),
    );
    expect(misfits).toEqual([]);
  });

  it('模板 id 不合法或不存在时报错', async () => {
    await expect(loadTemplate('../x')).rejects.toThrow(TemplateError);
    await expect(loadTemplate('nope')).rejects.toThrow('读不出模板');
  });

  it('加载槽位超出文本框的模板时报错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-tpl-'));
    const badDir = join(dir, 'bad');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(badDir, { recursive: true });
    writeFileSync(
      join(badDir, 'template.json'),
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
            white: '000000',
            line: '000000',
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
                box: { x: 0, y: 0, w: 2, h: 0.6, fontSize: 24 },
              },
            ],
          },
        ],
      }),
    );
    await expect(loadTemplate('bad', dir)).rejects.toThrow('槽位容量超出文本框');
  });
});

describe('displayWidth', () => {
  it('汉字算 1，ASCII 算 0.5', () => {
    expect(displayWidth('浮力')).toBe(2);
    expect(displayWidth('F = G')).toBe(2.5);
    expect(displayWidth('（目标）')).toBe(4);
  });

  it('带声调拼音和国际音标按半角计，组合变音符不额外占宽', () => {
    expect(displayWidth('dǎsuàn')).toBe(3);
    expect(displayWidth('/ˈbɑːskɪtbɔːl/')).toBe(7);
    expect(displayWidth('a\u0301')).toBe(0.5);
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
    // 宽 5.2 英寸、24 磅：每行 15 字，安全 11 字；高 1 英寸只有 2 行
    const fits: Slot = { id: 'a', label: 'a', kind: 'text', required: true, maxChars: 22, box };
    const tooLong: Slot = { ...fits, maxChars: 23 };
    expect(slotFitsBox(fits)).toBeUndefined();
    expect(slotFitsBox(tooLong)).toContain('需要 3 行');
  });

  it('placeholder 计入"此处放置："前缀宽度', () => {
    // 前缀 5 字 + 18 字 = 23 字 > 22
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

  it('list 计入项目符号缩进', () => {
    // 宽 5.2 英寸减去 0.4 英寸缩进 = 4.8 英寸，24 磅每行 13 字，安全 9 字；每条 10 字需 2 行
    // 同尺寸若不带项目符号（bullet: false），每行 15 字、安全 11 字，只需 1 行即可装下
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
          box: { x: 0, y: 1, w: 4, h: 3, fontSize: 20 },
        }),
      'minItems 不能大于 maxItems',
    ],
    [
      '表格列 id 重复',
      (t: any) =>
        t.layouts[0].slots.push({
          id: 'tbl',
          label: 't',
          kind: 'table',
          required: true,
          maxRows: 2,
          columns: [
            { id: 'c', label: 'A', maxChars: 4, required: true, width: 0.5 },
            { id: 'c', label: 'B', maxChars: 4, required: true, width: 0.5 },
          ],
          box: { x: 0, y: 1, w: 4, h: 3, fontSize: 20 },
        }),
      '列 id "c" 重复',
    ],
  ])('%s时报错', (_name, edit, message) => {
    const t = structuredClone(base);
    edit(t);
    const r = parseTemplate(t);
    expect(r.ok ? [] : r.issues.map((i) => i.message).join('\n')).toContain(message);
  });
});
