import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { LlmConfigError, type LlmProvider } from '../llm/index.ts';
import { formatIssues, GenerationFailedError, totalUsage } from '../llm/structured.ts';
import { sumTotals, type UsageTotal } from '../llm/usage.ts';
import { DEFAULT_METHOD_ID, loadMethod, MethodError } from '../methods/load.ts';
import { checkDeckPlan, DECK_PLAN_FILE, generateDeckPlan } from '../pipeline/deck-plan.ts';
import { InputError, loadLessonInput } from '../pipeline/lesson-input.ts';
import { defaultOutDir, generateLessonPlan, LESSON_PLAN_FILE } from '../pipeline/lesson-plan.ts';
import { readRunRecord, sha256 } from '../pipeline/run-record.ts';
import { renderLessonPlanDocx } from '../render/docx/lesson-plan.ts';
import { renderDeckPptx } from '../render/pptx/deck.ts';
import { DEFAULT_TEMPLATE_ID, loadTemplate, TemplateError } from '../render/pptx/template.ts';
import { parseDeckPlan, templateIdOf, type DeckPlan } from '../schema/deck-plan.ts';
import type { Template } from '../schema/layout.ts';
import { parseLessonPlan, type LessonPlan } from '../schema/lesson-plan.ts';
import { DECK_PPTX_FILE } from './deck.ts';
import { LESSON_PLAN_DOCX_FILE } from './docx.ts';
import { EXIT, type Io } from './io.ts';
import {
  parseMaxAttempts,
  progress,
  resolveProvider,
  usageLine,
  usageLogPath,
  type LlmDeps,
} from './llm.ts';

const USAGE =
  '用法：td all <lesson.yml> [-o, --out <目录>] [-m, --method <方法>] [-t, --template <模板>] [--max-attempts <n>] [--force]\n';

/** 中止整个流程、尚未调用模型的错误。 */
class StopError extends Error {
  override name = 'StopError';
}

type DeckDecision =
  | { action: 'generate'; reason: string }
  | { action: 'reuse'; reason: string; warn?: boolean }
  | { action: 'conflict'; reason: string };

/**
 * 判断已有的 deck-plan.json 能否沿用：
 * - 教案没变（与生成页计划时记录的指纹一致）→ 沿用；
 * - 教案变了、页计划没被手改 → 重新生成；
 * - 教案和页计划都被改过 → 冲突，停下来让老师决定；
 * - 没有运行记录（手写或旧版本生成）→ 无法判断，沿用并提示。
 */
async function decideDeck(
  outDir: string,
  deckPath: string,
  lessonPlanSha: string | undefined,
): Promise<DeckDecision> {
  if (!existsSync(deckPath)) return { action: 'generate', reason: '页计划不存在' };
  const record = (await readRunRecord(outDir)).deckPlan;
  if (record?.lessonPlanSha256 === undefined) {
    return {
      action: 'reuse',
      warn: true,
      reason: '没有生成记录，无法判断是否过期；如教案改过，请用 td deck --force 重新生成',
    };
  }
  if (record.lessonPlanSha256 === lessonPlanSha) return { action: 'reuse', reason: '教案未改动' };
  const deckSha = sha256(await readFile(deckPath, 'utf8'));
  if (deckSha === record.outputSha256) {
    return { action: 'generate', reason: '教案已改动，页计划未手改' };
  }
  return {
    action: 'conflict',
    reason:
      '教案和页计划在上次生成后都被改动过。为避免覆盖你对页计划的修改，已停止。\n' +
      '  - 要按新教案重新生成页计划：td deck <lesson-plan.json> --force，再运行 td all；\n' +
      '  - 要保留现在的页计划：td pptx <deck-plan.json>。',
  };
}

async function readLessonPlan(path: string): Promise<{ plan: LessonPlan; sha: string }> {
  let text: string;
  let json: unknown;
  try {
    text = await readFile(path, 'utf8');
    json = JSON.parse(text);
  } catch (error) {
    throw new StopError(`读不出教案 ${path}：${(error as Error).message}`);
  }
  const parsed = parseLessonPlan(json);
  if (!parsed.ok) {
    throw new StopError(
      `已有的教案 ${path} 结构不合法（${String(parsed.issues.length)} 处），请修正或加 --force 重新生成：\n${formatIssues(parsed.issues)}`,
    );
  }
  return { plan: parsed.value, sha: sha256(text) };
}

