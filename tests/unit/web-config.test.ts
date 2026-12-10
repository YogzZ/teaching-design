import { existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultAppConfig,
  deleteAppConfig,
  maskApiKey,
  mergeConfigPatch,
  readAppConfig,
  readRuntimeInfo,
  removeRuntimeInfo,
  toLlmEnv,
  toPublicConfig,
  writeAppConfig,
  writeRuntimeInfo,
} from '../../src/web/config-store.ts';
import { assertInsideWorkspace, slugifyLessonTitle } from '../../src/web/lessons.ts';

describe('web config-store 与路径安全', () => {
  it('读写 config.json 使用 0600 权限且脱敏视图不泄漏明文密钥', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-web-cfg-'));
    const initial = await readAppConfig(dir);
    expect(initial.llm.apiKey).toBe('');

    const updated = mergeConfigPatch(initial, {
      llm: {
        baseURL: 'https://api.example.com/v1',
        apiKey: 'sk-secret-1234567890abcd',
        model: 'test-model',
      },
      image: {
        enabled: true,
        apiKey: 'img-99998888',
      },
      workspaceDir: join(dir, 'lessons'),
    });
    await writeAppConfig(updated, dir);

    const dirMode = statSync(dir).mode & 0o777;
    expect(dirMode).toBe(0o700);
    const mode = statSync(join(dir, 'config.json')).mode & 0o777;
    expect(mode).toBe(0o600);

    const pub = toPublicConfig(updated);
    expect(pub.llm.hasApiKey).toBe(true);
    expect(pub.llm.maskedApiKey).toBe('sk-••••abcd');
    expect(JSON.stringify(pub)).not.toContain('sk-secret-1234567890abcd');
    expect(JSON.stringify(pub)).not.toContain('img-99998888');

    // 未传 apiKey 时保留旧密钥；clearApiKey=true 时清除
    const kept = mergeConfigPatch(updated, { llm: { model: 'next-model' } });
    expect(kept.llm.apiKey).toBe('sk-secret-1234567890abcd');
    expect(kept.llm.model).toBe('next-model');

    const cleared = mergeConfigPatch(kept, { llm: { clearApiKey: true } });
    expect(cleared.llm.apiKey).toBe('');

    const envDict = toLlmEnv(updated);
    expect(envDict.OPENAI_COMPAT_API_KEY).toBe('sk-secret-1234567890abcd');
    expect(process.env.OPENAI_COMPAT_API_KEY).not.toBe('sk-secret-1234567890abcd');

    await deleteAppConfig(dir);
    expect(existsSync(join(dir, 'config.json'))).toBe(false);
    expect((await readAppConfig(dir)).llm.apiKey).toBe('');
  });

  it('maskApiKey 覆盖空串、短串与标准长度', () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('short')).toBe('••••');
    expect(maskApiKey('sk-1234567890')).toBe('sk-••••7890');
  });

  it('runtime.json 读写与删除正常工作', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-web-rt-'));
    await writeRuntimeInfo({ pid: 12345, port: 4321, startedAt: '2026-12-10T00:00:00Z' }, dir);
    expect(statSync(join(dir, 'runtime.json')).mode & 0o777).toBe(0o600);
    expect(await readRuntimeInfo(dir)).toEqual({
      pid: 12345,
      port: 4321,
      startedAt: '2026-12-10T00:00:00Z',
    });
    await removeRuntimeInfo(dir);
    expect(await readRuntimeInfo(dir)).toBeUndefined();
    expect(defaultAppConfig().workspaceDir).toContain('教学设计');
  });

  it('slugifyLessonTitle 与 assertInsideWorkspace 阻止路径穿越', () => {
    expect(slugifyLessonTitle('  八年级/浮力:第1节  ')).toBe('八年级-浮力-第1节');
    expect(slugifyLessonTitle('..')).toMatch(/^lesson-/);

    const ws = '/tmp/td-ws-check';
    expect(assertInsideWorkspace(ws, '浮力/lesson.yml')).toBe('/tmp/td-ws-check/浮力/lesson.yml');
    expect(() => assertInsideWorkspace(ws, '../etc/passwd')).toThrow('超出当前工作目录');
    expect(() => assertInsideWorkspace(ws, '/etc/passwd')).toThrow('超出当前工作目录');
  });
});
