import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { checkConstraints } from '../methods/constraints.ts';
import { loadMethod, MethodError } from '../methods/load.ts';
import { parseConstraints, type Constraints } from '../schema/constraints.ts';
import type { Issue } from '../schema/issues.ts';
import { parseLessonPlan } from '../schema/lesson-plan.ts';
import { EXIT, type Io } from './io.ts';

type Loaded = { ok: true; value: unknown } | { ok: false; message: string };

async function readJson(path: string): Promise<Loaded> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    return { ok: false, message: `读不出文件 ${path}：${(error as Error).message}` };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch (error) {
    return { ok: false, message: `${path} 不是合法的 JSON：${(error as Error).message}` };
  }
}

const formatIssues = (issues: Issue[]) =>
  issues.map((i) => `  - ${i.path}：${i.message}`).join('\n') + '\n';

/** td check <lesson-plan.json> [-m <方法> | -c <constraints.json>] */
export async function runCheck(args: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        constraints: { type: 'string', short: 'c' },
        method: { type: 'string', short: 'm' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n`);
    return EXIT.usage;
  }
  const [planPath, ...extra] = parsed.positionals;
  if (
    planPath === undefined ||
    extra.length > 0 ||
    (parsed.values.method !== undefined && parsed.values.constraints !== undefined)
  ) {
    io.err(
      '用法：td check <lesson-plan.json> [-m, --method <方法> | -c, --constraints <constraints.json>]\n',
    );
    return EXIT.usage;
  }

  // 前置条件先检查：两个文件都读得出来、规则文件本身合法，再检查教案。
  let constraints: Constraints | undefined;
  const constraintsPath = parsed.values.constraints;
  if (constraintsPath !== undefined) {
    const loaded = await readJson(constraintsPath);
    if (!loaded.ok) {
      io.err(`${loaded.message}\n`);
      return EXIT.usage;
    }
    const result = parseConstraints(loaded.value);
    if (!result.ok) {
      io.err(`规则文件 ${constraintsPath} 不合法：\n${formatIssues(result.issues)}`);
      return EXIT.usage;
    }
    constraints = result.value;
  }

  if (parsed.values.method !== undefined) {
    try {
      // 只用到方法的规则，不需要按学科选参考资料。
      constraints = (await loadMethod(parsed.values.method, '')).constraints;
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      io.err(`${error.message}\n`);
      return EXIT.usage;
    }
  }

  const loaded = await readJson(planPath);
  if (!loaded.ok) {
    io.err(`${loaded.message}\n`);
    return EXIT.usage;
  }

  const plan = parseLessonPlan(loaded.value);
  if (!plan.ok) {
    io.err(`教案结构不合法（${String(plan.issues.length)} 处）：\n${formatIssues(plan.issues)}`);
    return EXIT.failed;
  }
  const violations = constraints ? checkConstraints(plan.value, constraints) : [];
  if (violations.length > 0) {
    io.err(`教案不符合规则（${String(violations.length)} 处）：\n${formatIssues(violations)}`);
    return EXIT.failed;
  }

  io.out(constraints ? '教案结构与规则检查通过\n' : '教案结构检查通过（未指定规则文件）\n');
  return EXIT.ok;
}
