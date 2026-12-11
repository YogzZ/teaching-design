import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  collectContextualProperNouns,
  findCapitalizedPinyin,
  formatPinyinCasingMessage,
  isChineseOrPinyinLesson,
  isProperNounVocabRow,
} from '../../src/schema/pinyin.ts';

const ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url));

function collectTextFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTextFiles(full));
    else if (/\.(json|md|txt|ya?ml)$/i.test(entry.name)) out.push(full);
  }
  return out.sort();
}

describe('pinyin casing detector', () => {
  it('检出常见普通词、句首、标题、NFD 组合变音符、多行与 SVG <text> 内的大写拼音', () => {
    const positiveSamples = [
      '爱好（Àihào）',
      '爱好（A\u0300iha\u0300o）',
      '你喜欢做什么？（Nǐ xǐhuan zuò shénme?）',
      '我喜欢打篮球。（Wǒ xǐhuan dǎ lánqiú.）',
      '我想画画。\nWǒ xiǎng huà huà.\n我会画画。\nWǒ huì huà huà.',
      '运动图（Yùndòng tú）',
      '八张活动图（Bā zhāng huódòng tú）',
      '冰场上的孩子（Bīngchǎng shàng de háizi）',
      '两栏名卡（Liǎng lán míngkǎ）',
      '同一个孩子的两幅图（Tóng yí ge háizi de liǎng fú tú）',
      '我想滑冰。（Wǒ xiǎng huá bīng.）',
      '这是我的（Zhèr yǒu shénme?）',
      '而且（Érqiě）',
      '安静（Ānjìng）',
      '绿色（Lǜsè）',
      "女儿（Nǚ'ér）",
    ];

    for (const sample of positiveSamples) {
      const hits = findCapitalizedPinyin(sample);
      expect(hits.length, `应当检出：${sample}`).toBeGreaterThan(0);
      expect(hits[0]?.suggested).toBe(hits[0]?.token.toLowerCase());
    }

    const svgSample =
      '<svg viewBox="0 0 640 480" data-label="Àihào"><rect x="0" y="0" width="100" height="100" fill="#EAF1FB"/><text x="174" y="201">我想……</text><text x="174" y="233">Wǒ xiǎng…</text></svg>';
    expect(findCapitalizedPinyin(svgSample, { isSvg: true })).toEqual([
      { token: 'Wǒ', suggested: 'wǒ' },
    ]);

    // SVG 属性内的字符不应被扫描
    const svgAttrOnly =
      '<svg viewBox="0 0 640 480" aria-label="Wǒ"><text x="10" y="20">wǒ xiǎng…</text></svg>';
    expect(findCapitalizedPinyin(svgAttrOnly, { isSvg: true })).toEqual([]);
  });

  it('依 GB/T 16159 放行合法小写拼音与专有名词（地名、白名单、中文姓名、句中专有名词）', () => {
    const allowed = [
      '爱好（àihào）',
      '我想画画。（wǒ xiǎng huà huà.）',
      '北京（Běijīng）',
      '中国（Zhōngguó）',
      "西安（Xī'ān）",
      '春节（Chūnjié）',
      '唐朝（Tángcháo）',
      '孔子（Kǒngzǐ）',
      '小刚（Xiǎogāng）',
      '小丽（Xiǎolì）',
      '王明（Wáng Míng）',
      '李白（Lǐ Bái）',
      '张老师（Zhāng Lǎoshī）',
      '孙中山（Sūn Zhōngshān）',
      '我去昆明。（wǒ qù Kūnmíng.）',
      '我跟小美一起去杭州。（wǒ gēn Xiǎoměi yìqǐ qù Hángzhōu.）',
      '大卫住在上海。（Dàwèi zhù zài Shànghǎi.）',
    ];

    for (const sample of allowed) {
      expect(findCapitalizedPinyin(sample), `不应误报：${sample}`).toEqual([]);
    }
  });

  it('不误报欧洲变音词、LaTeX 公式、普通英文与代码', () => {
    const europeanAndStemSamples = [
      'Émile Durkheim',
      'Café',
      'Über',
      'Álvaro',
      'Ångström',
      'Naïve',
      'Résumé',
      'André-Marie Ampère',
      'José',
      'René Descartes',
      'Molière',
      'François',
      'Pâté',
      'Sérgio',
      'Léon',
      'Céline',
      'Gérard',
      'Hélène',
      'Chloé',
      'Noël',
      'Zoé',
      'Ríos',
      'Málaga',
      'A\u0300ngstro\u0308m',
      'O\u0308sterreich',
      'Père',
      'Bête',
      'Tête',
      'Fête',
      'Crème',
      'Dégas',
      'Médici',
      'Schrödinger',
      '公式 $F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}$',
      'Look! Say 「Café」 or Résumé in class.',
    ];

    for (const sample of europeanAndStemSamples) {
      expect(findCapitalizedPinyin(sample), `不应误报（默认语境）：${sample}`).toEqual([]);
      expect(
        findCapitalizedPinyin(sample, { forcePinyinContext: true }),
        `不应误报（强制汉语语境）：${sample}`,
      ).toEqual([]);
    }
  });

  it('扫描仓库 eval/cases/ 与 tests/fixtures/ 全部语料均无误报', () => {
    const files = [
      ...collectTextFiles(join(ROOT_DIR, 'eval', 'cases')),
      ...collectTextFiles(join(ROOT_DIR, 'tests', 'fixtures')),
    ];
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(findCapitalizedPinyin(content), file).toEqual([]);
    }
  });

  it('正确格式化提示语与语境判定函数', () => {
    const msg = formatPinyinCasingMessage([
      { token: 'Àihào', suggested: 'àihào' },
      { token: 'Àihào', suggested: 'àihào' },
      { token: 'Wǒ', suggested: 'wǒ' },
    ]);
    expect(msg).toContain('「Àihào」（应为「àihào」）');
    expect(msg).toContain('「Wǒ」（应为「wǒ」）');
    expect(msg).toContain('GB/T 16159');

    expect(
      isChineseOrPinyinLesson(
        { subject: '国际中文' },
        { lessonPlan: '中文', slides: '中文', notes: '中文' },
      ),
    ).toBe(true);
    expect(
      isChineseOrPinyinLesson(
        { subject: 'Bilingual' },
        { lessonPlan: '中文', slides: '汉字标声调拼音', notes: '英文' },
      ),
    ).toBe(true);
    expect(
      isChineseOrPinyinLesson(
        { subject: '英语' },
        { lessonPlan: '中文', slides: '英文', notes: '英文' },
      ),
    ).toBe(false);
  });

  it('覆盖 yi 音节、姓氏+小写称谓、逗号后句中人名与词表/跨框专有名词豁免', () => {
    // 1. yi 音节支持双字名，同时仍拦截大写普通词
    for (const allowed of [
      '王天一（Wáng Tiānyī）',
      '李天一（Lǐ Tiānyī）',
      '王一飞（Wáng Yīfēi）',
    ]) {
      expect(findCapitalizedPinyin(allowed), allowed).toEqual([]);
    }
    expect(findCapitalizedPinyin('一起（Yìqǐ）')).toEqual([{ token: 'Yìqǐ', suggested: 'yìqǐ' }]);
    expect(findCapitalizedPinyin('一定（Yīdìng）')).toEqual([
      { token: 'Yīdìng', suggested: 'yīdìng' },
    ]);

    // 2. GB/T 16159 §6.1.3：姓氏 + 小写称谓放行，普通姓氏词如「Mǎ shàng」仍拦截
    expect(findCapitalizedPinyin('王老师，你好！（Wáng lǎoshī, nǐ hǎo!）')).toEqual([]);
    expect(findCapitalizedPinyin('李先生（Lǐ xiānsheng）')).toEqual([]);
    expect(findCapitalizedPinyin('马上（Mǎ shàng）')).toEqual([{ token: 'Mǎ', suggested: 'mǎ' }]);

    // 3. 句中逗号后的称呼/人名放行；但逗号后的代词与句末后的大写普通词仍拦截
    expect(findCapitalizedPinyin('你好，小语！（nǐ hǎo, Xiǎoyǔ!）')).toEqual([]);
    expect(findCapitalizedPinyin('你好，天一！（nǐ hǎo, Tiānyī!）')).toEqual([]);
    expect(findCapitalizedPinyin('你好，我叫……（nǐ hǎo, Wǒ jiào...）')).toEqual([
      { token: 'Wǒ', suggested: 'wǒ' },
    ]);
    expect(findCapitalizedPinyin('老师，您好！（lǎoshī, Nín hǎo!）')).toEqual([
      { token: 'Nín', suggested: 'nín' },
    ]);
    expect(findCapitalizedPinyin('你好！我叫……（nǐ hǎo! Wǒ jiào...）')).toEqual([
      { token: 'Wǒ', suggested: 'wǒ' },
    ]);

    // 4. 词表专有名词行识别（精准区分姓氏词条与普通词）
    expect(isProperNounVocabRow({ term: '王', reading: 'Wáng', gloss: '一个姓氏' })).toBe(true);
    expect(isProperNounVocabRow({ term: '王', reading: 'Wáng', gloss: 'a family name' })).toBe(
      true,
    );
    expect(isProperNounVocabRow({ term: '姓', reading: 'Xìng', gloss: '家族名；姓氏' })).toBe(
      false,
    );
    expect(
      isProperNounVocabRow({ term: '名字', reading: 'Míngzi', gloss: "a person's name" }),
    ).toBe(false);
    expect(isProperNounVocabRow({ term: '王', reading: 'Wáng', gloss: '国王' })).toBe(false);
    expect(isProperNounVocabRow({ term: '画画', reading: 'Huàhuà', gloss: '用笔画图' })).toBe(
      false,
    );

    // 5. 同课件上下文收集的专有名词可豁免分拆的 SVG 文本标签，同时仍拦截 SVG 里的普通大写拼音
    const extraProperNouns = collectContextualProperNouns([
      { text: 'Two badges: 王天一 (Wáng Tiānyī) and 李天一 (Lǐ Tiānyī)', forcePinyinContext: true },
    ]);
    const badgeSvg =
      '<svg viewBox="0 0 960 540"><text>王</text><text>Wáng</text><text>天一</text><text>Tiānyī</text><text>李</text><text>Lǐ</text><text>天一</text><text>Tiānyī</text></svg>';
    expect(findCapitalizedPinyin(badgeSvg, { isSvg: true, extraProperNouns })).toEqual([]);
    const badSvg = '<svg viewBox="0 0 960 540"><text>Wǒ xiǎng…</text></svg>';
    expect(
      findCapitalizedPinyin(badSvg, { isSvg: true, forcePinyinContext: true, extraProperNouns }),
    ).toEqual([{ token: 'Wǒ', suggested: 'wǒ' }]);

    // 6. 英文单引号包裹的大写拼音仍需检出；省会城市放行；英文学科名也判定为中文语境
    expect(
      findCapitalizedPinyin("Say 'Wǒ' or 'Àihào' in Chinese", { forcePinyinContext: true }),
    ).toEqual([
      { token: 'Wǒ', suggested: 'wǒ' },
      { token: 'Àihào', suggested: 'àihào' },
    ]);
    expect(
      findCapitalizedPinyin('长沙（Chángshā）、沈阳（Shěnyáng）、乌鲁木齐（Wūlǔmùqí）'),
    ).toEqual([]);
    for (const subject of ['Chinese', 'Mandarin', 'HSK 1']) {
      expect(
        isChineseOrPinyinLesson(
          { subject },
          { lessonPlan: 'English', slides: 'English', notes: 'English' },
        ),
        subject,
      ).toBe(true);
    }
  });
});
