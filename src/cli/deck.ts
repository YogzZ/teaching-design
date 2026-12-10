import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ImageConfigError } from '../image/index.ts';
import { LlmConfigError } from '../llm/index.ts';
import {
  formatIssues,
  GenerationFailedError,
  totalUsage,
  usageFromError,
} from '../llm/structured.ts';
import { formatImageSummary, materializeDeckImages } from '../pipeline/deck-images.ts';
import { checkDeckPlan, DECK_PLAN_FILE, generateDeckPlan } from '../pipeline/deck-plan.ts';
import { sha256 } from '../pipeline/run-record.ts';
import { auditPptxBuffer } from '../render/pptx/audit.ts';
import { DECK_PPTX_FILE, renderDeckPptx } from '../render/pptx/deck.ts';
import { DEFAULT_TEMPLATE_ID, loadTemplate, TemplateError } from '../render/pptx/template.ts';
import { parseDeckPlan, templateIdOf, warnSlides, type DeckPlan } from '../schema/deck-plan.ts';
import type { Template } from '../schema/layout.ts';
import { parseLessonPlan } from '../schema/lesson-plan.ts';
import { EXIT, formatRunError, readJsonFile, type Io } from './io.ts';
import {
  parseMaxAttempts,
  progress,
  resolveImageProvider,
  resolveProvider,
  usageLine,
  usageLogPath,
  type LlmDeps,
} from './llm.ts';

export { DECK_PPTX_FILE };

const DECK_USAGE =
  '用法：td deck <lesson-plan.json> [-o, --out <deck-plan.json>] [-t, --template <模板>] [--max-attempts <n>] [--force]\n';

/** td deck：由教案生成页计划。只要求教案结构合法，不检查方法规则。 */
export async function runDeck(args: string[], io: Io, deps: LlmDeps = {}): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        out: { type: 'string', short: 'o' },
        template: { type: 'string', short: 't' },
        'max-attempts': { type: 'string' },
        force: { type: 'boolean', default: false },
      },
      allowPositionals: true,
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n${DECK_USAGE}`);
    return EXIT.usage;
  }
  const [planArg, ...extra] = parsed.positionals;
  if (planArg === undefined || extra.length > 0) {
    io.err(DECK_USAGE);
    return EXIT.usage;
  }
  const maxAttempts = parseMaxAttempts(parsed.values['max-attempts']);
  if (!maxAttempts.ok) {
    io.err(`${maxAttempts.message}\n`);
    return EXIT.usage;
  }

  const planPath = resolve(cwd, planArg);
  const outPath = parsed.values.out
    ? resolve(cwd, parsed.values.out)
    : join(dirname(planPath), DECK_PLAN_FILE);

  try {
    const template = await loadTemplate(parsed.values.template ?? DEFAULT_TEMPLATE_ID);
    const json = await readJsonFile(planPath, '教案');
    if (!json.ok) {
      io.err(`${json.message}\n`);
      return EXIT.usage;
    }
    const plan = parseLessonPlan(json.value);
    if (!plan.ok) {
      io.err(
        `教案结构不合法（${String(plan.issues.length)} 处），请先修正（可用 td check 查看）：\n${formatIssues(plan.issues)}\n`,
      );
      return EXIT.failed;
    }
    if (existsSync(outPath) && !parsed.values.force) {
      io.err(
        `${relative(cwd, outPath)} 已存在，可能有你手动修改过的内容。\n` +
          '如要重新生成并覆盖，请加 --force；或用 --out 指定其他文件。\n',
      );
      return EXIT.usage;
    }

    const provider = resolveProvider(deps, cwd);
    io.err(`模型：${provider.id}，模板：${template.name}（${template.id}）\n`);
    const result = await generateDeckPlan({
      plan: plan.value,
      template,
      provider,
      outPath,
      lessonPlanSha256: sha256(json.text),
      ...(maxAttempts.value === undefined ? {} : { maxAttempts: maxAttempts.value }),
      onEvent: progress(io, '页计划'),
      usageLogPath: usageLogPath(cwd),
    });
    io.out(
      `已生成页计划：${relative(cwd, outPath)}（${String(result.deck.slides.length)} 页，共 ${String(result.attempts.length)} 轮）\n`,
    );
    io.err(`${usageLine('页计划', totalUsage(result.attempts))}\n`);
    return EXIT.ok;
  } catch (error) {
    if (error instanceof TemplateError || error instanceof LlmConfigError) {
      io.err(`${error.message}\n`);
      return EXIT.usage;
    }
    if (error instanceof GenerationFailedError) {
      io.err(`${error.message}\n${usageLine('页计划', error.usage)}\n`);
      return EXIT.failed;
    }
    const partialUsage = usageFromError(error);
    if (partialUsage) io.err(`${usageLine('页计划', partialUsage)}\n`);
    io.err(`${formatRunError(error)}\n`);
    return EXIT.failed;
  }
}

async function loadCheckedDeck(
  deckPath: string,
  io: Io,
): Promise<{ deck: DeckPlan; template: Template } | { exit: number }> {
  const json = await readJsonFile(deckPath, '页计划');
  if (!json.ok) {
    io.err(`${json.message}\n`);
    return { exit: EXIT.usage };
  }
  let template: Template;
  try {
    template = await loadTemplate(templateIdOf(json.value) ?? DEFAULT_TEMPLATE_ID);
  } catch (error) {
    if (!(error instanceof TemplateError)) throw error;
    io.err(`${error.message}\n`);
    return { exit: EXIT.usage };
  }
  const deck = parseDeckPlan(template, json.value);
  if (!deck.ok) {
    io.err(
      `页计划结构不合法（${String(deck.issues.length)} 处）：\n${formatIssues(deck.issues)}\n`,
    );
    return { exit: EXIT.failed };
  }
  const issues = checkDeckPlan(deck.value, template);
  if (issues.length > 0) {
    io.err(
      `页计划不符合规则（${String(issues.length)} 处），请修改后重试：\n${formatIssues(issues)}\n`,
    );
    return { exit: EXIT.failed };
  }
  return { deck: deck.value, template };
}

const IMAGES_USAGE = '用法：td images <deck-plan.json> [--force]\n';

/** td images：为页计划物化/生成配图并缓存到 images/ 目录。 */
export async function runImages(args: string[], io: Io, deps: LlmDeps = {}): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: { force: { type: 'boolean', default: false } },
      allowPositionals: true,
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n${IMAGES_USAGE}`);
    return EXIT.usage;
  }
  const [deckArg, ...extra] = parsed.positionals;
  if (deckArg === undefined || extra.length > 0) {
    io.err(IMAGES_USAGE);
    return EXIT.usage;
  }
  const deckPath = resolve(cwd, deckArg);
  const loaded = await loadCheckedDeck(deckPath, io);
  if ('exit' in loaded) return loaded.exit;

  let imageProvider;
  try {
    imageProvider = resolveImageProvider(deps, cwd);
  } catch (error) {
    if (!(error instanceof ImageConfigError)) throw error;
    io.err(`${error.message}\n`);
    return EXIT.usage;
  }

  const result = await materializeDeckImages({
    deck: loaded.deck,
    template: loaded.template,
    deckDir: dirname(deckPath),
    mode: 'full',
    ...(imageProvider ? { imageProvider } : {}),
    force: parsed.values.force,
    usageLogPath: usageLogPath(cwd),
    onLog: (msg) => {
      io.err(msg);
    },
  });
  const summary = formatImageSummary(result.counts);
  io.out(`${summary ?? '页计划没有包含图片槽位'}\n`);
  return EXIT.ok;
}

