export const MAX_SVG_CHARS = 64_000;

const SVG_OPEN_RE = /<svg\b([^>]*)>/i;
const SVG_CLOSE_RE = /<\/svg\s*>/i;
const VIEWBOX_RE = /\bviewBox\s*=\s*["']\s*([^"']+)\s*["']/i;

const FORBIDDEN_SVG_PATTERNS: readonly [RegExp, string][] = [
  [/<script\b/i, 'SVG 不能包含 <script> 标签'],
  [/<foreignObject\b/i, 'SVG 不能包含 <foreignObject> 标签'],
  [
    /\b(?:xlink:)?href\s*=\s*["']\s*(?:https?:|file:|data:|\/\/|javascript:)/i,
    'SVG 不能引用外部链接或脚本（href）',
  ],
  [/url\(\s*["']?\s*(?:https?:|file:|data:|\/\/)/i, 'SVG 不能引用外部资源（url()）'],
  [/@import\b/i, 'SVG 不能包含 @import'],
];

const SVG_TAG_RE = /<[a-zA-Z][^>]*>/g;
const SVG_EVENT_ATTR_RE = /\s+on[a-z]+\s*=/i;

/**
 * 校验模型或手写的 SVG 矢量图是否合法且安全。
 * 返回中文错误原因；合法时返回 undefined。
 */
export function validateSvgMarkup(svg: string): string | undefined {
  const trimmed = svg.trim();
  if (trimmed.length === 0) return 'SVG 内容不能为空';
  if (trimmed.length > MAX_SVG_CHARS) {
    return `SVG 共 ${String(trimmed.length)} 字符，超过上限 ${String(MAX_SVG_CHARS)} 字符`;
  }
  const openMatch = SVG_OPEN_RE.exec(trimmed);
  if (!openMatch || !SVG_CLOSE_RE.test(trimmed)) {
    return 'SVG 必须包含完整的 <svg ...>...</svg> 标签';
  }
  const viewBoxMatch = VIEWBOX_RE.exec(openMatch[1] ?? '');
  if (!viewBoxMatch) {
    return 'SVG 的 <svg> 根标签必须声明 viewBox="0 0 W H"';
  }
  const nums = (viewBoxMatch[1] ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const w = nums[2];
  const h = nums[3];
  if (
    nums.length !== 4 ||
    nums.some((n) => !Number.isFinite(n)) ||
    w === undefined ||
    h === undefined ||
    w <= 0 ||
    h <= 0
  ) {
    return 'SVG 的 viewBox 必须是 4 个数字且宽高大于 0';
  }
  for (const [pattern, reason] of FORBIDDEN_SVG_PATTERNS) {
    if (pattern.test(trimmed)) return reason;
  }
  for (const tag of trimmed.matchAll(SVG_TAG_RE)) {
    if (SVG_EVENT_ATTR_RE.test(tag[0])) {
      return 'SVG 不能包含事件属性（on*）';
    }
  }
  return undefined;
}
