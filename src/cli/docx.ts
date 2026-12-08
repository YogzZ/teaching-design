import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { LESSON_PLAN_DOCX_FILE, renderLessonPlanDocx } from '../render/docx/lesson-plan.ts';
import { formatIssues } from '../schema/issues.ts';
import { parseLessonPlan } from '../schema/lesson-plan.ts';
import { EXIT, readJsonFile, type Io } from './io.ts';

export { LESSON_PLAN_DOCX_FILE };
const USAGE = '用法：td docx <lesson-plan.json> [-o, --out <文件.docx>]\n';

/**
 * td docx：教案导出为 Word。只要求教案结构合法，不检查方法规则——
 * 老师手改过的教案即使不再满足某条规则，也应能导出。
 */
export async function runDocx(args: string[], io: Io, cwd = process.cwd()): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: { out: { type: 'string', short: 'o' } },
      allowPositionals: true,
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n${USAGE}`);
    return EXIT.usage;
  }
  const [planArg, ...extra] = parsed.positionals;
  if (planArg === undefined || extra.length > 0) {
    io.err(USAGE);
    return EXIT.usage;
  }
  const planPath = resolve(cwd, planArg);
  const outPath = parsed.values.out
    ? resolve(cwd, parsed.values.out)
    : join(dirname(planPath), LESSON_PLAN_DOCX_FILE);
  if (!outPath.toLowerCase().endsWith('.docx')) {
    io.err(`输出文件必须以 .docx 结尾：${parsed.values.out ?? outPath}\n`);
    return EXIT.usage;
  }

  const loaded = await readJsonFile(planPath, '教案');
  if (!loaded.ok) {
    io.err(`${loaded.message}\n`);
    return EXIT.usage;
  }
  const plan = parseLessonPlan(loaded.value);
  if (!plan.ok) {
    io.err(
      `教案结构不合法（${String(plan.issues.length)} 处），无法导出：\n${formatIssues(plan.issues, '  ')}\n`,
    );
    return EXIT.failed;
  }

  try {
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, await renderLessonPlanDocx(plan.value));
  } catch (error) {
    io.err(`写入 ${relative(cwd, outPath)} 失败：${(error as Error).message}\n`);
    return EXIT.failed;
  }
  io.out(`已导出 Word 教案：${relative(cwd, outPath)}\n`);
  return EXIT.ok;
}
