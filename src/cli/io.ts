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
