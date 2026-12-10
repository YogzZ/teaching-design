import { z } from 'zod';

/** 一条校验错误：出错位置（如 `phases[2].durationMinutes`）+ 中文说明。 */
export interface Issue {
  path: string;
  message: string;
  /** 可选错误分类标记（如 `pinyin-casing`），供局部重试策略区分错误类型。 */
  code?: string;
}

export function formatIssues(issues: readonly Issue[], indent = ''): string {
  return issues.map((i) => `${indent}- ${i.path}：${i.message}`).join('\n');
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') out += `[${String(key)}]`;
    else out += out === '' ? String(key) : `.${String(key)}`;
  }
  return out === '' ? '(根)' : out;
}

const zhCN = z.locales.zhCN();

const localeError: z.core.$ZodErrorMap = (issue) =>
  issue.code === 'invalid_type' && issue.input === undefined
    ? '缺少必填字段'
    : zhCN.localeError(issue);

/** 用中文错误信息做 zod 校验，并把错误转成 {@link Issue}。 */
export function safeParseZh<T extends z.ZodType>(
  schema: T,
  value: unknown,
): ParseResult<z.output<T>> {
  const result = schema.safeParse(value, { error: localeError });
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: formatPath(issue.path),
      message: issue.message,
    })),
  };
}

/** 去掉 JSON 里所有值为 `null` 的成员和数组项：模型输出的 `null` 一律视为缺省。 */
export function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((item) => item !== null).map(withoutNulls);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([key, v]) => [key, withoutNulls(v)]),
    );
  }
  return value;
}
