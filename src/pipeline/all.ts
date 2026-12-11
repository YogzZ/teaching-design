import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { ImageConfigError, type ImageProvider } from '../image/index.ts';
import {
  formatIssues,
  GenerationFailedError,
  totalUsage,
  usageFromError,
  type GenerateEvent,
} from '../llm/structured.ts';
import { LlmConfigError, type LlmProvider } from '../llm/types.ts';
import type { UsageTotal } from '../llm/usage.ts';
import { DEFAULT_METHOD_ID, loadMethod, MethodError, type Method } from '../methods/load.ts';
import { LESSON_PLAN_DOCX_FILE, renderLessonPlanDocx } from '../render/docx/lesson-plan.ts';
import { auditPptxBuffer } from '../render/pptx/audit.ts';
import { DECK_PPTX_FILE, renderDeckPptx } from '../render/pptx/deck.ts';
import { DEFAULT_TEMPLATE_ID, loadTemplate, TemplateError } from '../render/pptx/template.ts';
import { parseDeckPlan, templateIdOf, warnSlides, type DeckPlan } from '../schema/deck-plan.ts';
import type { Template } from '../schema/layout.ts';
import { parseLessonPlan, type LessonPlan } from '../schema/lesson-plan.ts';
import {
  copyMaterialImagesToOutDir,
  formatImageSummary,
  materializeDeckImages,
} from './deck-images.ts';
import { checkDeckPlan, DECK_PLAN_FILE, generateDeckPlan } from './deck-plan.ts';
import { InputError, loadLessonInput, type LoadedLessonInput } from './lesson-input.ts';
import {
  buildLessonPlanPrompts,
  defaultOutDir,
  generateLessonPlan,
  LESSON_PLAN_FILE,
} from './lesson-plan.ts';
import { readRunRecord, sha256 } from './run-record.ts';

export { DECK_PPTX_FILE, LESSON_PLAN_DOCX_FILE };

export type PipelineErrorCode = 'lesson-conflict' | 'deck-conflict' | 'missing-deck-record';

/** 中止整个流程、尚未调用模型或非模型导致的错误。 */
export class PipelineStopError extends Error {
  override name = 'PipelineStopError';
  readonly code?: PipelineErrorCode;

  constructor(message: string, code?: PipelineErrorCode) {
    super(message);
    if (code !== undefined) this.code = code;
  }
}

export type Decision =
  | { action: 'generate'; reason: string }
  | { action: 'reuse'; reason: string; warn?: boolean }
  | { action: 'conflict'; reason: string };

/**
 * 判断已有的 lesson-plan.json 能否沿用：
 * - 不存在 → 生成；
 * - 没有生成记录 → 沿用并提示；
 * - 输入（lesson.yml + 资料）和方法都未变 → 沿用（即使老师手改了教案）；
 * - 输入或方法变了、教案未手改 → 重新生成；
 * - 输入或方法变了、教案也被手改过 → 冲突，停下来让老师决定。
 */
export async function decideLesson(
  outDir: string,
  planPath: string,
  existingSha: string | undefined,
  currentInputSha: string,
  methodId: string,
): Promise<Decision> {
  if (!existsSync(planPath) || existingSha === undefined) {
    return { action: 'generate', reason: '教案不存在' };
  }
  const record = (await readRunRecord(outDir)).lessonPlan;
  if (record === undefined) {
    return {
      action: 'reuse',
      warn: true,
      reason: '没有生成记录，沿用已有教案；如输入改过，请加 --force 重新生成',
    };
  }
  if (record.inputSha256 === currentInputSha && record.method === methodId) {
    return { action: 'reuse', reason: '输入未改动' };
  }
  if (existingSha === record.outputSha256) {
    return {
      action: 'generate',
      reason:
        record.method !== methodId
          ? `教学方法已改为 ${methodId}，教案未手改`
          : '课题信息或资料已改动，教案未手改',
    };
  }
  return {
    action: 'conflict',
    reason:
      '课题信息（或方法）与教案在上次生成后都被改动过。为避免覆盖你对教案的修改，已停止。\n' +
      '  - 要按新输入重新生成：加 --force；\n' +
      '  - 要保留手改教案并导出：运行 td docx / td deck / td pptx。',
  };
}

