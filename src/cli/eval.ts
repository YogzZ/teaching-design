import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { listCaseIds, loadCase, type EvalCase } from '../eval/cases.ts';
import { renderReport } from '../eval/report.ts';
import { RunResultsSchema, type RunResults } from '../eval/results.ts';
import { itemsForMethod, loadRubric } from '../eval/rubric.ts';
import { estimateCalls, runEval } from '../eval/run.ts';
import { LlmConfigError, type LlmProvider } from '../llm/index.ts';
import { DEFAULT_METHOD_ID, loadMethod, MethodError } from '../methods/load.ts';
import { InputError, loadLessonInput } from '../pipeline/lesson-input.ts';
import { EXIT, type Io } from './io.ts';
import {
  parseMaxAttempts,
  resolveProvider,
  resolveProviderWithModel,
  usageLogPath,
  type LlmDeps,
} from './llm.ts';

export interface EvalDeps extends LlmDeps {
  /** 测试时注入评审用的假 provider。 */
  judgeProvider?: LlmProvider;
  /** 确认提示；测试时注入。返回 true 表示继续。 */
  confirm?: (question: string) => Promise<boolean>;
  now?: () => Date;
}

const USAGE =
  '用法：td eval [--only <id,...>] [-o, --out <目录>] [--judge-model <模型>] [--max-attempts <n>] [--yes]\n' +
  '  --only         只跑这些课题（逗号分隔），默认全部\n' +
  '  -o, --out      评测目录，默认 out/eval/<时间>；指向已有目录时沿用已生成的教案和页计划，只重新评审\n' +
  '  --judge-model  评审用的模型，默认与生成相同\n' +
  '  --yes          不再确认调用次数\n';

export const RESULTS_FILE = 'results.json';
export const REPORT_FILE = 'report.md';

async function defaultConfirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

/** 找到 out/eval 下、除本次以外最近一次的 results.json，用于对比。 */
async function previousResults(
  evalRoot: string,
  current: string,
): Promise<{ label: string; results: RunResults } | undefined> {
  if (!existsSync(evalRoot)) return undefined;
  const dirs = (await readdir(evalRoot, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && join(evalRoot, e.name) !== current)
    .map((e) => e.name)
    .sort()
    .reverse();
  for (const name of dirs) {
    const path = join(evalRoot, name, RESULTS_FILE);
    if (!existsSync(path)) continue;
    try {
      const parsed = RunResultsSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
      if (parsed.success) return { label: name, results: parsed.data };
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * td eval：对评测课题依次生成并由模型按 eval/rubric.md 评审，输出 report.md。
 * 调用模型前显示将要调用的次数，需要确认（或 --yes）。
 */
export async function runEvalCommand(args: string[], io: Io, deps: EvalDeps = {}): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        only: { type: 'string' },
        out: { type: 'string', short: 'o' },
        'judge-model': { type: 'string' },
        'max-attempts': { type: 'string' },
        yes: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n${USAGE}`);
    return EXIT.usage;
  }
  const maxAttempts = parseMaxAttempts(parsed.values['max-attempts']);
  if (!maxAttempts.ok) {
    io.err(`${maxAttempts.message}\n`);
    return EXIT.usage;
  }

  // ── 前置检查：课题、方法、评审标准、模型配置，全部在调用模型之前 ──
  const now = deps.now ?? (() => new Date());
  const evalRoot = join(cwd, 'out', 'eval');
  const runDir = parsed.values.out
    ? resolve(cwd, parsed.values.out)
    : join(evalRoot, now().toISOString().replace(/[:.]/g, '-'));
  let cases: { evalCase: EvalCase; method: string }[];
  let provider: LlmProvider;
  let judgeProvider: LlmProvider;
  try {
    const all = await listCaseIds();
    let wanted = all;
    if (parsed.values.only !== undefined) {
      wanted = parsed.values.only
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '');
      if (wanted.length === 0) {
        io.err(`--only 不能为空。可用的课题：${all.join('、')}\n`);
        return EXIT.usage;
      }
    }
    const unknown = wanted.filter((id) => !all.includes(id));
    if (unknown.length > 0) {
      io.err(`没有这些课题：${unknown.join('、')}\n可用的课题：${all.join('、')}\n`);
      return EXIT.usage;
    }
    const rubric = await loadRubric();
    cases = [];
    for (const id of wanted) {
      const evalCase = await loadCase(id);
      const { input } = await loadLessonInput(evalCase.lessonPath);
      const method = input.method ?? DEFAULT_METHOD_ID;
      await loadMethod(method, input.subject);
      itemsForMethod(rubric, method);
      cases.push({ evalCase, method });
    }
    provider = resolveProvider(deps, cwd);
    const judgeModel = parsed.values['judge-model'];
    judgeProvider =
      deps.judgeProvider ??
      (judgeModel ? resolveProviderWithModel(deps, cwd, judgeModel) : provider);

    const calls = estimateCalls(runDir, wanted);
    io.err(
      `课题 ${String(cases.length)} 个；生成模型 ${provider.id}，评审模型 ${judgeProvider.id}\n` +
        `预计调用模型 ${String(calls.generation + calls.judge)} 次（生成 ${String(calls.generation)}、评审 ${String(calls.judge)}）；未通过校验时每步最多重试到 ${String(maxAttempts.value ?? 3)} 轮\n` +
        `输出目录：${relative(cwd, runDir)}\n`,
    );
    if (!parsed.values.yes) {
      const ok = await (deps.confirm ?? defaultConfirm)('继续吗？[y/N] ');
      if (!ok) {
        io.err('已取消，没有调用模型。需要非交互运行时加 --yes。\n');
        return EXIT.usage;
      }
    }
    const results = await runEval({
      cases,
      rubric,
      runDir,
      cwd,
      provider,
      judgeProvider,
      usageLogPath: usageLogPath(cwd),
      io,
      now,
      ...(maxAttempts.value === undefined ? {} : { maxAttempts: maxAttempts.value }),
    });

    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, RESULTS_FILE), JSON.stringify(results, null, 2) + '\n');
    const previous = await previousResults(evalRoot, runDir);
    await writeFile(join(runDir, REPORT_FILE), renderReport(results, previous));

    const done = results.cases.filter((c) => c.status === 'ok').length;
    io.out(
      `\n评测完成：${String(done)}/${String(results.cases.length)} 个课题完成评审。报告：${relative(cwd, join(runDir, REPORT_FILE))}\n`,
    );
    return done === results.cases.length ? EXIT.ok : EXIT.failed;
  } catch (error) {
    if (
      error instanceof InputError ||
      error instanceof MethodError ||
      error instanceof LlmConfigError
    ) {
      io.err(`${error.message}\n`);
      return EXIT.usage;
    }
    io.err(`${(error as Error).message}\n`);
    return EXIT.failed;
  }
}
