import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTemplate, type Template } from '../../schema/layout.ts';

export const TEMPLATES_DIR = fileURLToPath(new URL('../../../templates/', import.meta.url));
export const DEFAULT_TEMPLATE_ID = 'default';

export class TemplateError extends Error {
  override name = 'TemplateError';
}

/** 读取并校验 `templates/<id>/template.json`。 */
export async function loadTemplate(id: string, dir = TEMPLATES_DIR): Promise<Template> {
  if (!/^[a-z0-9-]+$/.test(id)) {
    throw new TemplateError(`模板 id 只能含小写字母、数字和 -，实际为 "${id}"`);
  }
  const path = join(dir, id, 'template.json');
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new TemplateError(`读不出模板 ${path}：${(error as Error).message}`);
  }
  const result = parseTemplate(json);
  if (!result.ok) {
    throw new TemplateError(
      `模板 ${path} 不合法：\n${result.issues.map((i) => `  - ${i.path}：${i.message}`).join('\n')}`,
    );
  }
  if (result.value.id !== id) {
    throw new TemplateError(`模板 ${path} 的 id 是 "${result.value.id}"，与目录名 "${id}" 不一致`);
  }
  return result.value;
}
