import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideDeck, decideLesson } from '../../src/pipeline/all.ts';
import { RUN_RECORD_FILE, sha256, type RunRecord } from '../../src/pipeline/run-record.ts';

function setupDir(record?: RunRecord) {
  const dir = mkdtempSync(join(tmpdir(), 'td-decide-'));
  if (record !== undefined) {
    writeFileSync(join(dir, RUN_RECORD_FILE), JSON.stringify(record));
  }
  return dir;
}

const HASH_A = sha256('a');
const HASH_B = sha256('b');
const HASH_C = sha256('c');
const PROMPT_SHA = sha256('sys');

describe('decideLesson（教案增量决策状态机）', () => {
  it('教案不存在 → generate', async () => {
    const dir = setupDir();
    const res = await decideLesson(
      dir,
      join(dir, 'lesson-plan.json'),
      undefined,
      HASH_A,
      'core-literacy',
    );
    expect(res.action).toBe('generate');
  });

  it('无生成记录 → reuse + warn', async () => {
    const dir = setupDir();
    const planPath = join(dir, 'lesson-plan.json');
    writeFileSync(planPath, '{}');
    const res = await decideLesson(dir, planPath, HASH_A, HASH_A, 'core-literacy');
    expect(res).toMatchObject({ action: 'reuse', warn: true });
  });

  it('输入与方法均未变（即使教案已被手改）→ reuse', async () => {
    const dir = setupDir({
      lessonPlan: {
        generatedAt: 't',
        model: 'm',
        promptSha256: PROMPT_SHA,
        attempts: 1,
        outputSha256: HASH_B,
        method: 'core-literacy',
        inputSha256: HASH_A,
      },
    });
    const planPath = join(dir, 'lesson-plan.json');
    writeFileSync(planPath, '老师手改过');
    const res = await decideLesson(dir, planPath, sha256('老师手改过'), HASH_A, 'core-literacy');
    expect(res).toMatchObject({ action: 'reuse' });
    expect(res.action === 'reuse' && res.warn).toBeUndefined();
  });

  it('输入或方法改变，且教案未手改 → generate', async () => {
    const planText = '{"ok":1}';
    const planSha = sha256(planText);
    const dir = setupDir({
      lessonPlan: {
        generatedAt: 't',
        model: 'm',
        promptSha256: PROMPT_SHA,
        attempts: 1,
        outputSha256: planSha,
        method: 'core-literacy',
        inputSha256: HASH_A,
      },
    });
    const planPath = join(dir, 'lesson-plan.json');
    writeFileSync(planPath, planText);

    const inputChanged = await decideLesson(dir, planPath, planSha, HASH_B, 'core-literacy');
    expect(inputChanged.action).toBe('generate');
    expect(inputChanged.reason).toContain('资料已改动');

    const methodChanged = await decideLesson(
      dir,
      planPath,
      planSha,
      HASH_A,
      'understanding-by-design',
    );
    expect(methodChanged.action).toBe('generate');
    expect(methodChanged.reason).toContain('understanding-by-design');
  });

  it('输入或方法改变，同时教案也被手改 → conflict', async () => {
    const dir = setupDir({
      lessonPlan: {
        generatedAt: 't',
        model: 'm',
        promptSha256: PROMPT_SHA,
        attempts: 1,
        outputSha256: HASH_B,
        method: 'core-literacy',
        inputSha256: HASH_A,
      },
    });
    const planPath = join(dir, 'lesson-plan.json');
    writeFileSync(planPath, '手改');
    const res = await decideLesson(dir, planPath, HASH_C, HASH_B, 'core-literacy');
    expect(res.action).toBe('conflict');
  });
});

describe('decideDeck（页计划增量决策状态机）', () => {
  it('页计划不存在 → generate', async () => {
    const dir = setupDir();
    expect(await decideDeck(dir, join(dir, 'deck-plan.json'), HASH_A)).toMatchObject({
      action: 'generate',
    });
  });

  it('无生成记录 → reuse + warn', async () => {
    const dir = setupDir({});
    const deckPath = join(dir, 'deck-plan.json');
    writeFileSync(deckPath, '{}');
    expect(await decideDeck(dir, deckPath, HASH_A)).toMatchObject({
      action: 'reuse',
      warn: true,
    });
  });

  it('教案未改动（即使页计划被手改）→ reuse', async () => {
    const dir = setupDir({
      deckPlan: {
        generatedAt: 't',
        model: 'm',
        promptSha256: PROMPT_SHA,
        attempts: 1,
        outputSha256: HASH_B,
        template: 'default',
        lessonPlanSha256: HASH_A,
      },
    });
    const deckPath = join(dir, 'deck-plan.json');
    writeFileSync(deckPath, '手改页计划');
    expect(await decideDeck(dir, deckPath, HASH_A)).toMatchObject({ action: 'reuse' });
  });

  it('教案改动且页计划未手改 → generate；双方都改 → conflict', async () => {
    const orig = '{"slides":[]}';
    const origSha = sha256(orig);
    const dir = setupDir({
      deckPlan: {
        generatedAt: 't',
        model: 'm',
        promptSha256: PROMPT_SHA,
        attempts: 1,
        outputSha256: origSha,
        template: 'default',
        lessonPlanSha256: HASH_A,
      },
    });
    const deckPath = join(dir, 'deck-plan.json');
    writeFileSync(deckPath, orig);
    expect(await decideDeck(dir, deckPath, HASH_B)).toMatchObject({ action: 'generate' });

    writeFileSync(deckPath, '{"slides":[1]}');
    expect(await decideDeck(dir, deckPath, HASH_B)).toMatchObject({ action: 'conflict' });
  });
});
