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
    usage: 'plan <lesson.yml> [-o <目录>] [--force]',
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
    usage: 'deck <lesson-plan.json> [-o <deck-plan.json>] [--force]',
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
    usage: 'all <lesson.yml> [-o <目录>] [--force]',
    summary: '一键生成教案、Word、页计划与 PPT（只重跑缺失或过期的步骤）',
    milestone: 'M6',
    run: (args, io) => runAll(args, io),
  },
  {
    name: 'eval',
    usage: 'eval [--only <id,...>] [--yes]',
    summary: '对评测课题生成并由模型评审，输出报告（会调用模型）',
    milestone: 'M10',
    run: (args, io) => runEvalCommand(args, io),
  },
  { name: 'login', usage: 'login chatgpt', summary: '用 ChatGPT 订阅登录', milestone: 'M7' },
  { name: 'logout', usage: 'logout chatgpt', summary: '退出 ChatGPT 订阅登录', milestone: 'M7' },
];
