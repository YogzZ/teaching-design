import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { parseConstraints, type Constraints } from '../schema/constraints.ts';
import { formatIssues, safeParseZh } from '../schema/issues.ts';

/**
 * 教学方法 `methods/<id>/`：
 * - `METHOD.md`：YAML frontmatter（标题、参考资料选择规则）+ 方法论正文；
 * - `constraints.json`（可选）：可机器检查的规则；
 * - `references/`（可选）：按学科选用的参考资料。
 */

export const METHODS_DIR = fileURLToPath(new URL('../../methods/', import.meta.url));
export const DEFAULT_METHOD_ID = 'core-literacy';

/** 返回教学方法目录；设置 `TD_ASSETS_DIR` 时优先从打包资源目录读取。 */
export function defaultMethodsDir(env: Record<string, string | undefined> = process.env): string {
  const override = env.TD_ASSETS_DIR?.trim();
  return override ? join(override, 'methods') : METHODS_DIR;
}

const relativeFile = z
  .string()
  .regex(
    /^[a-z0-9-]+(\/[a-z0-9-]+)*\.md$/,
    '只能是 references/ 下的相对路径，如 subjects/science.md',
  );

const FrontmatterSchema = z.strictObject({
  title: z.string().min(1),
  description: z.string().min(1),
  source: z.string().optional(),
  references: z
    .strictObject({
      always: z.array(relativeFile).optional(),
      /** 参考文件 → 学科关键词；学科名包含任一关键词时选用。 */
      bySubject: z.record(relativeFile, z.array(z.string().min(1)).min(1)).optional(),
    })
    .optional(),
});

export interface Method {
  id: string;
  title: string;
  description: string;
  /** METHOD.md 正文（不含 frontmatter）。 */
  body: string;
  /** 按学科选出的参考资料，已读入内容。 */
  references: { file: string; content: string }[];
  constraints: Constraints | undefined;
}

export class MethodError extends Error {
  override name = 'MethodError';
}

async function readText(path: string, what: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    throw new MethodError(`读不出${what} ${path}：${(error as Error).message}`);
  }
}

function splitFrontmatter(text: string, path: string): { meta: unknown; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) throw new MethodError(`${path} 缺少 YAML frontmatter`);
  try {
    return { meta: parseYaml(match[1] ?? '') as unknown, body: text.slice(match[0].length).trim() };
  } catch (error) {
    throw new MethodError(`${path} 的 frontmatter 不是合法的 YAML：${(error as Error).message}`);
  }
}

export interface MethodSummary {
  id: string;
  title: string;
  description: string;
}

/** 列出可用的方法 id。 */
export async function listMethods(dir = defaultMethodsDir()): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/** 列出可用教学方法的 id、标题和简介（供 UI 下拉选择器使用）。 */
export async function listMethodSummaries(dir = defaultMethodsDir()): Promise<MethodSummary[]> {
  const ids = await listMethods(dir);
  const summaries: MethodSummary[] = [];
  for (const id of ids) {
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    const methodPath = join(dir, id, 'METHOD.md');
    try {
      const text = await readFile(methodPath, 'utf8');
      const { meta } = splitFrontmatter(text, methodPath);
      const parsed = safeParseZh(FrontmatterSchema, meta);
      if (parsed.ok) {
        summaries.push({ id, title: parsed.value.title, description: parsed.value.description });
      }
    } catch {
      // 跳过未就绪目录
    }
  }
  return summaries;
}

/** 加载方法，并按学科选出参考资料。所有问题在调用模型之前报出。 */
export async function loadMethod(
  id: string,
  subject: string,
  dir = defaultMethodsDir(),
): Promise<Method> {
  if (!/^[a-z0-9-]+$/.test(id)) {
    throw new MethodError(`方法 id 只能含小写字母、数字和 -，实际为 "${id}"`);
  }
  const root = join(dir, id);
  const methodPath = join(root, 'METHOD.md');
  let text: string;
  try {
    text = await readFile(methodPath, 'utf8');
  } catch {
    const available = await listMethods(dir).catch(() => []);
    throw new MethodError(`找不到教学方法 "${id}"。可用的方法：${available.join('、') || '(无)'}`);
  }

  const { meta, body } = splitFrontmatter(text, methodPath);
  const parsed = safeParseZh(FrontmatterSchema, meta);
  if (!parsed.ok) {
    throw new MethodError(
      `${methodPath} 的 frontmatter 不合法：\n${formatIssues(parsed.issues, '  ')}`,
    );
  }
  const front = parsed.value;

  const files = [...(front.references?.always ?? [])];
  const subjectLower = subject.toLowerCase();
  for (const [file, keywords] of Object.entries(front.references?.bySubject ?? {})) {
    if (keywords.some((k) => subjectLower.includes(k.toLowerCase())) && !files.includes(file)) {
      files.push(file);
    }
  }
  const references = await Promise.all(
    files.map(async (file) => ({
      file,
      content: (await readText(join(root, 'references', file), '参考资料')).trim(),
    })),
  );

  let constraints: Constraints | undefined;
  const constraintsPath = join(root, 'constraints.json');
  let constraintsText: string | undefined;
  try {
    constraintsText = await readFile(constraintsPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new MethodError(`读不出规则文件 ${constraintsPath}：${(error as Error).message}`);
    }
  }
  if (constraintsText !== undefined) {
    let json: unknown;
    try {
      json = JSON.parse(constraintsText);
    } catch (error) {
      throw new MethodError(`${constraintsPath} 不是合法的 JSON：${(error as Error).message}`);
    }
    const result = parseConstraints(json);
    if (!result.ok) {
      throw new MethodError(
        `规则文件 ${constraintsPath} 不合法：\n${formatIssues(result.issues, '  ')}`,
      );
    }
    constraints = result.value;
  }

  return { id, title: front.title, description: front.description, body, references, constraints };
}
