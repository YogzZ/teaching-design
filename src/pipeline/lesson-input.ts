import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { formatIssues, safeParseZh } from '../schema/issues.ts';
import { LessonInputSchema, type LessonInput } from '../schema/lesson-input.ts';

/** 资料总字数上限。超出时在调用模型之前报错，避免意外消耗大量额度。 */
export const MAX_MATERIAL_CHARS = 60_000;

export interface Material {
  name: string;
  content: string;
}

export interface LoadedLessonInput {
  input: LessonInput;
  materials: Material[];
  /** lesson.yml 的绝对路径。 */
  path: string;
}

export class InputError extends Error {
  override name = 'InputError';
}

/** 读取并检查 lesson.yml 及其引用的资料文件。 */
export async function loadLessonInput(path: string): Promise<LoadedLessonInput> {
  const absolute = resolve(path);
  let text: string;
  try {
    text = await readFile(absolute, 'utf8');
  } catch (error) {
    throw new InputError(`读不出文件 ${path}：${(error as Error).message}`);
  }

  let raw: unknown;
  try {
    raw = parseYaml(text) as unknown;
  } catch (error) {
    throw new InputError(`${path} 不是合法的 YAML：${(error as Error).message}`);
  }
  const parsed = safeParseZh(LessonInputSchema, raw ?? {});
  if (!parsed.ok) {
    throw new InputError(`${path} 内容不合法：\n${formatIssues(parsed.issues, '  ')}`);
  }
  const input = parsed.value;

  const base = dirname(absolute);
  const materials: Material[] = [];
  let total = 0;
  for (const file of input.materials ?? []) {
    const materialPath = resolve(base, file);
    let content: string;
    try {
      if (!(await stat(materialPath)).isFile()) throw new Error('不是文件');
      content = await readFile(materialPath, 'utf8');
    } catch (error) {
      throw new InputError(`读不出资料 ${file}：${(error as Error).message}`);
    }
    total += content.length;
    materials.push({ name: basename(file), content });
  }
  if (total > MAX_MATERIAL_CHARS) {
    throw new InputError(
      `资料共 ${String(total)} 字，超过上限 ${String(MAX_MATERIAL_CHARS)} 字。请只保留与本课相关的章节。`,
    );
  }

  return { input, materials, path: absolute };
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
