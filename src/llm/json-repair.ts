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

function parseCandidate(response: string): unknown {
  const cleaned = response.trim();

  // 1. markdown 代码块（可能有多个）
  for (const match of cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
    const extracted = (match[1] ?? '').trim();
    if (extracted.startsWith('{') || extracted.startsWith('[')) {
      const result = tryParseJson(extracted);
      if (typeof result === 'object' && result !== null) return result;
    }
  }

  // 2. 正文里第一个括号配对完整的 JSON 结构；配不齐（输出被截断）时取第一个括号到末尾
  const start = firstBracket(cleaned);
  if (start !== undefined) {
    const extracted = extractBalanced(cleaned, start) ?? cleaned.slice(start);
    const result = tryParseJson(extracted);
    if (typeof result === 'object' && result !== null) return result;
  }

  // 3. 整段输出
  return tryParseJson(cleaned);
}

function firstBracket(text: string): number | undefined {
  const starts = [text.indexOf('['), text.indexOf('{')].filter((i) => i !== -1);
  return starts.length === 0 ? undefined : Math.min(...starts);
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
    const escaped = content.replace(/\\([a-zA-Z])/g, (_m, ch: string) =>
      'bfnrtu'.includes(ch) ? `\\${ch}` : `\\\\${ch}`,
    );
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

  // 去掉控制字符
  // eslint-disable-next-line no-control-regex
  const noControl = json.replace(/[\x00-\x1F\x7F]/g, (char) => {
    if (char === '\n') return '\\n';
    if (char === '\r') return '\\r';
    if (char === '\t') return '\\t';
    return '';
  });
  return tryParse(noControl);
}
