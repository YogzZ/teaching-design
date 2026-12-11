import { describe, expect, it } from 'vitest';
import {
  findBrokenLatexControlChars,
  latexToDocxOmml,
  latexToPptxOmml,
  latexToReadableText,
  replaceMathWithReadable,
  splitInlineMath,
  stripMathMarkup,
} from '../../src/render/math/latex-to-omml.ts';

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

  it('直立希腊字母与算子只产出 a:/m: 前缀且 <m:rPr> 严格位于 <a:rPr> 之前（借鉴 OpenMAIC latex-to-omml）', () => {
    for (const latex of ['\\Delta U', '\\Omega', 'Z = R + jX\\ \\Omega', 'Δ U', '\\mathrm{d}x']) {
      const omml = latexToPptxOmml(latex, 17);
      expect(omml, latex).not.toBeNull();
      expect(omml, latex).not.toMatch(/<\/?w:/);
      expect(omml, latex).not.toMatch(/xmlns:w=/);
      const prefixes = new Set([...omml!.matchAll(/<(\w+):/g)].map((m) => m[1]));
      expect([...prefixes].sort(), latex).toEqual(['a', 'm']);
    }

    const omml = latexToPptxOmml('\\Delta U_1', 17)!;
    expect(omml).toContain('<m:nor/>');
    const runs = omml.match(/<m:r>[\s\S]*?<\/m:r>/g) ?? [];
    expect(runs.length).toBeGreaterThan(1);
    for (const run of runs) expect(run).toContain('Cambria Math');
    expect(omml).toMatch(/<m:rPr>[\s\S]*?<\/m:rPr>\s*<a:rPr[\s\S]*?<\/a:rPr>\s*<m:t/);
    expect(omml).not.toMatch(/<a:rPr[\s\S]*?<\/a:rPr>\s*<m:rPr>/);
  });

  it('converts fractions and powers cleanly and passes hex color', () => {
    const pptxOmml = latexToPptxOmml('E_k = \\frac{1}{2} m v^2', 20, '1F4E79');
    expect(pptxOmml).toContain('<m:f>');
    expect(pptxOmml).toContain('<m:sSup>');
    expect(pptxOmml).toContain('sz="2000"');
    expect(pptxOmml).toContain('1F4E79');
  });

  it('拦截 LaTeX 用户宏定义炸弹且不跨次泄漏宏状态（借鉴 OpenMAIC safe-math-render）', () => {
    expect(latexToPptxOmml('\\gdef\\foo{bar}\\foo', 18)).toBeNull();
    expect(latexToDocxOmml('\\def\\a{\\a\\a}\\a')).toBeNull();
    expect(latexToDocxOmml('\\newcommand{\\bomb}{x}\\bomb')).toBeNull();
    // 前次尝试不能污染后续正常公式
    expect(latexToPptxOmml('\\foo', 18)).toBeNull();
    expect(latexToPptxOmml('F = m a', 18)).toContain('<m:oMath');
  });

  it('returns null when LaTeX syntax fails', () => {
    expect(latexToDocxOmml('\\notacommand{1}')).toBeNull();
    expect(latexToPptxOmml('\\notacommand{1}')).toBeNull();
  });

  it('XML-escapes <, >, & inside <m:t> text nodes', () => {
    for (const [latex, escaped] of [
      ['F_{\\text{浮}} < G', '&lt;G'],
      ['F_{\\text{浮}} > G', '&gt;G'],
      ['A \\& B', 'A&amp;B'],
    ] as const) {
      const docxOmml = latexToDocxOmml(latex);
      const pptxOmml = latexToPptxOmml(latex, 18);
      expect(docxOmml).toContain(escaped);
      expect(pptxOmml).toContain(escaped);
      expect(docxOmml).not.toMatch(/<m:t[^>]*>[^<]*[<>][^<]*<\/m:t>/);
    }
  });
});

describe('readable text & broken control-char detection', () => {
  it('converts common LaTeX expressions to readable Unicode text', () => {
    expect(latexToReadableText('F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}')).toBe(
      'F浮 = ρ液 g V排',
    );
    expect(latexToReadableText('v = \\frac{s}{t}')).toBe('v = s/t');
    expect(replaceMathWithReadable('速度 $v = \\frac{s}{t}$ 单位 m/s')).toBe(
      '速度 v = s/t 单位 m/s',
    );
    expect(stripMathMarkup('动能 $E_k = \\frac{1}{2} m v^2$')).toBe('动能 Ek = 1/2 m v^2');
  });

  it('detects broken LaTeX commands caused by single-backslash JSON escapes', () => {
    expect(findBrokenLatexControlChars('公式 $v = \frac{s}{t}$')).toHaveLength(1);
    expect(findBrokenLatexControlChars('公式 $F = \rho g V$')).toHaveLength(1);
    expect(findBrokenLatexControlChars('公式 $\times 2$')).toHaveLength(1);
    expect(findBrokenLatexControlChars('条件 $x \neq 0$')).toHaveLength(1);
    expect(findBrokenLatexControlChars('频率 $c = \\lambda \nu$')).toHaveLength(1);
    expect(findBrokenLatexControlChars('梯度 $\nabla f$')).toHaveLength(1);
    expect(findBrokenLatexControlChars('公式 $v = \\frac{s}{t}$')).toEqual([]);
    expect(findBrokenLatexControlChars('条件 $x \\neq 0$')).toEqual([]);
    expect(findBrokenLatexControlChars('第一行：$a = 1$\n第二行：$b = 2$')).toEqual([]);
  });
});
