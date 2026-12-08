import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LessonPlanSchema, parseLessonPlan, type LessonPlan } from '../src/schema/lesson-plan.ts';
import { loadFixture } from './helpers.ts';

type Json = any; // 测试里按结构随意改样例
const sample = (): Json => loadFixture('buoyancy.lesson-plan.json');

function parsed(value: unknown): LessonPlan {
  const result = parseLessonPlan(value);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

function issuesOf(value: unknown) {
  const result = parseLessonPlan(value);
  if (result.ok) throw new Error('期望校验失败');
  return result.issues;
}

describe('LessonPlan schema', () => {
  it('样例教案通过', () => {
    expect(parsed(sample()).phases).toHaveLength(5);
  });

  it('null 视为缺省，未知字段丢弃', () => {
    const plan = sample();
    plan.meta.textbook = null;
    plan.differentiation = null;
    plan.extra = '多余';
    plan.phases[0].extra = 1;
    const result = parsed(plan);
    expect(result.meta.textbook).toBeUndefined();
    expect(result.differentiation).toBeUndefined();
    expect(result).not.toHaveProperty('extra');
    expect(result.phases[0]).not.toHaveProperty('extra');
  });

  it('规范化是幂等的', () => {
    const plan = sample();
    plan.extra = 1;
    plan.learnerAnalysis = '  有首尾空白  ';
    const once = parsed(plan);
    expect(parsed(once)).toEqual(once);
    expect(once.learnerAnalysis).toBe('有首尾空白');
  });

  it('缺少必填字段时报出位置', () => {
    const plan = sample();
    delete plan.boardDesign;
    plan.phases[1].teacherActivities = [];
    expect(issuesOf(plan)).toEqual(
      expect.arrayContaining([
        { path: 'boardDesign', message: '缺少必填字段' },
        expect.objectContaining({ path: 'phases[1].teacherActivities' }),
      ]),
    );
  });

  it('时长必须是正整数', () => {
    const plan = sample();
    plan.phases[0].durationMinutes = 2.5;
    plan.meta.durationMinutes = 0;
    const paths = issuesOf(plan).map((i) => i.path);
    expect(paths).toEqual(
      expect.arrayContaining(['phases[0].durationMinutes', 'meta.durationMinutes']),
    );
  });

  it('环节类型必须取自固定列表', () => {
    const plan = sample();
    plan.phases[0].kind = 'warmup';
    expect(issuesOf(plan).map((i) => i.path)).toEqual(['phases[0].kind']);
  });

  it('id 重复时报错', () => {
    const plan = sample();
    plan.objectives[1].id = 'O1';
    plan.phases[1].id = 'P1';
    expect(issuesOf(plan)).toEqual(
      expect.arrayContaining([
        { path: 'objectives[1].id', message: '目标 id "O1" 重复' },
        { path: 'phases[1].id', message: '环节 id "P1" 重复' },
      ]),
    );
  });

  it('引用不存在的目标时报错', () => {
    const plan = sample();
    plan.keyPoints[0].objectiveIds = ['O1', 'O9'];
    plan.phases[2].assessments[0].objectiveIds = ['X'];
    plan.performanceTask.objectiveIds = ['O7'];
    expect(issuesOf(plan).map((i) => i.path)).toEqual([
      'keyPoints[0].objectiveIds[1]',
      'phases[2].assessments[0].objectiveIds[0]',
      'performanceTask.objectiveIds[0]',
    ]);
  });

  it('能生成给模型看的 JSON Schema', () => {
    const schema = z.toJSONSchema(LessonPlanSchema, { io: 'input' }) as Json;
    expect(schema.type).toBe('object');
    expect(schema.required).toEqual(expect.arrayContaining(['meta', 'objectives', 'phases']));
    expect(schema.properties.phases.items.properties.kind.enum).toContain('lead-in');
    expect(schema.properties.meta.properties.textbook.description).toContain('不得编造');
  });
});
