import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { z } from 'zod';
import {
  normalizeRasterImage,
  rasterizeSvgToPng,
  type ImageProvider,
  type RasterizedImage,
} from '../image/index.ts';
import {
  imageSlotKey,
  isImageSlotValue,
  MAX_GENERATED_IMAGES,
  type DeckPlan,
  type ImageSlotValue,
} from '../schema/deck-plan.ts';
import type { Template } from '../schema/layout.ts';
import type { AvailableMaterialImage } from './deck-plan.ts';
import type { MaterialImage } from './lesson-input.ts';
import { resolvePathInsideDir } from './path-guard.ts';
import { sha256 } from './run-record.ts';
import { appendImageUsageLog } from './usage-log.ts';

export const IMAGES_DIR = 'images';
export const IMAGES_MANIFEST_FILE = 'manifest.json';
export const MATERIALS_SUBDIR = 'materials';

const ManifestEntrySchema = z.object({
  file: z.string().min(1),
  mimeType: z.enum(['image/png', 'image/jpeg']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  model: z.string().optional(),
  createdAt: z.string(),
});
type ManifestEntry = z.output<typeof ManifestEntrySchema>;

const ManifestSchema = z.record(z.string(), ManifestEntrySchema);
type ImageManifest = Record<string, ManifestEntry>;

export interface ResolvedSlideImage {
  bytes: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  altText: string;
  source: 'local' | 'svg' | 'generated' | 'cached';
}

export interface MaterializeImageCounts {
  local: number;
  svg: number;
  generated: number;
  cached: number;
  placeholder: number;
  failed: number;
  skippedOffline: number;
}

export interface MaterializeDeckImagesOptions {
  deck: DeckPlan;
  template: Template;
  /** deck-plan.json 所在目录（作为相对路径与 images/ 缓存目录的基准）。 */
  deckDir: string;
  /** 'full'：可调用 imageProvider 生图；'offline'：只读取本地图、SVG 与已缓存的 AI 图。 */
  mode: 'full' | 'offline';
  imageProvider?: ImageProvider;
  force?: boolean;
  maxGeneratedImages?: number;
  usageLogPath?: string;
  now?: () => Date;
  onLog?: (message: string) => void;
}

export interface MaterializeDeckImagesResult {
  images: Map<string, ResolvedSlideImage>;
  counts: MaterializeImageCounts;
  warnings: string[];
}

export { imageSlotKey };

async function readManifest(imagesDir: string): Promise<ImageManifest> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(imagesDir, IMAGES_MANIFEST_FILE), 'utf8'));
    const parsed = ManifestSchema.safeParse(raw);
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

