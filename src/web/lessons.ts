import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import { DECK_PPTX_FILE } from '../render/pptx/deck.ts';
import { LESSON_PLAN_DOCX_FILE } from '../render/docx/lesson-plan.ts';
import { DECK_PLAN_FILE } from '../pipeline/deck-plan.ts';
import { LESSON_PLAN_FILE } from '../pipeline/lesson-plan.ts';
import { LessonInputSchema, MATERIAL_EXTENSIONS } from '../schema/lesson-input.ts';

const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024;
const LESSON_FILE = 'lesson.yml';

export interface WorkspaceLessonSummary {
  slug: string;
  dir: string;
  title: string;
  stage: string;
  grade: string;
  subject: string;
  durationMinutes: number;
  method: string;
  textbook: string;
  learners: string;
  requirements: string;
  materialText: string;
  materialFiles: string[];
  hasLessonYml: boolean;
  hasLessonPlan: boolean;
  hasDocx: boolean;
  hasDeckPlan: boolean;
  hasPptx: boolean;
  updatedAt: string;
}

const UploadedMaterialSchema = z.object({
  name: z.string().trim().min(1),
  content: z.string(),
});

const UploadedImageSchema = z.object({
  name: z.string().trim().min(1),
  dataBase64: z.string().min(1),
});

export const SaveLessonPayloadSchema = z.object({
  slug: z.string().trim().optional(),
  title: z.string().trim().min(1, '请填写课题名称'),
  stage: z.string().trim().min(1, '请填写学段'),
  grade: z.string().trim().min(1, '请填写年级'),
  subject: z.string().trim().min(1, '请填写学科'),
  durationMinutes: z.number().int().positive('课时必须是正整数').default(45),
  method: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/, '教学方法 id 不合法')
    .default('core-literacy'),
  textbook: z.string().trim().optional(),
  learners: z.string().trim().optional(),
  requirements: z.string().trim().optional(),
  pastedMaterial: z.string().optional(),
  uploadedMaterials: z.array(UploadedMaterialSchema).optional(),
  uploadedImages: z.array(UploadedImageSchema).optional(),
});

export type SaveLessonPayload = z.output<typeof SaveLessonPayloadSchema>;

function replaceUnsafePathChars(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || '\\/:*?"<>|'.includes(ch)) {
      out += '-';
    } else {
      out += ch;
    }
  }
  return out;
}

/** 将课题标题转为安全的文件夹名；保留中文与常见字符，拒绝路径穿越与非法分隔符。 */
export function slugifyLessonTitle(title: string): string {
  const cleaned = replaceUnsafePathChars(title.trim())
    .replace(/^\.+/, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (cleaned === '' || cleaned === '.' || cleaned === '..') {
    return `lesson-${String(Date.now())}`;
  }
  return cleaned.slice(0, 80);
}

/** 确保目标路径严格位于工作目录之内（防路径穿越）。 */
export function assertInsideWorkspace(workspaceDir: string, targetPath: string): string {
  const root = resolve(workspaceDir);
  const abs = resolve(root, targetPath);
  const rel = relative(root, abs);
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new Error('路径超出当前工作目录范围');
  }
  return abs;
}

function safeFileBaseName(raw: string): string {
  const base = replaceUnsafePathChars(basename(raw)).trim();
  if (base === '' || base === '.' || base === '..') {
    throw new Error(`文件名不合法：${raw}`);
  }
  return base;
}

async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

export async function listWorkspaceLessons(
  workspaceDir: string,
): Promise<WorkspaceLessonSummary[]> {
  if (!existsSync(workspaceDir)) return [];
  const entries = await readdir(workspaceDir, { withFileTypes: true });
  const lessons: WorkspaceLessonSummary[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    const dir = join(workspaceDir, entry.name);
    const ymlPath = join(dir, LESSON_FILE);
    const planPath = join(dir, LESSON_PLAN_FILE);
    const hasLessonYml = existsSync(ymlPath);
    const hasLessonPlan = existsSync(planPath);
    if (!hasLessonYml && !hasLessonPlan) continue;

    let title = entry.name;
    let stage = '初中';
    let grade = '八年级';
    let subject = '物理';
    let durationMinutes = 45;
    let method = 'core-literacy';
    let textbook = '';
    let learners = '';
    let requirements = '';
    let materialFiles: string[] = [];
    let materialText = '';

    if (hasLessonYml) {
      try {
        const parsedYaml: unknown = parseYaml(await readFile(ymlPath, 'utf8'));
        const checked = LessonInputSchema.safeParse(parsedYaml);
        if (checked.success) {
          title = checked.data.title;
          stage = checked.data.stage;
          grade = checked.data.grade;
          subject = checked.data.subject;
          durationMinutes = checked.data.durationMinutes;
          method = checked.data.method ?? 'core-literacy';
          textbook = checked.data.textbook ?? '';
          learners = checked.data.learners ?? '';
          requirements = checked.data.requirements ?? '';
          materialFiles = checked.data.materials ?? [];
          const pasted = await readIfExists(join(dir, 'material-pasted.md'));
          if (pasted !== undefined) materialText = pasted;
        }
      } catch {
        // 保留目录基础摘要
      }
    } else if (hasLessonPlan) {
      try {
        const raw = JSON.parse(await readFile(planPath, 'utf8')) as {
          meta?: {
            title?: string;
            stage?: string;
            grade?: string;
            subject?: string;
            durationMinutes?: number;
            textbook?: string;
          };
        };
        if (raw.meta?.title) title = raw.meta.title;
        if (raw.meta?.stage) stage = raw.meta.stage;
        if (raw.meta?.grade) grade = raw.meta.grade;
        if (raw.meta?.subject) subject = raw.meta.subject;
        if (typeof raw.meta?.durationMinutes === 'number') {
          durationMinutes = raw.meta.durationMinutes;
        }
        if (raw.meta?.textbook) textbook = raw.meta.textbook;
      } catch {
        // 忽略损坏的 JSON
      }
    }

    let updatedMs = 0;
    for (const f of [
      LESSON_FILE,
      LESSON_PLAN_FILE,
      LESSON_PLAN_DOCX_FILE,
      DECK_PLAN_FILE,
      DECK_PPTX_FILE,
    ]) {
      try {
        const s = await stat(join(dir, f));
        if (s.mtimeMs > updatedMs) updatedMs = s.mtimeMs;
      } catch {
        // 忽略缺失文件
      }
    }

    lessons.push({
      slug: entry.name,
      dir,
      title,
      stage,
      grade,
      subject,
      durationMinutes,
      method,
      textbook,
      learners,
      requirements,
      materialText,
      materialFiles,
      hasLessonYml,
      hasLessonPlan,
      hasDocx: existsSync(join(dir, LESSON_PLAN_DOCX_FILE)),
      hasDeckPlan: existsSync(join(dir, DECK_PLAN_FILE)),
      hasPptx: existsSync(join(dir, DECK_PPTX_FILE)),
      updatedAt: new Date(updatedMs || Date.now()).toISOString(),
    });
  }

  lessons.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return lessons;
}

