// Adapted from OpenMAIC (MIT, THU-MAIC) lib/server/image-sizing.ts@91929c1
import type { AspectRatio } from '../schema/layout.ts';

export interface ImageDimensions {
  width: number;
  height: number;
  size: string;
}

const ASPECT_BASE_DIMS: Record<AspectRatio, { width: number; height: number }> = {
  '1:1': { width: 1024, height: 1024 },
  '4:3': { width: 1152, height: 864 },
  '16:9': { width: 1280, height: 720 },
  '3:4': { width: 864, height: 1152 },
};

function roundUpTo8(n: number): number {
  return Math.ceil(n / 8) * 8;
}

export function applyMinPixelFloor(
  width: number,
  height: number,
  minPixels: number,
): { width: number; height: number } {
  if (width <= 0 || height <= 0 || minPixels <= 0) return { width, height };
  const current = width * height;
  if (current >= minPixels) return { width, height };
  const scale = Math.sqrt(minPixels / current);
  return {
    width: roundUpTo8(width * scale),
    height: roundUpTo8(height * scale),
  };
}

/**
 * 将模板比例映射到具体生图像素尺寸。
 * - `gpt-image-*` 仅支持 1024x1024 / 1536x1024 / 1024x1536；
 * - `dall-e-3` 仅支持 1024x1024 / 1792x1024 / 1024x1792；
 * - 其他模型按比例映射，并在配置了 `minPixels` 时等比放大到满足最小总像素。
 */
export function resolveImageSize(
  aspectRatio: AspectRatio,
  model: string,
  minPixels?: number,
): ImageDimensions {
  const lower = model.toLowerCase();
  if (lower.startsWith('gpt-image-')) {
    const dims =
      aspectRatio === '1:1'
        ? { width: 1024, height: 1024 }
        : aspectRatio === '3:4'
          ? { width: 1024, height: 1536 }
          : { width: 1536, height: 1024 };
    return { ...dims, size: `${String(dims.width)}x${String(dims.height)}` };
  }
  if (lower === 'dall-e-3') {
    const dims =
      aspectRatio === '1:1'
        ? { width: 1024, height: 1024 }
        : aspectRatio === '3:4'
          ? { width: 1024, height: 1792 }
          : { width: 1792, height: 1024 };
    return { ...dims, size: `${String(dims.width)}x${String(dims.height)}` };
  }
  const base = ASPECT_BASE_DIMS[aspectRatio];
  const dims =
    minPixels && minPixels > 0 ? applyMinPixelFloor(base.width, base.height, minPixels) : base;
  return { ...dims, size: `${String(dims.width)}x${String(dims.height)}` };
}

export interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FittedImagePlacement extends RectBox {
  sizing?: { type: 'cover'; w: number; h: number };
}

/**
 * 计算图片在模板固定框中的居中定位，保持原始纵横比不变形。
 *
 * - `contain`：直接计算等比缩小并居中的 `x/y/w/h`，不传 `pptxgenjs` 的 `sizing: 'contain'`
 *   （实测 `pptxgenjs@4.0.1` 的 `contain` 会写出负值 `<a:srcRect>`，兼容性差）。
 * - `cover`：用 `pptxgenjs` 的 `cover` 裁切模式铺满框体。
 */
export function fitImageBox(
  box: RectBox,
  imgWidth: number,
  imgHeight: number,
  fit: 'contain' | 'cover' = 'contain',
): FittedImagePlacement {
  if (imgWidth <= 0 || imgHeight <= 0) {
    return { x: box.x, y: box.y, w: box.w, h: box.h };
  }
  if (fit === 'cover') {
    const scale = Math.max(box.w / imgWidth, box.h / imgHeight);
    return {
      x: box.x,
      y: box.y,
      w: imgWidth * scale,
      h: imgHeight * scale,
      sizing: { type: 'cover', w: box.w, h: box.h },
    };
  }
  const scale = Math.min(box.w / imgWidth, box.h / imgHeight);
  const w = imgWidth * scale;
  const h = imgHeight * scale;
  return {
    x: box.x + (box.w - w) / 2,
    y: box.y + (box.h - h) / 2,
    w,
    h,
  };
}
