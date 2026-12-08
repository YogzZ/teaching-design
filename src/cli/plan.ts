import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createProvider, loadLlmConfig, LlmConfigError, type LlmProvider } from '../llm/index.ts';
import { formatIssues, GenerationFailedError, type GenerateEvent } from '../llm/structured.ts';
import { DEFAULT_METHOD_ID, loadMethod, MethodError } from '../methods/load.ts';
import { InputError, loadLessonInput } from '../pipeline/lesson-input.ts';
import { defaultOutDir, generateLessonPlan, LESSON_PLAN_FILE } from '../pipeline/lesson-plan.ts';
import { EXIT, type Io } from './io.ts';

export interface PlanDeps {
  /** 测试时注入假 provider；不给时按环境变量创建。 */
  provider?: LlmProvider;
  env?: Record<string, string | undefined>;
  cwd?: string;
}

const USAGE =
  '用法：td plan <lesson.yml> [-o, --out <目录>] [-m, --method <方法>] [--max-attempts <n>] [--force]\n';

/** 读取 .env（如果有），已存在的环境变量不会被覆盖。 */
function envWithDotEnv(cwd: string): Record<string, string | undefined> {
  const path = join(cwd, '.env');
  if (existsSync(path)) process.loadEnvFile(path);
  return process.env;
}

function progress(io: Io) {
  return (event: GenerateEvent) => {
    switch (event.type) {
      case 'attempt':
        io.err(`生成教案：第 ${String(event.attempt)}/${String(event.maxAttempts)} 轮……\n`);
        break;
      case 'network-retry': {
        const { retry } = event;
        io.err(
          `  网络错误（${retry.reason}），${String(Math.round(retry.nextDelayMs / 1000))} 秒后重试（${String(retry.attempt)}/${String(retry.maxAttempts - 1)}）\n`,
        );
        break;
      }
      case 'rejected':
        io.err(
          `  未通过校验（${String(event.issues.length)} 处）：\n${formatIssues(event.issues)}\n`,
        );
        break;
    }
  };
}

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
  const maxAttemptsArg = parsed.values['max-attempts'];
  const maxAttempts = maxAttemptsArg === undefined ? undefined : Number(maxAttemptsArg);
  if (maxAttempts !== undefined && (!Number.isInteger(maxAttempts) || maxAttempts < 1)) {
    io.err(`--max-attempts 必须是正整数，实际为 "${String(maxAttemptsArg)}"\n`);
    return EXIT.usage;
  }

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

    const provider = deps.provider ?? createProvider(loadLlmConfig(deps.env ?? envWithDotEnv(cwd)));
    io.err(`模型：${provider.id}，方法：${method.title}（${method.id}）\n`);

    const result = await generateLessonPlan({
      input,
      materials,
      method,
      provider,
      outDir,
      ...(maxAttempts === undefined ? {} : { maxAttempts }),
      onEvent: progress(io),
    });
    io.out(
      `已生成教案：${relative(cwd, result.planPath)}（共 ${String(result.attempts.length)} 轮）\n`,
    );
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
      io.err(`${error.message}\n`);
      return EXIT.failed;
    }
    io.err(`调用模型失败：${(error as Error).message}\n`);
    return EXIT.failed;
  }
}
