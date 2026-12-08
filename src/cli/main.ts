import { parseArgs } from 'node:util';
import { commands } from './commands.ts';

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
}

const defaultIo: Io = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

export function helpText(): string {
  const width = Math.max(...commands.map((c) => c.usage.length));
  const lines = commands.map((c) => {
    const status = c.run ? '' : `（未实现，${c.milestone}）`;
    return `  ${c.usage.padEnd(width)}  ${c.summary}${status}`;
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
    return 0;
  }

  const command = commands.find((c) => c.name === name);
  if (!command) {
    io.err(`未知命令：${name}\n\n${helpText()}`);
    return 2;
  }

  const { values } = parseArgs({
    args: rest,
    options: { help: { type: 'boolean', short: 'h' } },
    strict: false,
    allowPositionals: true,
  });
  if (values.help === true) {
    io.out(`用法：td ${command.usage}\n\n${command.summary}\n`);
    return 0;
  }

  if (!command.run) {
    io.err(`命令 ${name} 尚未实现（计划在 ${command.milestone}，见 docs/PLAN.md）\n`);
    return 2;
  }
  return command.run(rest);
}
