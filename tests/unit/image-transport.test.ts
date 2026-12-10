import { describe, expect, it } from 'vitest';
import {
  applyMinPixelFloor,
  assertNotRedirected,
  assertSafeRemoteUrl,
  createOpenAIImageProvider,
  DEFAULT_IMAGE_BASE_URL,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_TIMEOUT_MS,
  fitImageBox,
  ImageConfigError,
  ImagePermanentError,
  loadImageConfig,
  makeTestPng,
  readResponseBytesWithLimit,
  resolveImageSize,
} from '../../src/image/index.ts';

describe('loadImageConfig', () => {
  it('未配置任何 IMAGE_* 环境变量且非强制时返回 undefined（平滑兼容）', () => {
    expect(loadImageConfig({})).toBeUndefined();
    expect(loadImageConfig({ IMAGE_API_KEY: '   ' })).toBeUndefined();
  });

  it('只填 IMAGE_API_KEY 时补全 OpenAI 默认值，支持自定义与校验错误', () => {
    expect(loadImageConfig({ IMAGE_API_KEY: 'sk-test' })).toEqual({
      provider: 'openai-compatible',
      baseURL: DEFAULT_IMAGE_BASE_URL,
      apiKey: 'sk-test',
      model: DEFAULT_IMAGE_MODEL,
      timeoutMs: DEFAULT_IMAGE_TIMEOUT_MS,
    });
    expect(
      loadImageConfig({
        IMAGE_PROVIDER: 'openai-compatible',
        IMAGE_BASE_URL: 'https://ark.example.com/api/v3///',
        IMAGE_API_KEY: 'sk-ark',
        IMAGE_MODEL: 'doubao-seedream-4',
        IMAGE_TIMEOUT_MS: '60000',
        IMAGE_MIN_PIXELS: '3686400',
      }),
    ).toEqual({
      provider: 'openai-compatible',
      baseURL: 'https://ark.example.com/api/v3',
      apiKey: 'sk-ark',
      model: 'doubao-seedream-4',
      timeoutMs: 60000,
      minPixels: 3686400,
    });
    expect(() => loadImageConfig({}, { required: true })).toThrow(ImageConfigError);
    expect(() => loadImageConfig({ IMAGE_MODEL: 'gpt-image-1' })).toThrow('缺少 IMAGE_API_KEY');
    expect(() => loadImageConfig({ IMAGE_API_KEY: 'sk', IMAGE_PROVIDER: 'midjourney' })).toThrow(
      'openai-compatible',
    );
    expect(() =>
      loadImageConfig({ IMAGE_API_KEY: 'sk', IMAGE_BASE_URL: 'ftp://bad.host' }),
    ).toThrow('http(s)');
    expect(() => loadImageConfig({ IMAGE_API_KEY: 'sk', IMAGE_TIMEOUT_MS: '-1' })).toThrow(
      '正整数',
    );
  });
});

