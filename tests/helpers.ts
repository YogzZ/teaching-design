import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Io } from '../src/cli/io.ts';

export const fixturePath = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

/** 每次返回一份新的、可随意修改的样例 JSON。 */
export const loadFixture = (name: string): unknown =>
  JSON.parse(readFileSync(fixturePath(name), 'utf8')) as unknown;

export function captureIo(): Io & { stdout: string; stderr: string } {
  const io = {
    stdout: '',
    stderr: '',
    out: (text: string) => {
      io.stdout += text;
    },
    err: (text: string) => {
      io.stderr += text;
    },
  };
  return io;
}
