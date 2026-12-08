import type { LlmConfig } from './config.ts';
import { OpenAICompatibleProvider } from './openai-compatible.ts';
import { LlmConfigError, type LlmProvider } from './types.ts';

export { loadLlmConfig, type LlmConfig } from './config.ts';
export { generateStructured, GenerationFailedError, type GenerateOptions } from './structured.ts';
export { LlmConfigError, type LlmProvider } from './types.ts';

export function createProvider(config: LlmConfig): LlmProvider {
  switch (config.provider) {
    case 'openai-compatible':
      return new OpenAICompatibleProvider(config);
    case 'chatgpt-plan':
      throw new LlmConfigError('chatgpt-plan 尚未实现（计划在 M7，见 docs/PLAN.md）');
  }
}
