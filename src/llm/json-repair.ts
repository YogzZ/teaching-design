// Adapted from OpenMAIC (MIT, THU-MAIC) packages/@openmaic/generation/src/json-repair.ts@91929c1

import { jsonrepair } from 'jsonrepair';

/**
 * 从模型的原始输出里取出 JSON。依次尝试：原样解析；去掉 `</think>` 之前的推理内容；
 * 取 ```json 代码块；取第一个完整的 {…}/[…]；修复 LaTeX 反斜杠、截断、未转义引号、控制字符。
 * 只接受对象或数组：纯文字会被 jsonrepair "修"成字符串，那不是我们要的输出。
 * 都失败时返回 `undefined`。
 */
export function parseJsonResponse(response: string): unknown {
  const result = parseAny(response);
  return typeof result === 'object' && result !== null ? result : undefined;
}

function parseAny(response: string): unknown {
  const exact = tryParse(response.trim());
  if (exact !== undefined) return exact;

  const cleaned = stripReasoningPrefix(response);
  if (cleaned !== response.trim()) {
    const parsed = parseCandidate(cleaned);
    if (parsed !== undefined) return parsed;
  }
  return parseCandidate(response);
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function stripReasoningPrefix(response: string): string {
  const trimmed = response.trim();
  const last = [...trimmed.matchAll(/<\/(?:think|thinking|reasoning)>\s*/gi)].at(-1);
  if (last === undefined) return trimmed;
  return trimmed.slice(last.index + last[0].length).trim();
}

function isJsonObjectOrArray(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null;
}

function parseCandidate(response: string): unknown {
  const cleaned = response.trim();

  // 1. markdown 代码块：先精确匹配或贪婪匹配最外层围栏（防止 JSON 字符串内部的 ``` 提前截断），再逐块尝试修复
  const blocks = [...cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) =>
    (m[1] ?? '').trim(),
  );
  for (const extracted of blocks) {
    if (extracted.startsWith('{') || extracted.startsWith('[')) {
      const exact = tryParse(extracted);
      if (isJsonObjectOrArray(exact)) return exact;
    }
  }
  const outer = /```(?:json)?\s*\r?\n([\s\S]*)\r?\n```/.exec(cleaned);
  if (outer?.[1] !== undefined) {
    const extracted = outer[1].trim();
    if (extracted.startsWith('{') || extracted.startsWith('[')) {
      const result = tryParseJson(extracted);
      if (isJsonObjectOrArray(result)) return result;
    }
  }
  for (const extracted of blocks) {
    if (extracted.startsWith('{') || extracted.startsWith('[')) {
      const result = tryParseJson(extracted);
      if (isJsonObjectOrArray(result)) return result;
    }
  }

  // 2. 正文里所有括号配对完整的 JSON 结构：先严格解析，避免误把前缀 [注] 修成数组而跳过后面的真实对象
  const balanced = collectBalanced(cleaned);
  for (const fragment of balanced) {
    const exact = tryParse(fragment);
    if (isJsonObjectOrArray(exact)) return exact;
  }
  const objectsFirst = [
    ...balanced.filter((f) => f.startsWith('{')),
    ...balanced.filter((f) => f.startsWith('[')),
  ];
  for (const fragment of objectsFirst) {
    const result = tryParseJson(fragment);
    if (isJsonObjectOrArray(result)) return result;
  }

  // 3. 输出被截断（无完整配对片段）时，取第一个 {（或 [）到末尾尝试修复
  const start = firstBracket(cleaned);
  if (start !== undefined) {
    const result = tryParseJson(cleaned.slice(start));
    if (isJsonObjectOrArray(result)) return result;
  }

  // 4. 整段输出
  return tryParseJson(cleaned);
}

function firstBracket(text: string): number | undefined {
  const obj = text.indexOf('{');
  if (obj !== -1) return obj;
  const arr = text.indexOf('[');
  return arr === -1 ? undefined : arr;
}

function collectBalanced(text: string): string[] {
  const fragments: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char !== '{' && char !== '[') continue;
    const extracted = extractBalanced(text, i);
    if (extracted === undefined) break; // 遇到未闭合的根括号说明输出被截断，不要拆出其内部子对象
    fragments.push(extracted);
    i += extracted.length - 1;
  }
  return fragments;
}

function extractBalanced(text: string, start: number): string | undefined {
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (char === '\\' && inString) {
      escapeNext = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (char === '[' || char === '{') depth++;
    else if (char === ']' || char === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

/** 把误写成字符串的属性片段还原，如 `"height: 76"` → `"height": 76`。 */
function repairQuotedPropertyFragments(json: string): string {
  return json.replace(
    /([,{]\s*)"([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(true|false|null|[+-]?\d+(?:\.\d+)?)"(?=\s*[,}])/g,
    (_match, prefix: string, key: string, value: string) => `${prefix}"${key}": ${value}`,
  );
}

/** 依次用越来越激进的修复尝试解析一段 JSON 文本。 */
export function tryParseJson(json: string): unknown {
  const exact = tryParse(json);
  if (exact !== undefined) return exact;

  // 常见问题：字符串里 LaTeX 命令的单反斜杠（\sqrt、\cdot）、截断
  let fixed = repairQuotedPropertyFragments(json);
  fixed = fixed.replace(/"([^"\\]*(?:\\.[^"\\]*)*)"/g, (_match, content: string) => {
    const escaped = content.replace(/\\\\|\\([a-zA-Z])/g, (m, ch: string | undefined) => {
      if (ch === undefined) return m;
      return 'bfnrtu'.includes(ch) ? `\\${ch}` : `\\\\${ch}`;
    });
    return `"${escaped}"`;
  });
  // 上游在这里还有第二遍转义修复，会把上一步已经加倍的反斜杠再加倍，使 LaTeX 修复总是失败，已删去。
  const trimmed = fixed.trim();
  if (trimmed.startsWith('[') && !trimmed.endsWith(']')) {
    const lastObject = fixed.lastIndexOf('}');
    if (lastObject > 0) fixed = fixed.slice(0, lastObject + 1) + ']';
  } else if (trimmed.startsWith('{') && !trimmed.endsWith('}')) {
    const open = (fixed.match(/{/g) ?? []).length;
    const close = (fixed.match(/}/g) ?? []).length;
    if (open > close) fixed += '}'.repeat(open - close);
  }
  const fixedResult = tryParse(fixed);
  if (fixedResult !== undefined) return fixedResult;

  // jsonrepair：中文里未转义的引号、缺逗号、截断的字符串等
  try {
    const repaired = tryParse(jsonrepair(json));
    if (repaired !== undefined) return repaired;
  } catch {
    // 继续下一种
  }

  // 只转义字符串字面量内部的控制字符，不破坏字符串外的 JSON 缩进和换行
  const noControl = json.replace(/"([^"\\]*(?:\\.[^"\\]*)*)"/g, (m) =>
    // eslint-disable-next-line no-control-regex
    m.replace(/[\x00-\x1F\x7F]/g, (char) => {
      if (char === '\n') return '\\n';
      if (char === '\r') return '\\r';
      if (char === '\t') return '\\t';
      return '';
    }),
  );
  return tryParse(noControl);
}
