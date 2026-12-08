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
});

describe('displayWidth', () => {
  it('汉字算 1，ASCII 算 0.5', () => {
    expect(displayWidth('浮力')).toBe(2);
    expect(displayWidth('F = G')).toBe(2.5);
    expect(displayWidth('（目标）')).toBe(4);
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
    theme: { fontFace: 'f', colors: { text: '000000' } },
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
    ['版式重复', (t: any) => t.layouts.push(structuredClone(t.layouts[0])), '版式 id "a" 重复'],
    ['首页版式不存在', (t: any) => (t.firstLayout = 'cover'), '没有版式 "cover"'],
    ['上屏槽位没有 box', (t: any) => delete t.layouts[0].slots[0].box, '必须有 box'],
  ])('%s时报错', (_name, edit, message) => {
    const t = structuredClone(base);
    edit(t);
    const r = parseTemplate(t);
    expect(r.ok ? [] : r.issues.map((i) => i.message).join('\n')).toContain(message);
  });
});
