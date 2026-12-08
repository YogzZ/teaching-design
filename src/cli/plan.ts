import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { LlmConfigError } from '../llm/index.ts';
import { GenerationFailedError, totalUsage, usageFromError } from '../llm/structured.ts';
import { DEFAULT_METHOD_ID, loadMethod, MethodError } from '../methods/load.ts';
import { InputError, loadLessonInput } from '../pipeline/lesson-input.ts';
import { defaultOutDir, generateLessonPlan, LESSON_PLAN_FILE } from '../pipeline/lesson-plan.ts';
import { EXIT, formatRunError, type Io } from './io.ts';
import {
  parseMaxAttempts,
  progress,
  resolveProvider,
  usageLine,
  usageLogPath,
  type LlmDeps,
} from './llm.ts';

export type PlanDeps = LlmDeps;

const USAGE =
  '用法：td plan <lesson.yml> [-o, --out <目录>] [-m, --method <方法>] [--max-attempts <n>] [--force]\n';

/** td plan <lesson.yml>：生成教案。所有前置条件在调用模型之前检查。 */
export async function runPlan(args: string[], io: Io, deps: PlanDeps = {}): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        out: { type: 'string', short: 'o' },
        method: { type: 'string', short: 'm' },
        'max-attempts': { type: 'string' },
        force: { type: 'boolean', default: false },
      },
      allowPositionals: true,
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n${USAGE}`);
    return EXIT.usage;
  }
  const [inputPath, ...extra] = parsed.positionals;
  if (inputPath === undefined || extra.length > 0) {
    io.err(USAGE);
    return EXIT.usage;
  }
  const maxAttemptsResult = parseMaxAttempts(parsed.values['max-attempts']);
  if (!maxAttemptsResult.ok) {
    io.err(`${maxAttemptsResult.message}\n`);
    return EXIT.usage;
  }
  const maxAttempts = maxAttemptsResult.value;

  try {
    const loaded = await loadLessonInput(resolve(cwd, inputPath));
    const { input, materials } = loaded;
    const method = await loadMethod(
      parsed.values.method ?? input.method ?? DEFAULT_METHOD_ID,
      input.subject,
    );

    const outDir = parsed.values.out
      ? resolve(cwd, parsed.values.out)
      : defaultOutDir(input.title, cwd);
    const planPath = join(outDir, LESSON_PLAN_FILE);
    if (existsSync(planPath) && !parsed.values.force) {
      io.err(
        `${relative(cwd, planPath)} 已存在，可能有你手动修改过的内容。\n` +
          '如要重新生成并覆盖，请加 --force；或用 --out 指定其他目录。\n',
      );
      return EXIT.usage;
    }

    const provider = resolveProvider(deps, cwd);
    io.err(`模型：${provider.id}，方法：${method.title}（${method.id}）\n`);

    const result = await generateLessonPlan({
      input,
      materials,
      method,
      provider,
      outDir,
      ...(maxAttempts === undefined ? {} : { maxAttempts }),
      onEvent: progress(io, '教案'),
      usageLogPath: usageLogPath(cwd),
    });
    io.out(
      `已生成教案：${relative(cwd, result.planPath)}（共 ${String(result.attempts.length)} 轮）\n`,
    );
    io.err(`${usageLine('教案', totalUsage(result.attempts))}\n`);
    return EXIT.ok;
  } catch (error) {
    if (
      error instanceof InputError ||
      error instanceof MethodError ||
      error instanceof LlmConfigError
    ) {
      io.err(`${error.message}\n`);
      return EXIT.usage;
    }
    if (error instanceof GenerationFailedError) {
      io.err(`${error.message}\n${usageLine('教案', error.usage)}\n`);
      return EXIT.failed;
    }
    const partialUsage = usageFromError(error);
    if (partialUsage) io.err(`${usageLine('教案', partialUsage)}\n`);
    io.err(`${formatRunError(error)}\n`);
    return EXIT.failed;
  }
}
