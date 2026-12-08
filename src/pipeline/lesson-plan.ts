import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { GenerateEvent } from '../llm/structured.ts';
import {
  generateStructured,
  GenerationFailedError,
  totalUsage,
  type GenerateResult,
} from '../llm/structured.ts';
import type { LlmProvider } from '../llm/types.ts';
import { checkConstraints, renderConstraints } from '../methods/constraints.ts';
import type { Method } from '../methods/load.ts';
import { renderPrompt } from '../prompts/load.ts';
import type { Issue } from '../schema/issues.ts';
import type { LessonInput } from '../schema/lesson-input.ts';
import { LessonPlanSchema, parseLessonPlan, type LessonPlan } from '../schema/lesson-plan.ts';
import type { Material } from './lesson-input.ts';
import { sha256, updateRunRecord } from './run-record.ts';
import { appendUsageLog, type UsageLogContext } from './usage-log.ts';

/** 步骤①：课题信息 + 教学方法 → 教案 lesson-plan.json。 */

export const LESSON_PLAN_FILE = 'lesson-plan.json';

const lessonPlanJsonSchema = () =>
  JSON.stringify(z.toJSONSchema(LessonPlanSchema, { io: 'input' }), null, 2);

function renderMethod(method: Method): string {
  return renderPrompt('lesson-plan/method', {
    title: method.title,
    body: method.body,
    references: method.references.map((r) => r.content).join('\n\n'),
    constraints: method.constraints
      ? renderConstraints(method.constraints) || '（无）'
      : '（本方法没有附加的结构规则）',
  });
}

function renderInfo(input: LessonInput): string {
  const lines: [string, string | undefined][] = [
    ['课题', input.title],
    ['学段', input.stage],
    ['年级', input.grade],
    ['学科', input.subject],
    ['课时长度', `${String(input.durationMinutes)} 分钟`],
    ['教材版本', input.textbook ?? '未提供'],
    ['授课语言', input.language],
    ['学情备注', input.learners],
  ];
  return lines
    .filter((line): line is [string, string] => line[1] !== undefined)
    .map(([k, v]) => `- ${k}：${v}`)
    .join('\n');
}

