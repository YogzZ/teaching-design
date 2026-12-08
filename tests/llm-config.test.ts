import { describe, expect, it } from 'vitest';
import { createProvider, LlmConfigError, loadLlmConfig } from '../src/llm/index.ts';

const complete = {
  OPENAI_COMPAT_BASE_URL: 'https://api.example.com/v1',
  OPENAI_COMPAT_API_KEY: 'sk-test',
  OPENAI_COMPAT_MODEL: 'some-model',
};

describe('loadLlmConfig', () => {
  it('默认 openai-compatible，读取三项配置', () => {
    expect(loadLlmConfig(complete)).toEqual({
      provider: 'openai-compatible',
      baseURL: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'some-model',
      responseFormat: 'none',
    });
  });

  it('缺少的配置一次列全', () => {
    expect(() => loadLlmConfig({ OPENAI_COMPAT_BASE_URL: '  ' })).toThrow(LlmConfigError);
    try {
      loadLlmConfig({});
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('缺少 OPENAI_COMPAT_BASE_URL');
      expect(message).toContain('缺少 OPENAI_COMPAT_API_KEY');
      expect(message).toContain('缺少 OPENAI_COMPAT_MODEL');
    }
  });

  it('拒绝非 http(s) 地址和非法取值', () => {
    const message = (() => {
      try {
        loadLlmConfig({
          ...complete,
          OPENAI_COMPAT_BASE_URL: 'file:///etc/passwd',
          OPENAI_COMPAT_RESPONSE_FORMAT: 'xml',
          OPENAI_COMPAT_TIMEOUT_MS: '-1',
        });
      } catch (error) {
        return (error as Error).message;
      }
      return '';
    })();
    expect(message).toContain('必须是 http(s) 地址');
    expect(message).toContain('OPENAI_COMPAT_RESPONSE_FORMAT');
    expect(message).toContain('OPENAI_COMPAT_TIMEOUT_MS');
  });

  it('报错信息不包含密钥', () => {
    try {
      loadLlmConfig({ ...complete, OPENAI_COMPAT_MODEL: '' });
    } catch (error) {
      expect((error as Error).message).not.toContain('sk-test');
    }
  });

  it('未知 provider 报错', () => {
    expect(() => loadLlmConfig({ LLM_PROVIDER: 'other' })).toThrow('LLM_PROVIDER');
  });

  it('chatgpt-plan 需要模型名，暂未实现', () => {
    expect(() => loadLlmConfig({ LLM_PROVIDER: 'chatgpt-plan' })).toThrow('CHATGPT_PLAN_MODEL');
    const config = loadLlmConfig({ LLM_PROVIDER: 'chatgpt-plan', CHATGPT_PLAN_MODEL: 'm' });
    expect(() => createProvider(config)).toThrow('M7');
  });

  it('openai-compatible 能创建 provider，id 不含密钥', () => {
    const provider = createProvider(loadLlmConfig(complete));
    expect(provider.id).toBe('openai-compatible:some-model');
  });
});
