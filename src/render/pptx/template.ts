import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatIssues } from '../../schema/issues.ts';
import { parseTemplate, slotFitsBox, type Template } from '../../schema/layout.ts';

export const TEMPLATES_DIR = fileURLToPath(new URL('../../../templates/', import.meta.url));
export const DEFAULT_TEMPLATE_ID = 'default';

/** 返回 PPT 模板目录；设置 `TD_ASSETS_DIR` 时优先从打包资源目录读取。 */
export function defaultTemplatesDir(env: Record<string, string | undefined> = process.env): string {
  const override = env.TD_ASSETS_DIR?.trim();
  return override ? join(override, 'templates') : TEMPLATES_DIR;
}

export class TemplateError extends Error {
  override name = 'TemplateError';
}

/** 读取并校验 `templates/<id>/template.json`。 */
export async function loadTemplate(id: string, dir = defaultTemplatesDir()): Promise<Template> {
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
    throw new TemplateError(`模板 ${path} 不合法：\n${formatIssues(result.issues, '  ')}`);
  }
  if (result.value.id !== id) {
    throw new TemplateError(`模板 ${path} 的 id 是 "${result.value.id}"，与目录名 "${id}" 不一致`);
  }
  const misfits = result.value.layouts.flatMap((l) =>
    l.slots.flatMap((s) => {
      const reason = slotFitsBox(s);
      return reason ? [`  - ${l.id}.${s.id}：${reason}`] : [];
    }),
  );
  if (misfits.length > 0) {
    throw new TemplateError(`模板 ${path} 的槽位容量超出文本框：\n${misfits.join('\n')}`);
  }
  return result.value;
}
