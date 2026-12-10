import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { runImport } from '../../src/cli/import.ts';
import {
  cleanCnlpMarkup,
  importCntechHsk,
  normalizeVocabReading,
  numberedPinyinToTone,
} from '../../src/import/cntech.ts';
import { loadLessonInput } from '../../src/pipeline/lesson-input.ts';
import { displayWidth } from '../../src/schema/layout.ts';
import { captureIo } from '../helpers.ts';

function writeGzJson(filePath: string, data: unknown): void {
  writeFileSync(filePath, gzipSync(Buffer.from(JSON.stringify(data), 'utf8')));
}

function makeFakeCntechFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'cntech-fake-'));
  const apiDir = join(root, 'dist', 'clone-api');
  const foldersDir = join(apiDir, 'folders');
  const batchesDir = join(apiDir, 'library-batches');
  mkdirSync(foldersDir, { recursive: true });
  mkdirSync(batchesDir, { recursive: true });

  const cwBatches = new Map<number, Record<string, unknown>>();
  const putCw = (cwId: number, title: string, cards: unknown[]) => {
    const batchId = Math.floor(cwId / 25);
    const batch = cwBatches.get(batchId) ?? {};
    batch[String(cwId)] = {
      code: 200,
      data: {
        id: cwId,
        title,
        content: JSON.stringify(cards),
      },
    };
    cwBatches.set(batchId, batch);
  };

  const putFolder = (
    fid: number,
    subs: { id: number; name: string }[],
    cws: { id: number; title: string }[] = [],
  ) => {
    writeGzJson(join(foldersDir, `${String(fid)}.json.gz`), {
      code: 200,
      data: {
        tbFolderResps: { list: subs },
        coursewareSynResps: { list: cws },
      },
    });
  };

  // Top-level library-textbook.json
  writeFileSync(
    join(apiDir, 'library-textbook.json'),
    JSON.stringify({
      code: 200,
      data: {
        tbFolderResps: {
          list: [
            { id: 100, name: 'HSK标准教程' },
            { id: 200, name: 'HSK 2.0版真题' },
            { id: 300, name: 'HSKK真题集' },
          ],
        },
      },
    }),
  );

  // HSK标准教程 -> HSK3 (101), HSK4上 (102), HSK6上 (103)
  putFolder(100, [
    { id: 103, name: 'HSK6上' },
    { id: 102, name: 'HSK4上' },
    { id: 101, name: 'HSK3' },
  ]);

  // HSK3 -> 第2课 (1002), 第1课 (1001) (故意倒序)
  putFolder(101, [
    { id: 1002, name: '第2课' },
    { id: 1001, name: '第1课' },
  ]);
  putFolder(1001, [
    { id: 1101, name: '习题' },
    { id: 1102, name: '课文' },
    { id: 1103, name: '词汇' },
  ]);
  putFolder(
    1102,
    [],
    [
      { id: 5002, title: '课文（2）听说' },
      { id: 5001, title: '课文（1）听说' },
    ],
  );
  putCw(5001, '课文（1）听说', [
    {
      subField: '听说',
      children: [
        {
          type: 'Table',
          questions: [
            {
              stem: [
                [{ type: 'text', value: '课文' }],
                [
                  {
                    type: 'text',
                    value:
                      '小丽[xiao3 li4] : 周末[zhou1 mo4] 有[you3] 什么[shen2 me] 打算[da3 suan] ？',
                  },
                ],
              ],
            },
          ],
        },
        {
          type: 'Dialog-S',
          questions: [{ stem: [[{ type: 'text', value: '跟读重复副本' }]] }],
        },
      ],
    },
  ]);
  putCw(5002, '课文（2）听说', [
    {
      subField: '听说',
      children: [
        {
          type: 'Table',
          questions: [
            {
              stem: [
                [{ type: 'text', value: '课文' }],
                [{ type: 'text', value: '这个[zhe4 ɡe] 游戏[you2 xi4] 很[hen3] 长[chang3] 。' }],
              ],
            },
          ],
        },
      ],
    },
  ]);

  // HSK3 第1课 词汇按课文2、课文1倒序，且课文2测试 Word 单卡
  putFolder(1103, [
    { id: 1112, name: '课文2' },
    { id: 1111, name: '课文1' },
  ]);
  putFolder(
    1111,
    [],
    [
      { id: 5010, title: '词汇学习卡' },
      { id: 5011, title: '词汇连线题（拼音）' },
      { id: 5012, title: '词汇连线题（翻译）' },
    ],
  );
  putCw(5010, '词汇学习卡', [
    {
      children: [
        {
          type: 'Table',
          questions: [
            {
              stem: [[{ type: 'text', value: '词汇练习' }]],
              grid: {
                items: [
                  [
                    [
                      [{ type: 'text', value: '周末' }],
                      [{ type: 'audio', value: 'https://static.blcu.edu.cn/a.mp3' }],
                    ],
                    [[{ type: 'text', value: '打算' }]],
                  ],
                ],
              },
            },
          ],
        },
      ],
    },
  ]);
  putCw(5011, '词汇连线题（拼音）', [
    {
      children: [
        {
          type: 'Link-T2A',
          questions: [
            {
              grid: {
                items: [
                  [
                    [{ type: 'text', value: 'zhōu mò', script: 'Pinyin(周末)' }],
                    [{ type: 'text', value: 'dǎ suan', script: 'Pinyin(打算)' }],
                  ],
                ],
              },
            },
          ],
        },
      ],
    },
  ]);
  putCw(5012, '词汇连线题（翻译）', [
    {
      children: [
        {
          type: 'Link-T2T',
          questions: [
            {
              grid: {
                items: [
                  [
                    [{ type: 'text', value: 'Saturday-to-Monday', script: 'Translation(周末)' }],
                    [{ type: 'text', value: 'plan', script: 'Translation(打算)' }],
                  ],
                ],
              },
            },
          ],
        },
      ],
    },
  ]);
  putFolder(1112, [], [{ id: 5015, title: '词汇学习卡' }]);
  putCw(5015, '词汇学习卡', [
    {
      children: [
        {
          type: 'Word',
          questions: [
            {
              stem: [[{ type: 'text', value: '词汇卡' }]],
              grid: {
                items: [
                  [
                    [
                      { type: 'text', value: '人[ren2]', script: 'PinyinText(人)' },
                      { type: 'text', value: 'man', script: 'Translation(人)' },
                    ],
                  ],
                ],
              },
            },
          ],
        },
      ],
    },
  ]);

  // HSK3 第1课 习题：含 习题全部、习题1（词汇复习包）、习题3（语法线索）
  putFolder(
    1101,
    [],
    [
      { id: 5020, title: '习题全部' },
      { id: 5021, title: '习题1' },
      { id: 5022, title: '习题3' },
    ],
  );
  putCw(5020, '习题全部', [
    {
      children: [
        { type: 'Answer', questions: [{ stem: [[{ type: 'text', value: '重复全部' }]] }] },
      ],
    },
  ]);
  putCw(5021, '习题1', [
    {
      children: [{ type: 'Table', questions: [{ stem: [[{ type: 'text', value: '词汇练习' }]] }] }],
    },
  ]);
  putCw(5022, '习题3', [
    {
      children: [
        {
          type: 'Answer-Multi',
          questions: [
            {
              stem: [
                [{ type: 'text', value: '用结果补语“好”完成句子' }],
                [{ type: 'picture', value: 'https://cnlp.blcu.edu.cn/pic.png' }],
                [{ type: 'text', value: '我还没U<买>___票。' }],
              ],
            },
          ],
        },
      ],
    },
  ]);

  // HSK3 第2课 简单占位
  putFolder(1002, [
    { id: 1202, name: '课文' },
    { id: 1203, name: '词汇' },
  ]);
  putFolder(1202, [], [{ id: 5030, title: '课文（1）听说' }]);
  putCw(5030, '课文（1）听说', [
    {
      children: [
        {
          type: 'Table',
          questions: [{ stem: [[{ type: 'text', value: '他[ta1] 下山[xia4 shan1] 了[le] 。' }]] }],
        },
      ],
    },
  ]);
  putFolder(1203, [], [{ id: 5031, title: '词汇跟读听写' }]);
  putCw(5031, '词汇跟读听写', [
    {
      children: [
        {
          type: 'Answer',
          questions: [
            {
              stem: [[{ type: 'text', value: '跟读2' }]],
              grid: {
                items: [[[{ type: 'audio', value: 'x.mp3', script: 'Audio(下山{speed=3})' }]]],
              },
            },
          ],
        },
      ],
    },
  ]);

  // HSK4上 第1课（验证 auto 拆子课文）
  putFolder(102, [{ id: 2001, name: '第1课' }]);
  putFolder(2001, [
    { id: 2101, name: '课文' },
    { id: 2102, name: '词汇' },
  ]);
  putFolder(
    2101,
    [],
    [
      { id: 5040, title: '课文（1）听说' },
      { id: 5041, title: '课文（2）听说' },
    ],
  );
  putCw(5040, '课文（1）听说', [
    {
      children: [
        { type: 'Table', questions: [{ stem: [[{ type: 'text', value: '第一段课文。' }]] }] },
      ],
    },
  ]);
  putCw(5041, '课文（2）听说', [
    {
      children: [
        { type: 'Table', questions: [{ stem: [[{ type: 'text', value: '第二段课文。' }]] }] },
      ],
    },
  ]);
  putFolder(2102, [
    { id: 2111, name: '课文1' },
    { id: 2112, name: '课文2' },
  ]);
  putFolder(2111, [], [{ id: 5042, title: '词汇连线题（拼音）' }]);
  putCw(5042, '词汇连线题（拼音）', [
    {
      children: [
        {
          type: 'Link-T2A',
          questions: [
            { grid: { items: [[[{ type: 'text', value: 'làng màn', script: 'Pinyin(浪漫)' }]]] } },
          ],
        },
      ],
    },
  ]);
  putFolder(2112, [], [{ id: 5043, title: '词汇连线题（拼音）' }]);
  putCw(5043, '词汇连线题（拼音）', [
    {
      children: [
        {
          type: 'Link-T2A',
          questions: [
            { grid: { items: [[[{ type: 'text', value: 'yōu mò', script: 'Pinyin(幽默)' }]]] } },
          ],
        },
      ],
    },
  ]);

  // HSK6上 第1课（扁平词表 + 多音字与四字成语 + >24词提示）
  putFolder(103, [{ id: 3001, name: '第1课' }]);
  putFolder(3001, [
    { id: 3101, name: '课文' },
    { id: 3102, name: '词汇' },
  ]);
  putFolder(3101, [], [{ id: 5050, title: '课文听说' }]);
  putCw(5050, '课文听说', [
    {
      children: [
        { type: 'Table', questions: [{ stem: [[{ type: 'text', value: '林林相敬如宾。' }]] }] },
      ],
    },
  ]);
  putFolder(
    3102,
    [],
    [
      { id: 5051, title: '词汇学习卡' },
      { id: 5052, title: '词汇连线题（拼音）' },
    ],
  );
  const hsk6Words = Array.from({ length: 26 }, (_, i) =>
    i === 0 ? '相敬如宾' : i === 1 ? '长' : `词${String(i)}`,
  );
  putCw(5051, '词汇学习卡', [
    {
      children: [
        {
          type: 'Table',
          questions: [
            {
              stem: [[{ type: 'text', value: '词汇练习' }]],
              grid: {
                items: [hsk6Words.map((w) => [{ type: 'text', value: w }])],
              },
            },
          ],
        },
      ],
    },
  ]);
  putCw(5052, '词汇连线题（拼音）', [
    {
      children: [
        {
          type: 'Link-T2A',
          questions: [
            {
              grid: {
                items: [
                  [
                    [{ type: 'text', value: 'xiāng jìng rú bīn', script: 'Pinyin(相敬如宾)' }],
                    [{ type: 'text', value: 'chǎng|zhǎng|cháng', script: 'Pinyin(长)' }],
                  ],
                ],
              },
            },
          ],
        },
      ],
    },
  ]);

  // Exams: HSK 2.0版真题（含 "2.0 第1套" 与 "2.0 第6套" 验证不碰撞） + HSKK真题集
  putFolder(200, [
    { id: 202, name: 'HSK真题2.0 第6套' },
    { id: 201, name: 'HSK真题2.0 第1套' },
  ]);
  putFolder(201, [], [{ id: 6001, title: 'HSK三级真题' }]);
  putFolder(202, [], [{ id: 6003, title: 'HSK四级真题' }]);
  putCw(6003, 'HSK四级真题', [
    {
      subField: '阅读',
      children: [
        { type: 'Answer', questions: [{ stem: [[{ type: 'text', value: '阅读理解样题' }]] }] },
      ],
    },
  ]);
  putCw(6001, 'HSK三级真题', [
    {
      subField: '听力——第一部分',
      children: [
        {
          type: 'Select-P',
          questions: [
            {
              stem: [[{ type: 'text', value: '选择题' }]],
              answer: ['https://cnlp.blcu.edu.cn/pic.png'],
            },
          ],
        },
      ],
    },
    {
      subField: '阅读——第二部分',
      children: [
        {
          type: 'Link-S2W',
          questions: [
            {
              stem: [[{ type: 'text', value: '选词填空' }]],
              grid: { items: [[[{ type: 'text', value: '爷爷(经常)去公园。' }]]] },
              answer: ['经常'],
            },
          ],
        },
      ],
    },
    {
      subField: '书写——第一部分',
      children: [
        {
          type: 'Order',
          questions: [
            {
              stem: [[{ type: 'text', value: '排序题' }]],
              grid: { items: [[[{ type: 'text', value: '考试 很 简单' }]]] },
              answer: ['考试', '很', '简单'],
            },
          ],
        },
      ],
    },
  ]);

  putFolder(300, [{ id: 301, name: '第1套' }]);
  putFolder(301, [], [{ id: 6002, title: 'HSK3.0（四级）口语样卷' }]);
  putCw(6002, 'HSK3.0（四级）口语样卷', [
    {
      subField: '口语',
      children: [
        {
          type: 'Answer',
          questions: [{ stem: [[{ type: 'text', value: '听后复述。' }]] }],
        },
      ],
    },
  ]);

  for (const [bid, batch] of cwBatches.entries()) {
    writeGzJson(join(batchesDir, `${String(bid)}.json.gz`), batch);
  }

  return root;
}

