import { parseArgs } from 'node:util';
import { commands } from './commands.ts';
import { defaultIo, EXIT, type Io } from './io.ts';

export type { Io } from './io.ts';

/** 终端显示宽度：CJK 字符占两列。 */
function columns(text: string): number {
  let width = 0;
  for (const char of text) width += /[\u2E80-\uFFEF]/.test(char) ? 2 : 1;
  return width;
}

export function helpText(): string {
  const width = Math.max(...commands.map((c) => columns(c.usage)));
  const lines = commands.map((c) => {
    const status = c.run ? '' : `（未实现，${c.milestone}）`;
    return `  ${c.usage}${' '.repeat(width - columns(c.usage))}  ${c.summary}${status}`;
  });
  return [
    '用法：td <命令> [参数]',
    '',
    '生成教案（.docx）和配套 PPT（.pptx）。',
    '',
    '命令：',
    ...lines,
    '',
    '选项：',
    '  -h, --help  显示帮助',
    '',
  ].join('\n');
}

/** 解析命令行并分派到子命令，返回进程退出码。 */
export async function main(argv: string[], io: Io = defaultIo): Promise<number> {
  const [name, ...rest] = argv;

  if (name === undefined || name === '-h' || name === '--help' || name === 'help') {
    io.out(helpText());
    return EXIT.ok;
  }

  const command = commands.find((c) => c.name === name);
  if (!command) {
    io.err(`未知命令：${name}\n\n${helpText()}`);
    return EXIT.usage;
  }

  const { values } = parseArgs({
    args: rest,
    options: { help: { type: 'boolean', short: 'h' } },
    strict: false,
    allowPositionals: true,
  });
  if (values.help === true) {
    const extra = command.details ? `\n${command.details}\n` : '';
    io.out(`用法：td ${command.usage}\n\n${command.summary}\n${extra}`);
    return EXIT.ok;
  }

  if (!command.run) {
    io.err(`命令 ${name} 尚未实现（计划在 ${command.milestone}，见 docs/PLAN.md）\n`);
    return EXIT.usage;
  }
  return command.run(rest, io);
}