/** 把资料包进 `<material>` 标记；资料里出现的结束标记会被转义，防止提前闭合。 */
export function renderMaterials(materials: Material[]): string {
  if (materials.length === 0) return '（老师没有提供资料）';
  return materials
    .map((m, i) => {
      const name = m.name.replace(/["<>&\r\n]/g, '_');
      const content = m.content.replace(/<\/(material)/gi, '<\\/$1');
      return `<material index="${String(i + 1)}" name="${name}">\n${content.trim()}\n</material>`;
    })
    .join('\n\n');
}

export function buildLessonPlanPrompts(
  input: LessonInput,
  materials: Material[],
  method: Method,
): { system: string; user: string } {
  return {
    system: renderPrompt('lesson-plan/system', {
      method: renderMethod(method),
      schema: lessonPlanJsonSchema(),
    }),
    user: renderPrompt('lesson-plan/user', {
      info: renderInfo(input),
      requirements: input.requirements ?? '（无）',
      materials: renderMaterials(materials),
    }),
  };
}

/** 基本信息必须与老师给出的一致；教学内容的来源要属实；方法规则逐条检查。 */
export function checkLessonPlan(
  plan: LessonPlan,
  input: LessonInput,
  materials: Material[],
  method: Method,
): Issue[] {
  const issues: Issue[] = [];
  const expect = (path: string, actual: unknown, expected: unknown, label: string) => {
    if (actual !== expected) {
      issues.push({
        path,
        message: `${label}必须与课题信息一致，应为 ${JSON.stringify(expected)}，实际为 ${JSON.stringify(actual)}`,
      });
    }
  };
  expect('meta.title', plan.meta.title, input.title, '课题');
  expect('meta.stage', plan.meta.stage, input.stage, '学段');
  expect('meta.grade', plan.meta.grade, input.grade, '年级');
  expect('meta.subject', plan.meta.subject, input.subject, '学科');
  expect('meta.durationMinutes', plan.meta.durationMinutes, input.durationMinutes, '课时长度');
  if (input.textbook === undefined && plan.meta.textbook !== undefined) {
    issues.push({
      path: 'meta.textbook',
      message: '课题信息没有提供教材版本，不得填写，请删除该字段',
    });
  } else if (input.textbook !== undefined) {
    expect('meta.textbook', plan.meta.textbook, input.textbook, '教材版本');
  }
  if (plan.teachingContent?.source === 'materials' && materials.length === 0) {
    issues.push({
      path: 'teachingContent.source',
      message: '老师没有提供资料，教学内容不可能来自资料，source 应为 designed',
    });
  }
  if (method.constraints) issues.push(...checkConstraints(plan, method.constraints));
  return issues;
}

export interface GenerateLessonPlanOptions {
  input: LessonInput;
  materials: Material[];
  method: Method;
  provider: LlmProvider;
  /** 输出目录：写 lesson-plan.json，每轮原始输出写进 attempts/<时间>/。 */
  outDir: string;
  maxAttempts?: number;
  signal?: AbortSignal;
  onEvent?: (event: GenerateEvent) => void;
  /** 便于测试固定时间。 */
  now?: () => Date;
  /** 用量日志（usage.jsonl）的路径；不给就不写。 */
  usageLogPath?: string;
}

export interface GenerateLessonPlanResult extends GenerateResult<LessonPlan> {
  planPath: string;
  attemptsDir: string;
}

export async function generateLessonPlan(
  options: GenerateLessonPlanOptions,
): Promise<GenerateLessonPlanResult> {
  const { input, materials, method, outDir } = options;
  const { system, user } = buildLessonPlanPrompts(input, materials, method);
  const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const attemptsDir = join(outDir, 'attempts', stamp);

  const log: UsageLogContext | undefined = options.usageLogPath
    ? {
        path: options.usageLogPath,
        step: 'lesson-plan',
        outDir,
        model: options.provider.id,
        ...(options.now ? { now: options.now } : {}),
      }
    : undefined;

  const result = await withUsageLog(log, () =>
    generateStructured({
      provider: options.provider,
      label: 'lesson-plan',
      system,
      user,
      schema: LessonPlanSchema,
      parse: parseLessonPlan,
      check: (plan) => checkLessonPlan(plan, input, materials, method),
      attemptsDir,
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    }),
  );

  await mkdir(outDir, { recursive: true });
  const planPath = join(outDir, LESSON_PLAN_FILE);
  const text = JSON.stringify(result.value, null, 2) + '\n';
  await writeFile(planPath, text);
  await updateRunRecord(outDir, {
    lessonPlan: {
      generatedAt: (options.now?.() ?? new Date()).toISOString(),
      model: options.provider.id,
      method: method.id,
      promptSha256: sha256(system),
      inputSha256: sha256(user),
      attempts: result.attempts.length,
      usage: totalUsage(result.attempts),
      outputSha256: sha256(text),
    },
  });
  return { ...result, planPath, attemptsDir };
}

/**
 * 运行生成，成功或校验失败都把每一轮的用量写进日志（失败的轮次同样花了 token）。
 * 网络错误没有拿到输出，也就没有用量可记。
 */
export async function withUsageLog<T>(
  log: UsageLogContext | undefined,
  run: () => Promise<GenerateResult<T>>,
): Promise<GenerateResult<T>> {
  try {
    const result = await run();
    if (log) await appendUsageLog(log, result.attempts, true);
    return result;
  } catch (error) {
    if (log && error instanceof GenerationFailedError) {
      await appendUsageLog(log, error.attempts, false);
    }
    throw error;
  }
}

/** 文件名里不能用的字符（含控制字符）。 */
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_CHARS = /[/\\:*?"<>|\x00-\x1F]/g;

/** 默认输出目录 `out/<课题>/`，去掉文件名里不能用的字符。 */
export function defaultOutDir(title: string, cwd = process.cwd()): string {
  const safe = title.replace(UNSAFE_FILENAME_CHARS, '_').replace(/^\.+/, '_').trim() || 'lesson';
  return join(cwd, 'out', safe);
}