describe('cntech HSK importer', () => {
  it('清洗行内拼音、下划线标记并规范化多音与超长成语读音', () => {
    expect(cleanCnlpMarkup('小丽[xiao3 li4] : 我[wo3] 在U<与>他[ta1] 说话[shuo1 hua4] 。')).toBe(
      '小丽 : 我在「与」他说话。',
    );
    expect(numberedPinyinToTone('对不起[dui4 bu4 qi3]')).toBe('duì bù qǐ');

    const poly = normalizeVocabReading('chǎng|zhǎng|cháng');
    expect(poly.reading).toBe('chǎng');
    expect(poly.altReadings).toEqual(['zhǎng', 'cháng']);
    expect(displayWidth(poly.reading)).toBeLessThanOrEqual(8);

    const idiom = normalizeVocabReading('xiāng jìng rú bīn');
    expect(idiom.reading).toBe('xiāngjìngrúbīn');
    expect(displayWidth(idiom.reading)).toBeLessThanOrEqual(8);
  });

  it('完整导出教材与试卷，剔除冗余与脏英文释义，并全部通过 loadLessonInput', async () => {
    const fakeCntech = makeFakeCntechFixture();
    const outDir = mkdtempSync(join(tmpdir(), 'cntech-out-'));

    const summary = importCntechHsk({
      fromDir: fakeCntech,
      outDir,
      scope: 'all',
      split: 'auto',
    });

    // HSK3 第1/2课(2) + HSK4上 第1课拆成2单元(2) + HSK6上 第1课(1) = 5 教材单元; 3 试卷单元
    expect(summary.textbookLessonsCount).toBe(4);
    expect(summary.examUnitsCount).toBe(3);
    expect(summary.units).toHaveLength(8);

    // 验证每份 lesson.yml 都能被真实 loadLessonInput 加载
    for (const unit of summary.units) {
      const loaded = await loadLessonInput(unit.lessonYamlPath);
      expect(loaded.materials).toHaveLength(1);
      expect(loaded.materials[0]?.content.length).toBeGreaterThan(10);
    }

    // 检查 HSK3 第1课蒸馏内容与语言分工配置（避免句型/标题槽位内强行加拼音触发超限）
    const hsk3L1 = summary.units.find((u) => u.title === 'HSK3 第1课')!;
    const hsk3Yml = readFileSync(hsk3L1.lessonYamlPath, 'utf8');
    expect(hsk3Yml).toContain('仅生词表读音列标拼音');
    expect(hsk3Yml).toContain('不在槽位内换行加注拼音');
    const hsk3Md = readFileSync(hsk3L1.materialPath, 'utf8');
    expect(hsk3Md).toContain('- 周末（zhōu mò）');
    expect(hsk3Md).toContain('- 人（rén）');
    expect(hsk3Md).toContain('小丽 : 周末有什么打算？');
    expect(hsk3Md).toContain('用结果补语“好”完成句子');
    expect(hsk3Md).toContain('[配图]');
    expect(hsk3Md).toContain('我还没「买」___票。');
    expect(hsk3Md).not.toContain('Saturday-to-Monday');
    expect(hsk3Md).not.toContain('跟读重复副本');
    expect(hsk3Md).not.toContain('重复全部');
    expect(hsk3Md).not.toContain('https://');

    // 检查 HSK6 高词量自动附带核心词提示
    const hsk6L1 = summary.units.find((u) => u.title === 'HSK6上 第1课')!;
    const hsk6Yml = readFileSync(hsk6L1.lessonYamlPath, 'utf8');
    expect(hsk6Yml).toContain('精选 10–15 个核心生词');
    const hsk6Md = readFileSync(hsk6L1.materialPath, 'utf8');
    expect(hsk6Md).toContain('- 相敬如宾（xiāngjìngrúbīn）');
    expect(hsk6Md).toContain('- 长（chǎng） [多音：zhǎng/cháng]');

    // 检查真题与口语试卷
    const exam1 = summary.units.find((u) => u.title.includes('HSK三级真题'))!;
    const exam1Md = readFileSync(exam1.materialPath, 'utf8');
    expect(exam1Md).toContain('纯音频听音/听图题 ×1');
    expect(exam1Md).toContain('爷爷(经常)去公园。');
    expect(exam1Md).toContain('组句：考试 / 很 / 简单 → 答案：考试 很 简单');
  });

  it('支持 CLI 参数校验与 --force 覆盖保护', async () => {
    const fakeCntech = makeFakeCntechFixture();
    const outDir = mkdtempSync(join(tmpdir(), 'cntech-cli-'));

    const ioBad = captureIo();
    expect(await runImport(['other'], ioBad)).toBe(2);
    expect(ioBad.stderr).toContain('不支持的导入来源');

    const ioOk = captureIo();
    const code1 = await runImport(
      [
        'cntech',
        '--from',
        fakeCntech,
        '-o',
        outDir,
        '--book',
        'HSK3',
        '--lesson',
        '1',
        '--scope',
        'textbook',
      ],
      ioOk,
    );
    expect(code1).toBe(0);
    expect(ioOk.stdout).toContain('教材课程：1 课');

    // 未传 --force 再写入非空目录应报错
    const ioBlocked = captureIo();
    expect(
      await runImport(
        ['cntech', '--from', fakeCntech, '-o', outDir, '--scope', 'textbook'],
        ioBlocked,
      ),
    ).toBe(2);
    expect(ioBlocked.stderr).toContain('--force');

    // 传入 --force 成功
    const ioForce = captureIo();
    expect(
      await runImport(
        ['cntech', '--from', fakeCntech, '-o', outDir, '--scope', 'textbook', '--force'],
        ioForce,
      ),
    ).toBe(0);
  });
});
