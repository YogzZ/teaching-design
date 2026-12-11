// Adapted from OpenMAIC (MIT, THU-MAIC) lib/server/agent-runtime/skills.ts@91929c1

import type { Constraints } from '../schema/constraints.ts';
import type { Issue } from '../schema/issues.ts';
import {
  OPTIONAL_SECTIONS,
  PHASE_KINDS,
  type LessonPlan,
  type PhaseKind,
} from '../schema/lesson-plan.ts';

/**
 * 规则写两遍：{@link renderConstraints} 渲染成给模型看的中文条目，
 * {@link checkConstraints} 在生成后逐条检查。新增一类规则时两处都要加。
 */

const kindList = (kinds: PhaseKind[]) => kinds.map((k) => `${PHASE_KINDS[k]}（${k}）`).join('、');

export function renderConstraints(c: Constraints): string {
  const lines: string[] = [];
  if (c.phaseDurationSum) {
    const t = c.phaseDurationSum.toleranceMinutes;
    lines.push(
      t === 0
        ? '- 各环节时长之和必须等于课时长度。'
        : `- 各环节时长之和与课时长度相差不超过 ${String(t)} 分钟。`,
    );
  }
  if (c.everyObjectiveAssessed) {
    lines.push('- 每个教学目标至少被一个环节的评价方式（assessments）引用。');
  }
  if (c.phaseCount) {
    const { min, max } = c.phaseCount;
    if (min !== undefined && max !== undefined) {
      lines.push(`- 教学环节数量为 ${String(min)}–${String(max)} 个。`);
    } else if (min !== undefined) {
      lines.push(`- 教学环节至少 ${String(min)} 个。`);
    } else if (max !== undefined) {
      lines.push(`- 教学环节至多 ${String(max)} 个。`);
    }
  }
  if (c.firstPhaseKinds) lines.push(`- 第一个环节的类型必须是：${kindList(c.firstPhaseKinds)}。`);
  if (c.lastPhaseKinds) lines.push(`- 最后一个环节的类型必须是：${kindList(c.lastPhaseKinds)}。`);
  if (c.requiredPhaseKinds) {
    lines.push(`- 以下类型的环节每种至少一个：${kindList(c.requiredPhaseKinds)}。`);
  }
  if (c.requiredSections) {
    const names = c.requiredSections.map((s) => `${OPTIONAL_SECTIONS[s]}（${s}）`).join('、');
    lines.push(`- 必须填写：${names}。`);
  }
  if (c.forbiddenObjectiveWords) {
    const words = c.forbiddenObjectiveWords.map((w) => `"${w}"`).join('、');
    lines.push(`- 教学目标表述不得使用 ${words}，改用可观察的行为动词。`);
  }
  return lines.join('\n');
}

export function checkConstraints(plan: LessonPlan, c: Constraints): Issue[] {
  const issues: Issue[] = [];
  const { phases } = plan;

  if (c.phaseDurationSum) {
    const sum = phases.reduce((total, p) => total + p.durationMinutes, 0);
    const expected = plan.meta.durationMinutes;
    const t = c.phaseDurationSum.toleranceMinutes;
    if (Math.abs(sum - expected) > t) {
      issues.push({
        path: 'phases[].durationMinutes',
        message: `各环节时长之和为 ${String(sum)} 分钟，课时为 ${String(expected)} 分钟${
          t === 0 ? '，两者必须相等' : `，相差不得超过 ${String(t)} 分钟`
        }`,
      });
    }
  }

  if (c.everyObjectiveAssessed) {
    const assessed = new Set(phases.flatMap((p) => p.assessments.flatMap((a) => a.objectiveIds)));
    plan.objectives.forEach((o, i) => {
      if (!assessed.has(o.id)) {
        issues.push({
          path: `objectives[${String(i)}]`,
          message: `目标 ${o.id} 没有被任何环节的评价方式引用`,
        });
      }
    });
  }

  if (c.phaseCount) {
    const { min, max } = c.phaseCount;
    if (min !== undefined && phases.length < min) {
      issues.push({
        path: 'phases',
        message: `共 ${String(phases.length)} 个环节，至少需要 ${String(min)} 个`,
      });
    }
    if (max !== undefined && phases.length > max) {
      issues.push({
        path: 'phases',
        message: `共 ${String(phases.length)} 个环节，至多允许 ${String(max)} 个`,
      });
    }
  }

  const checkKind = (index: number, allowed: PhaseKind[] | undefined, label: string) => {
    const phase = phases[index];
    if (!allowed || !phase || allowed.includes(phase.kind)) return;
    issues.push({
      path: `phases[${String(index)}].kind`,
      message: `${label}环节"${phase.name}"的类型是 ${phase.kind}，要求是：${kindList(allowed)}`,
    });
  };
  checkKind(0, c.firstPhaseKinds, '第一个');
  checkKind(phases.length - 1, c.lastPhaseKinds, '最后一个');

  for (const kind of c.requiredPhaseKinds ?? []) {
    if (!phases.some((p) => p.kind === kind)) {
      issues.push({
        path: 'phases[].kind',
        message: `没有${PHASE_KINDS[kind]}（${kind}）类型的环节，至少需要一个`,
      });
    }
  }

  for (const section of c.requiredSections ?? []) {
    if (plan[section] === undefined) {
      issues.push({ path: section, message: `缺少${OPTIONAL_SECTIONS[section]}（${section}）` });
    }
  }

  if (c.forbiddenObjectiveWords) {
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    plan.objectives.forEach((o, i) => {
      const found =
        c.forbiddenObjectiveWords?.filter((w) => {
          const escaped = escapeRegExp(w);
          let cleaned = o.statement
            .replace(new RegExp(`[已所]${escaped}的`, 'g'), '')
            .replace(new RegExp(`帮助[^，。；]{0,10}${escaped}`, 'g'), '');
          if (w === '培养') {
            cleaned = cleaned.replace(/培养[皿基液室箱]/g, '');
          }
          return cleaned.includes(w);
        }) ?? [];
      if (found.length > 0) {
        issues.push({
          path: `objectives[${String(i)}].statement`,
          message: `目标 ${o.id} 使用了禁用词 ${found.map((w) => `"${w}"`).join('、')}，请改用可观察的行为动词`,
        });
      }
    });
  }

  return issues;
}
