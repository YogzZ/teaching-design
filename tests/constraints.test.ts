import { describe, expect, it } from 'vitest';
import { checkConstraints, renderConstraints } from '../src/methods/constraints.ts';
import { parseConstraints, type Constraints } from '../src/schema/constraints.ts';
import { parseLessonPlan, type LessonPlan } from '../src/schema/lesson-plan.ts';
import { loadFixture } from './helpers.ts';

type Json = any; // 测试里按结构随意改样例

function plan(edit: (p: Json) => void = () => undefined): LessonPlan {
  const raw = loadFixture('buoyancy.lesson-plan.json');
  edit(raw);
  const result = parseLessonPlan(raw);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

const all = (): Constraints => {
  const result = parseConstraints(loadFixture('constraints.json'));
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
};

describe('Constraints schema', () => {
  it('样例规则文件合法', () => {
    expect(parseConstraints(loadFixture('constraints.json')).ok).toBe(true);
  });

  it('拼错的字段名报错', () => {
    const result = parseConstraints({ phaseCuont: { min: 1 } });
    expect(result.ok).toBe(false);
  });

  it('min 大于 max 报错', () => {
    const result = parseConstraints({ phaseCount: { min: 5, max: 3 } });
    expect(result).toEqual({
      ok: false,
      issues: [{ path: 'phaseCount', message: 'min 不能大于 max' }],
    });
  });
});

describe('checkConstraints', () => {
  it('样例教案满足全部规则', () => {
    expect(checkConstraints(plan(), all())).toEqual([]);
  });

  it('没有规则时不报错', () => {
    expect(checkConstraints(plan(), {})).toEqual([]);
  });

  describe('环节时长之和', () => {
    const longer = plan((p) => {
      p.phases[0].durationMinutes = 7;
    });
    it('超出时报错', () => {
      expect(checkConstraints(longer, { phaseDurationSum: { toleranceMinutes: 0 } })).toEqual([
        {
          path: 'phases[].durationMinutes',
          message: '各环节时长之和为 47 分钟，课时为 45 分钟，两者必须相等',
        },
      ]);
    });
    it('在容差内通过', () => {
      expect(checkConstraints(longer, { phaseDurationSum: { toleranceMinutes: 2 } })).toEqual([]);
    });
    it('超出容差报错', () => {
      const [issue] = checkConstraints(longer, { phaseDurationSum: { toleranceMinutes: 1 } });
      expect(issue?.message).toContain('相差不得超过 1 分钟');
    });
  });

  it('每个目标至少被一项评价引用', () => {
    const p = plan((raw) => {
      raw.phases[2].assessments = [];
      raw.phases[4].assessments[0].objectiveIds = ['O1'];
    });
    expect(checkConstraints(p, { everyObjectiveAssessed: true })).toEqual([
      { path: 'objectives[1]', message: '目标 O2 没有被任何环节的评价方式引用' },
    ]);
  });

  it('环节数量范围', () => {
    expect(checkConstraints(plan(), { phaseCount: { min: 6 } })).toEqual([
      { path: 'phases', message: '共 5 个环节，至少需要 6 个' },
    ]);
    expect(checkConstraints(plan(), { phaseCount: { max: 4 } })).toEqual([
      { path: 'phases', message: '共 5 个环节，至多允许 4 个' },
    ]);
  });

  it('首个、末个环节类型', () => {
    const p = plan((raw) => {
      raw.phases[0].kind = 'instruction';
      raw.phases[4].kind = 'practice';
    });
    const issues = checkConstraints(p, {
      firstPhaseKinds: ['lead-in'],
      lastPhaseKinds: ['summary', 'assessment'],
    });
    expect(issues.map((i) => i.path)).toEqual(['phases[0].kind', 'phases[4].kind']);
    expect(issues[1]?.message).toContain('小结（summary）、检测（assessment）');
  });

  it('必须包含的环节类型', () => {
    expect(checkConstraints(plan(), { requiredPhaseKinds: ['exploration', 'summary'] })).toEqual(
      [],
    );
    expect(
      checkConstraints(plan(), { requiredPhaseKinds: ['practice', 'exploration', 'assessment'] }),
    ).toEqual([
      { path: 'phases[].kind', message: '没有练习（practice）类型的环节，至少需要一个' },
      { path: 'phases[].kind', message: '没有检测（assessment）类型的环节，至少需要一个' },
    ]);
    expect(renderConstraints({ requiredPhaseKinds: ['practice', 'assessment'] })).toBe(
      '- 以下类型的环节每种至少一个：练习（practice）、检测（assessment）。',
    );
  });

  it('必填分组', () => {
    const p = plan((raw) => {
      delete raw.authenticContext;
    });
    expect(
      checkConstraints(p, {
        requiredSections: ['authenticContext', 'bigIdeas', 'teachingContent'],
      }),
    ).toEqual([
      { path: 'authenticContext', message: '缺少真实情境（authenticContext）' },
      { path: 'bigIdeas', message: '缺少大概念（bigIdeas）' },
      { path: 'teachingContent', message: '缺少教学内容（teachingContent）' },
    ]);
  });

  it('目标禁用词', () => {
    const p = plan((raw) => {
      raw.objectives[2].statement = '了解并掌握浮力的影响因素';
    });
    expect(checkConstraints(p, { forbiddenObjectiveWords: ['了解', '掌握', '培养'] })).toEqual([
      {
        path: 'objectives[2].statement',
        message: '目标 O3 使用了禁用词 "了解"、"掌握"，请改用可观察的行为动词',
      },
    ]);
  });

  it('目标禁用词不误伤定语/从属短语，仍拦截"加深……理解"', () => {
    const p = plan((raw) => {
      raw.objectives[0].statement = '运用已掌握的运算律计算并解释结果，以帮助听众理解';
      raw.objectives[1].statement = '通过实验加深对浮力的理解';
    });
    expect(
      checkConstraints(p, { forbiddenObjectiveWords: ['了解', '理解', '掌握', '培养'] }),
    ).toEqual([
      {
        path: 'objectives[1].statement',
        message: '目标 O2 使用了禁用词 "理解"，请改用可观察的行为动词',
      },
    ]);
  });
});

describe('renderConstraints', () => {
  it('每类规则渲染成一条中文条目', () => {
    expect(renderConstraints(all())).toBe(
      [
        '- 各环节时长之和必须等于课时长度。',
        '- 每个教学目标至少被一个环节的评价方式（assessments）引用。',
        '- 教学环节数量为 4–8 个。',
        '- 第一个环节的类型必须是：导入（lead-in）。',
        '- 最后一个环节的类型必须是：小结（summary）、检测（assessment）。',
        '- 必须填写：真实情境（authenticContext）、表现性任务（performanceTask）。',
        '- 教学目标表述不得使用 "了解"、"掌握"、"培养"，改用可观察的行为动词。',
      ].join('\n'),
    );
  });

  it('只给 min 或 max、带容差时措辞正确', () => {
    expect(renderConstraints({ phaseCount: { min: 3 } })).toBe('- 教学环节至少 3 个。');
    expect(renderConstraints({ phaseCount: { max: 6 } })).toBe('- 教学环节至多 6 个。');
    expect(renderConstraints({ phaseDurationSum: { toleranceMinutes: 2 } })).toBe(
      '- 各环节时长之和与课时长度相差不超过 2 分钟。',
    );
  });

  it('空规则渲染为空', () => {
    expect(renderConstraints({})).toBe('');
  });
});
