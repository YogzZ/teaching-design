// Adapted from OpenMAIC (MIT, THU-MAIC) lib/media/bounded-download.ts@91929c1 & lib/media/redirect-guard.ts@91929c1
import { isIP } from 'node:net';
import { ImagePermanentError, ImageTransientError } from './types.ts';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function decodeMappedIpv4(suffix: string): string | undefined {
  if (suffix.includes('.')) return suffix;
  const words = suffix.split(':');
  if (words.length !== 2) return undefined;
  const hi = Number.parseInt(words[0] ?? '', 16);
  const lo = Number.parseInt(words[1] ?? '', 16);
  if (
    !Number.isInteger(hi) ||
    !Number.isInteger(lo) ||
    hi < 0 ||
    hi > 0xffff ||
    lo < 0 ||
    lo > 0xffff
  ) {
    return undefined;
  }
  return `${String(hi >> 8)}.${String(hi & 0xff)}.${String(lo >> 8)}.${String(lo & 0xff)}`;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('::ffff:')) {
    const mapped = decodeMappedIpv4(lower.slice('::ffff:'.length));
    return mapped === undefined ? true : isPrivateOrReservedIpv4(mapped);
  }
  const first = lower.split(':')[0] ?? '';
  if (/^(fc|fd)/i.test(first)) return true; // ULA fc00::/7
  if (/^fe[89ab]/i.test(first)) return true; // Link-local fe80::/10
  return false;
}

/**
 * 校验外部图片下载 URL：仅允许 http/https，拒绝本机和内网保留地址。
 */
export function assertSafeRemoteUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ImagePermanentError(`图片 URL 格式非法：${rawUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ImagePermanentError(`不允许下载非 http(s) 图片地址：${url.protocol}`);
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === '' ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new ImagePermanentError(`拒绝访问本机或内网图片地址：${host}`);
  }
  const ipVer = isIP(host);
  if (ipVer === 4 && isPrivateOrReservedIpv4(host)) {
    throw new ImagePermanentError(`拒绝访问内网或保留 IPv4 图片地址：${host}`);
  }
  if (ipVer === 6 && isPrivateOrReservedIpv6(host)) {
    throw new ImagePermanentError(`拒绝访问内网或保留 IPv6 图片地址：${host}`);
  }
  return url;
}

/** 禁止带凭证的生图 API 请求跟随 3xx 重定向。 */
export function assertNotRedirected(response: Response, providerName: string): void {
  if (response.status >= 300 && response.status < 400) {
    throw new ImagePermanentError(
      `${providerName}：禁止跟随重定向（HTTP ${String(response.status)}）`,
      response.status,
    );
  }
}

/** 流式读取响应体，超过上限立即中断连接并报错。 */
export async function readResponseBytesWithLimit(
  response: Response,
  maxBytes = MAX_IMAGE_BYTES,
): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ImagePermanentError(
      `图片响应大小（${String(declared)} 字节）超过上限 ${String(maxBytes)} 字节`,
    );
  }
  const body = response.body;
  if (!body) throw new ImageTransientError('图片响应体为空');

  const reader = body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      const chunk = result.value;
      if (chunk.byteLength === 0) continue;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ImagePermanentError(`下载图片超过大小上限 ${String(maxBytes)} 字节`);
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}