describe('image sizing & fitImageBox', () => {
  it('gpt-image-*（含快照版本）与 dall-e-3 映射到官方支持的尺寸', () => {
    expect(resolveImageSize('1:1', 'gpt-image-1').size).toBe('1024x1024');
    expect(resolveImageSize('4:3', 'gpt-image-1').size).toBe('1536x1024');
    expect(resolveImageSize('16:9', 'gpt-image-2-2026-04-21').size).toBe('1536x1024');
    expect(resolveImageSize('3:4', 'gpt-image-2.6-sunburst').size).toBe('1024x1536');
    expect(resolveImageSize('4:3', 'dall-e-3').size).toBe('1792x1024');
    expect(resolveImageSize('3:4', 'dall-e-3').size).toBe('1024x1792');
  });

  it('minPixels 等比放大并防 0 尺寸除零（借鉴 OpenMAIC min-pixel-floor）', () => {
    const dims = resolveImageSize('4:3', 'seedream-4', 3_686_400);
    expect(dims.width * dims.height).toBeGreaterThanOrEqual(3_686_400);
    expect(dims.width % 8).toBe(0);
    expect(dims.height % 8).toBe(0);
    expect(dims.width / dims.height).toBeCloseTo(4 / 3, 1);

    expect(applyMinPixelFloor(0, 100, 3_686_400)).toEqual({ width: 0, height: 100 });
    expect(applyMinPixelFloor(100, 0, 3_686_400)).toEqual({ width: 100, height: 0 });
  });

  it('fitImageBox contain 等比居中且无负裁剪，退化 0 尺寸安全返回原框', () => {
    const box = { x: 0.8, y: 1.65, w: 5.6, h: 5.0 };
    const wide = fitImageBox(box, 1600, 900, 'contain');
    expect(wide.sizing).toBeUndefined();
    expect(wide.w).toBeCloseTo(5.6, 4);
    expect(wide.h).toBeCloseTo(3.15, 4);
    expect(wide.y).toBeCloseTo(1.65 + (5.0 - 3.15) / 2, 4);

    const tall = fitImageBox(box, 600, 800, 'contain');
    expect(tall.h).toBeCloseTo(5.0, 4);
    expect(tall.w).toBeCloseTo(3.75, 4);
    expect(tall.x).toBeCloseTo(0.8 + (5.6 - 3.75) / 2, 4);

    const cover = fitImageBox(box, 1600, 900, 'cover');
    expect(cover.sizing).toEqual({ type: 'cover', w: 5.6, h: 5.0 });
    expect(fitImageBox(box, 0, 0, 'contain')).toEqual(box);
  });
});

describe('safe-fetch SSRF 与大小限额（借鉴 OpenMAIC ssrf-guard）', () => {
  it('允许公网域名与 IP（含公网 IPv4-mapped IPv6），拦截私网、CGNAT、十进制/十六进制变形', () => {
    expect(assertSafeRemoteUrl('https://cdn.example.com/a.png').hostname).toBe('cdn.example.com');
    expect(assertSafeRemoteUrl('https://[::ffff:8.8.8.8]/a.png').hostname).toBe('[::ffff:808:808]');
    for (const bad of [
      'file:///etc/passwd',
      'data:image/png;base64,AA==',
      'http://localhost:8080/a.png',
      'http://127.0.0.1/a.png',
      'http://10.0.0.1/a.png',
      'http://172.16.0.5/a.png',
      'http://192.168.1.1/a.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/a.png',
      'http://[::ffff:100.64.0.1]/a.png',
      'http://[::ffff:127.0.0.1]/a.png',
      'http://0x64646464/a.png',
      'http://1684300998/a.png',
      'http://224.0.0.1/a.png',
      'http://240.0.0.1/a.png',
      'http://255.255.255.255/a.png',
      'http://[::1]/a.png',
      'http://[fe80::1]/a.png',
      'http://printer.local/a.png',
    ]) {
      expect(() => {
        assertSafeRemoteUrl(bad);
      }, bad).toThrow(ImagePermanentError);
    }
  });

  it('拒绝 3xx 重定向并在超出大小上限时中止读取', async () => {
    const res = new Response(null, { status: 302, headers: { location: 'https://evil.test' } });
    expect(() => {
      assertNotRedirected(res, 'test');
    }).toThrow(ImagePermanentError);

    const bigHeader = new Response('abc', { headers: { 'content-length': '100' } });
    await expect(readResponseBytesWithLimit(bigHeader, 50)).rejects.toThrow(ImagePermanentError);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(40));
        controller.enqueue(new Uint8Array(40));
        controller.close();
      },
    });
    await expect(readResponseBytesWithLimit(new Response(stream), 50)).rejects.toThrow(
      ImagePermanentError,
    );
  });
});