const PPTX_USAGE = '用法：td pptx <deck-plan.json> [-o, --out <文件.pptx>] [--no-images]\n';

/**
 * td pptx：页计划渲染为 PPT。渲染前做与生成时相同的检查（结构、引用、字数容量），
 * 老师手改后超出槽位容量会报错而不是缩小字号。
 */
export async function runPptx(args: string[], io: Io, cwd = process.cwd()): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        out: { type: 'string', short: 'o' },
        'no-images': { type: 'boolean', default: false },
      },
      allowPositionals: true,
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n${PPTX_USAGE}`);
    return EXIT.usage;
  }
  const [deckArg, ...extra] = parsed.positionals;
  if (deckArg === undefined || extra.length > 0) {
    io.err(PPTX_USAGE);
    return EXIT.usage;
  }
  const deckPath = resolve(cwd, deckArg);
  const outPath = parsed.values.out
    ? resolve(cwd, parsed.values.out)
    : join(dirname(deckPath), DECK_PPTX_FILE);
  if (!outPath.toLowerCase().endsWith('.pptx')) {
    io.err(`输出文件必须以 .pptx 结尾：${parsed.values.out ?? outPath}\n`);
    return EXIT.usage;
  }

  const loaded = await loadCheckedDeck(deckPath, io);
  if ('exit' in loaded) return loaded.exit;

  let renderedImages: Awaited<ReturnType<typeof materializeDeckImages>>['images'] | undefined;
  if (!parsed.values['no-images']) {
    const imageResult = await materializeDeckImages({
      deck: loaded.deck,
      template: loaded.template,
      deckDir: dirname(deckPath),
      mode: 'offline',
      onLog: (msg) => {
        io.err(msg);
      },
    });
    renderedImages = imageResult.images;
  }

  try {
    await mkdir(dirname(outPath), { recursive: true });
    const pptxBuffer = await renderDeckPptx(
      loaded.deck,
      loaded.template,
      renderedImages ? { images: renderedImages } : {},
    );
    await writeFile(outPath, pptxBuffer);
    for (const warning of warnSlides(loaded.deck.slides)) {
      io.err(`⚠ 页计划提示（${warning.path}）：${warning.message}\n`);
    }
    for (const issue of auditPptxBuffer(pptxBuffer)) {
      io.err(`⚠ PPTX 质检提示（${issue.part}）：${issue.message}\n`);
    }
  } catch (error) {
    io.err(`写入 ${relative(cwd, outPath)} 失败：${(error as Error).message}\n`);
    return EXIT.failed;
  }
  io.out(`已导出 PPT：${relative(cwd, outPath)}（${String(loaded.deck.slides.length)} 页）\n`);
  return EXIT.ok;
}
