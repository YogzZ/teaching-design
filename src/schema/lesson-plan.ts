import { z } from 'zod';
import { findBrokenLatexControlChars } from '../render/math/latex-to-omml.ts';
import { safeParseZh, withoutNulls, type ParseResult } from './issues.ts';
import {
  collectContextualProperNouns,
  extractVocabReadingTokens,
  findCapitalizedPinyin,
  formatPinyinCasingMessage,
  isChineseOrPinyinLesson,
  isProperNounVocabRow,
} from './pinyin.ts';

/**
 * 教案 LessonPlan 的 zod 定义。
 *
 * 同一份定义既用来生成给模型看的 JSON Schema（`.describe()` 的中文说明会进 schema），
 * 也用来做运行时校验。宽松与严格的分界：
 * - 宽松：`null` 视为缺省（见 {@link parseLessonPlan}），schema 未声明的字段直接丢弃。
 * - 严格：id 非空且唯一、所有 `objectiveIds` 引用存在、时长为正整数、环节类型取自固定列表。
 *
 * 方法相关的分组（真实情境、表现性任务、大概念、基本问题）和教学内容在这里都是可选的，
 * 是否必填由方法的规则 Constraints 决定。
 */

const text = (description: string) => z.string().trim().min(1).describe(description);
const texts = (description: string) => z.array(z.string().trim().min(1)).describe(description);
const id = (description: string) =>
  z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_-]*$/, '必须以字母开头，只含字母、数字、-、_')
    .describe(description);
const objectiveRefs = (description: string) =>
  z.array(z.string().trim()).min(1).describe(description);
const minutes = (description: string) => z.number().int().positive().describe(description);

/** 环节类型。规则可以限制首个、末个环节的类型。 */
export const PHASE_KINDS = {
  'lead-in': '导入',
  exploration: '探究',
  instruction: '讲授',
  practice: '练习',
  application: '应用迁移',
  assessment: '检测',
  summary: '小结',
  other: '其他',
} as const;
export type PhaseKind = keyof typeof PHASE_KINDS;
const phaseKinds = Object.keys(PHASE_KINDS) as [PhaseKind, ...PhaseKind[]];

export const ObjectiveSchema = z
  .object({
    id: id('目标 id，如 O1，供环节评价和 PPT 页面引用'),
    statement: text('目标表述，写学生能做到的、可观察的行为'),
    competency: text('对应的核心素养维度，如"科学思维"').optional(),
  })
  .describe('教学目标');

export const FocusPointSchema = z.object({
  statement: text('内容'),
  objectiveIds: objectiveRefs('关联的教学目标 id'),
});

export const AssessmentSchema = z
  .object({
    method: text('评价方式：看什么证据、怎么判断'),
    objectiveIds: objectiveRefs('这项评价检验的教学目标 id'),
  })
  .describe('评价方式');

export const PhaseSchema = z
  .object({
    id: id('环节 id，如 P1，供 PPT 页面引用'),
    name: text('环节名称，如"情境导入"'),
    kind: z.enum(phaseKinds).describe(
      `环节类型：${Object.entries(PHASE_KINDS)
        .map(([k, v]) => `${k}=${v}`)
        .join('，')}`,
    ),
    durationMinutes: minutes('时长（分钟）'),
    teacherActivities: texts('教师活动').min(1),
    studentActivities: texts('学生活动').min(1),
    designIntent: text('设计意图'),
    assessments: z.array(AssessmentSchema).describe('本环节的评价方式，可为空'),
    resources: texts('需要的教具、材料、媒体').optional(),
  })
  .describe('教学环节');

/** 教学内容的来源：来自老师资料，还是模型按课程等级自拟（需要老师核对）。 */
export const CONTENT_SOURCES = {
  materials: '来自老师提供的资料',
  designed: '资料中没有，按课程等级要求自拟，需老师核对',
} as const;
export type ContentSource = keyof typeof CONTENT_SOURCES;
const contentSources = Object.keys(CONTENT_SOURCES) as [ContentSource, ...ContentSource[]];

export const TeachingContentSchema = z
  .object({
    source: z.enum(contentSources).describe(
      `内容来源：${Object.entries(CONTENT_SOURCES)
        .map(([k, v]) => `${k}=${v}`)
        .join('，')}`,
    ),
    vocabulary: z
      .array(
        z.object({
          term: text('生词或术语'),
          reading: text('读音，如拼音、音标').optional(),
          gloss: text('释义').optional(),
          example: text('例句').optional(),
        }),
      )
      .min(1)
      .optional()
      .describe('生词、术语'),
    grammar: z
      .array(
        z.object({
          point: text('语法点或句型，如「打算 + 动词短语」'),
          explanation: text('用法说明').optional(),
          examples: texts('例句').min(1),
        }),
      )
      .min(1)
      .optional()
      .describe('语法点、句型'),
    textPoints: texts('课文要点：课文或阅读材料的主要内容').min(1).optional(),
  })
  .refine(
    (c) => c.vocabulary !== undefined || c.grammar !== undefined || c.textPoints !== undefined,
    { error: '生词、语法点、课文要点至少填写一项' },
  )
  .describe('教学内容：本课要教的具体生词、语法点和课文要点');

