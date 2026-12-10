import { parseArgs } from 'node:util';
import { checkConstraints } from '../methods/constraints.ts';
import { loadMethod, MethodError } from '../methods/load.ts';
import { checkDeckPlan } from '../pipeline/deck-plan.ts';
import { DEFAULT_TEMPLATE_ID, loadTemplate, TemplateError } from '../render/pptx/template.ts';
import { parseConstraints, type Constraints } from '../schema/constraints.ts';
import { parseDeckPlan, templateIdOf, warnSlides } from '../schema/deck-plan.ts';
import { formatIssues } from '../schema/issues.ts';
import { parseLessonPlan } from '../schema/lesson-plan.ts';
import { EXIT, readJsonFile, type Io } from './io.ts';

/** td check <lesson-plan.json|deck-plan.json> [-m <方法> | -c <constraints.json>] */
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
      '用法：td check <lesson-plan.json|deck-plan.json> [-m, --method <方法> | -c, --constraints <constraints.json>]\n',
    );
    return EXIT.usage;
  }

  // 前置条件先检查：两个文件都读得出来、规则文件本身合法，再检查教案。
  let constraints: Constraints | undefined;
  const constraintsPath = parsed.values.constraints;
  if (constraintsPath !== undefined) {
    const loaded = await readJsonFile(constraintsPath);
    if (!loaded.ok) {
      io.err(`${loaded.message}\n`);
      return EXIT.usage;
    }
    const result = parseConstraints(loaded.value);
    if (!result.ok) {
      io.err(`规则文件 ${constraintsPath} 不合法：\n${formatIssues(result.issues, '  ')}\n`);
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

  const loaded = await readJsonFile(planPath);
  if (!loaded.ok) {
    io.err(`${loaded.message}\n`);
    return EXIT.usage;
  }

  const templateId = templateIdOf(loaded.value);
  if (templateId !== undefined) {
    if (constraints !== undefined) {
      io.err('检查页计划（deck-plan.json）时不支持 -m / -c 教案规则参数\n');
      return EXIT.usage;
    }
    let template;
    try {
      template = await loadTemplate(templateId || DEFAULT_TEMPLATE_ID);
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      io.err(`${error.message}\n`);
      return EXIT.usage;
    }
    const deck = parseDeckPlan(template, loaded.value);
    if (!deck.ok) {
      io.err(
        `页计划结构不合法（${String(deck.issues.length)} 处）：\n${formatIssues(deck.issues, '  ')}\n`,
      );
      return EXIT.failed;
    }
    const violations = checkDeckPlan(deck.value, template);
    if (violations.length > 0) {
      io.err(
        `页计划不符合规则（${String(violations.length)} 处）：\n${formatIssues(violations, '  ')}\n`,
      );
      return EXIT.failed;
    }
    const warnings = warnSlides(deck.value.slides);
    for (const w of warnings) {
      io.err(`⚠ 提示（${w.path}）：${w.message}\n`);
    }
    io.out(
      warnings.length > 0
        ? `页计划结构与规则检查通过（${String(warnings.length)} 条优化提示）\n`
        : '页计划结构与规则检查通过\n',
    );
    return EXIT.ok;
  }

  const plan = parseLessonPlan(loaded.value);
  if (!plan.ok) {
    io.err(
      `教案结构不合法（${String(plan.issues.length)} 处）：\n${formatIssues(plan.issues, '  ')}\n`,
    );
    return EXIT.failed;
  }
  const violations = constraints ? checkConstraints(plan.value, constraints) : [];
  if (violations.length > 0) {
    io.err(
      `教案不符合规则（${String(violations.length)} 处）：\n${formatIssues(violations, '  ')}\n`,
    );
    return EXIT.failed;
  }

  io.out(constraints ? '教案结构与规则检查通过\n' : '教案结构检查通过（未指定规则文件）\n');
  return EXIT.ok;
}
