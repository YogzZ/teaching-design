import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const REFERENCE_BAN = {
  group: ['**/reference/**', '../reference/**', '../../reference/**'],
  message: 'reference/ is read-only; copy and adapt into src/ or methods/ instead of importing.',
};

const CORE_SHELL_BAN = {
  group: ['**/cli/*', '**/cli/**', '**/web/*', '**/web/**'],
  message: 'Core modules must not depend on cli/ or web/ shells.',
};

const CLI_BAN = {
  group: ['**/cli/*', '**/cli/**'],
  message: 'src/web/ must not depend on src/cli/.',
};

const PPTXGEN_BAN = {
  name: 'pptxgenjs',
  message: 'Use renderDeckPptx in src/render/pptx/deck.ts instead of importing pptxgenjs directly.',
};

const DOCX_BAN = {
  name: 'docx',
  message:
    'Use renderLessonPlanDocx in src/render/docx/lesson-plan.ts instead of importing docx directly.',
};

const OPENAI_BAN = {
  name: 'openai',
  message:
    'Depend on LlmProvider/ImageProvider interfaces instead of importing vendor SDKs outside provider modules.',
};

const OPENAI_COMPAT_BAN = {
  group: ['**/openai-compatible.ts', '**/openai-compatible'],
  message: 'Depend on LlmProvider/ImageProvider interfaces instead of concrete vendor providers.',
};

const SCHEMA_RENDER_BAN = {
  group: ['../render/pptx/**', '../render/docx/**', '**/render/pptx/**', '**/render/docx/**'],
  message: 'Schema modules must stay independent of pptx/docx renderers.',
};

export default tseslint.config(
  { ignores: ['node_modules/', 'dist/', 'coverage/', 'out/', 'reference/'] },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  { files: ['**/*.js', '**/*.mjs'], extends: [tseslint.configs.disableTypeChecked] },
  // 默认所有 src/ 禁用厂商 SDK、具体厂商实现、直接渲染库以及 reference/
  {
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [OPENAI_BAN, PPTXGEN_BAN, DOCX_BAN],
          patterns: [REFERENCE_BAN, OPENAI_COMPAT_BAN],
        },
      ],
    },
  },
  // 非壳层核心模块一律禁止引入 cli/ 或 web/
  {
    files: [
      'src/pipeline/**/*.ts',
      'src/schema/**/*.ts',
      'src/render/**/*.ts',
      'src/methods/**/*.ts',
      'src/llm/**/*.ts',
      'src/image/**/*.ts',
      'src/prompts/**/*.ts',
      'src/import/**/*.ts',
      'src/eval/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [OPENAI_BAN, PPTXGEN_BAN, DOCX_BAN],
          patterns: [REFERENCE_BAN, OPENAI_COMPAT_BAN, CORE_SHELL_BAN],
        },
      ],
    },
  },
  // 仅 src/render/pptx/deck.ts 允许引入 pptxgenjs
  {
    files: ['src/render/pptx/deck.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [OPENAI_BAN, DOCX_BAN],
          patterns: [REFERENCE_BAN, OPENAI_COMPAT_BAN, CORE_SHELL_BAN],
        },
      ],
    },
  },
  // 仅 src/render/docx/lesson-plan.ts 允许引入 docx
  {
    files: ['src/render/docx/lesson-plan.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [OPENAI_BAN, PPTXGEN_BAN],
          patterns: [REFERENCE_BAN, OPENAI_COMPAT_BAN, CORE_SHELL_BAN],
        },
      ],
    },
  },
  // 仅 llm provider/工厂允许引入 openai SDK 与 openai-compatible
  {
    files: ['src/llm/index.ts', 'src/llm/openai-compatible.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [PPTXGEN_BAN, DOCX_BAN],
          patterns: [REFERENCE_BAN, CORE_SHELL_BAN],
        },
      ],
    },
  },
  // 仅 image provider/工厂允许引入 openai-compatible
  {
    files: ['src/image/index.ts', 'src/image/openai-compatible.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [OPENAI_BAN, PPTXGEN_BAN, DOCX_BAN],
          patterns: [REFERENCE_BAN, CORE_SHELL_BAN],
        },
      ],
    },
  },
  // schema 层额外禁止依赖 pptx/docx 渲染器
  {
    files: ['src/schema/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [OPENAI_BAN, PPTXGEN_BAN, DOCX_BAN],
          patterns: [REFERENCE_BAN, OPENAI_COMPAT_BAN, CORE_SHELL_BAN, SCHEMA_RENDER_BAN],
        },
      ],
    },
  },
  // src/web/ 单向与 cli/ 隔离，且严禁调用 process.loadEnvFile 污染进程环境
  {
    files: ['src/web/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [OPENAI_BAN, PPTXGEN_BAN, DOCX_BAN],
          patterns: [REFERENCE_BAN, OPENAI_COMPAT_BAN, CLI_BAN],
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'loadEnvFile',
          message: 'src/web/ must not call process.loadEnvFile; pass config env explicitly.',
        },
      ],
    },
  },
  {
    // 测试需要把样例 JSON 随意改坏，允许 any。
    files: ['tests/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'openai',
              message:
                'Tests must use FakeProvider/FakeImageProvider or mocked fetch instead of importing openai directly.',
            },
            PPTXGEN_BAN,
            DOCX_BAN,
          ],
          patterns: [REFERENCE_BAN],
        },
      ],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  prettier,
);
