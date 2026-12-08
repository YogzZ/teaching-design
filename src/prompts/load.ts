import { readFileSync } from 'node:fs';

/**
 * 读取 `src/prompts/<name>.md` 并替换 `{{变量}}`。
 * 缺变量或多给变量都直接报错，避免把未替换的占位符发给模型。
 */
export function renderPrompt(name: string, vars: Record<string, string> = {}): string {
  const template = readFileSync(new URL(`./${name}.md`, import.meta.url), 'utf8');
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