async function writeManifest(imagesDir: string, manifest: ImageManifest): Promise<void> {
  await mkdir(imagesDir, { recursive: true });
  await writeFile(join(imagesDir, IMAGES_MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n');
}

/** 将资料引用的本地图片复制到输出目录 `images/materials/`，返回供页计划引用的相对路径。 */
export async function copyMaterialImagesToOutDir(
  outDir: string,
  materialImages: readonly MaterialImage[],
): Promise<AvailableMaterialImage[]> {
  if (materialImages.length === 0) return [];
  const materialsDir = join(outDir, IMAGES_DIR, MATERIALS_SUBDIR);
  await mkdir(materialsDir, { recursive: true });
  const results: AvailableMaterialImage[] = [];
  for (const item of materialImages) {
    const ext = extname(item.path).toLowerCase() || '.png';
    const fileName = `${item.id}${ext}`;
    const dest = join(materialsDir, fileName);
    const bytes = await readFile(item.path);
    await writeFile(dest, bytes);
    results.push({
      src: `${IMAGES_DIR}/${MATERIALS_SUBDIR}/${fileName}`,
      alt: item.alt || item.sourceFile,
      sourceFile: item.sourceFile,
    });
  }
  return results;
}

async function loadLocalImageFile(absPath: string): Promise<RasterizedImage> {
  const bytes = await readFile(absPath);
  if (extname(absPath).toLowerCase() === '.svg') {
    return rasterizeSvgToPng(bytes.toString('utf8'));
  }
  return normalizeRasterImage(bytes);
}

async function loadCachedImage(
  imagesDir: string,
  entry: ManifestEntry | undefined,
): Promise<RasterizedImage | undefined> {
  if (!entry) return undefined;
  const filePath = join(imagesDir, entry.file);
  if (!existsSync(filePath)) return undefined;
  try {
    const bytes = await readFile(filePath);
    return {
      bytes,
      mimeType: entry.mimeType,
      ext: entry.mimeType === 'image/jpeg' ? 'jpg' : 'png',
      width: entry.width,
      height: entry.height,
    };
  } catch {
    return undefined;
  }
}

function toResolved(
  img: RasterizedImage,
  altText: string,
  source: ResolvedSlideImage['source'],
): ResolvedSlideImage {
  return {
    bytes: img.bytes,
    mimeType: img.mimeType,
    width: img.width,
    height: img.height,
    altText,
    source,
  };
}

export function formatImageSummary(counts: MaterializeImageCounts): string | undefined {
  const parts: string[] = [];
  if (counts.svg > 0) parts.push(`SVG ${String(counts.svg)} 张`);
  if (counts.generated > 0) parts.push(`AI 生成 ${String(counts.generated)} 张`);
  if (counts.local > 0) parts.push(`本地图 ${String(counts.local)} 张`);
  if (counts.cached > 0) parts.push(`复用缓存 ${String(counts.cached)} 张`);
  if (counts.placeholder > 0) parts.push(`占位框 ${String(counts.placeholder)} 处`);
  if (counts.failed > 0) parts.push(`降级 ${String(counts.failed)} 处`);
  return parts.length > 0 ? `配图：${parts.join('、')}` : undefined;
}

/**
 * 物化页计划中的全部图片槽位，返回可供 `renderDeckPptx` 嵌入的位图映射。
 * 单张图片加载、栅格化或生成失败时，记录警告并降级为虚线占位框继续导出。
 */
export async function materializeDeckImages(
  options: MaterializeDeckImagesOptions,
): Promise<MaterializeDeckImagesResult> {
  const { deck, template, deckDir, mode, imageProvider } = options;
  const force = options.force ?? false;
  const maxGenerated = options.maxGeneratedImages ?? MAX_GENERATED_IMAGES;
  const imagesDir = join(deckDir, IMAGES_DIR);
  const layouts = new Map(template.layouts.map((l) => [l.id, l]));
  const images = new Map<string, ResolvedSlideImage>();
  const warnings: string[] = [];
  const counts: MaterializeImageCounts = {
    local: 0,
    svg: 0,
    generated: 0,
    cached: 0,
    placeholder: 0,
    failed: 0,
    skippedOffline: 0,
  };

  let manifest: ImageManifest | undefined;
  const getManifest = async (): Promise<ImageManifest> =>
    (manifest ??= await readManifest(imagesDir));
  const saveEntry = async (key: string, entry: ManifestEntry): Promise<void> => {
    const m = await getManifest();
    m[key] = entry;
    await writeManifest(imagesDir, m);
  };

  const warn = (msg: string) => {
    warnings.push(msg);
    options.onLog?.(`${msg}\n`);
  };

  let missingConfigWarned = false;
  let generatedQuotaUsed = 0;

  for (const [slideIndex, slide] of deck.slides.entries()) {
    const layout = layouts.get(slide.layout);
    if (!layout) continue;
    for (const slot of layout.slots) {
      if (slot.kind !== 'image') continue;
      const rawValue = slide.slots[slot.id];
      if (rawValue === undefined || !isImageSlotValue(rawValue)) continue;
      const value: ImageSlotValue = rawValue;
      const key = imageSlotKey(slideIndex, slot.id);
      const pageLabel = `第 ${String(slideIndex + 1)} 页`;

      // ① 老师手填本地 src 覆盖或 kind === 'local'（优先级最高）
      if (value.src !== undefined) {
        const localSrc = value.src;
        if (/^(?:https?:|data:|file:)/i.test(localSrc.trim())) {
          counts.failed += 1;
          warn(`${pageLabel}图片路径不支持 URL（${localSrc}），已降级为占位框`);
          continue;
        }
        const safePath = await resolvePathInsideDir(deckDir, localSrc);
        if (!safePath) {
          counts.failed += 1;
          warn(`${pageLabel}图片路径超出当前目录范围（${localSrc}），已降级为占位框`);
          continue;
        }
        try {
          const loaded = await loadLocalImageFile(safePath);
          images.set(key, toResolved(loaded, value.caption, 'local'));
          counts.local += 1;
        } catch (error) {
          counts.failed += 1;
          warn(
            `${pageLabel}本地图片加载失败（${localSrc}），已降级为占位框：${(error as Error).message}`,
          );
        }
        continue;
      }

      // ② SVG 矢量图
      if (value.kind === 'svg') {
        const cacheKey = `svg-${sha256(value.svg).slice(0, 16)}`;
        if (!force) {
          const cached = await loadCachedImage(imagesDir, (await getManifest())[cacheKey]);
          if (cached) {
            images.set(key, toResolved(cached, value.caption, 'cached'));
            counts.cached += 1;
            continue;
          }
        }
        try {
          const rasterized = await rasterizeSvgToPng(value.svg);
          const fileName = `${cacheKey}.png`;
          await mkdir(imagesDir, { recursive: true });
          await writeFile(join(imagesDir, fileName), rasterized.bytes);
          await saveEntry(cacheKey, {
            file: fileName,
            mimeType: rasterized.mimeType,
            width: rasterized.width,
            height: rasterized.height,
            createdAt: (options.now?.() ?? new Date()).toISOString(),
          });
          images.set(key, toResolved(rasterized, value.caption, 'svg'));
          counts.svg += 1;
        } catch (error) {
          counts.failed += 1;
          warn(`${pageLabel} SVG 渲染失败，已降级为占位框：${(error as Error).message}`);
        }
        continue;
      }

      // ③ AI 文生图
      if (value.kind === 'generate') {
        generatedQuotaUsed += 1;
        if (generatedQuotaUsed > maxGenerated) {
          counts.failed += 1;
          warn(`${pageLabel}超出单课 AI 生图上限（${String(maxGenerated)} 张），已降级为占位框`);
          continue;
        }
        const aspectRatio = value.aspectRatio ?? slot.preferredAspectRatio ?? '4:3';
        const cacheKey = `gen-${sha256(
          JSON.stringify({
            prompt: value.prompt.trim(),
            aspectRatio,
            style: value.style?.trim() ?? '',
          }),
        ).slice(0, 16)}`;

        const existingEntry = (await getManifest())[cacheKey];
        const modelMatches =
          mode === 'offline' || !imageProvider || existingEntry?.model === imageProvider.model;
        if (!force && modelMatches) {
          const cached = await loadCachedImage(imagesDir, existingEntry);
          if (cached) {
            images.set(key, toResolved(cached, value.caption, 'cached'));
            counts.cached += 1;
            continue;
          }
        }

        if (mode === 'offline') {
          counts.skippedOffline += 1;
          counts.placeholder += 1;
          continue;
        }

        if (!imageProvider) {
          counts.placeholder += 1;
          if (!missingConfigWarned) {
            missingConfigWarned = true;
            warn(
              '未配置生图环境变量（IMAGE_API_KEY），AI 配图将暂用占位框（SVG 与本地图正常嵌入）',
            );
          }
          continue;
        }

        try {
          const generated = await imageProvider.generate({
            prompt: value.prompt,
            aspectRatio,
            ...(value.style ? { style: value.style } : {}),
          });
          const normalized = await normalizeRasterImage(generated.bytes);
          const fileName = `${cacheKey}.${normalized.ext}`;
          await mkdir(imagesDir, { recursive: true });
          await writeFile(join(imagesDir, fileName), normalized.bytes);
          await saveEntry(cacheKey, {
            file: fileName,
            mimeType: normalized.mimeType,
            width: normalized.width,
            height: normalized.height,
            model: imageProvider.model,
            createdAt: (options.now?.() ?? new Date()).toISOString(),
          });
          if (options.usageLogPath) {
            await appendImageUsageLog({
              path: options.usageLogPath,
              outDir: deckDir,
              model: imageProvider.id,
              passed: true,
              cached: false,
              ...(options.now ? { now: options.now } : {}),
            });
          }
          images.set(key, toResolved(normalized, value.caption, 'generated'));
          counts.generated += 1;
        } catch (error) {
          counts.failed += 1;
          if (options.usageLogPath) {
            await appendImageUsageLog({
              path: options.usageLogPath,
              outDir: deckDir,
              model: imageProvider.id,
              passed: false,
              cached: false,
              ...(options.now ? { now: options.now } : {}),
            });
          }
          warn(`${pageLabel} AI 生图失败，已降级为占位框：${(error as Error).message}`);
        }
        continue;
      }

      // ④ 占位框
      counts.placeholder += 1;
    }
  }

  if (counts.skippedOffline > 0) {
    warn(
      `有 ${String(counts.skippedOffline)} 张 AI 配图尚未生成，已暂用占位框（可运行 td images 生成）`,
    );
  }

  return { images, counts, warnings };
}
