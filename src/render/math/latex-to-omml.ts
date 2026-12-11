// Adapted from OpenMAIC (MIT, THU-MAIC) lib/export/latex-to-omml.ts@91929c1
import temml from 'temml';
import { mml2omml } from 'mathml2omml';

export type MathSegment =
  { kind: 'text'; value: string } | { kind: 'math'; latex: string; raw: string };

function hasBrokenControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code === 8 || code === 9 || code === 12 || code === 13) return true;
  }
  return false;
}

function escapeBrokenControlChars(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code === 8) out += '\\b';
    else if (code === 9) out += '\\t';
    else if (code === 12) out += '\\f';
    else if (code === 13) out += '\\r';
    else out += s[i] ?? '';
  }
  return out;
}

const LATEX_SYMBOLS: readonly [RegExp, string][] = [
  [/\\times(?![A-Za-z])/g, '×'],
  [/\\cdot(?![A-Za-z])/g, '·'],
  [/\\div(?![A-Za-z])/g, '÷'],
  [/\\pm(?![A-Za-z])/g, '±'],
  [/\\mp(?![A-Za-z])/g, '∓'],
  [/\\approx(?![A-Za-z])/g, '≈'],
  [/\\neq?(?![A-Za-z])/g, '≠'],
  [/\\leq?(?![A-Za-z])/g, '≤'],
  [/\\geq?(?![A-Za-z])/g, '≥'],
  [/\\equiv(?![A-Za-z])/g, '≡'],
  [/\\propto(?![A-Za-z])/g, '∝'],
  [/\\infty(?![A-Za-z])/g, '∞'],
  [/\\Rightarrow(?![A-Za-z])/g, '⇒'],
  [/\\Leftarrow(?![A-Za-z])/g, '⇐'],
  [/\\Leftrightarrow(?![A-Za-z])/g, '⇔'],
  [/\\rightarrow(?![A-Za-z])|\\to(?![A-Za-z])/g, '→'],
  [/\\leftarrow(?![A-Za-z])/g, '←'],
  [/\\leftrightarrow(?![A-Za-z])/g, '↔'],
  [/\\degree(?![A-Za-z])|\^\s*\\circ(?![A-Za-z])|\\circ(?![A-Za-z])/g, '°'],
  [/\\alpha(?![A-Za-z])/g, 'α'],
  [/\\beta(?![A-Za-z])/g, 'β'],
  [/\\gamma(?![A-Za-z])/g, 'γ'],
  [/\\delta(?![A-Za-z])/g, 'δ'],
  [/\\Delta(?![A-Za-z])/g, 'Δ'],
  [/\\epsilon(?![A-Za-z])/g, 'ε'],
  [/\\zeta(?![A-Za-z])/g, 'ζ'],
  [/\\eta(?![A-Za-z])/g, 'η'],
  [/\\theta(?![A-Za-z])/g, 'θ'],
  [/\\Theta(?![A-Za-z])/g, 'Θ'],
  [/\\lambda(?![A-Za-z])/g, 'λ'],
  [/\\mu(?![A-Za-z])/g, 'μ'],
  [/\\nu(?![A-Za-z])/g, 'ν'],
  [/\\xi(?![A-Za-z])/g, 'ξ'],
  [/\\pi(?![A-Za-z])/g, 'π'],
  [/\\Pi(?![A-Za-z])/g, 'Π'],
  [/\\rho(?![A-Za-z])/g, 'ρ'],
  [/\\sigma(?![A-Za-z])/g, 'σ'],
  [/\\Sigma(?![A-Za-z])/g, 'Σ'],
  [/\\tau(?![A-Za-z])/g, 'τ'],
  [/\\phi(?![A-Za-z])/g, 'φ'],
  [/\\Phi(?![A-Za-z])/g, 'Φ'],
  [/\\chi(?![A-Za-z])/g, 'χ'],
  [/\\psi(?![A-Za-z])/g, 'ψ'],
  [/\\omega(?![A-Za-z])/g, 'ω'],
  [/\\Omega(?![A-Za-z])/g, 'Ω'],
  [/\\sqrt(?![A-Za-z])/g, '√'],
  [/\\sum(?![A-Za-z])/g, '∑'],
  [/\\prod(?![A-Za-z])/g, '∏'],
  [/\\int(?![A-Za-z])/g, '∫'],
  [/\\partial(?![A-Za-z])/g, '∂'],
  [/\\forall(?![A-Za-z])/g, '∀'],
  [/\\exists(?![A-Za-z])/g, '∃'],
  [/\\in(?![A-Za-z])/g, '∈'],
  [/\\notin(?![A-Za-z])/g, '∉'],
  [/\\subset(?![A-Za-z])/g, '⊂'],
  [/\\cup(?![A-Za-z])/g, '∪'],
  [/\\cap(?![A-Za-z])/g, '∩'],
];

/**
 * Strip MathML elements unsupported by mathml2omml (e.g. `<mpadded>`),
 * replacing them with their inner content.
 */
