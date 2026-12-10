import { loadImageConfig, type OpenAIImageConfig } from './config.ts';
import { createOpenAIImageProvider } from './openai-compatible.ts';
import type { ImageProvider } from './types.ts';

export {
  DEFAULT_IMAGE_BASE_URL,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_TIMEOUT_MS,
  loadImageConfig,
  type LoadImageConfigOptions,
  type OpenAIImageConfig,
} from './config.ts';
export { FakeImageProvider, makeTestPng, type FakeImageReply } from './fake.ts';
export { createOpenAIImageProvider, type OpenAIImageDeps } from './openai-compatible.ts';
export {
  normalizeRasterImage,
  normalizeSvgForRaster,
  rasterizeSvgToPng,
  type RasterizedImage,
} from './rasterize.ts';
export {
  assertNotRedirected,
  assertSafeRemoteUrl,
  MAX_IMAGE_BYTES,
  readResponseBytesWithLimit,
} from './safe-fetch.ts';
export {
  applyMinPixelFloor,
  fitImageBox,
  resolveImageSize,
  type FittedImagePlacement,
  type ImageDimensions,
  type RectBox,
} from './sizing.ts';
export { MAX_SVG_CHARS, validateSvgMarkup } from './svg-validate.ts';
export {
  ImageConfigError,
  ImagePermanentError,
  ImageTransientError,
  type ImageGenerateRequest,
  type ImageGenerateResult,
  type ImageProvider,
} from './types.ts';

export function createImageProvider(config: OpenAIImageConfig): ImageProvider {
  return createOpenAIImageProvider(config);
}

/** 按环境变量创建生图 provider；未配置生图环境变量时返回 undefined。 */
export function maybeCreateImageProvider(
  env?: Record<string, string | undefined>,
): ImageProvider | undefined {
  const config = loadImageConfig(env);
  return config ? createImageProvider(config) : undefined;
}
