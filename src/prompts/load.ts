import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_PROMPTS_DIR = fileURLToPath(new URL('./', import.meta.url));

/** 返回提示词模板目录；设置 `TD_ASSETS_DIR` 时优先从打包资源目录读取。 */
export function resolvePromptsDir(env: Record<string, string | undefined> = process.env): string {
  const override = env.TD_ASSETS_DIR?.trim();
  return override ? join(override, 'prompts') : DEFAULT_PROMPTS_DIR;
}

export interface RenderPromptOptions {
  promptsDir?: string;
  env?: Record<string, string | undefined>;
}

/**
 * 读取 `src/prompts/<name>.md` 并替换 `{{变量}}`。
 * 缺变量或多给变量都直接报错，避免把未替换的占位符发给模型。
 */
export function renderPrompt(
  name: string,
  vars: Record<string, string> = {},
  options: RenderPromptOptions = {},
): string {
  const dir = options.promptsDir ?? resolvePromptsDir(options.env);
  const template = readFileSync(join(dir, `${name}.md`), 'utf8');
  const used = new Set<string>();
  const rendered = template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const value = vars[key];
    if (value === undefined) throw new Error(`提示词 ${name} 缺少变量 ${key}`);
    used.add(key);
    return value;
  });
  const unused = Object.keys(vars).filter((key) => !used.has(key));
  if (unused.length > 0) throw new Error(`提示词 ${name} 没有用到变量 ${unused.join('、')}`);
  return rendered.trim();
}