async function readDeckPlan(path: string): Promise<{ deck: DeckPlan; template: Template }> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new StopError(`读不出页计划 ${path}：${(error as Error).message}`);
  }
  const template = await loadTemplate(templateIdOf(json) ?? DEFAULT_TEMPLATE_ID);
  const parsed = parseDeckPlan(template, json);
  if (!parsed.ok) {
    throw new StopError(
      `已有的页计划 ${path} 结构不合法（${String(parsed.issues.length)} 处）：\n${formatIssues(parsed.issues)}`,
    );
  }
  return { deck: parsed.value, template };
}

/**
 * td all：①教案 → Word → ②页计划 → ③PPT。
 *
 * 已有的 lesson-plan.json、deck-plan.json 默认沿用（可能有老师的修改），只生成缺失或过期的；
 * Word 和 PPT 是派生文件，每次重新导出。需要调用模型时，所有前置条件在第一次调用前检查完。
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
  const force = parsed.values.force;
  const show = (path: string) => relative(cwd, path);

  // ── 前置检查：不调用模型 ──
  let provider: LlmProvider | undefined;
  let outDir: string;
  let lesson: Awaited<ReturnType<typeof loadLessonInput>>;
  let method: Awaited<ReturnType<typeof loadMethod>>;
  let template: Template;
  let generateLesson: boolean;
  let deckDecision: DeckDecision;
  let existingLesson: { plan: LessonPlan; sha: string } | undefined;
  try {
    lesson = await loadLessonInput(resolve(cwd, inputPath));
    method = await loadMethod(
      parsed.values.method ?? lesson.input.method ?? DEFAULT_METHOD_ID,
      lesson.input.subject,
    );
    template = await loadTemplate(parsed.values.template ?? DEFAULT_TEMPLATE_ID);
    outDir = parsed.values.out
      ? resolve(cwd, parsed.values.out)
      : defaultOutDir(lesson.input.title, cwd);

    const planPath = join(outDir, LESSON_PLAN_FILE);
    const deckPath = join(outDir, DECK_PLAN_FILE);
    generateLesson = force || !existsSync(planPath);
    if (!generateLesson) existingLesson = await readLessonPlan(planPath);

    if (force) {
      deckDecision = { action: 'generate', reason: '--force' };
    } else if (generateLesson) {
      // 教案要新生成：已有的页计划必然过期，没被手改才能覆盖。
      const d = await decideDeck(outDir, deckPath, undefined);
      deckDecision =
        d.action === 'reuse' && d.warn
          ? {
              action: 'conflict',
              reason:
                '教案不存在而页计划已存在，且没有生成记录，无法判断能否覆盖。请移走 deck-plan.json 或加 --force。',
            }
          : d.action === 'reuse'
            ? { action: 'generate', reason: '教案将重新生成' }
            : d;
    } else {
      deckDecision = await decideDeck(outDir, deckPath, existingLesson?.sha);
    }
    if (deckDecision.action === 'conflict') throw new StopError(deckDecision.reason);

    if (generateLesson || deckDecision.action === 'generate') provider = resolveProvider(deps, cwd);
  } catch (error) {
    if (
      error instanceof StopError ||
      error instanceof InputError ||
      error instanceof MethodError ||
      error instanceof TemplateError ||
      error instanceof LlmConfigError
    ) {
      io.err(`${error.message}\n`);
      return EXIT.usage;
    }
    throw error;
  }

  if (provider) io.err(`模型：${provider.id}，方法：${method.title}，模板：${template.name}\n`);
  const planPath = join(outDir, LESSON_PLAN_FILE);
  const deckPath = join(outDir, DECK_PLAN_FILE);
  const results: string[] = [];
  const attempts = maxAttempts.value === undefined ? {} : { maxAttempts: maxAttempts.value };
  const usageLog = { usageLogPath: usageLogPath(cwd) };
  const usages: [string, UsageTotal][] = [];
  /** 结束时（成功或失败）列出本次每一步的用量和合计。 */
  const reportUsage = () => {
    if (usages.length === 0) return;
    const lines = usages.map(([label, u]) => usageLine(label, u));
    if (usages.length > 1) lines.push(usageLine('合计', sumTotals(usages.map(([, u]) => u))));
    io.err(lines.map((l) => `${l}\n`).join(''));
  };

  try {
    // ① 教案
    let plan: LessonPlan;
    let planSha: string;
    if (generateLesson && provider) {
      const generated = await generateLessonPlan({
        input: lesson.input,
        materials: lesson.materials,
        method,
        provider,
        outDir,
        ...attempts,
        ...usageLog,
        onEvent: progress(io, '教案'),
      }).catch((error: unknown) => {
        if (error instanceof GenerationFailedError) usages.push(['教案', error.usage]);
        throw error;
      });
      usages.push(['教案', totalUsage(generated.attempts)]);
      ({ plan, sha: planSha } = await readLessonPlan(planPath));
      results.push(`教案：已生成 ${show(planPath)}`);
    } else if (existingLesson) {
      ({ plan, sha: planSha } = existingLesson);
      results.push(`教案：沿用 ${show(planPath)}`);
    } else {
      throw new Error('内部错误：没有教案');
    }

    // Word
    const docxPath = join(outDir, LESSON_PLAN_DOCX_FILE);
    await writeFile(docxPath, await renderLessonPlanDocx(plan));
    results.push(`Word：已导出 ${show(docxPath)}`);

    // ② 页计划
    let deck: DeckPlan;
    let deckTemplate: Template;
    if (deckDecision.action === 'generate' && provider) {
      if (!force && existsSync(deckPath)) io.err(`页计划：${deckDecision.reason}，重新生成\n`);
      const result = await generateDeckPlan({
        plan,
        template,
        provider,
        outPath: deckPath,
        lessonPlanSha256: planSha,
        ...attempts,
        ...usageLog,
        onEvent: progress(io, '页计划'),
      }).catch((error: unknown) => {
        if (error instanceof GenerationFailedError) usages.push(['页计划', error.usage]);
        throw error;
      });
      usages.push(['页计划', totalUsage(result.attempts)]);
      deck = result.deck;
      deckTemplate = template;
      results.push(`页计划：已生成 ${show(deckPath)}（${String(deck.slides.length)} 页）`);
    } else {
      ({ deck, template: deckTemplate } = await readDeckPlan(deckPath));
      if (deckDecision.action === 'reuse' && deckDecision.warn) {
        io.err(`页计划：${deckDecision.reason}\n`);
      }
      if (parsed.values.template !== undefined && deckTemplate.id !== template.id) {
        io.err(
          `页计划使用模板 ${deckTemplate.id}，与 --template ${template.id} 不同；按页计划的模板渲染\n`,
        );
      }
      results.push(`页计划：沿用 ${show(deckPath)}（${String(deck.slides.length)} 页）`);
    }

    // ③ PPT
    const issues = checkDeckPlan(deck, deckTemplate);
    if (issues.length > 0) {
      throw new StopError(
        `页计划不符合规则（${String(issues.length)} 处），请修改 ${show(deckPath)} 后运行 td pptx：\n${formatIssues(issues)}`,
      );
    }
    const pptxPath = join(outDir, DECK_PPTX_FILE);
    await writeFile(pptxPath, await renderDeckPptx(deck, deckTemplate));
    results.push(`PPT：已导出 ${show(pptxPath)}`);

    io.out(results.map((r) => `${r}\n`).join(''));
    reportUsage();
    return EXIT.ok;
  } catch (error) {
    if (results.length > 0) io.out(results.map((r) => `${r}\n`).join(''));
    reportUsage();
    if (error instanceof GenerationFailedError || error instanceof StopError) {
      io.err(`${error.message}\n`);
    } else if (error instanceof TemplateError) {
      io.err(`${error.message}\n`);
    } else {
      io.err(`调用模型失败：${(error as Error).message}\n`);
    }
    return EXIT.failed;
  }
}
