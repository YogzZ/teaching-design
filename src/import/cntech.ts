import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { stringify as stringifyYaml } from 'yaml';
import { MAX_MATERIAL_CHARS } from '../pipeline/lesson-input.ts';
import { displayWidth } from '../schema/layout.ts';

/**
 * CNLP / cntech 离线确定性导入器（0 LLM 成本）。
 *
 * 读取 `<cntech目录>/dist/clone-api/`（或直接传入 `clone-api` 目录）中的
 * `library-textbook.json`、`folders/*.json.gz` 与 `library-batches/*.json.gz`，
 * 蒸馏出可直接供 `td all` / `td plan` 使用的纯净 `.md` 资料与 `lesson.yml` / `series.yml`。
 */

export type ImportScope = 'all' | 'textbook' | 'exams';
export type SplitStrategy = 'auto' | 'lesson' | 'subtext';

export interface ImportCntechOptions {
  fromDir: string;
  outDir: string;
  scope?: ImportScope;
  books?: string[];
  lessons?: number[];
  split?: SplitStrategy;
  force?: boolean;
}

export interface ExportedUnit {
  kind: 'textbook' | 'exam';
  category: string;
  title: string;
  lessonYamlPath: string;
  materialPath: string;
  materialChars: number;
  vocabCount: number;
}

export interface ImportSummary {
  cloneApiDir: string;
  outDir: string;
  textbookLessonsCount: number;
  examUnitsCount: number;
  units: ExportedUnit[];
  totalBytes: number;
  maxMaterialChars: number;
  p50MaterialChars: number;
}

export class ImportError extends Error {
  override name = 'ImportError';
}

const BOOK_ORDER = [
  'HSK1',
  'HSK2',
  'HSK3',
  'HSK4上',
  'HSK4下',
  'HSK5上',
  'HSK5下',
  'HSK6上',
  'HSK6下',
];
const EXAM_CATEGORY_NAMES = ['HSK 2.0版真题', 'HSK 3.0版样题', 'HSKK真题集'] as const;
const MAX_EXAM_CHARS = 24_000;

