// Adapted from OpenMAIC (MIT, THU-MAIC) lib/media/adapters/openai-image-adapter.ts@91929c1
import { withNetworkRetry } from '../llm/retry.ts';
import type { OpenAIImageConfig } from './config.ts';
import {
  assertNotRedirected,
  assertSafeRemoteUrl,
  MAX_IMAGE_BYTES,
  readResponseBytesWithLimit,
} from './safe-fetch.ts';
import { resolveImageSize } from './sizing.ts';
import {
  ImagePermanentError,
  ImageTransientError,
  type ImageGenerateRequest,
  type ImageGenerateResult,
  type ImageProvider,
} from './types.ts';

export interface OpenAIImageDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const PERMANENT_CODES = new Set([
  'content_policy_violation',
  'moderation_blocked',
  'invalid_request_error',
  'billing_hard_limit_reached',
]);

function isContentSafetyText(text: string): boolean {
  return /content_policy_violation|moderation_blocked|SensitiveContent|sensitive information|safety system/i.test(
    text,
  );
}

function sniffImageMime(bytes: Buffer): ImageGenerateResult['mimeType'] {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return 'image/png';
}

function redactSecret(text: string, secret?: string): string {
  let out = text.replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]');
  if (secret && secret.trim() !== '') {
    out = out.replaceAll(secret, '[REDACTED]');
  }
  return out;
}

function classifyHttpError(status: number, bodyText: string, secret?: string): Error {
  let code = '';
  let msg = bodyText;
  try {
    const parsed = JSON.parse(bodyText) as { error?: { code?: string; message?: string } };
    code = parsed.error?.code ?? '';
    msg = parsed.error?.message ?? bodyText;
  } catch {
    // 非 JSON 响应沿用原文
  }
  const safeMsg = redactSecret(msg.trim(), secret);
  const safeBody = redactSecret(bodyText, secret);
  const detail = safeMsg ? `: ${safeMsg.slice(0, 200)}` : '';
  if (status === 401 || status === 403 || status === 404) {
    return new ImagePermanentError(
      `生图接口鉴权或模型错误（HTTP ${String(status)}）${detail}`,
      status,
    );
  }
  if (
    status === 400 &&
    (PERMANENT_CODES.has(code) || isContentSafetyText(safeMsg) || isContentSafetyText(safeBody))
  ) {
    return new ImagePermanentError(`生图请求被拒绝（HTTP 400）${detail}`, status);
  }
  if (status === 400 || status === 422) {
    return new ImagePermanentError(`生图参数错误（HTTP ${String(status)}）${detail}`, status);
  }
  if (status === 408 || status === 409 || status === 425 || status === 429 || status >= 500) {
    return new ImageTransientError(`生图服务暂时不可用（HTTP ${String(status)}）${detail}`, status);
  }
  return new ImagePermanentError(`生图请求失败（HTTP ${String(status)}）${detail}`, status);
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function createOpenAIImageProvider(
  config: OpenAIImageConfig,
  deps: OpenAIImageDeps = {},
): ImageProvider {
  const fetchImpl = deps.fetchImpl ?? fetch;

  async function requestOnce(req: ImageGenerateRequest): Promise<ImageGenerateResult> {
    const dims = resolveImageSize(req.aspectRatio, config.model, config.minPixels);
    const prompt = req.style
      ? `${req.prompt.trim()}, style: ${req.style.trim()}`
      : req.prompt.trim();
    const signal = combineSignal(req.signal, config.timeoutMs);

    const response = await fetchImpl(`${config.baseURL}/images/generations`, {
      method: 'POST',
      redirect: 'manual',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        prompt,
        n: 1,
        size: dims.size,
      }),
    });

    assertNotRedirected(response, 'openai-compatible');
    if (!response.ok) {
      const bodyText = await response.text().catch(() => response.statusText);
      throw classifyHttpError(response.status, bodyText, config.apiKey);
    }

    const payload = (await response.json()) as {
      data?: Array<{ url?: string; b64_json?: string }>;
    };
    const item = payload.data?.[0];
    if (!item?.b64_json && !item?.url) {
      throw new ImageTransientError('生图接口返回空数据');
    }

    if (item.b64_json) {
      const bytes = Buffer.from(item.b64_json, 'base64');
      if (bytes.length === 0) throw new ImagePermanentError('生图接口返回了空 base64 数据');
      if (bytes.length > MAX_IMAGE_BYTES) {
        throw new ImagePermanentError(`生图结果超过 ${String(MAX_IMAGE_BYTES)} 字节上限`);
      }
      return {
        bytes,
        mimeType: sniffImageMime(bytes),
        width: dims.width,
        height: dims.height,
      };
    }

    const remoteUrl = assertSafeRemoteUrl(item.url ?? '');
    const dlResponse = await fetchImpl(remoteUrl.toString(), {
      redirect: 'manual',
      signal: combineSignal(req.signal, config.timeoutMs),
    });
    assertNotRedirected(dlResponse, 'image-download');
    if (!dlResponse.ok) {
      await dlResponse.body?.cancel().catch(() => {});
      throw classifyHttpError(dlResponse.status, dlResponse.statusText, config.apiKey);
    }
    const contentType = dlResponse.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (contentType && !contentType.startsWith('image/')) {
      await dlResponse.body?.cancel().catch(() => {});
      throw new ImagePermanentError(`下载图片返回非图片类型：${contentType}`);
    }
    const bytes = await readResponseBytesWithLimit(dlResponse, MAX_IMAGE_BYTES);
    if (bytes.length === 0) throw new ImagePermanentError('下载图片为空文件');
    const mimeType =
      contentType === 'image/jpeg' || contentType === 'image/jpg'
        ? 'image/jpeg'
        : contentType === 'image/webp'
          ? 'image/webp'
          : sniffImageMime(bytes);
    return { bytes, mimeType, width: dims.width, height: dims.height };
  }

  return {
    id: `${config.provider}:${config.model}`,
    model: config.model,
    generate: (req) =>
      withNetworkRetry(() => requestOnce(req), {
        maxRetries: 2,
        ...(req.signal ? { signal: req.signal } : {}),
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
      }),
  };
}
