import sharp from 'sharp';
import { validateSvgMarkup } from './svg-validate.ts';

export { MAX_SVG_CHARS, validateSvgMarkup } from './svg-validate.ts';

const DEFAULT_CJK_FONT_STACK =
  'PingFang SC, Hiragino Sans GB, STHeiti, Microsoft YaHei, Noto Sans CJK SC, sans-serif';

export interface RasterizedImage {
  bytes: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
  ext: 'png' | 'jpg';
  width: number;
  height: number;
}

/**
 * 为缺乏 xmlns 或 font-family 的 SVG 补齐默认命名空间与跨平台中文无衬线字体栈。
 */
export function normalizeSvgForRaster(svg: string): string {
  return svg.trim().replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
    let next = attrs;
    if (!/\bxmlns\s*=/i.test(next)) {
      next += ' xmlns="http://www.w3.org/2000/svg"';
    }
    if (!/\bfont-family\s*=/i.test(next)) {
      next += ` font-family="${DEFAULT_CJK_FONT_STACK}"`;
    }
    return `<svg${next}>`;
  });
}

/**
 * 将校验后的 SVG 矢量图栅格化为高清 PNG，并读回真实像素宽高。
 */
export async function rasterizeSvgToPng(svg: string, maxEdge = 1600): Promise<RasterizedImage> {
  const err = validateSvgMarkup(svg);
  if (err) throw new Error(err);

  const normalized = normalizeSvgForRaster(svg);
  const png = await sharp(Buffer.from(normalized, 'utf8'), { density: 288 })
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: false })
    .png()
    .toBuffer();
  const meta = await sharp(png).metadata();
  if (!meta.width || !meta.height) {
    throw new Error('SVG 栅格化后无法读取图片尺寸');
  }
  return {
    bytes: png,
    mimeType: 'image/png',
    ext: 'png',
    width: meta.width,
    height: meta.height,
  };
}

/**
 * 读取任意位图尺寸并归一化格式：
 * - 实测 QuickLook/部分 Office 对 WebP 兼容性差，且带 EXIF 旋转的 JPEG 在 PPTX 中可能倒置；
 * - 无旋转的 PNG / JPEG 直接保留原字节；其余格式（WebP、GIF、AVIF、TIFF）或带旋转的图统一转成 PNG。
 */
export async function normalizeRasterImage(bytes: Buffer): Promise<RasterizedImage> {
  const image = sharp(bytes);
  const meta = await image.metadata();
  if (!meta.width || !meta.height) {
    throw new Error('无法识别的图片格式或损坏的图片数据');
  }

  const needsRotate = meta.orientation !== undefined && meta.orientation > 1;
  if (!needsRotate && meta.format === 'png') {
    return {
      bytes,
      mimeType: 'image/png',
      ext: 'png',
      width: meta.width,
      height: meta.height,
    };
  }
  if (!needsRotate && meta.format === 'jpeg') {
    return {
      bytes,
      mimeType: 'image/jpeg',
      ext: 'jpg',
      width: meta.width,
      height: meta.height,
    };
  }

  const converted = await sharp(bytes).rotate().png().toBuffer();
  const outMeta = await sharp(converted).metadata();
  if (!outMeta.width || !outMeta.height) {
    throw new Error('图片格式归一化后无法读取尺寸');
  }
  return {
    bytes: converted,
    mimeType: 'image/png',
    ext: 'png',
    width: outMeta.width,
    height: outMeta.height,
  };
}
