import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { DEFAULT_METHOD_ID, loadMethod } from '../src/methods/load.ts';
import { loadLessonInput } from '../src/pipeline/lesson-input.ts';

/** 评测课题本身的合法性：输入能运行、期望说明格式正确、引用的评审项存在。 */

const EVAL_DIR = fileURLToPath(new URL('../eval/', import.meta.url));
const casesDir = join(EVAL_DIR, 'cases');
const caseIds = readdirSync(casesDir, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

const rubric = readFileSync(join(EVAL_DIR, 'rubric.md'), 'utf8');
const rubricIds = new Set([
  ...[...rubric.matchAll(/^### ([A-Z]+-\d+) /gm)].map((m) => m[1]),
  ...[...rubric.matchAll(/^- \*\*(M-[A-Z]+-\d+) /gm)].map((m) => m[1]),
]);

/** 方法 id → 评审标准里该方法的编号前缀。 */
const METHOD_PREFIX: Record<string, string> = {
  'core-literacy': 'M-CL-',
  'understanding-by-design': 'M-UBD-',
  'predict-observe-explain': 'M-POE-',
  'zone-of-proximal-development': 'M-ZPD-',
  'feynman-learning': 'M-FEY-',
};

const ExpectSchema = z.strictObject({
  id: z.string(),
  summary: z.string().min(1),
  focus: z.array(z.string()).min(1),
  mustHave: z.array(z.string().min(1)).min(1),
  redFlags: z.array(z.string().min(1)).min(1),
});

describe('评审标准', () => {
  it('包含通用、方法、页计划三部分的编号', () => {
    expect([...rubricIds].filter((id) => id?.startsWith('LP-'))).toHaveLength(11);
    expect([...rubricIds].filter((id) => id?.startsWith('DP-'))).toHaveLength(5);
    for (const prefix of Object.values(METHOD_PREFIX)) {
      expect([...rubricIds].some((id) => id?.startsWith(prefix))).toBe(true);
    }
  });
});

describe('评测课题', () => {
  it('有 12 个，且覆盖全部 5 个教学方法', async () => {
    expect(caseIds).toHaveLength(12);
    const methods = await Promise.all(
      caseIds.map(
        async (id) =>
          (await loadLessonInput(join(casesDir, id, 'lesson.yml'))).input.method ??
          DEFAULT_METHOD_ID,
      ),
    );
    expect(new Set(methods)).toEqual(new Set(Object.keys(METHOD_PREFIX)));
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
      for (const ref of expectation.focus) expect(rubricIds, `未知评审项 ${ref}`).toContain(ref);

      const { input } = await loadLessonInput(join(casesDir, id, 'lesson.yml'));
      const prefix = METHOD_PREFIX[input.method ?? DEFAULT_METHOD_ID] ?? '';
      const methodRefs = expectation.focus.filter((ref) => ref.startsWith('M-'));
      for (const ref of methodRefs)
        expect(ref.startsWith(prefix), `${ref} 不属于本课题的方法`).toBe(true);
    });
  });
});
