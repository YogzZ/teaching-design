import { z } from 'zod';
import { safeParseZh, type ParseResult } from './issues.ts';
import {
  OPTIONAL_SECTIONS,
  PHASE_KINDS,
  type OptionalSection,
  type PhaseKind,
} from './lesson-plan.ts';

/**
 * 教学方法附带的规则 Constraints（`methods/<id>/constraints.json`）。
 * 所有字段可选；规则文件由人编写，所以这里用严格对象，拼错的字段名会报错而不是被忽略。
 */

const phaseKinds = Object.keys(PHASE_KINDS) as [PhaseKind, ...PhaseKind[]];
const sections = Object.keys(OPTIONAL_SECTIONS) as [OptionalSection, ...OptionalSection[]];
const count = z.number().int().nonnegative();

export const ConstraintsSchema = z.strictObject({
  /** 各环节时长之和等于课时，允许 ±toleranceMinutes 分钟。 */
  phaseDurationSum: z.strictObject({ toleranceMinutes: count }).optional(),
  /** 每个目标至少被一个环节的评价方式引用。 */
  everyObjectiveAssessed: z.boolean().optional(),
  phaseCount: z
    .strictObject({ min: count.optional(), max: count.optional() })
    .refine((c) => c.min === undefined || c.max === undefined || c.min <= c.max, {
      error: 'min 不能大于 max',
    })
    .optional(),
  /** 首个环节允许的类型。 */
  firstPhaseKinds: z.array(z.enum(phaseKinds)).min(1).optional(),
  /** 末个环节允许的类型。 */
  lastPhaseKinds: z.array(z.enum(phaseKinds)).min(1).optional(),
  /** 这些类型的环节每种至少出现一次。 */
  requiredPhaseKinds: z.array(z.enum(phaseKinds)).min(1).optional(),
  /** 必须填写的可选分组。 */
  requiredSections: z.array(z.enum(sections)).min(1).optional(),
  /** 目标表述里不允许出现的词。 */
  forbiddenObjectiveWords: z.array(z.string().trim().min(1)).min(1).optional(),
});

export type Constraints = z.output<typeof ConstraintsSchema>;

export function parseConstraints(value: unknown): ParseResult<Constraints> {
  return safeParseZh(ConstraintsSchema, value);
}