export interface SavedLessonResult {
  slug: string;
  dir: string;
  lessonPath: string;
}

export async function saveLessonToWorkspace(
  workspaceDir: string,
  rawPayload: unknown,
): Promise<SavedLessonResult> {
  const payload = SaveLessonPayloadSchema.parse(rawPayload);
  await mkdir(workspaceDir, { recursive: true });

  const slug =
    payload.slug && payload.slug !== ''
      ? slugifyLessonTitle(payload.slug)
      : slugifyLessonTitle(payload.title);
  const dir = assertInsideWorkspace(workspaceDir, slug);
  await mkdir(dir, { recursive: true });

  const materialRefs: string[] = [];

  const uploadedImages = payload.uploadedImages ?? [];
  const imageLinks: string[] = [];
  if (uploadedImages.length > 0) {
    const imgDir = join(dir, 'materials');
    await mkdir(imgDir, { recursive: true });
    for (const img of uploadedImages) {
      const safeName = safeFileBaseName(img.name);
      const ext = extname(safeName).toLowerCase();
      if (!ALLOWED_IMAGE_EXTS.has(ext)) {
        throw new Error(`不支持的参考图片格式：${safeName}`);
      }
      const cleanBase64 = img.dataBase64.replace(/^data:[^;]+;base64,/, '');
      const bytes = Buffer.from(cleanBase64, 'base64');
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_UPLOAD_IMAGE_BYTES) {
        throw new Error(`图片 ${safeName} 大小超出限制（最大 10 MB）`);
      }
      await writeFile(assertInsideWorkspace(dir, join('materials', safeName)), bytes);
      imageLinks.push(`![${basename(safeName, ext)}](materials/${safeName})`);
    }
  }

  const pastedTrimmed = payload.pastedMaterial?.trim() ?? '';
  if (pastedTrimmed !== '' || imageLinks.length > 0) {
    const sections = [pastedTrimmed, imageLinks.join('\n')].filter((s) => s !== '');
    await writeFile(join(dir, 'material-pasted.md'), sections.join('\n\n') + '\n', 'utf8');
    materialRefs.push('material-pasted.md');
  }

  for (const file of payload.uploadedMaterials ?? []) {
    const safeName = safeFileBaseName(file.name);
    const ext = extname(safeName).toLowerCase();
    if (!MATERIAL_EXTENSIONS.some((allowed) => ext === allowed)) {
      throw new Error(`仅支持 ${MATERIAL_EXTENSIONS.join('、')} 文本资料（收到 ${safeName}）`);
    }
    if (safeName === 'material-pasted.md') continue;
    await writeFile(assertInsideWorkspace(dir, safeName), file.content, 'utf8');
    if (!materialRefs.includes(safeName)) materialRefs.push(safeName);
  }

  // 保留之前保存过、但本次未重新上传的资料文件引用
  const existingYmlPath = join(dir, LESSON_FILE);
  if (existsSync(existingYmlPath) && (payload.uploadedMaterials?.length ?? 0) === 0) {
    try {
      const prev: unknown = parseYaml(await readFile(existingYmlPath, 'utf8'));
      const parsedPrev = LessonInputSchema.safeParse(prev);
      if (parsedPrev.success) {
        for (const prevRef of parsedPrev.data.materials ?? []) {
          if (
            prevRef !== 'material-pasted.md' &&
            existsSync(assertInsideWorkspace(dir, prevRef)) &&
            !materialRefs.includes(prevRef)
          ) {
            materialRefs.push(prevRef);
          }
        }
      }
    } catch {
      // 忽略旧 YAML 解析错误
    }
  }

  const lessonConfig = LessonInputSchema.parse({
    title: payload.title,
    stage: payload.stage,
    grade: payload.grade,
    subject: payload.subject,
    durationMinutes: payload.durationMinutes,
    method: payload.method,
    ...(payload.textbook && payload.textbook !== '' ? { textbook: payload.textbook } : {}),
    ...(payload.learners && payload.learners !== '' ? { learners: payload.learners } : {}),
    ...(payload.requirements && payload.requirements !== ''
      ? { requirements: payload.requirements }
      : {}),
    ...(materialRefs.length > 0 ? { materials: materialRefs } : {}),
  });

  const lessonPath = join(dir, LESSON_FILE);
  await writeFile(lessonPath, stringifyYaml(lessonConfig), 'utf8');
  return { slug, dir, lessonPath };
}
