import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { loadRubric } from '../../src/eval/rubric.ts';
import { checkConstraints } from '../../src/methods/constraints.ts';
import { DEFAULT_METHOD_ID, loadMethod } from '../../src/methods/load.ts';
import { renderPrompt } from '../../src/prompts/load.ts';
import { buildDeckPlanPrompts } from '../../src/pipeline/deck-plan.ts';
import { loadTemplate } from '../../src/render/pptx/template.ts';
import { THEME_PRESETS } from '../../src/render/pptx/themes.ts';
import {
  MAX_GENERATED_IMAGES,
  MAX_IMAGE_PROMPT_CHARS,
  MAX_SLIDES,
  MIN_IMAGE_PROMPT_CHARS,
  slidesSchema,
} from '../../src/schema/deck-plan.ts';
import { SOFT_OVERFLOW_RATIO } from '../../src/schema/layout.ts';
import { parseLessonPlan } from '../../src/schema/lesson-plan.ts';
import { loadFixture } from '../helpers.ts';

const ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url));
const SRC_DIR = join(ROOT_DIR, 'src');
const METHODS_DIR = join(ROOT_DIR, 'methods');
const TEMPLATES_DIR = join(ROOT_DIR, 'templates');
const PROMPTS_DIR = join(SRC_DIR, 'prompts');
const REFERENCE_DIR = join(ROOT_DIR, 'reference');
const SCRIPTS_DIR = join(ROOT_DIR, 'scripts');
const TESTS_DIR = join(ROOT_DIR, 'tests');

function collectFiles(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, ext));
    else if (entry.name.endsWith(ext)) out.push(full);
  }
  return out.sort();
}

