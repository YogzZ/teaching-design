import { readFile } from 'node:fs/promises';

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
}

export const defaultIo: Io = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

/** 退出码：0 成功；1 检查不通过；2 用法错误或输入读不出来。 */
export const EXIT = { ok: 0, failed: 1, usage: 2 } as const;

export type LoadedJson =
  { ok: true; value: unknown; text: string } | { ok: false; message: string };

/** 读取并解析 JSON 文件；失败时返回带中文说明的错误信息。 */
export async function readJsonFile(path: string, label = '文件'): Promise<LoadedJson> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    return { ok: false, message: `读不出${label} ${path}：${(error as Error).message}` };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown, text };
  } catch (error) {
    return { ok: false, message: `${path} 不是合法的 JSON：${(error as Error).message}` };
  }
}

const FS_ERROR_CODES = new Set(['EACCES', 'EPERM', 'ENOENT', 'EISDIR', 'ENOSPC', 'EBUSY']);

/** 区分文件写入错误与模型调用错误，避免把本地 I/O 失败报成调用模型失败。 */
export function formatRunError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  const prefix = code && FS_ERROR_CODES.has(code) ? '写入文件失败' : '调用模型失败';
  return `${prefix}：${(error as Error).message}`;
}
