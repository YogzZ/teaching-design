import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { ExpectSchema } from '../src/eval/cases.ts';
import { itemsForMethod, loadRubric } from '../src/eval/rubric.ts';
import { DEFAULT_METHOD_ID, loadMethod } from '../src/methods/load.ts';
import { loadLessonInput } from '../src/pipeline/lesson-input.ts';

/** 评测课题本身的合法性：输入能运行、期望说明格式正确、引用的评审项存在。 */

const EVAL_DIR = fileURLToPath(new URL('../eval/', import.meta.url));
const casesDir = join(EVAL_DIR, 'cases');
const caseIds = readdirSync(casesDir, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

const rubric = await loadRubric();

describe('评审标准', () => {
  it('包含通用、方法、页计划三部分的编号', () => {
    expect(rubric.lessonPlan).toHaveLength(11);
    expect(rubric.deckPlan).toHaveLength(5);
    expect(Object.keys(rubric.methods).length).toBeGreaterThanOrEqual(5);
  });
});

describe('评测课题', () => {
  it('有 12 个，且覆盖 rubric.md 中的全部教学方法', async () => {
    expect(caseIds).toHaveLength(12);
    const methods = await Promise.all(
      caseIds.map(
        async (id) =>
          (await loadLessonInput(join(casesDir, id, 'lesson.yml'))).input.method ??
          DEFAULT_METHOD_ID,
      ),
    );
    expect(new Set(methods)).toEqual(new Set(Object.keys(rubric.methods)));
  });

  describe.each(caseIds)('%s', (id) => {
    it('lesson.yml 能加载，方法存在', async () => {
      const { input } = await loadLessonInput(join(casesDir, id, 'lesson.yml'));
      await expect(
        loadMethod(input.method ?? DEFAULT_METHOD_ID, input.subject),
      ).resolves.toBeDefined();
    });

    it('expect.yml 格式正确，引用的评审项存在且与方法一致', async () => {
      const expectation = ExpectSchema.parse(
        parseYaml(readFileSync(join(casesDir, id, 'expect.yml'), 'utf8')),
      );
      expect(expectation.id).toBe(id);

      const { input } = await loadLessonInput(join(casesDir, id, 'lesson.yml'));
      const method = input.method ?? DEFAULT_METHOD_ID;
      const items = itemsForMethod(rubric, method);
      const allowedIds = new Set(
        [...items.lessonPlan, ...items.method, ...items.deckPlan].map((item) => item.id),
      );
      for (const ref of expectation.focus) {
        expect(allowedIds, `未知或不属于方法 ${method} 的评审项 ${ref}`).toContain(ref);
      }
    });
  });
});
