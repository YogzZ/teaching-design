import { describe, expect, it } from 'vitest';
import { commands } from '../../src/cli/commands.ts';
import { main } from '../../src/cli/main.ts';
import { captureIo as capture } from '../helpers.ts';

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

  it('子命令 --help 输出该命令用法与实际选项', async () => {
    const io = capture();
    expect(await main(['check', '--help'], io)).toBe(0);
    expect(io.stdout).toContain(
      'td check <lesson-plan.json|deck-plan.json> [-m <方法> | -c <constraints.json>]',
    );

    const planHelp = capture();
    expect(await main(['plan', '--help'], planHelp)).toBe(0);
    expect(planHelp.stdout).toContain('[-m <方法>]');

    const evalHelp = capture();
    expect(await main(['eval', '--help'], evalHelp)).toBe(0);
    expect(evalHelp.stdout).toContain('--judge-model');
  });

  it('未实现的命令报错并指出阶段', async () => {
    const io = capture();
    expect(await main(['login', 'chatgpt'], io)).toBe(2);
    expect(io.stderr).toContain('M7');
  });
});
