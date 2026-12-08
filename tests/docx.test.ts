import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/main.ts';
import { PROCESS_TABLE_HEADERS, renderLessonPlanDocx } from '../src/render/docx/lesson-plan.ts';
import { parseLessonPlan, type LessonPlan } from '../src/schema/lesson-plan.ts';
import { captureIo, fixturePath, loadFixture } from './helpers.ts';

type Json = any; // 测试里按结构随意改样例

function plan(edit: (p: Json) => void = () => undefined): LessonPlan {
  const raw = loadFixture('buoyancy.lesson-plan.json');
  edit(raw);
  const r = parseLessonPlan(raw);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.value;
}

/** 解开 .docx，返回 document.xml 以及按表格拆开的 XML。 */
function inspect(buffer: Uint8Array) {
  const files = unzipSync(buffer);
  const documentXml = strFromU8(files['word/document.xml'] ?? new Uint8Array());
  const tables = documentXml
    .split('<w:tbl>')
    .slice(1)
    .map((t) => t.split('</w:tbl>')[0] ?? '');
  const text = (xml: string) =>
    [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
  const rows = (xml: string) => xml.split(/<w:tr[ >]/).length - 1;
  return { files, documentXml, tables, text, rows };
}

const processTable = (doc: ReturnType<typeof inspect>) =>
  doc.tables.find((t) => doc.text(t).startsWith(PROCESS_TABLE_HEADERS.join('')));

describe('教案导出 Word', () => {
  it('是一个完整的 .docx 包', async () => {
    const { files } = inspect(await renderLessonPlanDocx(plan()));
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining(['[Content_Types].xml', 'word/document.xml', 'word/styles.xml']),
    );
  });

  it('教学过程表格行数 = 环节数 + 表头', async () => {
    const doc = inspect(await renderLessonPlanDocx(plan()));
    const table = processTable(doc);
    expect(table).toBeDefined();
    expect(doc.rows(table ?? '')).toBe(5 + 1);

    const fewer = inspect(
      await renderLessonPlanDocx(
        plan((p) => {
          p.phases.splice(1, 2);
          p.phases[0].durationMinutes = 25;
        }),
      ),
    );
    expect(fewer.rows(processTable(fewer) ?? '')).toBe(3 + 1);
  });

  it('包含各节内容，目标 id 显示为"目标n"', async () => {
    const doc = inspect(await renderLessonPlanDocx(plan()));
    const all = doc.text(doc.documentXml);
    for (const heading of [
      '《浮力》教学设计',
      '一、学情分析',
      '二、教学目标',
      '三、教学重点与难点',
      '四、真实情境与表现性任务',
      '五、教学过程',
      '六、板书设计',
      '七、作业',
      '八、差异化支持',
    ]) {
      expect(all).toContain(heading);
    }
    expect(all).toContain('目标1：能举出生活中受浮力的实例');
    expect(all).toContain('（目标1、目标2、目标3）');
    expect(all).toContain('人教版八年级下册 第十章第1节');
    expect(all).toContain('【提高】用家里的土豆和盐');
    // 目标、重难点里的 id 都换成了"目标n"（样例的评价文字里本身写了 O1，那是内容，原样保留）
    expect(all).not.toContain('O1：');
    expect(all).not.toContain('（O1');
  });

  it('板书按行分段', async () => {
    const doc = inspect(await renderLessonPlanDocx(plan()));
    const board = doc.tables.find((t) => doc.text(t).startsWith('浮力一、'));
    expect(board).toBeDefined();
    expect((board ?? '').split('<w:p>').length - 1).toBeGreaterThanOrEqual(5);
  });

  it('可选分组为空时整节省略，节号顺延', async () => {
    const doc = inspect(
      await renderLessonPlanDocx(
        plan((p) => {
          delete p.authenticContext;
          delete p.performanceTask;
          delete p.differentiation;
          delete p.meta.textbook;
        }),
      ),
    );
    const all = doc.text(doc.documentXml);
    expect(all).not.toContain('真实情境');
    expect(all).not.toContain('差异化支持');
    expect(all).not.toContain('教材');
    expect(all).toContain('四、教学过程');
  });

  it('行内 LaTeX 公式转为 Word 原生 OMML，信息表体现语言分工', async () => {
    const doc = inspect(
      await renderLessonPlanDocx(
        plan((p) => {
          p.language = {
            lessonPlan: '中文',
            slides: '中文（英文指令语，汉字标拼音）',
            notes: '英文',
            terminology: '汉字全部标声调拼音',
          };
          p.keyPoints[0].statement =
            '理解公式 $F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}$';
        }),
      ),
    );
    expect(doc.documentXml).toContain('<m:oMath');
    expect(doc.documentXml).toContain('<m:sSub>');
    expect(doc.documentXml).not.toContain('$F_{\\text{浮}}');
    const all = doc.text(doc.documentXml);
    expect(all).toContain('教案：中文｜PPT 画面：中文（英文指令语，汉字标拼音）｜讲稿：英文');
    expect(all).toContain('术语与标注：汉字全部标声调拼音');
  });

  it('教学内容：生词表、语法点，自拟内容带核对提示', async () => {
    const doc = inspect(
      await renderLessonPlanDocx(
        plan((p) => {
          p.teachingContent = {
            source: 'designed',
            vocabulary: [{ term: '打算', reading: 'dǎsuàn', gloss: '计划' }],
            grammar: [{ point: '打算 + 动词短语', examples: ['我打算去爬山。'] }],
          };
        }),
      ),
    );
    const all = doc.text(doc.documentXml);
    expect(all).toContain('四、教学内容');
    expect(all).toContain('请对照教材核对');
    expect(all).toContain('例：我打算去爬山。');
    const vocab = doc.tables.find((t) => doc.text(t).startsWith('词语读音释义例句'));
    expect(doc.rows(vocab ?? '')).toBe(2);
  });

  it('特殊字符被正确转义', async () => {
    const doc = inspect(
      await renderLessonPlanDocx(
        plan((p) => {
          p.learnerAnalysis = 'F浮 < G & F浮 > 0';
        }),
      ),
    );
    expect(doc.documentXml).toContain('F浮 &lt; G &amp; F浮 &gt; 0');
  });

  it('所有表格使用 DXA 列宽且之和等于页面可用宽度', async () => {
    const doc = inspect(await renderLessonPlanDocx(plan()));
    const grids = [...doc.documentXml.matchAll(/<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/g)].map((m) =>
      [...(m[1] ?? '').matchAll(/<w:gridCol w:w="(\d+)"/g)].map((c) => Number(c[1])),
    );
    expect(grids.length).toBeGreaterThanOrEqual(3);
    for (const cols of grids) {
      expect(cols.every((w) => w > 500)).toBe(true);
      expect(cols.reduce((sum, w) => sum + w, 0)).toBe(9412);
    }
    expect(doc.documentXml).not.toContain('w:type="pct"');
    expect(doc.documentXml).toContain('w:type="dxa"');
  });

  it('列表项和作业中的换行符渲染为 Word 软换行', async () => {
    const doc = inspect(
      await renderLessonPlanDocx(
        plan((p) => {
          p.phases[0].teacherActivities[0] = '第一行\n第二行';
          p.homework[0].content = '题目一\n题目二';
        }),
      ),
    );
    expect(doc.documentXml.match(/<w:br\/>/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe('td docx', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'td-docx-'));

  it('默认导出到教案旁边的 lesson-plan.docx', async () => {
    const d = dir();
    const planPath = join(d, 'lesson-plan.json');
    writeFileSync(planPath, readFileSync(fixturePath('buoyancy.lesson-plan.json')));
    const io = captureIo();
    expect(await main(['docx', planPath], io)).toBe(0);
    expect(io.stdout).toContain('已导出 Word 教案');
    const doc = inspect(readFileSync(join(d, 'lesson-plan.docx')));
    expect(doc.rows(processTable(doc) ?? '')).toBe(6);
  });

  it('-o 指定输出文件（自动创建不存在的父目录）', async () => {
    const out = join(dir(), 'sub', '浮力教案.docx');
    expect(
      await main(['docx', fixturePath('buoyancy.lesson-plan.json'), '-o', out], captureIo()),
    ).toBe(0);
    expect(readFileSync(out).subarray(0, 2).toString()).toBe('PK');
  });

  it('不检查方法规则：手改后违反规则的教案也能导出', async () => {
    const d = dir();
    const raw: any = loadFixture('buoyancy.lesson-plan.json');
    raw.objectives[0].statement = '了解浮力';
    raw.phases[0].durationMinutes = 30;
    const planPath = join(d, 'lesson-plan.json');
    writeFileSync(planPath, JSON.stringify(raw));
    expect(await main(['docx', planPath], captureIo())).toBe(0);
  });

  it('结构不合法返回 1；读不出、参数错误返回 2', async () => {
    const d = dir();
    const bad = join(d, 'bad.json');
    writeFileSync(bad, '{"meta":{}}');
    const io = captureIo();
    expect(await main(['docx', bad], io)).toBe(1);
    expect(io.stderr).toContain('无法导出');
    expect(await main(['docx', join(d, 'missing.json')], captureIo())).toBe(2);
    expect(await main(['docx'], captureIo())).toBe(2);
    expect(await main(['docx', bad, '-o', join(d, 'x.pdf')], captureIo())).toBe(2);
  });
});