export const HomeworkItemSchema = z.object({
  tier: text('分层，如"基础""提高"；不分层时省略').optional(),
  content: text('作业内容'),
});

export const LessonPlanSchema = z
  .object({
    meta: z
      .object({
        title: text('课题'),
        stage: text('学段，如"初中"'),
        grade: text('年级，如"八年级"'),
        subject: text('学科'),
        durationMinutes: minutes('课时长度（分钟）'),
        textbook: text('教材版本与章节；老师没有提供时省略，不得编造').optional(),
      })
      .describe('基本信息'),
    language: z
      .object({
        lessonPlan: text('教案正文语言，供老师阅读，如"中文"'),
        slides: text('PPT 幻灯片页面语言，供学生课堂观看，如"中文（指令语英文、汉字标拼音）"'),
        notes: text('PPT 讲稿备注语言，如"英文（课堂教师指令语）"或"中文"'),
        terminology: text('术语与标注处理，如"Python 等术语保留英文"').optional(),
      })
      .describe('语言分工说明，分别决定教案正文、PPT 画面、PPT 讲稿各自使用的语言'),
    learnerAnalysis: text('学情分析：已有知识、经验、可能的困难'),
    objectives: z.array(ObjectiveSchema).min(1).describe('教学目标'),
    keyPoints: z.array(FocusPointSchema).min(1).describe('教学重点'),
    difficulties: z.array(FocusPointSchema).min(1).describe('教学难点'),
    phases: z.array(PhaseSchema).min(1).describe('教学环节，按上课顺序排列'),
    boardDesign: text('板书设计'),
    homework: z.array(HomeworkItemSchema).min(1).describe('作业'),
    differentiation: z
      .object({
        scaffolds: texts('给有困难学生的支架').min(1).optional(),
        extensions: texts('给学有余力学生的拓展').min(1).optional(),
      })
      .refine((d) => d.scaffolds !== undefined || d.extensions !== undefined, {
        error: '学习支架和拓展至少填写一项',
      })
      .optional()
      .describe('差异化支持'),
    authenticContext: z
      .object({ description: text('贯穿整节课的真实情境') })
      .optional()
      .describe('真实情境'),
    performanceTask: z
      .object({
        description: text('任务描述：学生要完成什么、产出什么'),
        objectiveIds: objectiveRefs('任务检验的教学目标 id'),
        criteria: texts('评价标准').min(1),
      })
      .optional()
      .describe('表现性任务'),
    teachingContent: TeachingContentSchema.optional(),
    bigIdeas: texts('大概念').min(1).optional(),
    essentialQuestions: texts('基本问题').min(1).optional(),
  })
  .superRefine((plan, ctx) => {
    const objectiveIds = new Set<string>();
    plan.objectives.forEach((o, i) => {
      if (objectiveIds.has(o.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['objectives', i, 'id'],
          message: `目标 id "${o.id}" 重复`,
        });
      }
      objectiveIds.add(o.id);
    });
    const phaseIds = new Set<string>();
    plan.phases.forEach((p, i) => {
      if (phaseIds.has(p.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['phases', i, 'id'],
          message: `环节 id "${p.id}" 重复`,
        });
      }
      phaseIds.add(p.id);
    });

    const checkRefs = (refs: string[], path: (string | number)[]) => {
      refs.forEach((ref, i) => {
        if (!objectiveIds.has(ref)) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, i],
            message: `引用了不存在的目标 "${ref}"`,
          });
        }
      });
    };
    plan.keyPoints.forEach((k, i) => {
      checkRefs(k.objectiveIds, ['keyPoints', i, 'objectiveIds']);
    });
    plan.difficulties.forEach((d, i) => {
      checkRefs(d.objectiveIds, ['difficulties', i, 'objectiveIds']);
    });
    plan.phases.forEach((p, i) => {
      p.assessments.forEach((a, j) => {
        checkRefs(a.objectiveIds, ['phases', i, 'assessments', j, 'objectiveIds']);
      });
    });
    if (plan.performanceTask) {
      checkRefs(plan.performanceTask.objectiveIds, ['performanceTask', 'objectiveIds']);
    }
    checkBrokenLatexInValue(plan, [], ctx);
    checkPinyinCasingInLessonPlan(plan, ctx);
  })
  .describe('教案');

