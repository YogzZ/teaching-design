import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 解析 `eval/rubric.md`。评审标准只写在这一份 Markdown 里，代码从中读出评审项，
 * 避免两处定义不一致。
 *
 * 识别的格式：
 * - 通用项：`### LP-1 标题`、`### DP-1 标题`，下面到下一个标题为止是分档说明；
 * - 方法项：`### M-CL 名称（core-literacy）` 下的 `- **M-CL-1 标题**：说明`。
 */

export const EVAL_DIR = fileURLToPath(new URL('../../eval/', import.meta.url));
export const RUBRIC_PATH = join(EVAL_DIR, 'rubric.md');

/** 为 0 分即整份教案不合格的评审项（见 rubric.md 合格线）。 */
export const RED_LINE_ITEM = 'LP-10';

export interface RubricItem {
  id: string;
  title: string;
  /** 分档说明或评审说明。 */
  text: string;
}

export interface Rubric {
  lessonPlan: RubricItem[];
  deckPlan: RubricItem[];
  /** 方法 id → 该方法的评审项。 */
  methods: Record<string, RubricItem[]>;
}

export function parseRubric(markdown: string): Rubric {
  const rubric: Rubric = { lessonPlan: [], deckPlan: [], methods: {} };
  let current: RubricItem | undefined;
  let method: string | undefined;
  const flush = () => {
    if (current) current.text = current.text.trim();
    current = undefined;
  };

  for (const line of markdown.split(/\r?\n/)) {
    const general = /^### ((LP|DP)-\d+) (.+)$/.exec(line);
    if (general?.[1] && general[3]) {
      flush();
      current = { id: general[1], title: general[3].trim(), text: '' };
      (general[2] === 'LP' ? rubric.lessonPlan : rubric.deckPlan).push(current);
      method = undefined;
      continue;
    }
    const methodHead = /^### M-[A-Z]+ .*（([a-z0-9-]+)）\s*$/.exec(line);
    if (methodHead?.[1]) {
      flush();
      method = methodHead[1];
      rubric.methods[method] = [];
      continue;
    }
    if (/^#{1,3} /.test(line)) {
      flush();
      method = undefined;
      continue;
    }
    const methodItem = /^- \*\*(M-[A-Z]+-\d+) ([^*]+)\*\*：(.+)$/.exec(line);
    if (methodItem?.[1] && methodItem[2] && methodItem[3] && method) {
      rubric.methods[method]?.push({
        id: methodItem[1],
        title: methodItem[2].trim(),
        text: methodItem[3].trim(),
      });
      continue;
    }
    if (current) current.text += `${line}\n`;
  }
  flush();
  return rubric;
}

export async function loadRubric(path = RUBRIC_PATH): Promise<Rubric> {
  return parseRubric(await readFile(path, 'utf8'));
}

/** 一个课题要评的全部评审项：教案通用 + 所用方法 + 页计划。 */
export function itemsForMethod(
  rubric: Rubric,
  method: string,
): { lessonPlan: RubricItem[]; method: RubricItem[]; deckPlan: RubricItem[] } {
  const methodItems = rubric.methods[method];
  if (!methodItems || methodItems.length === 0) {
    throw new Error(`评审标准 rubric.md 里没有方法 ${method} 的评审项`);
  }
  return { lessonPlan: rubric.lessonPlan, method: methodItems, deckPlan: rubric.deckPlan };
}