/**
 * 判断已有的 deck-plan.json 能否沿用：
 * - 教案没变（与生成页计划时记录的指纹一致）→ 沿用；
 * - 教案变了、页计划没被手改 → 重新生成；
 * - 教案和页计划都被改过 → 冲突，停下来让老师决定；
 * - 没有运行记录（手写或旧版本生成）→ 无法判断，沿用并提示。
 */
export async function decideDeck(
  outDir: string,
  deckPath: string,
  lessonPlanSha: string | undefined,
): Promise<Decision> {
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
    throw new PipelineStopError(`读不出教案 ${path}：${(error as Error).message}`);
  }
  const parsed = parseLessonPlan(json);
  if (!parsed.ok) {
    throw new PipelineStopError(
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
    throw new PipelineStopError(`读不出页计划 ${path}：${(error as Error).message}`);
  }
  const template = await loadTemplate(templateIdOf(json) ?? DEFAULT_TEMPLATE_ID);
  const parsed = parseDeckPlan(template, json);
  if (!parsed.ok) {
    throw new PipelineStopError(
      `已有的页计划 ${path} 结构不合法（${String(parsed.issues.length)} 处）：\n${formatIssues(parsed.issues)}`,
    );
  }
  return { deck: parsed.value, template };
}

export interface RunAllPipelineOptions {
  inputPath: string;
  cwd: string;
  outDir?: string;
  method?: string;
  template?: string;
  maxAttempts?: number;
  force?: boolean;
  /** 仅渲染虚线占位框，不嵌入或生成任何图片。 */
  noImages?: boolean;
  /** 仅在需要调用模型时调用，避免不需生成时要求模型配置。 */
  getProvider: () => LlmProvider;
  /** 可选生图 provider；未提供或返回 undefined 时，AI 生图槽位平滑降级为占位框。 */
  getImageProvider?: () => ImageProvider | undefined;
  usageLogPath?: string;
  onLog?: (message: string) => void;
  onEvent?: (step: '教案' | '页计划', event: GenerateEvent) => void;
}

export type RunAllPipelineResult =
  | {
      ok: true;
      outDir: string;
      plan: LessonPlan;
      deck: DeckPlan;
      steps: string[];
      usages: [string, UsageTotal][];
    }
  | {
      ok: false;
      exitKind: 'usage' | 'failed';
      error: string;
      errorCode?: PipelineErrorCode;
      steps: string[];
      usages: [string, UsageTotal][];
    };

/**
 * 单课完整流程：①教案 → Word → ②页计划 → ③PPT。
 *
 * 已有的 lesson-plan.json、deck-plan.json 默认沿用，只在缺失或输入过期且未手改时重新生成；
 * Word 和 PPT 是派生文件，每次重新导出。
 */
