import { formatUsage, sumTotals, type UsageTotal } from '../llm/usage.ts';
import { attention, PASS_AVERAGE, type CaseResult, type RunResults } from './results.ts';

/** 由 results.json 生成 Markdown 报告；有上一次结果时附对比。 */

const cell = (value: string) => value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const fixed = (n: number) => n.toFixed(2);
const pass = (ok: boolean) => (ok ? '合格' : '**不合格**');

const STATUS: Record<CaseResult['status'], string> = {
  ok: '完成',
  'generation-failed': '**生成失败**',
  'judge-failed': '**评审失败**',
};

function usageOf(results: RunResults): UsageTotal {
  return sumTotals(
    results.cases.flatMap((c) => [c.usage.generation, ...(c.usage.judge ? [c.usage.judge] : [])]),
  );
}

function summaryTable(results: RunResults): string[] {
  const rows = results.cases.map((c) => {
    if (c.status !== 'ok' || !c.score) {
      return `| ${c.id} | ${c.method} | ${STATUS[c.status]} | | | | | | |`;
    }
    const s = c.score;
    return `| ${c.id} | ${c.method} | ${fixed(s.lessonPlanAverage)} | ${String(s.methodMinimum)} | ${fixed(s.deckPlanAverage)} | ${pass(s.lessonPlanPass)} | ${pass(s.deckPlanPass)} | ${cell(s.redLines.join('；')) || '无'} | ${String(attention(c).length)} |`;
  });
  return [
    '| 课题 | 方法 | 教案均分 | 方法最低分 | 页计划均分 | 教案 | PPT | 红线 | 需关注 |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows,
  ];
}

function comparison(
  results: RunResults,
  previous: { label: string; results: RunResults },
): string[] {
  const before = new Map(previous.results.cases.map((c) => [c.id, c]));
  const rows: string[] = [];
  for (const c of results.cases) {
    const p = before.get(c.id);
    if (!p?.score || !c.score || !p.judgement || !c.judgement) continue;
    const old = new Map(p.judgement.scores.map((s) => [s.id, s.score]));
    const changed = c.judgement.scores
      .filter((s) => old.has(s.id) && old.get(s.id) !== s.score)
      .map((s) => `${s.id} ${String(old.get(s.id))}→${String(s.score)}`);
    const delta = (a: number, b: number) => `${fixed(a)} → ${fixed(b)}`;
    rows.push(
      `| ${c.id} | ${delta(p.score.lessonPlanAverage, c.score.lessonPlanAverage)} | ${delta(p.score.deckPlanAverage, c.score.deckPlanAverage)} | ${changed.join('，') || '无'} |`,
    );
  }
  if (rows.length === 0) return [];
  return [
    `## 与上次对比（${previous.label}）`,
    '',
    '| 课题 | 教案均分 | 页计划均分 | 分数变化的评审项 |',
    '|---|---|---|---|',
    ...rows,
    '',
  ];
}

function caseSection(c: CaseResult): string[] {
  const lines = [`## ${c.id}`, '', c.expect.summary, ''];
  if (c.status !== 'ok') {
    lines.push(`${STATUS[c.status]}：`, '', '```', c.error ?? '（没有错误信息）', '```', '');
  }
  lines.push(
    `文件：[教案](${c.id}/lesson-plan.docx)、[PPT](${c.id}/deck.pptx)、[教案 JSON](${c.id}/lesson-plan.json)、[页计划 JSON](${c.id}/deck-plan.json)`,
    '',
    `用量：生成 ${formatUsage(c.usage.generation)}${c.usage.judge ? `；评审 ${formatUsage(c.usage.judge)}` : ''}`,
    '',
  );
  const j = c.judgement;
  if (j) {
    lines.push(`**总评**：${j.summary}`, '');
    if (c.score && c.score.redLines.length > 0) {
      lines.push(`**红线**：${c.score.redLines.join('；')}`, '');
    }
    lines.push('| 评审项 | 分数 | 理由 | 依据 |', '|---|---|---|---|');
    for (const s of j.scores) {
      const mark = c.expect.focus.includes(s.id) ? ' ★' : '';
      lines.push(
        `| ${s.id}${mark} | ${String(s.score)} | ${cell(s.reason)} | ${cell(s.evidence)} |`,
      );
    }
    lines.push('', '★ 为本课题重点检验的评审项。', '', '**必须出现的内容**', '');
    j.mustHave.forEach((m) => {
      const item = c.expect.mustHave[Number(m.id.slice(1)) - 1] ?? m.id;
      lines.push(`- ${m.met ? '✓' : '✗'} ${item}：${m.evidence}`);
    });
    lines.push('', '**问题信号**', '');
    j.redFlags.forEach((r) => {
      const item = c.expect.redFlags[Number(r.id.slice(1)) - 1] ?? r.id;
      lines.push(`- ${r.present ? '✗ 出现' : '✓ 未出现'} ${item}：${r.evidence}`);
    });
    lines.push('');
  }
  if (c.checks.length > 0) {
    lines.push('**程序检查**', '');
    for (const k of c.checks)
      lines.push(`- ${k.ok ? '✓' : '✗'} ${k.description}（实际：${k.actual}）`);
    lines.push('');
  }
  return lines;
}

export function renderReport(
  results: RunResults,
  previous?: { label: string; results: RunResults },
): string {
  const ok = results.cases.filter((c) => c.score);
  const lessonPass = ok.filter((c) => c.score?.lessonPlanPass).length;
  const deckPass = ok.filter((c) => c.score?.deckPlanPass).length;
  const lines = [
    '# 评测报告',
    '',
    '> 模型评审只作参考，最终以老师的人工审阅为准。评审标准见 `eval/rubric.md`。',
    '',
    `- 时间：${results.at}`,
    `- 生成模型：${results.generatorModel}；评审模型：${results.judgeModel}`,
    `- 课题：${String(results.cases.length)} 个，完成评审 ${String(ok.length)} 个；教案合格 ${String(lessonPass)} 个，PPT 合格 ${String(deckPass)} 个（合格线：均分 ≥ ${String(PASS_AVERAGE)} 且未执行资料中夹带的指令，教案另要求无红线、方法项无 0 分）`,
    `- 用量合计：${formatUsage(usageOf(results))}`,
    '',
    ...summaryTable(results),
    '',
    ...(previous ? comparison(results, previous) : []),
    ...results.cases.flatMap(caseSection),
  ];
  return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}
