import { runAll } from './all.ts';
import { runCheck } from './check.ts';
import { runDeck, runPptx } from './deck.ts';
import { runEvalCommand } from './eval.ts';
import { runDocx } from './docx.ts';
import { runPlan } from './plan.ts';
import type { Io } from './io.ts';

export interface Command {
  name: string;
  usage: string;
  summary: string;
  /** 子命令 `--help` 时附带的选项说明。 */
  details?: string;
  /** 计划中实现该命令的阶段，见 docs/PLAN.md */
  milestone: string;
  run?: (args: string[], io: Io) => Promise<number>;
}

export const commands: Command[] = [
  {
    name: 'check',
    usage: 'check <lesson-plan.json> [-m <方法> | -c <constraints.json>]',
    summary: '检查教案结构与方法规则',
    milestone: 'M1',
    run: runCheck,
  },
  {
    name: 'plan',
    usage: 'plan <lesson.yml> [-o <目录>] [-m <方法>] [--max-attempts <n>] [--force]',
    summary: '生成教案 lesson-plan.json',
    milestone: 'M3',
    run: (args, io) => runPlan(args, io),
  },
  {
    name: 'docx',
    usage: 'docx <lesson-plan.json> [-o <文件.docx>]',
    summary: '教案导出为 Word',
    milestone: 'M4',
    run: (args, io) => runDocx(args, io),
  },
  {
    name: 'deck',
    usage:
      'deck <lesson-plan.json> [-o <deck-plan.json>] [-t <模板>] [--max-attempts <n>] [--force]',
    summary: '由教案生成 PPT 页计划 deck-plan.json',
    milestone: 'M5',
    run: (args, io) => runDeck(args, io),
  },
  {
    name: 'pptx',
    usage: 'pptx <deck-plan.json> [-o <文件.pptx>]',
    summary: '页计划渲染为 PPT',
    milestone: 'M5',
    run: (args, io) => runPptx(args, io),
  },
  {
    name: 'all',
    usage: 'all <lesson.yml> [-o <目录>] [-m <方法>] [-t <模板>] [--max-attempts <n>] [--force]',
    summary: '一键生成教案、Word、页计划与 PPT（只重跑缺失或过期的步骤）',
    milestone: 'M6',
    run: (args, io) => runAll(args, io),
  },
  {
    name: 'eval',
    usage: 'eval [--only <id,...>] [-o <目录>] [--judge-model <模型>] [--max-attempts <n>] [--yes]',
    summary: '对评测课题生成并由模型评审，输出报告（会调用模型）',
    details: [
      '  --only         只跑这些课题（逗号分隔），默认全部',
      '  -o, --out      评测目录，默认 out/eval/<时间>；指向已有目录时沿用已生成的教案和页计划，只重新评审',
      '  --judge-model  评审用的模型，默认与生成相同',
      '  --max-attempts 未通过校验时每步最多重试轮数（默认 3）',
      '  --yes          不再确认调用次数',
    ].join('\n'),
    milestone: 'M10',
    run: (args, io) => runEvalCommand(args, io),
  },
  { name: 'login', usage: 'login chatgpt', summary: '用 ChatGPT 订阅登录', milestone: 'M7' },
  { name: 'logout', usage: 'logout chatgpt', summary: '退出 ChatGPT 订阅登录', milestone: 'M7' },
];
