import { unzipSync } from 'fflate';
import {
  collectContextualProperNouns,
  findCapitalizedPinyin,
  formatPinyinCasingMessage,
} from '../../schema/pinyin.ts';

/**
 * PPTX 生成后结构与内容静态审计（无需外部 GUI/LibreOffice 依赖）。
 *
 * 检查演讲者备注完整性、主题 srgbClr 合法性、PptxGenJS 图表 XML 已知缺陷、
 * 残留 LaTeX 公式标记与未替换占位符。
 */

export interface PptxAuditIssue {
  part: string;
  message: string;
}

const PARAGRAPH_RE = /<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g;
const TEXT_ELEMENT_RE = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g;
const SRGB_RE = /<a:srgbClr\b[^>]*\bval="([^"]*)"/g;
const RAW_LATEX_RE = /\\(?:frac|sqrt|times|div|text|cdot|leq|geq|neq|alpha|beta|theta|sum)\b/;
const LEFTOVER_PLACEHOLDER_RE = /\b(?:TODO|XXX|FIXME)\b|\[insert\b|\{\{[a-zA-Z0-9_]+\}\}/i;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractTextRunsWithoutFallback(xml: string): string[] {
  const withoutFallback = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');
  const out: string[] = [];
  for (const match of withoutFallback.matchAll(TEXT_ELEMENT_RE)) {
    const body = match[1];
    if (body) out.push(body);
  }
  return out;
}

function extractParagraphTextsWithoutFallback(xml: string): string[] {
  const withoutFallback = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');
  const out: string[] = [];
  for (const match of withoutFallback.matchAll(PARAGRAPH_RE)) {
    const paraBody = match[1] ?? '';
    let combined = '';
    for (const runMatch of paraBody.matchAll(TEXT_ELEMENT_RE)) {
      combined += decodeXmlEntities(runMatch[1] ?? '');
    }
    if (combined.trim().length > 0) out.push(combined);
  }
  return out;
}

/** 审计 .pptx 压缩包内的 XML 结构与文本完整性，返回所有发现的警告/问题。 */
export function auditPptxBuffer(buffer: Buffer): PptxAuditIssue[] {
  const files = unzipSync(new Uint8Array(buffer));
  const decoder = new TextDecoder();
  const issues: PptxAuditIssue[] = [];

  const slideNames = Object.keys(files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  const notesNames = Object.keys(files).filter((n) =>
    /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n),
  );

  if (slideNames.length > 0 && notesNames.length !== slideNames.length) {
    issues.push({
      part: 'ppt/notesSlides',
      message: `演讲者备注数量（${String(notesNames.length)}）与幻灯片页数（${String(slideNames.length)}）不一致`,
    });
  }

  const collectedPinyinParagraphs: {
    part: string;
    labelPrefix: string;
    paragraphs: string[];
    hasHan: boolean;
  }[] = [];

  for (const [name, data] of Object.entries(files)) {
    if (!name.endsWith('.xml')) continue;
    const xml = decoder.decode(data);

    for (const match of xml.matchAll(SRGB_RE)) {
      const val = match[1] ?? '';
      if (!/^[0-9A-Fa-f]{6}$/.test(val)) {
        issues.push({
          part: name,
          message: `存在非 6 位十六进制 <a:srgbClr val="${val}"/>，可能导致 PowerPoint 报错`,
        });
      }
    }

    if (
      /^ppt\/charts\/chart\d+\.xml$/.test(name) &&
      xml.includes('<c:crossesAt val="autoZero"/>')
    ) {
      issues.push({
        part: name,
        message: '图表包含 <c:crossesAt val="autoZero"/>，PowerPoint 打开时可能触发修复提示',
      });
    }

    if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) {
      const runs = extractTextRunsWithoutFallback(xml);
      for (const text of runs) {
        if (/__TD_MATH_\d+__/.test(text) || RAW_LATEX_RE.test(text)) {
          issues.push({
            part: name,
            message: `页面出现未转换的公式标记：${text.slice(0, 60)}`,
          });
        }
        if (LEFTOVER_PLACEHOLDER_RE.test(text)) {
          issues.push({
            part: name,
            message: `页面出现未替换的占位符文本：${text.slice(0, 60)}`,
          });
        }
      }
      const paragraphs = extractParagraphTextsWithoutFallback(xml);
      const pageHasHan = /[\u4e00-\u9fff]/.test(paragraphs.join('\n'));
      collectedPinyinParagraphs.push({
        part: name,
        labelPrefix: '页面',
        paragraphs,
        hasHan: pageHasHan,
      });
    }

    if (/^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name)) {
      const paragraphs = extractParagraphTextsWithoutFallback(xml);
      const notesHasHan = /[\u4e00-\u9fff]/.test(paragraphs.join('\n'));
      collectedPinyinParagraphs.push({
        part: name,
        labelPrefix: '讲稿备注',
        paragraphs,
        hasHan: notesHasHan,
      });
    }
  }

  const extraProperNouns = collectContextualProperNouns(
    collectedPinyinParagraphs.flatMap((item) =>
      item.paragraphs.map((para) => ({ text: para, forcePinyinContext: item.hasHan })),
    ),
  );
  for (const item of collectedPinyinParagraphs) {
    for (const para of item.paragraphs) {
      const pinyinHits = findCapitalizedPinyin(para, {
        forcePinyinContext: item.hasHan,
        extraProperNouns,
      });
      if (pinyinHits.length > 0) {
        issues.push({
          part: item.part,
          message: `${item.labelPrefix}${formatPinyinCasingMessage(pinyinHits)}`,
        });
      }
    }
  }

  return issues;
}
