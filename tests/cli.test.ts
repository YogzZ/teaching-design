import { describe, expect, it } from 'vitest';
import { commands } from '../src/cli/commands.ts';
import { main, type Io } from '../src/cli/main.ts';

function capture(): Io & { stdout: string; stderr: string } {
  const io = {
    stdout: '',
    stderr: '',
    out: (text: string) => {
      io.stdout += text;
    },
    err: (text: string) => {
      io.stderr += text;
    },
  };
  return io;
}

describe('td CLI', () => {
  it.each([[[]], [['--help']], [['-h']], [['help']]])(
    '%j 输出帮助并列出全部子命令',
    async (argv) => {
      const io = capture();
      expect(await main(argv, io)).toBe(0);
      for (const c of commands) expect(io.stdout).toContain(c.usage);
      expect(io.stderr).toBe('');
    },
  );

  it('未知命令报错并返回 2', async () => {
    const io = capture();
    expect(await main(['nope'], io)).toBe(2);
    expect(io.stderr).toContain('未知命令：nope');
  });

  it('子命令 --help 输出该命令用法', async () => {
    const io = capture();
    expect(await main(['check', '--help'], io)).toBe(0);
    expect(io.stdout).toContain('td check <lesson-plan.json>');
  });

  it('未实现的命令报错并指出阶段', async () => {
    const io = capture();
    expect(await main(['check', 'x.json'], io)).toBe(2);
    expect(io.stderr).toContain('M1');
  });
});
