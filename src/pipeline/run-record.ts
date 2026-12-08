import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { UsageTotalSchema } from '../llm/usage.ts';

/**
 * 运行记录 `run.json`：每个生成步骤用了什么模型、方法或模板、哪一版提示词，
 * 以及输入和输出文件的指纹（SHA-256）。用途：
 * - 对比不同运行的结果（M6"记录所用模型、方法、提示词版本"）；
 * - `td all` 判断文件是否过期、是否被老师改过，决定重跑哪些步骤。
 *
 * 不记录提示词原文、模型输出或任何密钥。
 */

export const RUN_RECORD_FILE = 'run.json';

export const sha256 = (text: string | Uint8Array) =>
  createHash('sha256').update(text).digest('hex');

const hash = z.string().regex(/^[0-9a-f]{64}$/);

const StepBase = {
  generatedAt: z.string(),
  model: z.string(),
  /** 渲染后的系统提示词的指纹：方法、模板、schema、提示词模板任何一处变化都会改变它。 */
  promptSha256: hash,
  attempts: z.number().int().positive(),
  /** 这一步所有轮次的 token 用量合计。 */
  usage: UsageTotalSchema.optional(),
  /** 写出的文件内容的指纹；与磁盘上的文件不一致说明被手动改过。 */
  outputSha256: hash,
};

export const RunRecordSchema = z.object({
  lessonPlan: z.object({ ...StepBase, method: z.string(), inputSha256: hash }).optional(),
  deckPlan: z
    .object({ ...StepBase, template: z.string(), lessonPlanSha256: hash.optional() })
    .optional(),
});
export type RunRecord = z.output<typeof RunRecordSchema>;
export type LessonPlanStepRecord = NonNullable<RunRecord['lessonPlan']>;
export type DeckPlanStepRecord = NonNullable<RunRecord['deckPlan']>;

/** 读取运行记录；文件不存在或内容不合法时返回空记录（运行记录只是辅助信息）。 */
export async function readRunRecord(dir: string): Promise<RunRecord> {
  try {
    const result = RunRecordSchema.safeParse(
      JSON.parse(await readFile(join(dir, RUN_RECORD_FILE), 'utf8')),
    );
    return result.success ? result.data : {};
  } catch {
    return {};
  }
}

export async function updateRunRecord(dir: string, update: Partial<RunRecord>): Promise<void> {
  const record = { ...(await readRunRecord(dir)), ...update };
  await writeFile(join(dir, RUN_RECORD_FILE), JSON.stringify(record, null, 2) + '\n');
}