export async function runLessonPipeline(
  options: RunAllPipelineOptions,
): Promise<RunAllPipelineResult> {
  const { cwd, onLog, onEvent } = options;
  const force = options.force ?? false;
  const show = (path: string) => relative(cwd, path);

  // ── 前置检查：不调用模型 ──
  let provider: LlmProvider | undefined;
  let imageProvider: ImageProvider | undefined;
  let outDir: string;
  let lesson: LoadedLessonInput;
  let method: Method;
  let template: Template;
  let lessonDecision: Decision;
  let deckDecision: Decision;
  let existingLesson: { plan: LessonPlan; sha: string } | undefined;

  try {
    lesson = await loadLessonInput(resolve(cwd, options.inputPath));
    method = await loadMethod(
      options.method ?? lesson.input.method ?? DEFAULT_METHOD_ID,
      lesson.input.subject,
    );
    template = await loadTemplate(options.template ?? DEFAULT_TEMPLATE_ID);
    outDir = options.outDir ? resolve(cwd, options.outDir) : defaultOutDir(lesson.input.title, cwd);

    const planPath = join(outDir, LESSON_PLAN_FILE);
    const deckPath = join(outDir, DECK_PLAN_FILE);
    if (force) {
      lessonDecision = { action: 'generate', reason: '--force' };
      deckDecision = { action: 'generate', reason: '--force' };
    } else {
      if (existsSync(planPath)) existingLesson = await readLessonPlan(planPath);
      const currentInputSha = sha256(
        buildLessonPlanPrompts(lesson.input, lesson.materials, method).user,
      );
      lessonDecision = await decideLesson(
        outDir,
        planPath,
        existingLesson?.sha,
        currentInputSha,
        method.id,
      );
      if (lessonDecision.action === 'conflict') {
        throw new PipelineStopError(lessonDecision.reason, 'lesson-conflict');
      }

      if (lessonDecision.action === 'generate') {
        const d = await decideDeck(outDir, deckPath, undefined);
        deckDecision =
          d.action === 'reuse' && d.warn
            ? {
                action: 'conflict',
                reason:
                  '教案不存在（或将重新生成）而页计划已存在，且没有生成记录，无法判断能否覆盖。请移走 deck-plan.json 或加 --force。',
              }
            : d.action === 'reuse'
              ? { action: 'generate', reason: '教案将重新生成' }
              : d;
        if (deckDecision.action === 'conflict') {
          throw new PipelineStopError(
            deckDecision.reason,
            d.action === 'reuse' && d.warn ? 'missing-deck-record' : 'deck-conflict',
          );
        }
      } else {
        deckDecision = await decideDeck(outDir, deckPath, existingLesson?.sha);
        if (deckDecision.action === 'conflict') {
          throw new PipelineStopError(deckDecision.reason, 'deck-conflict');
        }
      }
    }

    if (lessonDecision.action === 'generate' || deckDecision.action === 'generate') {
      provider = options.getProvider();
    }
    if (!options.noImages && options.getImageProvider) {
      imageProvider = options.getImageProvider();
    }
  } catch (error) {
    if (
      error instanceof PipelineStopError ||
      error instanceof InputError ||
      error instanceof MethodError ||
      error instanceof TemplateError ||
      error instanceof LlmConfigError ||
      error instanceof ImageConfigError
    ) {
      return {
        ok: false,
        exitKind: 'usage',
        error: error.message,
        ...(error instanceof PipelineStopError && error.code ? { errorCode: error.code } : {}),
        steps: [],
        usages: [],
      };
    }
    throw error;
  }

  if (provider) onLog?.(`模型：${provider.id}，方法：${method.title}，模板：${template.name}\n`);
  const planPath = join(outDir, LESSON_PLAN_FILE);
  const deckPath = join(outDir, DECK_PLAN_FILE);
  const steps: string[] = [];
  const usages: [string, UsageTotal][] = [];
  const attemptsOpt = options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts };
  const usageLogOpt = options.usageLogPath ? { usageLogPath: options.usageLogPath } : {};

  try {
    // ① 教案
    let plan: LessonPlan;
    let planSha: string;
    if (lessonDecision.action === 'generate' && provider) {
      if (!force && existsSync(planPath)) onLog?.(`教案：${lessonDecision.reason}，重新生成\n`);
      const generated = await generateLessonPlan({
        input: lesson.input,
        materials: lesson.materials,
        method,
        provider,
        outDir,
        ...attemptsOpt,
        ...usageLogOpt,
        ...(onEvent
          ? {
              onEvent: (e) => {
                onEvent('教案', e);
              },
            }
          : {}),
      }).catch((error: unknown) => {
        const u = usageFromError(error);
        if (u) usages.push(['教案', u]);
        throw error;
      });
      usages.push(['教案', totalUsage(generated.attempts)]);
      ({ plan, sha: planSha } = await readLessonPlan(planPath));
      steps.push(`教案：已生成 ${show(planPath)}`);
    } else if (existingLesson) {
      if (lessonDecision.action === 'reuse' && lessonDecision.warn) {
        onLog?.(`教案：${lessonDecision.reason}\n`);
      }
      ({ plan, sha: planSha } = existingLesson);
      steps.push(`教案：沿用 ${show(planPath)}`);
    } else {
      throw new PipelineStopError('内部错误：没有教案');
    }

    // Word
    const docxPath = join(outDir, LESSON_PLAN_DOCX_FILE);
    try {
      await mkdir(outDir, { recursive: true });
      await writeFile(docxPath, await renderLessonPlanDocx(plan));
    } catch (error) {
      throw new PipelineStopError(`导出 Word 失败：${(error as Error).message}`);
    }
    steps.push(`Word：已导出 ${show(docxPath)}`);
    onLog?.(`Word 教案已导出：${show(docxPath)}\n`);

    // ② 页计划
    let deck: DeckPlan;
    let deckTemplate: Template;
    if (deckDecision.action === 'generate' && provider) {
      if (!force && existsSync(deckPath)) onLog?.(`页计划：${deckDecision.reason}，重新生成\n`);
      const availableImages = await copyMaterialImagesToOutDir(outDir, lesson.materialImages);
      const result = await generateDeckPlan({
        plan,
        template,
        provider,
        outPath: deckPath,
        ...(availableImages.length > 0 ? { availableImages } : {}),
        lessonPlanSha256: planSha,
        ...attemptsOpt,
        ...usageLogOpt,
        ...(onEvent
          ? {
              onEvent: (e) => {
                onEvent('页计划', e);
              },
            }
          : {}),
      }).catch((error: unknown) => {
        const u = usageFromError(error);
        if (u) usages.push(['页计划', u]);
        throw error;
      });
      usages.push(['页计划', totalUsage(result.attempts)]);
      deck = result.deck;
      deckTemplate = template;
      steps.push(`页计划：已生成 ${show(deckPath)}（${String(deck.slides.length)} 页）`);
      onLog?.(`页计划已通过校验（${String(deck.slides.length)} 页），正在导出 PPT……\n`);
    } else {
      ({ deck, template: deckTemplate } = await readDeckPlan(deckPath));
      if (deckDecision.action === 'reuse' && deckDecision.warn) {
        onLog?.(`页计划：${deckDecision.reason}\n`);
      }
      if (options.template !== undefined && deckTemplate.id !== template.id) {
        onLog?.(
          `页计划使用模板 ${deckTemplate.id}，与 --template ${template.id} 不同；按页计划的模板渲染\n`,
        );
      }
      steps.push(`页计划：沿用 ${show(deckPath)}（${String(deck.slides.length)} 页）`);
    }

    // ③ PPT（先物化图片再渲染）
    const issues = checkDeckPlan(deck, deckTemplate);
    if (issues.length > 0) {
      throw new PipelineStopError(
        `页计划不符合规则（${String(issues.length)} 处），请修改 ${show(deckPath)} 后运行 td pptx：\n${formatIssues(issues)}`,
      );
    }
    let renderedImages: Awaited<ReturnType<typeof materializeDeckImages>>['images'] | undefined;
    if (!options.noImages) {
      const imageResult = await materializeDeckImages({
        deck,
        template: deckTemplate,
        deckDir: outDir,
        mode: 'full',
        ...(imageProvider ? { imageProvider } : {}),
        force,
        ...(options.usageLogPath ? { usageLogPath: options.usageLogPath } : {}),
        ...(onLog ? { onLog } : {}),
      });
      renderedImages = imageResult.images;
      const summary = formatImageSummary(imageResult.counts);
      if (summary) steps.push(summary);
    }
    const pptxPath = join(outDir, DECK_PPTX_FILE);
    try {
      await mkdir(outDir, { recursive: true });
      const pptxBuffer = await renderDeckPptx(
        deck,
        deckTemplate,
        renderedImages ? { images: renderedImages } : {},
      );
      await writeFile(pptxPath, pptxBuffer);
      for (const warning of warnSlides(deck.slides)) {
        onLog?.(`⚠ 页计划提示（${warning.path}）：${warning.message}\n`);
      }
      for (const issue of auditPptxBuffer(pptxBuffer)) {
        onLog?.(`⚠ PPTX 质检提示（${issue.part}）：${issue.message}\n`);
      }
    } catch (error) {
      throw new PipelineStopError(`导出 PPT 失败：${(error as Error).message}`);
    }
    steps.push(`PPT：已导出 ${show(pptxPath)}`);
    onLog?.(`PPT 已导出：${show(pptxPath)}\n`);

    return { ok: true, outDir, plan, deck, steps, usages };
  } catch (error) {
    const message =
      error instanceof GenerationFailedError ||
      error instanceof PipelineStopError ||
      error instanceof TemplateError
        ? error.message
        : `调用模型失败：${(error as Error).message}`;
    return {
      ok: false,
      exitKind: 'failed',
      error: message,
      ...(error instanceof PipelineStopError && error.code ? { errorCode: error.code } : {}),
      steps,
      usages,
    };
  }
}