function stripUnsupportedMathML(mathml: string): string {
  const unsupported = ['mpadded'];
  let result = mathml;
  for (const tag of unsupported) {
    result = result.replace(new RegExp(`<${tag}[^>]*>`, 'g'), '');
    result = result.replace(new RegExp(`</${tag}>`, 'g'), '');
  }
  return result;
}

/**
 * Build `<a:rPr>` for PPTX math runs. PowerPoint requires Cambria Math font.
 */
function buildMathRPr(szHundredths?: number, colorHex?: string): string {
  const szAttr = szHundredths ? ` sz="${String(szHundredths)}"` : '';
  const cleanHex = colorHex?.replace(/^#/, '');
  const fillXml = cleanHex ? `<a:solidFill><a:srgbClr val="${cleanHex}"/></a:solidFill>` : '';
  return (
    `<a:rPr lang="en-US" i="1"${szAttr}>` +
    fillXml +
    '<a:latin typeface="Cambria Math" panose="02040503050406030204" charset="0"/>' +
    '<a:cs typeface="Cambria Math" panose="02040503050406030204" charset="0"/>' +
    '</a:rPr>'
  );
}

/**
 * Post-process OMML for PPTX compatibility:
 * 1. Strip `xmlns:w` (DOCX-only) and redundant `xmlns:m` (declared on `<p:sld>`)
 * 2. Strip `<w:rPr>` from styled runs so PowerPoint slide XML stays valid
 * 3. Inject `<a:rPr>` with Cambria Math (and optional `sz`) into `<m:r>` and `<m:ctrlPr>`
 */
function postProcessPptxOmml(omml: string, szHundredths?: number, colorHex?: string): string {
  let result = omml;
  const rpr = buildMathRPr(szHundredths, colorHex);

  result = result.replace(/ xmlns:w="[^"]*"/g, '');
  result = result.replace(/ xmlns:m="[^"]*"/g, '');
  result = result.replace(/<w:rPr\/>|<w:rPr>[\s\S]*?<\/w:rPr>/g, '');

  result = result.replace(/<m:r>(\s*)<m:t/g, `<m:r>$1${rpr}$1<m:t`);
  result = result.replace(/(<\/m:rPr>)(\s*)<m:t/g, `$1$2${rpr}$2<m:t`);

  result = result.replace(/<m:ctrlPr\/>/g, `<m:ctrlPr>${rpr}</m:ctrlPr>`);
  result = result.replace(/<m:ctrlPr><\/m:ctrlPr>/g, `<m:ctrlPr>${rpr}</m:ctrlPr>`);

  return result;
}

/**
 * mathml2omml decodes MathML XML entities (such as `&lt;`, `&gt;`, `&amp;`) when emitting `<m:t>` runs,
 * producing invalid OOXML like `<m:t xml:space="preserve"><G</m:t>`. Re-escape `<m:t>` text bodies.
 */
function escapeOmmlTextNodes(omml: string): string {
  return omml.replace(
    /(<m:t(?:\s[^>]*)?>)([\s\S]*?)(<\/m:t>)/g,
    (_full, open: string, body: string, close: string) =>
      `${open}${body
        .replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')}${close}`,
  );
}

const MACRO_DEF_RE = /\\(?:g|e|x)?def(?![A-Za-z])|\\(?:re)?newcommand(?![A-Za-z])/;

function renderRawOmml(latex: string): string | null {
  const trimmed = latex.trim();
  if (!trimmed || MACRO_DEF_RE.test(trimmed)) return null;
  try {
    const mathml = temml.renderToString(trimmed, {
      throwOnError: true,
      xml: true,
      trust: false,
      macros: {},
      maxExpand: 200,
    });
    const cleaned = stripUnsupportedMathML(mathml);
    return escapeOmmlTextNodes(mml2omml(cleaned));
  } catch {
    return null;
  }
}

/**
 * Convert a LaTeX math expression (without delimiters) to DOCX-compatible `<m:oMath>` XML.
 */
export function latexToDocxOmml(latex: string): string | null {
  return renderRawOmml(latex);
}

/**
 * Convert a LaTeX math expression (without delimiters) to PPTX-compatible `<m:oMath>` XML.
 */
export function latexToPptxOmml(
  latex: string,
  fontSizePt?: number,
  colorHex?: string,
): string | null {
  const omml = renderRawOmml(latex);
  if (!omml) return null;
  const szHundredths = fontSizePt ? Math.round(fontSizePt * 100) : undefined;
  return postProcessPptxOmml(omml, szHundredths, colorHex);
}

/**
 * Split text containing inline `$...$` or `$$...$$` math expressions into alternating segments.
 * Escaped `\$` stays literal `$` inside text segments; unmatched `$` stays plain text.
 */
export function splitInlineMath(input: string): MathSegment[] {
  const segments: MathSegment[] = [];
  let textBuf = '';
  let i = 0;

  const flushText = () => {
    if (textBuf) {
      segments.push({ kind: 'text', value: textBuf });
      textBuf = '';
    }
  };

  while (i < input.length) {
    const ch = input[i] ?? '';
    if (ch === '\\' && input[i + 1] === '$') {
      textBuf += '$';
      i += 2;
      continue;
    }

    if (ch !== '$') {
      textBuf += ch;
      i += 1;
      continue;
    }

    // Check $$...$$ first
    if (input[i + 1] === '$') {
      let close = i + 2;
      let found = -1;
      while (close < input.length - 1) {
        if (input[close] === '\\' && input[close + 1] === '$') {
          close += 2;
          continue;
        }
        if (input[close] === '$' && input[close + 1] === '$') {
          found = close;
          break;
        }
        close += 1;
      }
      if (found !== -1) {
        const latex = input.slice(i + 2, found).trim();
        if (latex.length > 0) {
          flushText();
          segments.push({ kind: 'math', latex, raw: input.slice(i, found + 2) });
          i = found + 2;
          continue;
        }
      }
      textBuf += '$$';
      i += 2;
      continue;
    }

    // Single inline $...$ (single line, non-empty)
    let close = i + 1;
    let found = -1;
    while (close < input.length) {
      const c = input[close];
      if (c === '\n') break;
      if (c === '\\' && input[close + 1] === '$') {
        close += 2;
        continue;
      }
      if (c === '$') {
        found = close;
        break;
      }
      close += 1;
    }

    if (found !== -1) {
      const inner = input.slice(i + 1, found);
      // Check literal space ' ' rather than `\s` so broken JSON control chars (\f, \r, \t) at edges
      // are still preserved in `latex` and caught by findBrokenLatexControlChars.
      if (inner.length > 0 && !inner.startsWith(' ') && !inner.endsWith(' ')) {
        flushText();
        segments.push({ kind: 'math', latex: inner, raw: input.slice(i, found + 1) });
        i = found + 1;
        continue;
      }
    }

    textBuf += '$';
    i += 1;
  }

  flushText();
  return segments;
}

/**
 * Convert a LaTeX expression into concise human-readable text for width estimation, speaker notes,
 * and `<mc:Fallback>` rendering.
 */
export function latexToReadableText(latex: string): string {
  let s = latex.trim();
  // Strip outer text wrappers like \text{浮} -> 浮
  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(/\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2');
    s = s.replace(/\\(?:text|mathrm|mathbf|textbf|mathit|operatorname)\{([^{}]*)\}/g, '$1');
  }
  for (const [pattern, replacement] of LATEX_SYMBOLS) {
    s = s.replace(pattern, replacement);
  }
  s = s.replace(/\\(?:left|right)\s*/g, '');
  s = s.replace(/\\[,;! ]/g, ' ');
  s = s.replace(/\\q?quad\b/g, ' ');
  s = s.replace(/_\{([^{}]*)\}/g, '$1');
  s = s.replace(/_([A-Za-z0-9\u4e00-\u9fff])/g, '$1');
  s = s.replace(/\^\{([^{}]*)\}/g, '^$1');
  s = s.replace(/[{}]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/**
 * Replace inline `$...$` / `$$...$$` formulas with readable plain text.
 */
export function replaceMathWithReadable(text: string): string {
  return splitInlineMath(text)
    .map((seg) => (seg.kind === 'math' ? latexToReadableText(seg.latex) : seg.value))
    .join('');
}

/**
 * Strip LaTeX delimiters and markup for visual display-width calculation.
 */
export function stripMathMarkup(text: string): string {
  return replaceMathWithReadable(text);
}

const BROKEN_NEWLINE_LATEX_RE =
  /\$([^$\n]*)\n(eq|u|abla|ot|otin|rightarrow|ewline|atural|ormalsize)(?![A-Za-z])([^$\n]*)\$/g;

/**
 * Detect ASCII control characters inside `$...$` math segments caused by missing double-backslashes
 * in JSON (e.g. `\frac` parsed as `\f`, `\text`/`\times` as `\t`, `\rho`/`\right` as `\r`, `\bar`/`\beta` as `\b`,
 * `\neq`/`\nu`/`\nabla` as `\n`).
 */
export function findBrokenLatexControlChars(text: string): string[] {
  const hits: string[] = [];
  for (const seg of splitInlineMath(text)) {
    if (seg.kind === 'math') {
      if (hasBrokenControlChar(seg.latex)) {
        const escaped = escapeBrokenControlChars(seg.raw);
        hits.push(
          `公式 "${escaped}" 含损坏的控制字符（疑似 JSON 字符串中 LaTeX 反斜杠未双写，如 \\\\frac / \\\\text / \\\\rho / \\\\times）`,
        );
      }
      continue;
    }
    for (const match of seg.value.matchAll(BROKEN_NEWLINE_LATEX_RE)) {
      const escaped = match[0].replace(/\n/g, '\\n');
      hits.push(
        `公式 "${escaped}" 含损坏的控制字符（疑似 JSON 字符串中 LaTeX 反斜杠未双写，如 \\\\frac / \\\\text / \\\\rho / \\\\times / \\\\neq）`,
      );
    }
  }
  return hits;
}