function checkPinyinCasingInLessonPlan(plan: LessonPlan, ctx: z.RefinementCtx): void {
  const lessonPinyinContext = isChineseOrPinyinLesson(plan.meta, plan.language);
  const collected: { text: string; path: (string | number)[]; forcePinyinContext: boolean }[] = [];
  const extraProperNouns = new Set<string>();

  const walk = (value: unknown, path: (string | number)[], forcePinyinContext: boolean): void => {
    if (typeof value === 'string') {
      collected.push({ text: value, path, forcePinyinContext });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        walk(item, [...path, i], forcePinyinContext);
      });
      return;
    }
    if (typeof value === 'object' && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        if (path.length === 0 && (key === 'meta' || key === 'language')) continue;
        if (
          path.length === 1 &&
          path[0] === 'teachingContent' &&
          key === 'vocabulary' &&
          Array.isArray(entry)
        ) {
          entry.forEach((vocabItem: unknown, idx: number) => {
            if (typeof vocabItem !== 'object' || vocabItem === null) return;
            const vocabObj = vocabItem as Record<string, unknown>;
            const properNounRow = isProperNounVocabRow(vocabObj);
            if (properNounRow && typeof vocabObj.reading === 'string') {
              for (const tok of extractVocabReadingTokens(vocabObj.reading)) {
                extraProperNouns.add(tok);
              }
            }
            const termHasHan =
              typeof vocabObj.term === 'string' && /[\u4e00-\u9fff]/.test(vocabObj.term);
            for (const [vk, vv] of Object.entries(vocabObj)) {
              if (vk === 'reading' && properNounRow) continue;
              const ctxFlag = vk === 'reading' ? termHasHan : forcePinyinContext;
              walk(vv, ['teachingContent', 'vocabulary', idx, vk], ctxFlag);
            }
          });
          continue;
        }
        walk(entry, [...path, key], forcePinyinContext);
      }
    }
  };

  walk(plan, [], lessonPinyinContext);
  for (const token of collectContextualProperNouns(collected)) {
    extraProperNouns.add(token);
  }
  for (const item of collected) {
    const hits = findCapitalizedPinyin(item.text, {
      forcePinyinContext: item.forcePinyinContext,
      extraProperNouns,
    });
    if (hits.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: item.path,
        message: formatPinyinCasingMessage(hits),
      });
    }
  }
}

function checkBrokenLatexInValue(
  value: unknown,
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  if (typeof value === 'string') {
    for (const msg of findBrokenLatexControlChars(value)) {
      ctx.addIssue({ code: 'custom', path, message: msg });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      checkBrokenLatexInValue(item, [...path, i], ctx);
    });
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      checkBrokenLatexInValue(entry, [...path, key], ctx);
    }
  }
}

function normalizeLegacyLanguage(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const plan = value as Record<string, unknown>;
  const lang = plan.language;
  if (typeof lang !== 'object' || lang === null || Array.isArray(lang)) return value;
  const langObj = lang as Record<string, unknown>;
  if (typeof langObj.instruction !== 'string' || !langObj.instruction.trim()) return value;
  const fallback = langObj.instruction.trim();
  const nextLang: Record<string, unknown> = {
    ...langObj,
    lessonPlan: typeof langObj.lessonPlan === 'string' ? langObj.lessonPlan : fallback,
    slides: typeof langObj.slides === 'string' ? langObj.slides : fallback,
    notes: typeof langObj.notes === 'string' ? langObj.notes : fallback,
  };
  return { ...plan, language: nextLang };
}

export type LessonPlan = z.output<typeof LessonPlanSchema>;
export type Objective = z.output<typeof ObjectiveSchema>;
export type Phase = z.output<typeof PhaseSchema>;
export type TeachingContent = z.output<typeof TeachingContentSchema>;

/** 方法规则可以要求必填的可选分组。 */
export const OPTIONAL_SECTIONS = {
  authenticContext: '真实情境',
  performanceTask: '表现性任务',
  bigIdeas: '大概念',
  essentialQuestions: '基本问题',
  differentiation: '差异化支持',
  teachingContent: '教学内容',
} as const;
export type OptionalSection = keyof typeof OPTIONAL_SECTIONS;

/**
 * 把任意 JSON 规范化为教案：先去掉 `null`，再按 schema 校验（未知字段丢弃）。
 * 对已规范化的教案再调用一次，结果不变。
 */
export function parseLessonPlan(value: unknown): ParseResult<LessonPlan> {
  return safeParseZh(LessonPlanSchema, normalizeLegacyLanguage(withoutNulls(value)));
}
