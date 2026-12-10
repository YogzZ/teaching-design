import { parseArgs } from 'node:util';
import { sumTotals, type UsageTotal } from '../llm/usage.ts';
import { DECK_PPTX_FILE, LESSON_PLAN_DOCX_FILE, runLessonPipeline } from '../pipeline/all.ts';
import { EXIT, type Io } from './io.ts';
import {
  parseMaxAttempts,
  progress,
  resolveImageProvider,
  resolveProvider,
  usageLine,
  usageLogPath,
  type LlmDeps,
} from './llm.ts';

export { DECK_PPTX_FILE, LESSON_PLAN_DOCX_FILE };

const USAGE =
  '用法：td all <lesson.yml> [-o, --out <目录>] [-m, --method <方法>] [-t, --template <模板>] [--max-attempts <n>] [--force] [--no-images]\n';

function reportUsages(io: Io, usages: readonly [string, UsageTotal][]): void {
  if (usages.length === 0) return;
  const lines = usages.map(([label, u]) => usageLine(label, u));
  if (usages.length > 1) lines.push(usageLine('合计', sumTotals(usages.map(([, u]) => u))));
  io.err(lines.map((l) => `${l}\n`).join(''));
}

/**
 * td all：①教案 → Word → ②页计划 → ③PPT。
 */
export async function runAll(args: string[], io: Io, deps: LlmDeps = {}): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        out: { type: 'string', short: 'o' },
        method: { type: 'string', short: 'm' },
        template: { type: 'string', short: 't' },
        'max-attempts': { type: 'string' },
        force: { type: 'boolean', default: false },
        'no-images': { type: 'boolean', default: false },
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
  const maxAttempts = parseMaxAttempts(parsed.values['max-attempts']);
  if (!maxAttempts.ok) {
    io.err(`${maxAttempts.message}\n`);
    return EXIT.usage;
  }

  const result = await runLessonPipeline({
    inputPath,
    cwd,
    ...(parsed.values.out === undefined ? {} : { outDir: parsed.values.out }),
    ...(parsed.values.method === undefined ? {} : { method: parsed.values.method }),
    ...(parsed.values.template === undefined ? {} : { template: parsed.values.template }),
    ...(maxAttempts.value === undefined ? {} : { maxAttempts: maxAttempts.value }),
    force: parsed.values.force,
    noImages: parsed.values['no-images'],
    getProvider: () => resolveProvider(deps, cwd),
    getImageProvider: () => resolveImageProvider(deps, cwd),
    usageLogPath: usageLogPath(cwd),
    onLog: (msg) => {
      io.err(msg);
    },
    onEvent: (step, event) => {
      progress(io, step)(event);
    },
  });

  if (result.steps.length > 0) io.out(result.steps.map((s) => `${s}\n`).join(''));
  reportUsages(io, result.usages);

  if (result.ok) return EXIT.ok;
  io.err(`${result.error}\n`);
  return result.exitKind === 'usage' ? EXIT.usage : EXIT.failed;
}
