import { describe, expect, it } from 'vitest';
import {
  findBrokenLatexControlChars,
  latexToDocxOmml,
  latexToPptxOmml,
  latexToReadableText,
  replaceMathWithReadable,
  splitInlineMath,
  stripMathMarkup,
} from '../src/render/math/latex-to-omml.ts';

describe('splitInlineMath', () => {
  it('splits mixed Chinese prose and inline LaTeX formulas', () => {
    const segs = splitInlineMath(
      '浮力公式：$F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}$（单位：N）',
    );
    expect(segs).toEqual([
      { kind: 'text', value: '浮力公式：' },
      {
        kind: 'math',
        latex: 'F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}',
        raw: '$F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}$',
      },
      { kind: 'text', value: '（单位：N）' },
    ]);
  });

  it('keeps unmatched dollar signs and escaped \\$ as plain text', () => {
    expect(splitInlineMath('共需 $10')).toEqual([{ kind: 'text', value: '共需 $10' }]);
    expect(splitInlineMath('售价 \\$5，折扣 \\$2')).toEqual([
      { kind: 'text', value: '售价 $5，折扣 $2' },
    ]);
  });

  it('supports $$...$$ display formulas', () => {
    expect(splitInlineMath('推导：$$v = \\frac{s}{t}$$')).toEqual([
      { kind: 'text', value: '推导：' },
      { kind: 'math', latex: 'v = \\frac{s}{t}', raw: '$$v = \\frac{s}{t}$$' },
    ]);
  });
});

describe('latexToDocxOmml & latexToPptxOmml', () => {
  it('converts Archimedes buoyancy formula with Chinese subscripts to OMML', () => {
    const latex = 'F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}';
    const docxOmml = latexToDocxOmml(latex);
    expect(docxOmml).toContain('<m:oMath');
    expect(docxOmml).toContain('<m:sSub>');
    expect(docxOmml).toContain('浮');
    expect(docxOmml).toContain('液');
    expect(docxOmml).toContain('排');

    const pptxOmml = latexToPptxOmml(latex, 18);
    expect(pptxOmml).toContain('<m:oMath');
    expect(pptxOmml).not.toContain('xmlns:w=');
    expect(pptxOmml).not.toContain('xmlns:m=');
    expect(pptxOmml).not.toContain('<w:rPr');
    expect(pptxOmml).toContain('Cambria Math');
    expect(pptxOmml).toContain('sz="1800"');
    expect(pptxOmml).toContain('<m:nor/>');
  });

  it('converts fractions and powers cleanly', () => {
    const pptxOmml = latexToPptxOmml('E_k = \\frac{1}{2} m v^2', 20);
    expect(pptxOmml).toContain('<m:f>');
    expect(pptxOmml).toContain('<m:sSup>');
    expect(pptxOmml).toContain('sz="2000"');
  });

  it('returns null when LaTeX syntax fails', () => {
    expect(latexToDocxOmml('\\notacommand{1}')).toBeNull();
    expect(latexToPptxOmml('\\notacommand{1}')).toBeNull();
  });
});

describe('readable text & broken control-char detection', () => {
  it('renders readable formula text and strips markup for display width', () => {
    const formula = 'F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}';
    expect(latexToReadableText(formula)).toBe('F浮 = ρ液 g V排');
    expect(latexToReadableText('\\frac{1}{2} m v^2')).toBe('1/2 m v^2');
    expect(replaceMathWithReadable('核心关系：$v = \\frac{s}{t}$')).toBe('核心关系：v = s/t');
    expect(stripMathMarkup('公式：$' + formula + '$')).toBe('公式：F浮 = ρ液 g V排');
  });

  it('detects control chars from unescaped JSON backslashes inside $...$', () => {
    const broken = '速度公式：$v = \frac{s}{t}$ 与密度 $\rho$';
    const hits = findBrokenLatexControlChars(broken);
    expect(hits.length).toBe(2);
    expect(hits[0]).toContain('\\frac');
  });
});