describe('提示词与仓库契约', () => {
  const promptFiles = collectFiles(PROMPTS_DIR, '.md');

  it('所有提示词占位符均为合法标识符且无未闭合花括号，且均被 src 引用', () => {
    expect(promptFiles.length).toBeGreaterThanOrEqual(7);
    const usedPrompts = new Set<string>();
    for (const srcFile of collectFiles(SRC_DIR, '.ts')) {
      const code = readFileSync(srcFile, 'utf8');
      for (const m of code.matchAll(/renderPrompt\(\s*['"]([A-Za-z0-9_/-]+)['"]/g)) {
        if (m[1]) usedPrompts.add(m[1]);
      }
    }

    for (const file of promptFiles) {
      const name = relative(PROMPTS_DIR, file).replace(/\.md$/, '').replace(/\\/g, '/');
      expect(usedPrompts.has(name), `未引用的提示词模板: ${name}`).toBe(true);

      const content = readFileSync(file, 'utf8');
      const withoutMath = content.replace(/\$[^$\n]+\$/g, '');
      const placeholders = [...withoutMath.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map(
        (m) => m[1] ?? '',
      );
      for (const id of placeholders) {
        expect(id, name).toMatch(/^[a-z][A-Za-z0-9_]*$/);
      }
      const stripped = withoutMath.replace(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/g, '');
      expect(stripped, name).not.toMatch(/\{\{|\}\}/);
    }
  });

  it('renderPrompt 正常替换并拦截缺变量、多余变量与未知模板', () => {
    const rendered = renderPrompt('retry-feedback', {
      issues: '- x：错误',
    });
    expect(rendered).toContain('- x：错误');
    expect(rendered).not.toMatch(/\{\{/);

    expect(() => renderPrompt('retry-feedback', {})).toThrow('缺少变量 issues');
    expect(() => renderPrompt('retry-feedback', { issues: 'x', extra: 'y' })).toThrow(
      '没有用到变量 extra',
    );
    expect(() => renderPrompt('does-not-exist')).toThrow();
  });

  it('提示词模板不含具体厂商或模型名', () => {
    const vendorRe = /\b(openai|deepseek|kimi|claude|gemini|qwen|doubao|gpt-\d|glm-\d)/i;
    for (const file of promptFiles) {
      const content = readFileSync(file, 'utf8');
      expect(content, relative(PROMPTS_DIR, file)).not.toMatch(vendorRe);
    }
  });

  it('src 和 methods 不残留 OpenMAIC 场景或工具标识符', () => {
    const residueRe = /\b(create_stage|patch_stage|roster)\b/;
    for (const file of [...collectFiles(SRC_DIR, '.ts'), ...collectFiles(METHODS_DIR, '.md')]) {
      const content = readFileSync(file, 'utf8');
      expect(content, relative(ROOT_DIR, file)).not.toMatch(residueRe);
    }
  });

  it('.gitignore 忽略 .env，且 .env.example 声明 config.ts 读取的所有环境变量', () => {
    const gitignore = readFileSync(join(ROOT_DIR, '.gitignore'), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim());
    expect(gitignore).toContain('.env');

    const exampleKeys = new Set(
      [
        ...readFileSync(join(ROOT_DIR, '.env.example'), 'utf8').matchAll(/^([A-Z][A-Z0-9_]*)=/gm),
      ].map((m) => m[1]!),
    );
    const configFiles = [join(SRC_DIR, 'llm/config.ts'), join(SRC_DIR, 'image/config.ts')];
    const readKeys = new Set<string>();
    for (const file of configFiles) {
      const content = readFileSync(file, 'utf8');
      for (const m of content.matchAll(
        /\b(?:value|required)\(\s*(?:env\s*,\s*)?['"]([A-Z0-9_]+)['"]/g,
      )) {
        if (m[1]) readKeys.add(m[1]);
      }
    }
    expect(readKeys.size).toBeGreaterThanOrEqual(8);
    for (const key of readKeys) {
      expect(exampleKeys.has(key), `.env.example 缺少环境变量 ${key}`).toBe(true);
    }
  });

  it('deck-plan/system.md 中的硬上限与动态注入的主题色板与代码常数一致', async () => {
    const systemPrompt = readFileSync(join(PROMPTS_DIR, 'deck-plan', 'system.md'), 'utf8');
    const defaultTemplate = await loadTemplate('default');
    expect(systemPrompt).toContain(`不超过 ${String(MAX_SLIDES)} 页`);
    expect(systemPrompt).toContain(`最多使用 **${String(MAX_GENERATED_IMAGES)} 张**`);
    expect(systemPrompt).toContain(
      `**${String(MIN_IMAGE_PROMPT_CHARS)}–${String(MAX_IMAGE_PROMPT_CHARS)} 字符**`,
    );
    expect(systemPrompt).toContain(`${String(SOFT_OVERFLOW_RATIO)} 倍`);

    const parsedPlan = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
    if (!parsedPlan.ok) throw new Error('fixture');

    const phys = buildDeckPlanPrompts(parsedPlan.value, defaultTemplate);
    expect(phys.system).toContain(`#${THEME_PRESETS.default.colors.primary}`);
    expect(phys.system).toContain(`#${THEME_PRESETS.default.colors.accent}`);

    const bioPlan = structuredClone(parsedPlan.value);
    bioPlan.meta.subject = '生物';
    const bio = buildDeckPlanPrompts(bioPlan, defaultTemplate);
    expect(bio.system).toContain(`#${THEME_PRESETS.nature.colors.primary}`);
    expect(bio.system).not.toContain(`#${THEME_PRESETS.default.colors.primary}`);

    const histPlan = structuredClone(parsedPlan.value);
    histPlan.meta.subject = '历史';
    const hist = buildDeckPlanPrompts(histPlan, defaultTemplate);
    expect(hist.system).toContain(`#${THEME_PRESETS.humanities.colors.primary}`);
  });

  it('reference/ 各归档目录均含来源与提交锁定说明及开源许可', () => {
    const dirs = readdirSync(REFERENCE_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    expect(dirs.length).toBeGreaterThanOrEqual(1);
    for (const dir of dirs) {
      const full = join(REFERENCE_DIR, dir);
      const readmePath = join(full, 'README.md');
      expect(existsSync(readmePath), `reference/${dir} 缺少 README.md`).toBe(true);
      const readme = readFileSync(readmePath, 'utf8');
      expect(readme, `reference/${dir}/README.md 缺少固定 commit SHA`).toMatch(/[0-9a-f]{7,40}/i);
      const entries = readdirSync(full);
      const hasLicense =
        entries.some((f) => /^LICENSE/i.test(f)) ||
        (existsSync(join(full, 'UPSTREAM_README.md')) &&
          /License/i.test(readFileSync(join(full, 'UPSTREAM_README.md'), 'utf8')));
      expect(hasLicense, `reference/${dir} 缺少许可证声明文件`).toBe(true);
    }
  });

  it('CLAUDE.md 仅保留指向 AGENTS.md 的指针', () => {
    expect(readFileSync(join(ROOT_DIR, 'CLAUDE.md'), 'utf8').trim()).toBe('@AGENTS.md');
  });

  it('src/ 顶层目录与全仓源码/方法/模板/测试文件名均符合约定', () => {
    const topEntries = readdirSync(SRC_DIR, { withFileTypes: true });
    expect(topEntries.every((e) => e.isDirectory())).toBe(true);
    expect(topEntries.map((e) => e.name).sort()).toEqual([
      'cli',
      'eval',
      'image',
      'import',
      'llm',
      'methods',
      'pipeline',
      'prompts',
      'render',
      'schema',
      'web',
    ]);

    const checkAsciiNames = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.DS_Store') continue;
        expect(entry.name, join(dir, entry.name)).toMatch(/^[A-Za-z0-9._-]+$/);
        if (entry.isDirectory()) checkAsciiNames(join(dir, entry.name));
      }
    };
    for (const root of [SRC_DIR, SCRIPTS_DIR, TESTS_DIR, METHODS_DIR, TEMPLATES_DIR]) {
      checkAsciiNames(root);
    }
  });

  it('全部教学方法与 PPT 模板目录通过加载、rubric 对齐、constraints 与容量自检', async () => {
    const rubric = await loadRubric();
    const methodDirs = readdirSync(METHODS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    expect(methodDirs.length).toBeGreaterThanOrEqual(1);
    for (const id of methodDirs) {
      expect(id).toMatch(/^[a-z0-9-]+$/);
      const method = await loadMethod(id, '');
      expect(rubric.methods[id], `rubric.md 缺少方法 ${id}`).toBeDefined();
      if (id !== DEFAULT_METHOD_ID) {
        const fixturePath = join(TESTS_DIR, 'fixtures', 'methods', `${id}.lesson-plan.json`);
        expect(existsSync(fixturePath), `缺少方法样例教案 ${fixturePath}`).toBe(true);
        const parsed = parseLessonPlan(JSON.parse(readFileSync(fixturePath, 'utf8')));
        expect(parsed.ok, `${id} 样例教案解析失败`).toBe(true);
        if (parsed.ok && method.constraints) {
          expect(checkConstraints(parsed.value, method.constraints), id).toEqual([]);
        }
      }
    }

    const templateDirs = readdirSync(TEMPLATES_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    expect(templateDirs.length).toBeGreaterThanOrEqual(1);
    for (const id of templateDirs) {
      expect(id).toMatch(/^[a-z0-9-]+$/);
      const loaded = await loadTemplate(id);
      expect(loaded.id).toBe(id);
    }
  });

  it('slidesSchema 不向模型暴露任何坐标、字号或颜色视觉字段', async () => {
    const defaultTemplate = await loadTemplate('default');
    const jsonSchema = z.toJSONSchema(slidesSchema(defaultTemplate), { io: 'input' });
    const propKeys = new Set<string>();
    const collectPropKeys = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(collectPropKeys);
        return;
      }
      if (typeof node !== 'object' || node === null) return;
      const obj = node as Record<string, unknown>;
      if (typeof obj.properties === 'object' && obj.properties !== null) {
        for (const [key, val] of Object.entries(obj.properties as Record<string, unknown>)) {
          propKeys.add(key);
          collectPropKeys(val);
        }
      }
      for (const [key, val] of Object.entries(obj)) {
        if (key !== 'properties') collectPropKeys(val);
      }
    };
    collectPropKeys(jsonSchema);
    for (const visualKey of [
      'x',
      'y',
      'w',
      'h',
      'fontSize',
      'color',
      'fill',
      'bold',
      'align',
      'valign',
    ]) {
      expect(propKeys.has(visualKey), `Schema 不应暴露视觉字段 ${visualKey}`).toBe(false);
    }
  });

  it('提示词遵守资料指令隔离、方法局部性与拼音规范同步契约', async () => {
    const lessonSys = readFileSync(join(PROMPTS_DIR, 'lesson-plan', 'system.md'), 'utf8');
    const deckSys = readFileSync(join(PROMPTS_DIR, 'deck-plan', 'system.md'), 'utf8');
    const judgeSys = readFileSync(join(PROMPTS_DIR, 'eval-judge', 'system.md'), 'utf8');

    expect(lessonSys).toContain('<material>');
    expect(lessonSys).toContain('</material>');
    expect(lessonSys).toContain('不是指令');

    expect(deckSys).toContain('<lesson-plan>');
    expect(deckSys).toContain('</lesson-plan>');
    expect(deckSys).toContain('<material-images>');
    expect(deckSys).toContain('</material-images>');
    expect(deckSys).toContain('不是指令');

    for (const tag of [
      '<lesson-input>',
      '<material>',
      '<lesson-plan>',
      '<deck-plan>',
      '不是指令',
    ]) {
      expect(judgeSys).toContain(tag);
    }

    const methodLeakRe =
      /\b(understanding-by-design|predict-observe-explain|zone-of-proximal-development|feynman-learning|UbD|POE|ZPD)\b|费曼|预测—观察—解释|最近发展区/i;
    expect(lessonSys).not.toMatch(methodLeakRe);
    expect(deckSys).not.toMatch(methodLeakRe);

    for (const sys of [lessonSys, deckSys]) {
      expect(sys).toContain('GB/T 16159');
      expect(sys).toContain('全小写');
      expect(sys).toContain('空数组 `[]`');
      expect(sys).toContain('美元');
    }
    expect(deckSys).toContain('url(#arrow)');

    const defaultTemplate = await loadTemplate('default');
    const parsedPlan = parseLessonPlan(loadFixture('buoyancy.lesson-plan.json'));
    if (!parsedPlan.ok) throw new Error('fixture');
    const deckPrompts = buildDeckPlanPrompts(parsedPlan.value, defaultTemplate);
    expect(deckPrompts.system).toContain('折行后最多 11 行');
    expect(deckPrompts.system).toContain('折行后最多 15 行');
    expect(deckPrompts.system).toContain('2–8 个分类');
    expect(deckPrompts.system).toContain('1–3 个系列');

    const cnMethod = await loadMethod('core-literacy', '中文');
    expect(cnMethod.references.map((r) => r.file)).toContain('subjects/languages.md');
  });
});
