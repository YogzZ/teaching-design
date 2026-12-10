import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { defaultMethodsDir, listMethodSummaries } from '../../src/methods/load.ts';
import { renderPrompt, resolvePromptsDir } from '../../src/prompts/load.ts';
import { defaultTemplatesDir, loadTemplate } from '../../src/render/pptx/template.ts';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function loadRolldownForTest() {
  const direct = join(ROOT_DIR, 'node_modules', 'rolldown', 'dist', 'index.mjs');
  if (existsSync(direct)) {
    return (await import(pathToFileURL(direct).href)) as {
      rolldown: (opts: Record<string, unknown>) => Promise<{
        write: (opts: Record<string, unknown>) => Promise<unknown>;
        close: () => Promise<void>;
      }>;
    };
  }
  const pnpmDir = join(ROOT_DIR, 'node_modules', '.pnpm');
  const entry = readdirSync(pnpmDir).find((d) => d.startsWith('rolldown@'));
  if (!entry) throw new Error('未找到 rolldown');
  return (await import(
    pathToFileURL(join(pnpmDir, entry, 'node_modules', 'rolldown', 'dist', 'index.mjs')).href
  )) as {
    rolldown: (opts: Record<string, unknown>) => Promise<{
      write: (opts: Record<string, unknown>) => Promise<unknown>;
      close: () => Promise<void>;
    }>;
  };
}

describe('TD_ASSETS_DIR 重定位与 macOS 应用打包契约', () => {
  it('TD_ASSETS_DIR 同步覆盖 prompts/methods/templates 路径且不破坏显式目录加载', async () => {
    const customAssets = mkdtempSync(join(tmpdir(), 'td-assets-override-'));
    const customPrompts = join(customAssets, 'prompts');
    const customMethods = join(customAssets, 'methods');
    const customTemplates = join(customAssets, 'templates');

    mkdirSync(customPrompts, { recursive: true });
    writeFileSync(join(customPrompts, 'retry-feedback.md'), 'OVERRIDE: {{issues}}\n', 'utf8');
    cpSync(join(ROOT_DIR, 'methods', 'core-literacy'), join(customMethods, 'core-literacy'), {
      recursive: true,
    });
    cpSync(join(ROOT_DIR, 'templates', 'default'), join(customTemplates, 'default'), {
      recursive: true,
    });

    const customEnv = { TD_ASSETS_DIR: customAssets };
    expect(resolvePromptsDir(customEnv)).toBe(customPrompts);
    expect(defaultMethodsDir(customEnv)).toBe(customMethods);
    expect(defaultTemplatesDir(customEnv)).toBe(customTemplates);
    expect(renderPrompt('retry-feedback', { issues: 'x' }, { env: customEnv })).toBe('OVERRIDE: x');

    const methods = await listMethodSummaries(customMethods);
    expect(methods.map((m) => m.id)).toEqual(['core-literacy']);
    const template = await loadTemplate('default', customTemplates);
    expect(template.id).toBe('default');
  });

  it('rolldown 能无报错将 src/web/app-entry.ts 打成独立可重定位 ESM 包', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'td-rolldown-smoke-'));
    const outFile = join(outDir, 'core.min.mjs');
    const { rolldown } = await loadRolldownForTest();
    const bundle = await rolldown({
      input: join(ROOT_DIR, 'src', 'web', 'app-entry.ts'),
      platform: 'node',
      external: ['sharp'],
    });
    await bundle.write({
      file: outFile,
      format: 'esm',
      codeSplitting: false,
      minify: true,
    });
    await bundle.close();

    expect(existsSync(outFile)).toBe(true);
    expect(statSync(outFile).size).toBeGreaterThan(100_000);
  });

  it('src 下仅允许特定入口使用 import.meta.url，且非 eval 入口必须支持 TD_ASSETS_DIR 重定位', () => {
    const srcRoot = join(ROOT_DIR, 'src');
    const tsFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) tsFiles.push(full);
      }
    };
    walk(srcRoot);

    const allowedWithAssetsOverride = new Set([
      'src/prompts/load.ts',
      'src/methods/load.ts',
      'src/render/pptx/template.ts',
    ]);
    const allowedEvalOnly = new Set(['src/eval/rubric.ts']);

    for (const file of tsFiles) {
      const rel = relative(ROOT_DIR, file).replace(/\\/g, '/');
      const content = readFileSync(file, 'utf8');
      if (!content.includes('import.meta.url')) continue;
      if (allowedEvalOnly.has(rel)) continue;

      expect(
        allowedWithAssetsOverride.has(rel),
        `${rel} 使用了 import.meta.url：打包后相对路径会失效，请改用 TD_ASSETS_DIR 可重定位目录`,
      ).toBe(true);
      expect(
        content,
        `${rel} 必须支持 process.env.TD_ASSETS_DIR 覆盖，避免独立打包后找不到静态资源`,
      ).toContain('TD_ASSETS_DIR');
    }
  });
});
