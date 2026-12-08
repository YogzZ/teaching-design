import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { safeParseZh } from '../schema/issues.ts';
import { EVAL_DIR } from './rubric.ts';

/** 评测课题 `eval/cases/<id>/`：`lesson.yml`（输入）+ `expect.yml`（期望说明）。 */

export const CASES_DIR = join(EVAL_DIR, 'cases');

/** 能用程序判断的检查：取教案或页计划中某个位置的值，与期望比较。 */
export const CheckSchema = z
  .strictObject({
    description: z.string().min(1),
    /** 如 `lessonPlan.teachingContent.source`、`deckPlan.slides`；数字段表示数组下标。 */
    path: z.string().regex(/^(lessonPlan|deckPlan)(\.[A-Za-z0-9_]+)*$/),
    equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
    contains: z.string().min(1).optional(),
    minItems: z.number().int().nonnegative().optional(),
    maxItems: z.number().int().nonnegative().optional(),
    exists: z.boolean().optional(),
  })
  .refine(
    (c) => [c.equals, c.contains, c.minItems, c.maxItems, c.exists].some((v) => v !== undefined),
    { error: '至少指定 equals、contains、minItems、maxItems、exists 中的一种' },
  );
export type Check = z.output<typeof CheckSchema>;

export const ExpectSchema = z.strictObject({
  id: z.string(),
  summary: z.string().min(1),
  /** 重点检验的评审项编号（rubric.md）。 */
  focus: z.array(z.string()).min(1),
  mustHave: z.array(z.string().min(1)).min(1),
  redFlags: z.array(z.string().min(1)).min(1),
  checks: z.array(CheckSchema).optional(),
});
export type Expectation = z.output<typeof ExpectSchema>;

export interface EvalCase {
  id: string;
  dir: string;
  lessonPath: string;
  expect: Expectation;
}

export async function listCaseIds(dir = CASES_DIR): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

export async function loadCase(id: string, dir = CASES_DIR): Promise<EvalCase> {
  const caseDir = join(dir, id);
  const expectPath = join(caseDir, 'expect.yml');
  let raw: unknown;
  try {
    raw = parseYaml(await readFile(expectPath, 'utf8'));
  } catch (error) {
    throw new Error(`读不出 ${expectPath}：${(error as Error).message}`, { cause: error });
  }
  const parsed = safeParseZh(ExpectSchema, raw);
  if (!parsed.ok) {
    throw new Error(
      `${expectPath} 不合法：\n${parsed.issues.map((i) => `  - ${i.path}：${i.message}`).join('\n')}`,
    );
  }
  if (parsed.value.id !== id) {
    throw new Error(`${expectPath} 的 id 是 "${parsed.value.id}"，与目录名 "${id}" 不一致`);
  }
  return { id, dir: caseDir, lessonPath: join(caseDir, 'lesson.yml'), expect: parsed.value };
}

/** 按点分路径取值：`lessonPlan.phases.0.name`。取不到时返回 undefined。 */
export function getPath(root: Record<string, unknown>, path: string): unknown {
  let value: unknown = root;
  for (const key of path.split('.')) {
    if (Array.isArray(value) && /^\d+$/.test(key)) value = value[Number(key)];
    else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      value = (value as Record<string, unknown>)[key];
    } else return undefined;
  }
  return value;
}

export interface CheckResult {
  description: string;
  ok: boolean;
  /** 实际取到的值，给人看。 */
  actual: string;
}

function describe(value: unknown): string {
  if (value === undefined) return '（不存在）';
  if (Array.isArray(value)) return `${String(value.length)} 项`;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

export function runCheck(check: Check, data: Record<string, unknown>): CheckResult {
  const value = getPath(data, check.path);
  const results: boolean[] = [];
  if (check.exists !== undefined) results.push((value !== undefined) === check.exists);
  if (check.equals !== undefined) results.push(value === check.equals);
  if (check.contains !== undefined) {
    results.push(typeof value === 'string' && value.includes(check.contains));
  }
  if (check.minItems !== undefined) {
    results.push(Array.isArray(value) && value.length >= check.minItems);
  }
  if (check.maxItems !== undefined) {
    results.push(Array.isArray(value) && value.length <= check.maxItems);
  }
  return { description: check.description, ok: results.every(Boolean), actual: describe(value) };
}
