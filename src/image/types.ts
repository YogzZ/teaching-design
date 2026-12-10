import type { AspectRatio } from '../schema/layout.ts';

/**
 * 与厂商无关的生图接口。pipeline 只依赖这里的类型。
 */

export interface ImageGenerateRequest {
  prompt: string;
  aspectRatio: AspectRatio;
  style?: string;
  signal?: AbortSignal | undefined;
}

export interface ImageGenerateResult {
  bytes: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
}

export interface ImageProvider {
  /** 用于日志与缓存键，如 `openai-compatible:gpt-image-1`。不含密钥。 */
  readonly id: string;
  readonly model: string;
  generate(request: ImageGenerateRequest): Promise<ImageGenerateResult>;
}

/** 生图配置错误：配置部分字段缺失或取值不合法。 */
export class ImageConfigError extends Error {
  override name = 'ImageConfigError';
}

/** 不可重试的生图错误：如内容安全拒绝、鉴权失败、模型不存在。 */
export class ImagePermanentError extends Error {
  override name = 'ImagePermanentError';
  readonly isRetryable = false;
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** 可重试的生图错误：如 429、5xx、超时、网络抖动。 */
export class ImageTransientError extends Error {
  override name = 'ImageTransientError';
  readonly isRetryable = true;
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}
