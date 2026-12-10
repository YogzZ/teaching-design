const URL_SCHEME_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;
const WINDOWS_ABS_RE = /^[a-zA-Z]:[\\/]/;
const PARENT_SEGMENT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

/**
 * 校验本地资源路径是否为安全的相对路径：
 * 拒绝空串、URL scheme（http/https/data/file 等）、绝对路径与上级目录穿越（..）。
 */
export function isSafeRelativeAssetPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (trimmed === '') return false;
  if (URL_SCHEME_RE.test(trimmed)) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || WINDOWS_ABS_RE.test(trimmed)) {
    return false;
  }
  if (PARENT_SEGMENT_RE.test(trimmed)) return false;
  return true;
}
