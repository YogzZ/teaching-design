import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkConstraints } from '../src/methods/constraints.ts';
import { listMethods, loadMethod, MethodError } from '../src/methods/load.ts';
import { parseLessonPlan } from '../src/schema/lesson-plan.ts';
import { loadFixture } from './helpers.ts';

function methodsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'td-methods-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const front = (extra = '') => `---\ntitle: 测试方法\ndescription: 说明\n${extra}---\n\n# 正文\n`;

describe('core-literacy 方法', () => {
  it('可以加载，物理课选用科学学科指南', async () => {
    const method = await loadMethod('core-literacy', '物理');
    expect(method.title).toBe('核心素养教学设计');
    expect(method.body).toContain('学习契约');
    expect(method.body).not.toContain('---');
    expect(method.references.map((r) => r.file)).toEqual([
      'core-literacy.md',
      'subjects/science.md',
    ]);
    expect(method.constraints?.requiredSections).toContain('authenticContext');
  });

  it('按学科选参考资料', async () => {
    const files = async (subject: string) =>
      (await loadMethod('core-literacy', subject)).references.map((r) => r.file);
    expect(await files('数学')).toEqual(['core-literacy.md', 'subjects/mathematics.md']);
    expect(await files('语文')).toEqual(['core-literacy.md', 'subjects/languages.md']);
    expect(await files('道德与法治')).toEqual(['core-literacy.md', 'subjects/humanities.md']);
    expect(await files('体育与健康')).toEqual(['core-literacy.md']);
  });

  it('样例教案满足该方法的规则', async () => {
    const method = await loadMethod('core-literacy', '物理');
    const plan = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
    if (!plan.ok || !method.constraints) throw new Error('fixture');
    expect(checkConstraints(plan.value, method.constraints)).toEqual([]);
  });

  it('列出可用方法', async () => {
    expect(await listMethods()).toContain('core-literacy');
  });
});

describe('loadMethod', () => {
  it('id 不合法时拒绝（防止路径穿越）', async () => {
    await expect(loadMethod('../etc', '物理')).rejects.toThrow(MethodError);
  });

  it('找不到方法时列出可用方法', async () => {
    const dir = methodsDir({ 'a/METHOD.md': front() });
    await expect(loadMethod('b', '物理', dir)).rejects.toThrow('可用的方法：a');
  });

  it('没有 constraints.json 时规则为空', async () => {
    const dir = methodsDir({ 'a/METHOD.md': front() });
    const method = await loadMethod('a', '物理', dir);
    expect(method.constraints).toBeUndefined();
    expect(method.body).toBe('# 正文');
  });

  it('bySubject 关键词大小写不敏感匹配', async () => {
    const dir = methodsDir({
      'a/METHOD.md': front('references:\n  bySubject:\n    sub.md: [Python]\n'),
      'a/references/sub.md': '指南',
    });
    const method = await loadMethod('a', 'python 编程', dir);
    expect(method.references.map((r) => r.file)).toEqual(['sub.md']);
  });

  it('frontmatter、规则文件、参考资料有问题时报错', async () => {
    const dir = methodsDir({
      'nofront/METHOD.md': '# 正文',
      'badfront/METHOD.md': '---\ntitle: x\n---\n',
      'badrules/METHOD.md': front(),
      'badrules/constraints.json': '{"phaseCuont": {}}',
      'badref/METHOD.md': front('references:\n  always: [missing.md]\n'),
    });
    await expect(loadMethod('nofront', '', dir)).rejects.toThrow('缺少 YAML frontmatter');
    await expect(loadMethod('badfront', '', dir)).rejects.toThrow('frontmatter 不合法');
    await expect(loadMethod('badrules', '', dir)).rejects.toThrow('规则文件');
    await expect(loadMethod('badref', '', dir)).rejects.toThrow('读不出参考资料');
  });
});
