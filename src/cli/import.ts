import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  importCntechHsk,
  ImportError,
  type ImportScope,
  type SplitStrategy,
} from '../import/cntech.ts';
import { EXIT, type Io } from './io.ts';

const USAGE =
  '用法：td import cntech --from <cntech目录> -o <输出目录> [--scope all|textbook|exams] [--book <HSK3,...>] [--lesson <1,2,...>] [--split auto|lesson|subtext] [--force]\n';

const VALID_SCOPES: readonly ImportScope[] = ['all', 'textbook', 'exams'];
const VALID_SPLITS: readonly SplitStrategy[] = ['auto', 'lesson', 'subtext'];

function parseCsv(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const items = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseLessonNumbers(value: string | undefined): number[] | undefined {
  const items = parseCsv(value);
  if (!items) return undefined;
  const nums: number[] = [];
  for (const item of items) {
    if (!/^\d+$/.test(item) || Number(item) <= 0) {
      throw new ImportError(`--lesson 必须是正整数列表，收到：${item}`);
    }
    nums.push(Number(item));
  }
  return nums;
}

/** td import cntech：离线从 cntech 快照蒸馏 HSK 教材与真题为 lesson.yml + material.md。 */
export function runImport(args: string[], io: Io, cwd = process.cwd()): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        from: { type: 'string' },
        out: { type: 'string', short: 'o' },
        scope: { type: 'string' },
        book: { type: 'string' },
        lesson: { type: 'string' },
        split: { type: 'string' },
        force: { type: 'boolean', default: false },
      },
      allowPositionals: true,
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n${USAGE}`);
    return Promise.resolve(EXIT.usage);
  }

  const [source, ...extra] = parsed.positionals;
  if (source === undefined || extra.length > 0) {
    io.err(USAGE);
    return Promise.resolve(EXIT.usage);
  }
  if (source !== 'cntech') {
    io.err(`不支持的导入来源：${source}（目前支持：cntech）\n${USAGE}`);
    return Promise.resolve(EXIT.usage);
  }

  const fromDir = parsed.values.from;
  const outDir = parsed.values.out;
  if (!fromDir || !outDir) {
    io.err(`必须同时指定 --from 与 -o/--out\n${USAGE}`);
    return Promise.resolve(EXIT.usage);
  }

  const scope = (parsed.values.scope ?? 'all') as ImportScope;
  if (!VALID_SCOPES.includes(scope)) {
    io.err(`--scope 只能取 ${VALID_SCOPES.join(' | ')}\n`);
    return Promise.resolve(EXIT.usage);
  }

  const split = (parsed.values.split ?? 'auto') as SplitStrategy;
  if (!VALID_SPLITS.includes(split)) {
    io.err(`--split 只能取 ${VALID_SPLITS.join(' | ')}\n`);
    return Promise.resolve(EXIT.usage);
  }

  try {
    const books = parseCsv(parsed.values.book);
    const lessons = parseLessonNumbers(parsed.values.lesson);
    const summary = importCntechHsk({
      fromDir: resolve(cwd, fromDir),
      outDir: resolve(cwd, outDir),
      scope,
      ...(books ? { books } : {}),
      ...(lessons ? { lessons } : {}),
      split,
      force: parsed.values.force,
    });

    const kb = (summary.totalBytes / 1024).toFixed(1);
    io.out(
      [
        `导入完成：${summary.outDir}`,
        `  教材课程：${String(summary.textbookLessonsCount)} 课，试卷：${String(summary.examUnitsCount)} 份，共导出 ${String(summary.units.length)} 个单元`,
        `  资料总量：${kb} KB（P50 ${String(summary.p50MaterialChars)} 字，Max ${String(summary.maxMaterialChars)} 字）`,
        summary.units[0] ? `  下一步可运行：pnpm td all ${summary.units[0].lessonYamlPath}` : '',
        '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
    return Promise.resolve(EXIT.ok);
  } catch (error) {
    if (error instanceof ImportError) {
      io.err(`${error.message}\n`);
      return Promise.resolve(EXIT.usage);
    }
    throw error;
  }
}
