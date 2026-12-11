import { describe, expect, it } from 'vitest';
import {
  normalizeRasterImage,
  rasterizeSvgToPng,
  validateSvgMarkup,
} from '../../src/image/index.ts';

describe('SVG 校验与栅格化', () => {
  it('拦截无 viewBox、脚本、事件属性、foreignObject 和外部引用', () => {
    expect(validateSvgMarkup('<svg></svg>')).toContain('viewBox');
    expect(validateSvgMarkup('<svg viewBox="0 0 0 10"></svg>')).toContain('大于 0');
    expect(
      validateSvgMarkup('<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>'),
    ).toContain('<script>');
    expect(
      validateSvgMarkup('<svg viewBox="0 0 100 100"><rect onclick="alert(1)"/></svg>'),
    ).toContain('事件属性');
    expect(validateSvgMarkup('<svg viewBox="0 0 100 100"><foreignObject/></svg>')).toContain(
      'foreignObject',
    );
    expect(
      validateSvgMarkup('<svg viewBox="0 0 100 100"><image href="https://evil.test/x.png"/></svg>'),
    ).toContain('外部链接');
    expect(
      validateSvgMarkup(
        '<svg viewBox="0 0 100 100"><image href="data:image/png;base64,AAA"/></svg>',
      ),
    ).toContain('外部链接');
    expect(
      validateSvgMarkup(
        '<svg viewBox="0 0 100 100"><rect fill="url(data:image/svg+xml,AAA)"/></svg>',
      ),
    ).toContain('外部资源');

    // 正文文本里的 "one = 1, only = 2" 与页内锚点 url(#arrow) 必须合法放行
    expect(
      validateSvgMarkup('<svg viewBox="0 0 100 100"><text>one = 1, only = 2</text></svg>'),
    ).toBeUndefined();
    expect(
      validateSvgMarkup(
        '<svg viewBox="0 0 100 100"><path marker-end="url(#arrow)" d="M0 0 L10 10"/></svg>',
      ),
    ).toBeUndefined();
  });

  it('将含中文标注的 SVG 栅格化为高清 PNG 并读出正确尺寸', async () => {
    const svg =
      '<svg viewBox="0 0 400 300"><rect width="400" height="300" fill="#EAF1FB"/><text x="50" y="150" font-size="24" fill="#1F4E79">浮力大于重力</text></svg>';
    const result = await rasterizeSvgToPng(svg);
    expect(result.mimeType).toBe('image/png');
    expect(result.width).toBe(1600);
    expect(result.height).toBe(1200);
    expect(result.bytes.subarray(0, 4).toString('hex')).toBe('89504e47');
  });

  it('将 WebP 位图归一化为 PNG', async () => {
    const webp = Buffer.from(
      'UklGRjoAAABXRUJQVlA4IC4AAACyAgCdASoCAAIALmk0mk0iIiIiIgBoSygABc6WWgAA/veff/0PP8bA//LwYAAA',
      'base64',
    );
    const out = await normalizeRasterImage(webp);
    expect(out.mimeType).toBe('image/png');
    expect(out.width).toBe(2);
    expect(out.height).toBe(2);
  });
});