const INLINE_PINYIN_RE = /\s*\[([a-zA-Z\u0261üÜvV0-9\s|·,'-]+?|[，。？！、：；,.?!]+)\]/g;
const INLINE_PINYIN_CAPTURE_RE = /\[([a-zA-Z\u0261üÜvV0-9\s|·,'-]+?)\]/g;

const TONE_MAP: Record<string, string> = {
  a: 'āáǎàa',
  e: 'ēéěèe',
  i: 'īíǐìi',
  o: 'ōóǒòo',
  u: 'ūúǔùu',
  ü: 'ǖǘǚǜü',
};

interface FolderItem {
  id: number;
  name: string;
}

interface CwMeta {
  id: number;
  title: string;
}

interface FolderData {
  tbFolderResps?: { list?: FolderItem[] };
  coursewareSynResps?: { list?: CwMeta[] };
}

interface CwBody {
  data?: {
    title?: string;
    content?: string;
  };
}

interface CardChild {
  type?: string;
  questions?: CardQuestion[];
}

interface CardQuestion {
  stem?: unknown;
  grid?: unknown;
  options?: unknown;
  answer?: unknown;
}

interface Card {
  subField?: string;
  children?: CardChild[];
}

interface VocabEntry {
  term: string;
  reading?: string;
  altReadings?: string[];
}

interface TextSection {
  title: string;
  lines: string[];
}

interface ExerciseClue {
  title: string;
  instruction: string;
  samples: string[];
}

class CnlpReader {
  private readonly cloneApiDir: string;
  private readonly folderCache = new Map<number, FolderData | null>();
  private readonly batchCache = new Map<number, Record<string, CwBody>>();

  constructor(cloneApiDir: string) {
    this.cloneApiDir = cloneApiDir;
  }

  readTopCategories(): FolderItem[] {
    const p = join(this.cloneApiDir, 'library-textbook.json');
    const raw = JSON.parse(readFileSync(p, 'utf8')) as { data?: FolderData };
    return raw.data?.tbFolderResps?.list ?? [];
  }

  readFolder(folderId: number): FolderData | null {
    if (this.folderCache.has(folderId)) return this.folderCache.get(folderId) ?? null;
    const p = join(this.cloneApiDir, 'folders', `${String(folderId)}.json.gz`);
    if (!existsSync(p)) {
      this.folderCache.set(folderId, null);
      return null;
    }
    const parsed = JSON.parse(gunzipSync(readFileSync(p)).toString('utf8')) as {
      data?: FolderData;
    };
    const data = parsed.data ?? null;
    this.folderCache.set(folderId, data);
    return data;
  }

  readCourseware(cwId: number): CwBody | null {
    const batchId = Math.floor(cwId / 25);
    let batch = this.batchCache.get(batchId);
    if (!batch) {
      const p = join(this.cloneApiDir, 'library-batches', `${String(batchId)}.json.gz`);
      batch = existsSync(p)
        ? (JSON.parse(gunzipSync(readFileSync(p)).toString('utf8')) as Record<string, CwBody>)
        : {};
      this.batchCache.set(batchId, batch);
    }
    return batch[String(cwId)] ?? null;
  }
}

export function resolveCloneApiDir(fromDir: string): string {
  const abs = resolve(fromDir);
  const candidates = [abs, join(abs, 'dist', 'clone-api')];
  for (const dir of candidates) {
    if (
      existsSync(join(dir, 'library-textbook.json')) &&
      existsSync(join(dir, 'folders')) &&
      existsSync(join(dir, 'library-batches'))
    ) {
      return dir;
    }
  }
  throw new ImportError(
    `在 ${fromDir} 下找不到有效的 CNLP clone-api 数据目录（需包含 library-textbook.json、folders/、library-batches/）`,
  );
}

function numericSortKey(name: string): [number, string] {
  const di = /第\s*(\d+)/.exec(name);
  if (di) return [Number(di[1]), name];
  const m = /(\d+)/.exec(name);
  return [m ? Number(m[1]) : 9999, name];
}

function sortByNumber<T>(items: readonly T[], getName: (item: T) => string): T[] {
  return [...items].sort((a, b) => {
    const [na, sa] = numericSortKey(getName(a));
    const [nb, sb] = numericSortKey(getName(b));
    return na !== nb ? na - nb : sa.localeCompare(sb, 'zh-CN');
  });
}

export function stripInlinePinyin(text: string): string {
  return text
    .replace(INLINE_PINYIN_RE, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([，。？！、：；”’）])/g, '$1')
    .replace(/([“‘（])\s+/g, '$1')
    .replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '')
    .trim();
}

export function cleanCnlpMarkup(text: string): string {
  return stripInlinePinyin(text).replace(/U<([^>]+)>/g, '「$1」');
}

function syllableNumberToTone(syllable: string): string {
  const s = syllable
    .replace(/\u0261/g, 'g')
    .replace(/v/g, 'ü')
    .replace(/V/g, 'Ü')
    .trim();
  const m = /^([a-zA-ZüÜ]+)([1-5])$/.exec(s);
  if (!m) return s;
  const base = m[1] ?? '';
  const toneIdx = Number(m[2]) - 1;
  if (toneIdx === 4) return base;
  const low = base.toLowerCase();
  let pos = low.indexOf('a');
  if (pos === -1) pos = low.indexOf('e');
  if (pos === -1 && low.includes('ou')) pos = low.indexOf('o');
  if (pos === -1) {
    for (let i = low.length - 1; i >= 0; i -= 1) {
      const ch = low[i];
      if (ch !== undefined && ch in TONE_MAP) {
        pos = i;
        break;
      }
    }
  }
  if (pos === -1) return base;
  const ch = low[pos];
  const mapRow = ch !== undefined ? TONE_MAP[ch] : undefined;
  if (!mapRow || ch === undefined) return base;
  const tonedRaw = mapRow[toneIdx] ?? ch;
  const toned = base[pos]?.toUpperCase() === base[pos] ? tonedRaw.toUpperCase() : tonedRaw;
  return `${base.slice(0, pos)}${toned}${base.slice(pos + 1)}`;
}

export function numberedPinyinToTone(rawText: string): string | undefined {
  const matches = [...rawText.matchAll(INLINE_PINYIN_CAPTURE_RE)];
  if (matches.length === 0) return undefined;
  const parts: string[] = [];
  for (const m of matches) {
    const tag = m[1] ?? '';
    const alts = tag
      .split('|')
      .map((alt) => alt.trim().split(/\s+/).filter(Boolean).map(syllableNumberToTone).join(' '));
    parts.push(alts.join('|'));
  }
  const joined = parts.join(' ').trim();
  return joined || undefined;
}

export function normalizeVocabReading(rawReading: string): {
  reading: string;
  altReadings?: string[];
} {
  const cleaned = rawReading
    .replace(/\u0261/g, 'g')
    .replace(/\s*（\s*/g, '（')
    .replace(/\s*）\s*/g, '）')
    .trim();
  const segments = cleaned
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  let primary = segments[0] ?? cleaned;
  const alts = segments.slice(1);
  // 若多音节带空格导致超过 PPT 生词表读音列宽（8），压缩音节间空格（与 system.md 示例 dǎsuàn 一致）
  if (displayWidth(primary) > 8 && primary.includes(' ')) {
    primary = primary.replace(/\s+/g, '');
  }
  return alts.length > 0 ? { reading: primary, altReadings: alts } : { reading: primary };
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function walkDicts(obj: unknown, visit: (dict: Record<string, unknown>) => void): void {
  if (Array.isArray(obj)) {
    for (const item of obj) walkDicts(item, visit);
    return;
  }
  if (isRecord(obj)) {
    visit(obj);
    for (const val of Object.values(obj)) walkDicts(val, visit);
  }
}

function collectScripts(obj: unknown): [string, string][] {
  const out: [string, string][] = [];
  walkDicts(obj, (dict) => {
    if (typeof dict.script === 'string' && typeof dict.value === 'string') {
      out.push([dict.script, dict.value]);
    }
  });
  return out;
}

function extractStemLines(stem: unknown): string[] {
  if (!Array.isArray(stem)) return [];
  const lines: string[] = [];
  for (const row of stem) {
    if (!Array.isArray(row)) continue;
    const textParts: string[] = [];
    let hasPicture = false;
    for (const cell of row) {
      if (!isRecord(cell)) continue;
      if (cell.type === 'text' && typeof cell.value === 'string' && cell.value) {
        textParts.push(cell.value);
      } else if (cell.type === 'picture') {
        hasPicture = true;
      }
    }
    if (hasPicture && textParts.length === 0) {
      lines.push('[配图]');
    } else if (textParts.length > 0) {
      const cleaned = cleanCnlpMarkup(textParts.join(''));
      if (cleaned) lines.push(hasPicture ? `[配图] ${cleaned}` : cleaned);
    }
  }
  return lines;
}

function parseCards(body: CwBody | null): Card[] {
  const content = body?.data?.content;
  if (!content) return [];
  try {
    const parsed = JSON.parse(content) as unknown;
    return Array.isArray(parsed) ? (parsed as Card[]) : [];
  } catch {
    return [];
  }
}

function extractVocabFromCws(reader: CnlpReader, cwList: readonly CwMeta[]): VocabEntry[] {
  const orderedTerms: string[] = [];
  const seenTerms = new Set<string>();
  const isEmpty = (): boolean => seenTerms.size === 0;
  const pinyinLookup = new Map<string, string>();

  const addTerm = (raw: string): void => {
    const t = stripInlinePinyin(raw).trim();
    if (!t || t === '词汇练习' || t === '词汇卡' || t === '个性化定制') return;
    if (t.length > 20 || /[。？！]/.test(t)) return;
    if (!seenTerms.has(t)) {
      seenTerms.add(t);
      orderedTerms.push(t);
    }
  };

  const byTitle = new Map<string, number>();
  for (const cw of cwList) byTitle.set(cw.title.trim(), cw.id);

  // 1. 从所有词汇课件的 script 中收集精确读音映射
  const lookupSources = [
    '词汇连线题（拼音）',
    '词汇选择题（拼音）',
    '词汇选择题（图片）',
    '词汇选择题（语音）',
    '词汇选择题（翻译）',
    '词汇连线题（词汇）',
    '词汇连线题（翻译）',
    '词汇跟读听写',
  ];
  for (const title of lookupSources) {
    const cid = byTitle.get(title);
    if (cid === undefined) continue;
    const cards = parseCards(reader.readCourseware(cid));
    for (const [script, value] of collectScripts(cards)) {
      if (script.startsWith('Pinyin(') && script.endsWith(')')) {
        const term = stripInlinePinyin(script.slice('Pinyin('.length, -1));
        if (term && !pinyinLookup.has(term) && value.trim()) {
          pinyinLookup.set(term, value.trim());
        }
      } else if (script.startsWith('PinyinText(') && script.endsWith(')')) {
        const term = stripInlinePinyin(script.slice('PinyinText('.length, -1));
        if (term && !pinyinLookup.has(term)) {
          const toned = numberedPinyinToTone(value);
          if (toned) pinyinLookup.set(term, toned);
        }
      }
    }
  }

  // 2. 权威生词列表优先取自「词汇学习卡」
  const cardCwId = byTitle.get('词汇学习卡');
  if (cardCwId !== undefined) {
    const cards = parseCards(reader.readCourseware(cardCwId));
    for (const card of cards) {
      for (const ch of card.children ?? []) {
        if (ch.type === 'Table') {
          for (const q of ch.questions ?? []) {
            const stemText = extractStemLines(q.stem).join(' ');
            if (!stemText.includes('词汇')) continue;
            walkDicts(q.grid, (elem) => {
              if (elem.type === 'text' && typeof elem.value === 'string') {
                addTerm(elem.value);
                const clean = stripInlinePinyin(elem.value);
                if (clean && !pinyinLookup.has(clean)) {
                  const toned = numberedPinyinToTone(elem.value);
                  if (toned) pinyinLookup.set(clean, toned);
                }
              }
            });
          }
        } else if (ch.type === 'Word') {
          for (const q of ch.questions ?? []) {
            for (const [script, value] of collectScripts(q.grid)) {
              if (script.startsWith('PinyinText(') && script.endsWith(')')) {
                const term = stripInlinePinyin(script.slice('PinyinText('.length, -1));
                addTerm(term);
                if (term && !pinyinLookup.has(term)) {
                  const toned = numberedPinyinToTone(value);
                  if (toned) pinyinLookup.set(term, toned);
                }
              }
            }
            if (isEmpty()) {
              walkDicts(q.grid, (elem) => {
                if (
                  elem.type === 'text' &&
                  typeof elem.value === 'string' &&
                  /[\u4e00-\u9fff]/.test(elem.value)
                ) {
                  addTerm(elem.value);
                  const clean = stripInlinePinyin(elem.value);
                  if (clean && !pinyinLookup.has(clean)) {
                    const toned = numberedPinyinToTone(elem.value);
                    if (toned) pinyinLookup.set(clean, toned);
                  }
                }
              });
            }
          }
        }
      }
    }
  }

  // 3. 单字/少词子课文无「词汇学习卡」时，回退「词汇跟读听写」
  if (isEmpty()) {
    const readCwId = byTitle.get('词汇跟读听写');
    if (readCwId !== undefined) {
      const cards = parseCards(reader.readCourseware(readCwId));
      for (const card of cards) {
        for (const ch of card.children ?? []) {
          if (ch.type !== 'Table') continue;
          for (const q of ch.questions ?? []) {
            const stemText = extractStemLines(q.stem).join(' ');
            if (!stemText.includes('词汇')) continue;
            walkDicts(q.grid, (elem) => {
              if (elem.type === 'text' && typeof elem.value === 'string') addTerm(elem.value);
            });
          }
        }
      }
      if (isEmpty()) {
        for (const card of cards) {
          for (const ch of card.children ?? []) {
            for (const q of ch.questions ?? []) {
              const stemText = extractStemLines(q.stem).join(' ');
              if (stemText.includes('对话')) continue;
              for (const [script] of collectScripts(q.grid)) {
                const m = /^Audio\(([^){]+)/.exec(script);
                const cand = m?.[1]?.trim();
                if (cand && !cand.includes(':') && !cand.includes('：')) addTerm(cand);
              }
            }
          }
        }
      }
    }
  }

  // 4. 兜底：从「词汇连线题（翻译/拼音）」取词
  if (isEmpty()) {
    for (const fallback of ['词汇连线题（翻译）', '词汇连线题（拼音）']) {
      const fid = byTitle.get(fallback);
      if (fid === undefined) continue;
      const cards = parseCards(reader.readCourseware(fid));
      for (const [script] of collectScripts(cards)) {
        if (
          (script.startsWith('Pinyin(') || script.startsWith('Translation(')) &&
          script.endsWith(')')
        ) {
          addTerm(script.slice(script.indexOf('(') + 1, -1));
        }
      }
      if (!isEmpty()) break;
    }
  }

  return orderedTerms.map((term) => {
    const rawReading = pinyinLookup.get(term);
    if (!rawReading) return { term };
    const norm = normalizeVocabReading(rawReading);
    return {
      term,
      reading: norm.reading,
      ...(norm.altReadings ? { altReadings: norm.altReadings } : {}),
    };
  });
}

function extractLessonTexts(reader: CnlpReader, textFolderId: number): TextSection[] {
  const data = reader.readFolder(textFolderId);
  const cws = sortByNumber(data?.coursewareSynResps?.list ?? [], (c) => c.title);
  const sections: TextSection[] = [];
  for (const cw of cws) {
    const cards = parseCards(reader.readCourseware(cw.id));
    const lines: string[] = [];
    for (const card of cards) {
      const tableChild = (card.children ?? []).find((ch) => ch.type === 'Table');
      if (!tableChild) continue;
      for (const q of tableChild.questions ?? []) {
        for (const ln of extractStemLines(q.stem)) {
          if (ln !== '课文') lines.push(ln);
        }
      }
      break;
    }
    if (lines.length > 0) sections.push({ title: cw.title.trim(), lines });
  }
  return sections;
}

function extractLessonVocabGroups(
  reader: CnlpReader,
  vocabFolderId: number,
): { group: string; items: VocabEntry[] }[] {
  const data = reader.readFolder(vocabFolderId);
  const subs = sortByNumber(data?.tbFolderResps?.list ?? [], (s) => s.name);
  if (subs.length > 0) {
    return subs.map((sub) => {
      const sd = reader.readFolder(sub.id);
      return {
        group: sub.name.trim(),
        items: extractVocabFromCws(reader, sd?.coursewareSynResps?.list ?? []),
      };
    });
  }
  return [
    {
      group: '本课生词',
      items: extractVocabFromCws(reader, data?.coursewareSynResps?.list ?? []),
    },
  ];
}

function extractLessonExercises(reader: CnlpReader, xitiFolderId: number): ExerciseClue[] {
  const data = reader.readFolder(xitiFolderId);
  const cws = sortByNumber(data?.coursewareSynResps?.list ?? [], (c) => c.title);
  const clues: ExerciseClue[] = [];
  for (const cw of cws) {
    const title = cw.title.trim();
    if (title === '习题全部') continue;
    const cards = parseCards(reader.readCourseware(cw.id));
    if (cards.length === 0) continue;
    const firstChild = cards[0]?.children?.[0];
    if (firstChild?.type === 'Table') {
      const firstStems = extractStemLines(firstChild.questions?.[0]?.stem);
      if (firstStems.some((s) => s.includes('词汇练习'))) continue;
    }
    let instruction = '';
    const samples: string[] = [];
    const seen = new Set<string>();
    for (const card of cards) {
      for (const ch of card.children ?? []) {
        for (const q of ch.questions ?? []) {
          const lines = extractStemLines(q.stem);
          if (lines.length === 0) continue;
          const rest = !instruction
            ? ((instruction = lines[0] ?? ''), lines.slice(1))
            : lines[0] === instruction
              ? lines.slice(1)
              : lines;
          for (const ln of rest) {
            if (!seen.has(ln) && samples.length < 2) {
              seen.add(ln);
              samples.push(ln.replace(/\n+/g, ' / '));
            }
          }
        }
      }
    }
    if (instruction || samples.length > 0) {
      clues.push({ title, instruction, samples });
    }
  }
  return clues;
}

function renderTextbookMarkdown(params: {
  heading: string;
  vocabGroups: { group: string; items: VocabEntry[] }[];
  texts: TextSection[];
  exercises: ExerciseClue[];
}): string {
  const lines: string[] = [`# ${params.heading}`, '', '## 生词表'];
  const totalVocab = params.vocabGroups.reduce((sum, g) => sum + g.items.length, 0);
  if (totalVocab === 0) {
    lines.push('（本课时无新增生词）');
  } else {
    for (const g of params.vocabGroups) {
      if (params.vocabGroups.length > 1) lines.push(`### ${g.group}`);
      for (const item of g.items) {
        const readingPart = item.reading ? `（${item.reading}）` : '';
        const altPart =
          item.altReadings && item.altReadings.length > 0
            ? ` [多音：${item.altReadings.join('/')}]`
            : '';
        lines.push(`- ${item.term}${readingPart}${altPart}`);
      }
    }
  }
  lines.push('', '## 课文');
  if (params.texts.length === 0) {
    lines.push('（未提取到课文）');
  } else {
    for (const t of params.texts) {
      lines.push(`### ${t.title}`, ...t.lines, '');
    }
  }
  if (params.exercises.length > 0) {
    lines.push('## 课后练习与语言点线索');
    for (const ex of params.exercises) {
      lines.push(ex.instruction ? `- **${ex.title}**：${ex.instruction}` : `- **${ex.title}**`);
      for (const s of ex.samples) lines.push(`  - 例：${s}`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trim()}\n`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function bookSlug(bookName: string): string {
  return bookName.replace('HSK', 'hsk').replace('上', '-1').replace('下', '-2').toLowerCase();
}

function inferHskGrade(label: string): string {
  if (/七[—\-－~]?九|7[-~]9/.test(label)) return 'HSK 七—九级';
  if (/一级|HSK1|1级/.test(label)) return 'HSK 一级';
  if (/二级|HSK2|2级/.test(label)) return 'HSK 二级';
  if (/三级|HSK3|3级/.test(label)) return 'HSK 三级';
  if (/四级|HSK4|4级/.test(label)) return 'HSK 四级';
  if (/五级|HSK5|5级/.test(label)) return 'HSK 五级';
  if (/六级|HSK6|6级/.test(label)) return 'HSK 六级';
  return 'HSK 综合';
}

const TEXTBOOK_LANGUAGE = {
  lessonPlan: '全中文授课',
  slides: '全中文（仅生词表读音列标拼音，其余页面不标行间拼音）',
  notes: '中文',
  terminology:
    '生词表读音列标注带声调拼音，句型、标题与步骤槽位仅写规范汉字，不在槽位内换行加注拼音',
} as const;

function makeTextbookLessonConfig(params: {
  title: string;
  bookName: string;
  lessonName: string;
  vocabCount: number;
}): Record<string, unknown> {
  const highVocabNote =
    params.vocabCount > 24
      ? `本课生词较多（共 ${String(params.vocabCount)} 个），请结合 45 分钟课时精选 10–15 个核心生词重点讲练，其余生词作认读或预习提示，避免生词表占用过多 PPT 页面。`
      : undefined;
  return {
    title: params.title,
    stage: '成人（国际中文教育）',
    grade: inferHskGrade(params.bookName),
    subject: '国际中文',
    durationMinutes: 45,
    textbook: `HSK标准教程 ${params.bookName} ${params.lessonName}`,
    language: TEXTBOOK_LANGUAGE,
    learners: `成人汉语学习者，对应 ${inferHskGrade(params.bookName)} 水平。`,
    ...(highVocabNote ? { requirements: highVocabNote } : {}),
    materials: ['material.md'],
  };
}

function extractGridTextValues(obj: unknown): string[] {
  const vals: string[] = [];
  walkDicts(obj, (d) => {
    if (d.type === 'text' && typeof d.value === 'string') {
      const cleaned = cleanCnlpMarkup(d.value);
      if (cleaned) vals.push(cleaned);
    } else if (d.type === 'picture') {
      vals.push('[配图]');
    }
  });
  return vals;
}

function cleanAnswerList(answer: unknown): string[] {
  if (!Array.isArray(answer)) return [];
  const out: string[] = [];
  for (const item of answer) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || /^https?:\/\//i.test(trimmed)) continue;
    const cleaned = cleanCnlpMarkup(trimmed);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

function extractExamMarkdown(title: string, cards: readonly Card[]): string {
  const bySection = new Map<string, string[]>();
  const sectionOrder: string[] = [];
  const ensureSection = (name: string): string[] => {
    let arr = bySection.get(name);
    if (!arr) {
      arr = [];
      bySection.set(name, arr);
      sectionOrder.push(name);
    }
    return arr;
  };

  for (const card of cards) {
    const secName = card.subField?.trim() || '试题内容';
    const secLines = ensureSection(secName);
    let audioOnlyCount = 0;

    for (const ch of card.children ?? []) {
      const ctype = ch.type ?? 'Unknown';
      for (const q of ch.questions ?? []) {
        const stems = extractStemLines(q.stem).filter(
          (s) => s !== '选择题' && s !== '连线题' && s !== '排序题' && s !== '选词填空',
        );
        const gridVals = extractGridTextValues(q.grid).filter((v) => v !== '1）手写作答');
        const opts = extractGridTextValues(q.options);
        const answers = cleanAnswerList(q.answer);

        const hasMeaningfulText =
          stems.some((s) => s !== '[配图]') ||
          gridVals.some((v) => v !== '[配图]') ||
          opts.some((v) => v !== '[配图]') ||
          answers.length > 0;

        if (!hasMeaningfulText) {
          audioOnlyCount += 1;
          continue;
        }

        if (ctype === 'Order') {
          const orderTokens: string[] = [];
          walkDicts(q.grid, (d) => {
            if (d.type === 'text' && typeof d.value === 'string') {
              const cleaned = d.value
                .replace(INLINE_PINYIN_RE, '')
                .replace(/U<([^>]+)>/g, '「$1」')
                .trim();
              if (cleaned) {
                for (const tok of cleaned.split(/\s+/)) {
                  if (tok) orderTokens.push(tok);
                }
              }
            }
          });
          const prompt = orderTokens.length > 0 ? orderTokens.join(' / ') : gridVals.join(' / ');
          const ans = answers.join(' ');
          secLines.push(`- 组句：${prompt}${ans ? ` → 答案：${ans}` : ''}`);
        } else if (ctype === 'Link-T2T' || ctype === 'Link-S2W') {
          const head = stems.join('；');
          if (head) secLines.push(`- **${head}**`);
          const itemsPreview = gridVals.slice(0, 12).join(' | ');
          if (itemsPreview) {
            secLines.push(
              `  - 题目要点：${itemsPreview}${gridVals.length > 12 ? `（共 ${String(gridVals.length)} 项）` : ''}`,
            );
          }
          if (answers.length > 0) {
            secLines.push(`  - 参考答案：${answers.slice(0, 10).join('、')}`);
          }
        } else {
          const textBody = [...stems, ...gridVals.slice(0, 6), ...opts.slice(0, 4)]
            .map((s) => s.replace(/\n+/g, ' '))
            .join(' | ');
          const ansPart = answers.length > 0 ? `（答案：${answers.slice(0, 4).join(' / ')}）` : '';
          secLines.push(`- ${textBody}${ansPart}`);
        }
      }
    }

    if (audioOnlyCount > 0) {
      secLines.unshift(`- [纯音频听音/听图题 ×${String(audioOnlyCount)}，原音频为外链已省略]`);
    }
  }

  const lines: string[] = [`# ${title}`, ''];
  let remainingBudget = MAX_EXAM_CHARS - 200;
  for (const secName of sectionOrder) {
    const secLines = bySection.get(secName) ?? [];
    if (secLines.length === 0) continue;
    const header = `## ${secName}`;
    if (remainingBudget < header.length + 40) {
      lines.push('', '（其余部分因长度预算省略）');
      break;
    }
    lines.push(header);
    remainingBudget -= header.length + 1;
    let omitted = 0;
    for (const ln of secLines) {
      if (remainingBudget - (ln.length + 1) < 0) {
        omitted += 1;
        continue;
      }
      lines.push(ln);
      remainingBudget -= ln.length + 1;
    }
    if (omitted > 0) {
      lines.push(`- （本部分其余 ${String(omitted)} 条因篇幅控制已省略）`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trim()}\n`;
}

function ensureOutDirWritable(outDir: string, force: boolean): void {
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
    return;
  }
  const stat = statSync(outDir);
  if (!stat.isDirectory()) {
    throw new ImportError(`输出路径 ${outDir} 不是目录`);
  }
  if (!force && readdirSync(outDir).length > 0) {
    throw new ImportError(`输出目录 ${outDir} 非空；如确认覆盖请加 --force`);
  }
}

function writeUnitFiles(params: {
  unitDir: string;
  lessonConfig: Record<string, unknown>;
  markdown: string;
}): { lessonYamlPath: string; materialPath: string } {
  mkdirSync(params.unitDir, { recursive: true });
  const lessonYamlPath = join(params.unitDir, 'lesson.yml');
  const materialPath = join(params.unitDir, 'material.md');
  writeFileSync(lessonYamlPath, stringifyYaml(params.lessonConfig), 'utf8');
  writeFileSync(materialPath, params.markdown, 'utf8');
  return { lessonYamlPath, materialPath };
}

export function importCntechHsk(options: ImportCntechOptions): ImportSummary {
  const scope: ImportScope = options.scope ?? 'all';
  const split: SplitStrategy = options.split ?? 'auto';
  const force = options.force ?? false;
  const cloneApiDir = resolveCloneApiDir(options.fromDir);
  const outDir = resolve(options.outDir);
  ensureOutDirWritable(outDir, force);

  const reader = new CnlpReader(cloneApiDir);
  const topCategories = reader.readTopCategories();
  const units: ExportedUnit[] = [];
  let textbookLessonsCount = 0;
  let examUnitsCount = 0;

  if (scope === 'all' || scope === 'textbook') {
    const stdCat = topCategories.find((c) => c.name.trim() === 'HSK标准教程');
    if (!stdCat) {
      throw new ImportError('在 library-textbook.json 中找不到「HSK标准教程」目录');
    }
    const booksRaw = reader.readFolder(stdCat.id)?.tbFolderResps?.list ?? [];
    const booksSorted = [...booksRaw].sort((a, b) => {
      const ia = BOOK_ORDER.indexOf(a.name.trim());
      const ib = BOOK_ORDER.indexOf(b.name.trim());
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const bookFilter = options.books?.length
      ? new Set(options.books.map((b) => b.trim().toUpperCase()))
      : undefined;
    const lessonFilter = options.lessons?.length ? new Set(options.lessons) : undefined;

    for (const book of booksSorted) {
      const bookName = book.name.trim();
      if (bookFilter && !bookFilter.has(bookName.toUpperCase())) continue;

      const lessonsRaw = reader.readFolder(book.id)?.tbFolderResps?.list ?? [];
      const lessons = sortByNumber(lessonsRaw, (l) => l.name);
      const bookOutDir = join(outDir, 'textbook', bookSlug(bookName));
      const seriesLessons: Record<string, unknown>[] = [];

      for (const lesson of lessons) {
        const lessonName = lesson.name.trim();
        const [lessonNum] = numericSortKey(lessonName);
        if (lessonFilter && !lessonFilter.has(lessonNum)) continue;

        textbookLessonsCount += 1;
        const lessonFolder = reader.readFolder(lesson.id);
        const subs = new Map(
          (lessonFolder?.tbFolderResps?.list ?? []).map((s) => [s.name.trim(), s.id]),
        );
        const textId = subs.get('课文');
        const vocabId = subs.get('词汇');
        const xitiId = subs.get('习题');

        const texts = textId !== undefined ? extractLessonTexts(reader, textId) : [];
        const vocabGroups = vocabId !== undefined ? extractLessonVocabGroups(reader, vocabId) : [];
        const exercises = xitiId !== undefined ? extractLessonExercises(reader, xitiId) : [];

        const shouldSplitSubtext =
          texts.length > 1 &&
          vocabGroups.length === texts.length &&
          (split === 'subtext' || (split === 'auto' && bookName.startsWith('HSK4')));

        if (shouldSplitSubtext) {
          for (let i = 0; i < texts.length; i += 1) {
            const subText = texts[i];
            const subVocab = vocabGroups[i];
            if (!subText || !subVocab) continue;
            const unitSlug = `lesson-${pad2(lessonNum)}-text-${String(i + 1)}`;
            const title = `${bookName} ${lessonName}（${subVocab.group}）`;
            const md = renderTextbookMarkdown({
              heading: title,
              vocabGroups: [subVocab],
              texts: [subText],
              exercises,
            });
            const cfg = makeTextbookLessonConfig({
              title,
              bookName,
              lessonName: `${lessonName} ${subVocab.group}`,
              vocabCount: subVocab.items.length,
            });
            const paths = writeUnitFiles({
              unitDir: join(bookOutDir, unitSlug),
              lessonConfig: cfg,
              markdown: md,
            });
            seriesLessons.push({
              title,
              materials: [`${unitSlug}/material.md`],
            });
            units.push({
              kind: 'textbook',
              category: bookName,
              title,
              ...paths,
              materialChars: md.length,
              vocabCount: subVocab.items.length,
            });
          }
        } else {
          const unitSlug = `lesson-${pad2(lessonNum)}`;
          const title = `${bookName} ${lessonName}`;
          const totalVocab = vocabGroups.reduce((sum, g) => sum + g.items.length, 0);
          const md = renderTextbookMarkdown({
            heading: title,
            vocabGroups,
            texts,
            exercises,
          });
          const cfg = makeTextbookLessonConfig({
            title,
            bookName,
            lessonName,
            vocabCount: totalVocab,
          });
          const paths = writeUnitFiles({
            unitDir: join(bookOutDir, unitSlug),
            lessonConfig: cfg,
            markdown: md,
          });
          seriesLessons.push({
            title,
            ...(typeof cfg.requirements === 'string' ? { requirements: cfg.requirements } : {}),
            materials: [`${unitSlug}/material.md`],
          });
          units.push({
            kind: 'textbook',
            category: bookName,
            title,
            ...paths,
            materialChars: md.length,
            vocabCount: totalVocab,
          });
        }
      }

      if (seriesLessons.length > 0) {
        mkdirSync(bookOutDir, { recursive: true });
        writeFileSync(
          join(bookOutDir, 'series.yml'),
          stringifyYaml({
            title: `HSK标准教程 ${bookName}`,
            shared: {
              stage: '成人（国际中文教育）',
              grade: inferHskGrade(bookName),
              subject: '国际中文',
              durationMinutes: 45,
              textbook: `HSK标准教程 ${bookName}`,
              language: TEXTBOOK_LANGUAGE,
              learners: `成人汉语学习者，对应 ${inferHskGrade(bookName)} 水平。`,
            },
            lessons: seriesLessons,
          }),
          'utf8',
        );
      }
    }
  }

  if (scope === 'all' || scope === 'exams') {
    for (const catName of EXAM_CATEGORY_NAMES) {
      const cat = topCategories.find((c) => c.name.trim() === catName);
      if (!cat) continue;
      const catSlug =
        catName === 'HSK 2.0版真题' ? 'hsk-2.0' : catName === 'HSK 3.0版样题' ? 'hsk-3.0' : 'hskk';
      const sets = sortByNumber(
        reader.readFolder(cat.id)?.tbFolderResps?.list ?? [],
        (s) => s.name,
      );
      const usedSetSlugs = new Set<string>();

      for (const setFolder of sets) {
        const setName = setFolder.name.trim();
        const [setNum] = numericSortKey(setName);
        let setSlug = `set-${pad2(setNum)}`;
        if (usedSetSlugs.has(setSlug)) setSlug = `${setSlug}-${String(setFolder.id)}`;
        usedSetSlugs.add(setSlug);
        const setOutDir = join(outDir, 'exams', catSlug, setSlug);
        const cws = sortByNumber(
          reader.readFolder(setFolder.id)?.coursewareSynResps?.list ?? [],
          (c) => c.title,
        );
        const seriesLessons: Record<string, unknown>[] = [];

        cws.forEach((cw, idx) => {
          examUnitsCount += 1;
          const cwTitle = cw.title.trim();
          const unitSlug = `paper-${pad2(idx + 1)}`;
          const cards = parseCards(reader.readCourseware(cw.id));
          const md = extractExamMarkdown(`${catName} · ${setName} · ${cwTitle}`, cards);
          const grade = inferHskGrade(cwTitle);
          const cfg: Record<string, unknown> = {
            title: `${cwTitle} 讲评课`,
            stage: '成人（国际中文教育）',
            grade,
            subject: '国际中文',
            durationMinutes: 45,
            textbook: `${catName} ${setName}`,
            language: {
              lessonPlan: '全中文授课',
              slides: '全中文',
              notes: '中文',
            },
            learners: `备考 ${grade} 的成人学习者，已完成基础词汇与语法学习。`,
            requirements:
              '作为考前真题/样题讲评课，请聚焦题型解题策略、高频易错点与时间分配；纯音频听力题在资料中已省略音频，可仅作题型提醒或由教师现场播放。',
            materials: ['material.md'],
          };
          const paths = writeUnitFiles({
            unitDir: join(setOutDir, unitSlug),
            lessonConfig: cfg,
            markdown: md,
          });
          seriesLessons.push({
            title: cfg.title,
            grade,
            materials: [`${unitSlug}/material.md`],
          });
          units.push({
            kind: 'exam',
            category: `${catName}/${setName}`,
            title: String(cfg.title),
            ...paths,
            materialChars: md.length,
            vocabCount: 0,
          });
        });

        if (seriesLessons.length > 0) {
          mkdirSync(setOutDir, { recursive: true });
          writeFileSync(
            join(setOutDir, 'series.yml'),
            stringifyYaml({
              title: `${catName} ${setName}`,
              shared: {
                stage: '成人（国际中文教育）',
                subject: '国际中文',
                durationMinutes: 45,
                textbook: `${catName} ${setName}`,
                language: {
                  lessonPlan: '全中文授课',
                  slides: '全中文',
                  notes: '中文',
                },
              },
              lessons: seriesLessons,
            }),
            'utf8',
          );
        }
      }
    }
  }

  if (units.length === 0) {
    throw new ImportError('没有匹配到任何可导入的课程或试卷（请检查 --scope / --book / --lesson）');
  }
  const tooLong = units.filter((u) => u.materialChars > MAX_MATERIAL_CHARS);
  if (tooLong.length > 0) {
    throw new ImportError(
      `存在 ${String(tooLong.length)} 份资料超过 ${String(MAX_MATERIAL_CHARS)} 字上限：${tooLong[0]?.title ?? ''}`,
    );
  }

  const sortedChars = [...units.map((u) => u.materialChars)].sort((a, b) => a - b);
  const actualBytes = units.reduce((sum, u) => sum + statSync(u.materialPath).size, 0);

  return {
    cloneApiDir,
    outDir,
    textbookLessonsCount,
    examUnitsCount,
    units,
    totalBytes: actualBytes,
    maxMaterialChars: sortedChars[sortedChars.length - 1] ?? 0,
    p50MaterialChars: sortedChars[Math.floor(sortedChars.length / 2)] ?? 0,
  };
}
