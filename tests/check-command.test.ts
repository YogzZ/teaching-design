import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/main.ts';
import { captureIo, fixturePath, loadFixture } from './helpers.ts';

const planPath = fixturePath('buoyancy.lesson-plan.json');
const constraintsPath = fixturePath('constraints.json');
const dir = mkdtempSync(join(tmpdir(), 'td-check-'));

function writeTemp(name: string, content: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

async function run(...argv: string[]) {
  const io = captureIo();
  const code = await main(['check', ...argv], io);
  return { code, ...io };
}

describe('td check', () => {
  it('样例教案通过结构检查', async () => {
    const r = await run(planPath);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('结构检查通过');
  });

  it('样例教案通过规则检查', async () => {
    const r = await run(planPath, '--constraints', constraintsPath);
    expect(r).toMatchObject({ code: 0, stdout: '教案结构与规则检查通过\n', stderr: '' });
  });

  it('结构错误返回 1 并列出位置', async () => {
    const plan: any = loadFixture('buoyancy.lesson-plan.json');
    plan.phases[1].id = 'P1';
    const r = await run(writeTemp('dup.json', plan));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('phases[1].id：环节 id "P1" 重复');
  });

  it('违反规则返回 1 并逐条列出', async () => {
    const plan: any = loadFixture('buoyancy.lesson-plan.json');
    plan.phases[0].durationMinutes = 8;
    plan.objectives[0].statement = '了解浮力';
    const r = await run(writeTemp('rules.json', plan), '-c', constraintsPath);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('教案不符合规则（2 处）');
    expect(r.stderr).toContain('phases[].durationMinutes');
    expect(r.stderr).toContain('objectives[0].statement');
  });

  it('文件读不出来返回 2', async () => {
    const r = await run(join(dir, 'missing.json'));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('读不出文件');
  });

  it('不是 JSON 返回 2', async () => {
    const r = await run(writeTemp('broken.json', '{ 不是 json'));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('不是合法的 JSON');
  });

  it('规则文件不合法时不检查教案，返回 2', async () => {
    const r = await run(planPath, '-c', writeTemp('c.json', { phaseCuont: {} }));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('规则文件');
  });

  it('缺少参数或未知选项返回 2', async () => {
    expect((await run()).code).toBe(2);
    expect((await run(planPath, '--bogus')).code).toBe(2);
    expect((await run(planPath, 'extra.json')).code).toBe(2);
  });
});
