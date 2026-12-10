import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { isSafeRelativeAssetPath } from '../schema/path.ts';

export { isSafeRelativeAssetPath };

function isInsideRelative(rel: string): boolean {
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith('../') &&
    !rel.startsWith('..\\') &&
    !isAbsolute(rel)
  );
}

/**
 * 将相对资源路径解析到 baseDir 之内，并校验符号链接真实路径不逃逸。
 * 路径非法或越界时返回 undefined。
 */
export async function resolvePathInsideDir(
  baseDir: string,
  targetPath: string,
): Promise<string | undefined> {
  if (!isSafeRelativeAssetPath(targetPath)) return undefined;
  const root = resolve(baseDir);
  const candidate = resolve(root, targetPath.trim());
  if (!isInsideRelative(relative(root, candidate))) return undefined;

  try {
    const [realRoot, realCandidate] = await Promise.all([realpath(root), realpath(candidate)]);
    if (!isInsideRelative(relative(realRoot, realCandidate))) return undefined;
  } catch (error) {
    // 若文件尚不存在，交由后续读取/stat 按缺文件报错；其余错误仍视为不可达
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
  }
  return candidate;
}