describe('createOpenAIImageProvider', () => {
  const baseConfig = {
    provider: 'openai-compatible' as const,
    baseURL: 'https://api.example.com/v1',
    apiKey: 'sk-secret',
    model: 'gpt-image-1',
    timeoutMs: 10_000,
  };

  it('支持 b64_json 内联、url 安全下载，并拦截内网下载链接', async () => {
    const png = makeTestPng(120, 90);
    let sentBody: Record<string, unknown> | undefined;
    const p1 = createOpenAIImageProvider(baseConfig, {
      fetchImpl: (_url, init) => {
        sentBody = JSON.parse(typeof init?.body === 'string' ? init.body : '') as Record<
          string,
          unknown
        >;
        return Promise.resolve(
          new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
            status: 200,
          }),
        );
      },
    });
    const r1 = await p1.generate({ prompt: 'A boat', aspectRatio: '4:3', style: 'flat' });
    expect(sentBody).toEqual({
      model: 'gpt-image-1',
      prompt: 'A boat, style: flat',
      n: 1,
      size: '1536x1024',
    });
    expect(r1.bytes.equals(png)).toBe(true);

    const p2 = createOpenAIImageProvider(baseConfig, {
      fetchImpl: (url) => {
        const href = url instanceof Request ? url.url : url.toString();
        if (href.endsWith('/images/generations')) {
          return Promise.resolve(
            new Response(JSON.stringify({ data: [{ url: 'https://cdn.example.com/pic.png' }] }), {
              status: 200,
            }),
          );
        }
        return Promise.resolve(
          new Response(new Uint8Array(png), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          }),
        );
      },
    });
    expect((await p2.generate({ prompt: 'apple', aspectRatio: '1:1' })).bytes.equals(png)).toBe(
      true,
    );

    const pSsrf = createOpenAIImageProvider(baseConfig, {
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({ data: [{ url: 'http://[::ffff:127.0.0.1]/s.png' }] }), {
            status: 200,
          }),
        ),
    });
    await expect(pSsrf.generate({ prompt: 'bad', aspectRatio: '1:1' })).rejects.toThrow(
      ImagePermanentError,
    );
  });

  it('永久错误不重试；5xx 瞬态错误重试后成功', async () => {
    const png = makeTestPng(100, 100);
    let safetyCalls = 0;
    const pSafety = createOpenAIImageProvider(baseConfig, {
      sleep: () => Promise.resolve(),
      fetchImpl: () => {
        safetyCalls += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: 'content_policy_violation', message: 'blocked' } }),
            {
              status: 400,
            },
          ),
        );
      },
    });
    await expect(pSafety.generate({ prompt: 'bad', aspectRatio: '1:1' })).rejects.toThrow(
      ImagePermanentError,
    );
    expect(safetyCalls).toBe(1);

    let flakyCalls = 0;
    const pFlaky = createOpenAIImageProvider(baseConfig, {
      sleep: () => Promise.resolve(),
      fetchImpl: () => {
        flakyCalls += 1;
        if (flakyCalls === 1) return Promise.resolve(new Response('busy', { status: 503 }));
        return Promise.resolve(
          new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
            status: 200,
          }),
        );
      },
    });
    const res = await pFlaky.generate({ prompt: 'ok', aspectRatio: '1:1' });
    expect(flakyCalls).toBe(2);
    expect(res.bytes.equals(png)).toBe(true);
  });

  it('上游 HTTP 错误体回显 apiKey 或 Bearer token 时自动脱敏不泄露密钥', async () => {
    const pLeak = createOpenAIImageProvider(baseConfig, {
      sleep: () => Promise.resolve(),
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                message: 'Invalid token sk-secret (Authorization: Bearer sk-secret-header)',
              },
            }),
            { status: 401 },
          ),
        ),
    });
    let errMsg = '';
    try {
      await pLeak.generate({ prompt: 'ok', aspectRatio: '1:1' });
    } catch (err) {
      errMsg = (err as Error).message;
    }
    expect(errMsg).toContain('HTTP 401');
    expect(errMsg).not.toContain('sk-secret');
    expect(errMsg).toContain('[REDACTED]');
  });
});
