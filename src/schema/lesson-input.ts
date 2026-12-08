import { z } from 'zod';

/**
 * `lesson.yml`：老师给出的课题信息，是步骤①的输入。
 * 这是人写的文件，用严格对象，拼错的字段名直接报错。
 */
const text = z.string().trim().min(1);

export const MATERIAL_EXTENSIONS = ['.txt', '.md'] as const;

export const LessonInputSchema = z.strictObject({
  title: text,
  stage: text,
  grade: text,
  subject: text,
  durationMinutes: z.number().int().positive().default(45),
  /** 教学方法 id，对应 methods/<id>/。 */
  method: z
    .string()
    .regex(/^[a-z0-9-]+$/, '只能含小写字母、数字和 -')
    .optional(),
  textbook: text.optional(),
  /** 语言配置：可写单段说明（兼容旧格式），或分设教案/PPT/讲稿/术语语言。不写时由模型按课题推断。 */
  language: z
    .union([
      text,
      z.strictObject({
        lessonPlan: text.optional(),
        slides: text.optional(),
        notes: text.optional(),
        terminology: text.optional(),
      }),
    ])
    .optional(),
  /** 学情备注。 */
  learners: text.optional(),
  /** 老师对这节课的其他要求。 */
  requirements: text.optional(),
  /** 参考资料文件，相对 lesson.yml 所在目录；第一版只支持 .txt / .md。 */
  materials: z
    .array(
      text.refine((p) => MATERIAL_EXTENSIONS.some((ext) => p.toLowerCase().endsWith(ext)), {
        error: `目前只支持 ${MATERIAL_EXTENSIONS.join('、')} 资料`,
      }),
    )
    .optional(),
});

export type LessonInput = z.output<typeof LessonInputSchema>;
