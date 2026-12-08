import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stringify as toYaml } from 'yaml';
import { main } from '../src/cli/main.ts';
import { runPlan } from '../src/cli/plan.ts';
import { FakeProvider } from '../src/llm/fake.ts';
import { checkConstraints } from '../src/methods/constraints.ts';
import { listMethods, loadMethod } from '../src/methods/load.ts';
import { parseLessonPlan, type LessonPlan } from '../src/schema/lesson-plan.ts';
import { captureIo, loadFixture } from './helpers.ts';

type Json = any; // 测试里按结构随意改样例

const fixture = (id: string): Json => loadFixture(`methods/${id}.lesson-plan.json`);

function parsed(raw: unknown): LessonPlan {
  const r = parseLessonPlan(raw);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.value;
}

async function violations(id: string, edit: (p: Json) => void = () => undefined) {
  const raw = fixture(id);
  edit(raw);
  const plan = parsed(raw);
  const method = await loadMethod(id, plan.meta.subject);
  if (!method.constraints) throw new Error(`${id} 没有规则`);
  return checkConstraints(plan, method.constraints).map((i) => i.message);
}

/** 每个方法：一处只有该方法才要求的改动，以及应当报出的错误。 */
const CASES: { id: string; title: string; break: (p: Json) => void; expected: string }[] = [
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

describe('M8 教学方法', () => {
  it('全部可以列出和加载', async () => {
    expect(await listMethods()).toEqual([
      'core-literacy',
      'feynman-learning',
      'predict-observe-explain',
      'understanding-by-design',
      'zone-of-proximal-development',
    ]);
  });

  describe.each(CASES)('$id', ({ id, title, break: breakPlan, expected }) => {
    it('加载：标题、正文、规则', async () => {
      const method = await loadMethod(id, '物理');
      expect(method.title).toBe(title);
      expect(method.body.length).toBeGreaterThan(500);
      expect(method.constraints).toBeDefined();
    });

    it('样例教案满足本方法的规则', async () => {
      expect(await violations(id)).toEqual([]);
    });

    it('违反本方法特有的规则时报错', async () => {
      expect(await violations(id, breakPlan)).toContain(expected);
    });

    it('td plan -m 端到端（假 provider）：提示词带上方法，结果通过 td check -m', async () => {
      const dir = mkdtempSync(join(tmpdir(), `td-${id}-`));
      const plan = fixture(id);
      const input: Record<string, unknown> = {
        title: plan.meta.title,
        stage: plan.meta.stage,
        grade: plan.meta.grade,
        subject: plan.meta.subject,
        durationMinutes: plan.meta.durationMinutes,
        method: id,
        ...(plan.meta.textbook ? { textbook: plan.meta.textbook } : {}),
      };
      writeFileSync(join(dir, 'lesson.yml'), toYaml(input));
      const provider = new FakeProvider([JSON.stringify(plan)]);
      const out = join(dir, 'out');
      const io = captureIo();
      expect(await runPlan([join(dir, 'lesson.yml'), '-o', out], io, { provider })).toBe(0);
      expect(io.stderr).toContain(`方法：${title}（${id}）`);

      const system = provider.requests[0]?.messages[0]?.content ?? '';
      expect(system).toContain(`当前使用的教学方法：**${title}**`);
      expect(system).toContain('### 结构规则');

      expect(await main(['check', join(out, 'lesson-plan.json'), '-m', id], captureIo())).toBe(0);
      expect(JSON.parse(readFileSync(join(out, 'lesson-plan.json'), 'utf8')).meta.title).toBe(
        plan.meta.title,
      );
    });
  });

  it('方法之间的规则确实不同：核心素养样例不满足 UbD', async () => {
    const plan = parsed(loadFixture('buoyancy.lesson-plan.json'));
    const ubd = await loadMethod('understanding-by-design', '物理');
    const messages = checkConstraints(plan, ubd.constraints ?? {}).map((i) => i.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        '缺少大概念（bigIdeas）',
        '缺少基本问题（essentialQuestions）',
        '没有应用迁移（application）类型的环节，至少需要一个',
      ]),
    );
  });

  it('POE 参考资料进入提示词', async () => {
    const method = await loadMethod('predict-observe-explain', '物理');
    expect(method.references.map((r) => r.file)).toEqual(['inquiry-lesson.md']);
    expect(method.references[0]?.content).toContain('轻球与重球');
  });
});
