import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkConstraints, renderConstraints } from '../../src/methods/constraints.ts';
import { listMethods, loadMethod, MethodError } from '../../src/methods/load.ts';
import { parseConstraints, type Constraints } from '../../src/schema/constraints.ts';
import { parseLessonPlan, type LessonPlan } from '../../src/schema/lesson-plan.ts';
import { loadFixture } from '../helpers.ts';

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

function methodsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'td-methods-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const front = (extra = '') => `---\ntitle: 测试方法\ndescription: 说明\n${extra}---\n\n# 正文\n`;

describe('Constraints schema', () => {
  it('样例规则文件合法', () => {
    expect(parseConstraints(loadFixture('constraints.json')).ok).toBe(true);
  });

  it('拼错的字段名报错', () => {
    expect(parseConstraints({ phaseCuont: { min: 1 } }).ok).toBe(false);
  });

  it('min 大于 max 报错', () => {
    expect(parseConstraints({ phaseCount: { min: 5, max: 3 } })).toEqual({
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

describe('loadMethod', () => {
  it('id 不合法时拒绝（防止路径穿越）', async () => {
    await expect(loadMethod('../etc', '物理')).rejects.toThrow(MethodError);
  });

  it('找不到方法时列出可用方法', async () => {
    const dir = methodsDir({ 'a/METHOD.md': front() });
    await expect(loadMethod('b', '物理', dir)).rejects.toThrow('可用的方法：a');
  });

  it('没有 constraints.json 时规则为空', async () => {
    const dir = methodsDir({ 'a/METHOD.md': front() });
    const method = await loadMethod('a', '物理', dir);
    expect(method.constraints).toBeUndefined();
    expect(method.body).toBe('# 正文');
  });

  it('bySubject 关键词大小写不敏感匹配', async () => {
    const dir = methodsDir({
      'a/METHOD.md': front('references:\n  bySubject:\n    sub.md: [Python]\n'),
      'a/references/sub.md': '指南',
    });
    const method = await loadMethod('a', 'python 编程', dir);
    expect(method.references.map((r) => r.file)).toEqual(['sub.md']);
  });

  it('frontmatter、规则文件、参考资料有问题时报错', async () => {
    const dir = methodsDir({
      'nofront/METHOD.md': '# 正文',
      'badfront/METHOD.md': '---\ntitle: x\n---\n',
      'badrules/METHOD.md': front(),
      'badrules/constraints.json': '{"phaseCuont": {}}',
      'badref/METHOD.md': front('references:\n  always: [missing.md]\n'),
    });
    await expect(loadMethod('nofront', '', dir)).rejects.toThrow('缺少 YAML frontmatter');
    await expect(loadMethod('badfront', '', dir)).rejects.toThrow('frontmatter 不合法');
    await expect(loadMethod('badrules', '', dir)).rejects.toThrow('规则文件');
    await expect(loadMethod('badref', '', dir)).rejects.toThrow('读不出参考资料');
  });
});

describe('5 套内置教学方法', () => {
  it('全部可以列出且 core-literacy 按学科选参考资料', async () => {
    expect(await listMethods()).toEqual([
      'core-literacy',
      'feynman-learning',
      'predict-observe-explain',
      'understanding-by-design',
      'zone-of-proximal-development',
    ]);
    const files = async (subject: string) =>
      (await loadMethod('core-literacy', subject)).references.map((r) => r.file);
    expect(await files('物理')).toEqual(['core-literacy.md', 'subjects/science.md']);
    expect(await files('数学')).toEqual(['core-literacy.md', 'subjects/mathematics.md']);
    expect(await files('语文')).toEqual(['core-literacy.md', 'subjects/languages.md']);
    expect(await files('道德与法治')).toEqual(['core-literacy.md', 'subjects/humanities.md']);
    expect(await files('体育与健康')).toEqual(['core-literacy.md']);

    const core = await loadMethod('core-literacy', '物理');
    const corePlan = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
    if (!corePlan.ok || !core.constraints) throw new Error('fixture');
    expect(checkConstraints(corePlan.value, core.constraints)).toEqual([]);
  });

  const METHOD_CASES: { id: string; title: string; break: (p: Json) => void; expected: string }[] =
    [
      {
        id: 'understanding-by-design',
        title: '理解本位设计（UbD）',
        break: (p) => delete p.essentialQuestions,
        expected: '缺少基本问题（essentialQuestions）',
      },
      {
        id: 'predict-observe-explain',
        title: '探究课（预测—观察—解释）',
        break: (p) => {
          p.phases[1].kind = 'instruction';
          p.phases[2].kind = 'instruction';
        },
        expected: '没有探究（exploration）类型的环节，至少需要一个',
      },
      {
        id: 'zone-of-proximal-development',
        title: '习题课（最近发展区）',
        break: (p) => (p.phases[2].kind = 'instruction'),
        expected: '没有练习（practice）类型的环节，至少需要一个',
      },
      {
        id: 'feynman-learning',
        title: '费曼学习法',
        break: (p) => (p.phases[5].kind = 'assessment'),
        expected: '最后一个环节"整理我的学习记录"的类型是 assessment，要求是：小结（summary）',
      },
    ];

  it.each(METHOD_CASES)(
    '$id：加载、样例通过、违反特有规则报错',
    async ({ id, title, break: breakPlan, expected }) => {
      const raw = loadFixture(`methods/${id}.lesson-plan.json`) as Json;
      const parsedOk = parseLessonPlan(raw);
      if (!parsedOk.ok) throw new Error(JSON.stringify(parsedOk.issues));
      const method = await loadMethod(id, parsedOk.value.meta.subject);
      expect(method.title).toBe(title);
      expect(method.body.length).toBeGreaterThan(500);
      if (!method.constraints) throw new Error(`${id} 没有规则`);
      expect(checkConstraints(parsedOk.value, method.constraints)).toEqual([]);

      const brokenRaw = loadFixture(`methods/${id}.lesson-plan.json`) as Json;
      breakPlan(brokenRaw);
      const brokenParsed = parseLessonPlan(brokenRaw);
      if (!brokenParsed.ok) throw new Error(JSON.stringify(brokenParsed.issues));
      expect(
        checkConstraints(brokenParsed.value, method.constraints).map((i) => i.message),
      ).toContain(expected);
    },
  );

  it('方法之间的规则确实不同且 POE 参考资料可加载', async () => {
    const parsedCore = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
    if (!parsedCore.ok) throw new Error('fixture');
    const ubd = await loadMethod('understanding-by-design', '物理');
    expect(checkConstraints(parsedCore.value, ubd.constraints ?? {}).map((i) => i.message)).toEqual(
      expect.arrayContaining([
        '缺少大概念（bigIdeas）',
        '缺少基本问题（essentialQuestions）',
        '没有应用迁移（application）类型的环节，至少需要一个',
      ]),
    );
    const poe = await loadMethod('predict-observe-explain', '物理');
    expect(poe.references.map((r) => r.file)).toEqual(['inquiry-lesson.md']);
    expect(poe.references[0]?.content).toContain('轻球与重球');
  });

  it('forbiddenObjectiveWords 放行生物/实验复合名词「培养皿」「培养基」，仍拦截「培养科学思维」', () => {
    const parsedCore = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
    if (!parsedCore.ok) throw new Error('fixture');

    const okPlan = structuredClone(parsedCore.value);
    okPlan.objectives[0]!.statement = '能用显微镜观察并记录培养皿与培养基上的菌落变化';
    expect(checkConstraints(okPlan, { forbiddenObjectiveWords: ['培养'] })).toEqual([]);

    const badPlan = structuredClone(parsedCore.value);
    badPlan.objectives[0]!.statement = '培养科学思维与实验能力';
    expect(checkConstraints(badPlan, { forbiddenObjectiveWords: ['培养'] })).toHaveLength(1);
  });
});
