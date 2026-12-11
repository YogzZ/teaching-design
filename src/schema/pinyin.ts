/**
 * 汉语拼音大小写校验（GB/T 16159 正词法感知）。
 *
 * 规则：
 * - 普通词、标题与句首拼音一律全小写（含带声调首字母如 `Àihào`、`Wǒ`、`Nǐ`）；
 * - 专有名词允许首字母大写（句中专有名词、常见地名/文化/人名白名单、以及中文姓+名/称谓双大写结构）；
 * - 使用 Unicode NFC 规范化 + 完整普通话合法音节表 + 标调规则 DP，并过滤 LaTeX 公式、SVG 标签属性与欧洲借词。
 */

export const PINYIN_CASING_ISSUE_CODE = 'pinyin-casing' as const;

export interface PinyinCasingHit {
  token: string;
  suggested: string;
}

export interface FindCapitalizedPinyinOptions {
  /** 输入为 SVG 源码时，仅提取 `<text>` 节点文本进行检查，跳过所有标签与属性。 */
  isSvg?: boolean;
  /** 已明确处于汉语/注音语境（如中文课、含拼音标注要求、或词表汉语词条读音列）。 */
  forcePinyinContext?: boolean;
  /** 同一文档/课件上下文中已确认的专有名词（带调小写），如双字人名或生词表姓氏。 */
  extraProperNouns?: ReadonlySet<string>;
}

const PINYIN_SYLLABLES = new Set<string>([
  'a',
  'o',
  'e',
  'er',
  'ai',
  'ei',
  'ao',
  'ou',
  'an',
  'en',
  'ang',
  'eng',
  'ba',
  'bo',
  'bai',
  'bei',
  'bao',
  'ban',
  'ben',
  'bang',
  'beng',
  'bi',
  'bie',
  'biao',
  'bian',
  'bin',
  'bing',
  'bu',
  'pa',
  'po',
  'pai',
  'pei',
  'pao',
  'pou',
  'pan',
  'pen',
  'pang',
  'peng',
  'pi',
  'pie',
  'piao',
  'pian',
  'pin',
  'ping',
  'pu',
  'ma',
  'mo',
  'me',
  'mai',
  'mei',
  'mao',
  'mou',
  'man',
  'men',
  'mang',
  'meng',
  'mi',
  'mie',
  'miao',
  'miu',
  'mian',
  'min',
  'ming',
  'mu',
  'fa',
  'fo',
  'fei',
  'fou',
  'fan',
  'fen',
  'fang',
  'feng',
  'fu',
  'da',
  'de',
  'dai',
  'dei',
  'dao',
  'dou',
  'dan',
  'den',
  'dang',
  'deng',
  'di',
  'dia',
  'die',
  'diao',
  'diu',
  'dian',
  'ding',
  'du',
  'duo',
  'dui',
  'duan',
  'dun',
  'dong',
  'ta',
  'te',
  'tai',
  'tei',
  'tao',
  'tou',
  'tan',
  'tang',
  'teng',
  'ti',
  'tie',
  'tiao',
  'tian',
  'ting',
  'tu',
  'tuo',
  'tui',
  'tuan',
  'tun',
  'tong',
  'na',
  'ne',
  'nai',
  'nei',
  'nao',
  'nou',
  'nan',
  'nen',
  'nang',
  'neng',
  'ni',
  'nie',
  'niao',
  'niu',
  'nian',
  'nin',
  'niang',
  'ning',
  'nu',
  'nuo',
  'nuan',
  'nong',
  'nü',
  'nüe',
  'la',
  'lo',
  'le',
  'lai',
  'lei',
  'lao',
  'lou',
  'lan',
  'lang',
  'leng',
  'li',
  'lia',
  'lie',
  'liao',
  'liu',
  'lian',
  'lin',
  'liang',
  'ling',
  'lu',
  'luo',
  'luan',
  'lun',
  'long',
  'lü',
  'lüe',
  'ga',
  'ge',
  'gai',
  'gei',
  'gao',
  'gou',
  'gan',
  'gen',
  'gang',
  'geng',
  'gu',
  'gua',
  'guo',
  'guai',
  'gui',
  'guan',
  'gun',
  'guang',
  'gong',
  'ka',
  'ke',
  'kai',
  'kei',
  'kao',
  'kou',
  'kan',
  'ken',
  'kang',
  'keng',
  'ku',
  'kua',
  'kuo',
  'kuai',
  'kui',
  'kuan',
  'kun',
  'kuang',
  'kong',
  'ha',
  'he',
  'hai',
  'hei',
  'hao',
  'hou',
  'han',
  'hen',
  'hang',
  'heng',
  'hu',
  'hua',
  'huo',
  'huai',
  'hui',
  'huan',
  'hun',
  'huang',
  'hong',
  'ji',
  'jia',
  'jie',
  'jiao',
  'jiu',
  'jian',
  'jin',
  'jiang',
  'jing',
  'ju',
  'jue',
  'juan',
  'jun',
  'jiong',
  'qi',
  'qia',
  'qie',
  'qiao',
  'qiu',
  'qian',
  'qin',
  'qiang',
  'qing',
  'qu',
  'que',
  'quan',
  'qun',
  'qiong',
  'xi',
  'xia',
  'xie',
  'xiao',
  'xiu',
  'xian',
  'xin',
  'xiang',
  'xing',
  'xu',
  'xue',
  'xuan',
  'xun',
  'xiong',
  'zha',
  'zhe',
  'zhi',
  'zhai',
  'zhei',
  'zhao',
  'zhou',
  'zhan',
  'zhen',
  'zhang',
  'zheng',
  'zhu',
  'zhua',
  'zhuo',
  'zhuai',
  'zhui',
  'zhuan',
  'zhun',
  'zhuang',
  'zhong',
  'cha',
  'che',
  'chi',
  'chai',
  'chao',
  'chou',
  'chan',
  'chen',
  'chang',
  'cheng',
  'chu',
  'chua',
  'chuo',
  'chuai',
  'chui',
  'chuan',
  'chun',
  'chuang',
  'chong',
  'sha',
  'she',
  'shi',
  'shai',
  'shei',
  'shao',
  'shou',
  'shan',
  'shen',
  'shang',
  'sheng',
  'shu',
  'shua',
  'shuo',
  'shuai',
  'shui',
  'shuan',
  'shun',
  'shuang',
  're',
  'ri',
  'rao',
  'rou',
  'ran',
  'ren',
  'rang',
  'reng',
  'ru',
  'rua',
  'ruo',
  'rui',
  'ruan',
  'run',
  'rong',
  'za',
  'ze',
  'zi',
  'zai',
  'zei',
  'zao',
  'zou',
  'zan',
  'zen',
  'zang',
  'zeng',
  'zu',
  'zuo',
  'zui',
  'zuan',
  'zun',
  'zong',
  'ca',
  'ce',
  'ci',
  'cai',
  'cao',
  'cou',
  'can',
  'cen',
  'cang',
  'ceng',
  'cu',
  'cuo',
  'cui',
  'cuan',
  'cun',
  'cong',
  'sa',
  'se',
  'si',
  'sai',
  'sao',
  'sou',
  'san',
  'sen',
  'sang',
  'seng',
  'su',
  'suo',
  'sui',
  'suan',
  'sun',
  'song',
  'yi',
  'ya',
  'yo',
  'ye',
  'yai',
  'yao',
  'you',
  'yan',
  'yin',
  'yang',
  'ying',
  'yu',
  'yue',
  'yuan',
  'yun',
  'yong',
  'wa',
  'wo',
  'wai',
  'wei',
  'wan',
  'wen',
  'wang',
  'weng',
  'wu',
]);

const TONE_MAP = new Map<string, string>([
  ['ā', 'a'],
  ['á', 'a'],
  ['ǎ', 'a'],
  ['à', 'a'],
  ['Ā', 'a'],
  ['Á', 'a'],
  ['Ǎ', 'a'],
  ['À', 'a'],
  ['ē', 'e'],
  ['é', 'e'],
  ['ě', 'e'],
  ['è', 'e'],
  ['Ē', 'e'],
  ['É', 'e'],
  ['Ě', 'e'],
  ['È', 'e'],
  ['ī', 'i'],
  ['í', 'i'],
  ['ǐ', 'i'],
  ['ì', 'i'],
  ['Ī', 'i'],
  ['Í', 'i'],
  ['Ǐ', 'i'],
  ['Ì', 'i'],
  ['ō', 'o'],
  ['ó', 'o'],
  ['ǒ', 'o'],
  ['ò', 'o'],
  ['Ō', 'o'],
  ['Ó', 'o'],
  ['Ǒ', 'o'],
  ['Ò', 'o'],
  ['ū', 'u'],
  ['ú', 'u'],
  ['ǔ', 'u'],
  ['ù', 'u'],
  ['Ū', 'u'],
  ['Ú', 'u'],
  ['Ǔ', 'u'],
  ['Ù', 'u'],
  ['ǖ', 'ü'],
  ['ǘ', 'ü'],
  ['ǚ', 'ü'],
  ['ǜ', 'ü'],
  ['Ǖ', 'ü'],
  ['Ǘ', 'ü'],
  ['Ǚ', 'ü'],
  ['Ǜ', 'ü'],
]);

const EUROPEAN_LOANWORD_EXCLUSIONS = new Set<string>(['résumé', 'hélène']);

/** GB/T 16159：常见独立/句首专有名词白名单（统一小写带调存储）。 */
const PROPER_NOUN_ALLOWLIST = new Set<string>([
  // 国家、地区与城市
  'zhōngguó',
  'zhōnghuá',
  'běijīng',
  'shànghǎi',
  'guǎngzhōu',
  'shēnzhèn',
  'tiānjīn',
  'chóngqìng',
  'chéngdū',
  'hángzhōu',
  'nánjīng',
  'wǔhàn',
  "xī'ān",
  'sūzhōu',
  'qīngdǎo',
  'dàlián',
  'xiàmén',
  'kūnmíng',
  'guìlín',
  "hā'ěrbīn",
  'lāsà',
  'táiběi',
  'xiānggǎng',
  'àomén',
  'táiwān',
  'xīnjiāng',
  'xīzàng',
  'sìchuān',
  'yúnnán',
  'shāndōng',
  'hénán',
  'héběi',
  'húnán',
  'húběi',
  'guǎngdōng',
  'zhèjiāng',
  'jiāngsū',
  'fújiàn',
  'shǎnxī',
  'shānxī',
  'liáoníng',
  'jílín',
  'hēilóngjiāng',
  'gānsù',
  'qīnghǎi',
  'nèiměnggǔ',
  'guǎngxī',
  'níngxià',
  'hǎinán',
  'ānhuī',
  'jiāngxī',
  'guìzhōu',
  'shěnyáng',
  'chángchūn',
  'shíjiāzhuāng',
  'tàiyuán',
  'hūhéhàotè',
  'zhèngzhōu',
  'jǐnán',
  'chángshā',
  'héféi',
  'nánchāng',
  'fúzhōu',
  'nánníng',
  'hǎikǒu',
  'guìyáng',
  'lánzhōu',
  'xīníng',
  'yínchuān',
  'wūlǔmùqí',
  // 山河地标
  'chángjiāng',
  'huánghé',
  'chángchéng',
  'gùgōng',
  "tiān'ānmén",
  'xīhú',
  'tàishān',
  'huángshān',
  'zhūmùlǎngmǎ',
  // 世界国家与大洲城市
  'měiguó',
  'yīngguó',
  'fǎguó',
  'déguó',
  'rìběn',
  'hánguó',
  'éluósī',
  'jiānádà',
  'àodàlìyà',
  'yìndù',
  'bāxī',
  'xīnjiāpō',
  'tàiguó',
  'yuènán',
  'yìdàlì',
  'xībānyá',
  'yàzhōu',
  'ōuzhōu',
  'fēizhōu',
  'měizhōu',
  'dàyángzhōu',
  'tàipíngyáng',
  'niǔyuē',
  'lúndūn',
  'bālí',
  'dōngjīng',
  // 语言、民族、节日与朝代
  'hànyǔ',
  'pǔtōnghuà',
  'zhōngwén',
  'yīngyǔ',
  'fǎyǔ',
  'déyǔ',
  'rìyǔ',
  'hànzú',
  'huízú',
  'zàngzú',
  'měnggǔzú',
  "wéiwú'ěrzú",
  'chūnjié',
  'yuánxiāojié',
  'qīngmíngjié',
  'duānwǔjié',
  'zhōngqiūjié',
  'guóqìngjié',
  'shèngdànjié',
  'xiàcháo',
  'shāngcháo',
  'zhōucháo',
  'qíncháo',
  'hàncháo',
  'tángcháo',
  'sòngcháo',
  'yuáncháo',
  'míngcháo',
  'qīngcháo',
  // 历史文化名人与教材高频人名
  'kǒngzǐ',
  'mèngzǐ',
  'lǎozǐ',
  'zhuāngzǐ',
  'qūyuán',
  'lǐbái',
  'dùfǔ',
  'sūshì',
  'lǔxùn',
  'huāmùlán',
  'sūnwùkōng',
  'zhūbājiè',
  'shāsēng',
  'tángsēng',
  'nézhā',
  'xiǎogāng',
  'xiǎolì',
  'xiǎomíng',
  'xiǎohóng',
  'xiǎohuá',
  'xiǎoměi',
  'xiǎolóng',
  'xiǎoyún',
  'xiǎoxuě',
  'xiǎofēng',
  'xiǎowén',
  'dàwèi',
  'mǎkě',
  'mǎlì',
  'ānnà',
  'lǐmíng',
  'wángmíng',
  'zhāngwěi',
  'chénjié',
  'lǐlín',
  'xiǎoyǔ',
  'xiǎopéng',
  'xiǎofāng',
  'xiǎoqiáng',
  'xiǎolán',
  'lǎowáng',
  'lǎolǐ',
  'lǎozhāng',
]);

/** 常见中文姓氏（带调小写），用于识别「Wáng Míng」「Zhāng Lǎoshī」等双大写专有名词。 */
const CHINESE_SURNAMES = new Set<string>([
  'zhào',
  'qián',
  'sūn',
  'lǐ',
  'zhōu',
  'wú',
  'zhèng',
  'wáng',
  'féng',
  'chén',
  'chǔ',
  'wèi',
  'jiǎng',
  'shěn',
  'hán',
  'yáng',
  'zhū',
  'qín',
  'yóu',
  'xǔ',
  'hé',
  'lǚ',
  'shī',
  'zhāng',
  'kǒng',
  'cáo',
  'yán',
  'huá',
  'jīn',
  'táo',
  'jiāng',
  'qī',
  'xiè',
  'zōu',
  'yù',
  'bǎi',
  'shuǐ',
  'dòu',
  'yún',
  'sū',
  'pān',
  'gě',
  'xī',
  'fàn',
  'péng',
  'láng',
  'lǔ',
  'wéi',
  'chāng',
  'mǎ',
  'miáo',
  'fèng',
  'huā',
  'fāng',
  'rèn',
  'yuán',
  'liǔ',
  'fēng',
  'bào',
  'shǐ',
  'táng',
  'fèi',
  'lián',
  'cén',
  'xuē',
  'léi',
  'hè',
  'ní',
  'tāng',
  'téng',
  'yīn',
  'luó',
  'bì',
  'hǎo',
  'wū',
  'ān',
  'cháng',
  'lè',
  'shí',
  'fù',
  'pí',
  'biàn',
  'qí',
  'kāng',
  'wǔ',
  'gù',
  'mèng',
  'píng',
  'huáng',
  'mù',
  'xiāo',
  'yǐn',
  'yáo',
  'shào',
  'zhàn',
  'wāng',
  'máo',
  'dí',
  'mǐ',
  'bèi',
  'míng',
  'jì',
  'chéng',
  'dài',
  'tán',
  'sòng',
  'páng',
  'xióng',
  'shū',
  'qū',
  'xiàng',
  'zhù',
  'dǒng',
  'liáng',
  'dù',
  'ruǎn',
  'lán',
  'mǐn',
  'xí',
  'jiǎ',
  'lù',
  'lóu',
  'guō',
  'méi',
  'shèng',
  'lín',
  'zhōng',
  'xú',
  'qiū',
  'luò',
  'gāo',
  'xià',
  'cài',
  'tián',
  'fán',
  'hú',
  'líng',
  'huò',
  'wàn',
  'kē',
  'guǎn',
  'lú',
  'mò',
  'dīng',
  'dèng',
  'hóng',
  'cuī',
  'gōng',
  'xíng',
  'péi',
  'róng',
  'wēng',
  'duàn',
  'hóu',
  'liú',
  'yè',
  'bái',
  'lài',
  'qiáo',
  'wén',
  'gěng',
  'ōuyáng',
  'sīmǎ',
  'zhūgě',
  'shàngguān',
]);

/** GB/T 16159 §6.1.3：姓氏后紧跟的小写职务/称谓（如「Wáng lǎoshī」「Lǐ xiānsheng」）。 */
const CHINESE_TITLE_AFTER_SURNAME = new Set<string>([
  'lǎoshī',
  'xiānsheng',
  'nǚshì',
  'xiǎojie',
  'tóngxué',
  'yīshēng',
  'jīnglǐ',
  'xiàozhǎng',
  'jiàoshòu',
  'shūshu',
  'āyí',
  'yéye',
  'nǎinai',
  'tàitai',
  'shīfu',
  'zhǔrèn',
  'bùzhǎng',
  'bóshì',
  'gēge',
  'jiějie',
  'dìdi',
  'mèimei',
]);

const HAN_CHAR_RE = /[\u4e00-\u9fff]/;
const TONE_CHAR_RE = /[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛ]/;
const DISTINCTIVE_PINYIN_TONE_RE = /[āǎēěīǐōǒūǔǖǘǚǜĀǍĒĚĪǏŌǑŪǓǕǗǙǛ]/;
const UPPER_START_RE = /^[A-ZĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛ]/;
const PURE_PINYIN_TOKEN_RE = /^[A-Za-züÜāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛ']+$/;
const TOKEN_SCAN_RE =
  /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]+(?:'[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]+)*/g;
const HORIZONTAL_JOINER_RE = /^[ \t-]+$/;
const CLAUSE_JOINER_RE = /^[ \t]*[,，、;；][ \t]*$/;
const NON_PROPER_AFTER_COMMA = new Set<string>([
  'wǒ',
  'nǐ',
  'nín',
  'tā',
  'wǒmen',
  'nǐmen',
  'tāmen',
  'zhè',
  'nà',
  'shénme',
  'zěnme',
  'wèishénme',
  'yīnwèi',
  'suǒyǐ',
  'dànshì',
  'rúguǒ',
  'duìbuqǐ',
  'méiguānxi',
  'xièxie',
  'zàijiàn',
  'nǐhǎo',
  'búkèqi',
]);

function stripTones(raw: string): string {
  let out = '';
  for (const ch of raw) {
    out += TONE_MAP.get(ch) ?? ch.toLowerCase();
  }
  return out;
}

function isValidTonedOrNeutralSyllable(
  rawLower: string,
): { untoned: string; toned: boolean } | null {
  let base = rawLower;
  let hasTone = false;
  let toneIdx = -1;
  for (let i = 0; i < rawLower.length; i++) {
    const ch = rawLower[i];
    if (ch !== undefined && TONE_MAP.has(ch)) {
      if (toneIdx !== -1) return null;
      toneIdx = i;
      hasTone = true;
    }
  }
  // 支持儿化音（如 zhèr、nǎr、huār）：仅当带调音节以 r 结尾且去掉 r 后本身也是合法音节
  if (
    hasTone &&
    base.length >= 2 &&
    base.endsWith('r') &&
    !PINYIN_SYLLABLES.has(stripTones(base))
  ) {
    const withoutR = base.slice(0, -1);
    if (PINYIN_SYLLABLES.has(stripTones(withoutR)) && toneIdx < withoutR.length) {
      base = withoutR;
    }
  }

  const untoned = stripTones(base);
  if (!PINYIN_SYLLABLES.has(untoned)) return null;
  if (!hasTone) return { untoned, toned: false };

  // 汉语拼音标调规则：a > e > ou(o) > 末元音 (i/o/u/ü)
  let expectedIdx = untoned.indexOf('a');
  if (expectedIdx === -1) expectedIdx = untoned.indexOf('e');
  if (expectedIdx === -1) {
    const ouIdx = untoned.indexOf('ou');
    if (ouIdx !== -1) expectedIdx = ouIdx;
  }
  if (expectedIdx === -1) {
    for (let i = untoned.length - 1; i >= 0; i--) {
      const ch = untoned[i];
      if (ch !== undefined && 'iouü'.includes(ch)) {
        expectedIdx = i;
        break;
      }
    }
  }
  if (toneIdx !== expectedIdx) return null;
  return { untoned, toned: true };
}

function segmentValidPinyinWord(lowerToken: string, requireInitialTone: boolean): boolean {
  if (EUROPEAN_LOANWORD_EXCLUSIONS.has(lowerToken)) return false;
  const parts = lowerToken.split("'");
  if (parts.some((p) => p.length === 0)) return false;

  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi] ?? '';
    const n = part.length;
    const memo = new Map<string, boolean>();
    const dfs = (i: number, isWordStart: boolean, prevWasNeutral: boolean): boolean => {
      if (i === n) return true;
      const key = `${String(i)}:${isWordStart ? '1' : '0'}:${prevWasNeutral ? '1' : '0'}`;
      const cached = memo.get(key);
      if (cached !== undefined) return cached;

      for (let len = 1; len <= 7 && i + len <= n; len++) {
        const sub = part.slice(i, i + len);
        const info = isValidTonedOrNeutralSyllable(sub);
        if (!info) continue;
        if (isWordStart && requireInitialTone && !info.toned) continue;
        if (prevWasNeutral && !info.toned) continue;
        // 隔音分段内部，非首音节以 a/o/e 开头必须写隔音符号
        if (i > 0 && 'aoe'.includes(info.untoned[0] ?? '')) continue;
        if (dfs(i + len, false, !info.toned)) {
          memo.set(key, true);
          return true;
        }
      }
      memo.set(key, false);
      return false;
    };

    if (!dfs(0, pi === 0, false)) return false;
  }
  return true;
}

function isStrictCapitalizedPinyin(token: string): boolean {
  if (!UPPER_START_RE.test(token)) return false;
  if (!TONE_CHAR_RE.test(token)) return false;
  if (!PURE_PINYIN_TOKEN_RE.test(token)) return false;
  if (token.length >= 2 && token === token.toUpperCase()) return false;
  return segmentValidPinyinWord(token.toLowerCase(), true);
}

function isValidLowercasePinyin(token: string): boolean {
  if (UPPER_START_RE.test(token)) return false;
  if (!PURE_PINYIN_TOKEN_RE.test(token)) return false;
  const lower = token.toLowerCase();
  if (TONE_CHAR_RE.test(lower)) return segmentValidPinyinWord(lower, true);
  // 轻声词允许无声调（如 de/le/ma/ne/ba/ge/men）
  return PINYIN_SYLLABLES.has(lower);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractSvgTextRuns(svg: string): string {
  const parts: string[] = [];
  for (const match of svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)) {
    const inner = (match[1] ?? '').replace(/<[^>]+>/g, ' ');
    parts.push(decodeXmlEntities(inner));
  }
  return parts.join('\n');
}

function stripInlineLatex(text: string): string {
  return text.replace(/\$[^$\n]+\$/g, ' ');
}

interface ScannedToken {
  raw: string;
  start: number;
  end: number;
}

interface ScanPinyinResult {
  hits: PinyinCasingHit[];
  contextualProperNouns: Set<string>;
}

function scanPinyinTokens(
  text: string,
  options: FindCapitalizedPinyinOptions = {},
): ScanPinyinResult {
  const prepared = (options.isSvg ? extractSvgTextRuns(text) : stripInlineLatex(text)).normalize(
    'NFC',
  );
  if (!prepared) return { hits: [], contextualProperNouns: new Set() };

  const inContext =
    options.forcePinyinContext === true ||
    HAN_CHAR_RE.test(prepared) ||
    DISTINCTIVE_PINYIN_TONE_RE.test(prepared);
  if (!inContext) return { hits: [], contextualProperNouns: new Set() };

  const tokens: ScannedToken[] = [];
  for (const match of prepared.matchAll(TOKEN_SCAN_RE)) {
    tokens.push({ raw: match[0], start: match.index, end: match.index + match[0].length });
  }
  if (tokens.length === 0) return { hits: [], contextualProperNouns: new Set() };

  const hits: PinyinCasingHit[] = [];
  const contextualProperNouns = new Set<string>();
  let prevState: 'none' | 'lowercase-pinyin' | 'exempt-proper-noun' = 'none';
  let skipNextAsSurnameGiven = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const prev = i > 0 ? tokens[i - 1] : undefined;
    const gap = prev ? prepared.slice(prev.end, tok.start) : '';
    const joinedHorizontal = prev !== undefined && HORIZONTAL_JOINER_RE.test(gap);
    const joinedClause = prev !== undefined && CLAUSE_JOINER_RE.test(gap);
    if (!joinedHorizontal && !joinedClause) {
      prevState = 'none';
      skipNextAsSurnameGiven = false;
    } else if (joinedClause) {
      skipNextAsSurnameGiven = false;
    }

    if (skipNextAsSurnameGiven) {
      skipNextAsSurnameGiven = false;
      prevState = 'exempt-proper-noun';
      continue;
    }

    if (isStrictCapitalizedPinyin(tok.raw)) {
      const lower = tok.raw.toLowerCase();
      if (
        (prevState === 'lowercase-pinyin' || prevState === 'exempt-proper-noun') &&
        (joinedHorizontal || (joinedClause && !NON_PROPER_AFTER_COMMA.has(lower)))
      ) {
        contextualProperNouns.add(lower);
        prevState = 'exempt-proper-noun';
        continue;
      }
      if (PROPER_NOUN_ALLOWLIST.has(lower) || options.extraProperNouns?.has(lower)) {
        prevState = 'exempt-proper-noun';
        continue;
      }
      const next = tokens[i + 1];
      if (
        next &&
        HORIZONTAL_JOINER_RE.test(prepared.slice(tok.end, next.start)) &&
        CHINESE_SURNAMES.has(lower)
      ) {
        if (isStrictCapitalizedPinyin(next.raw)) {
          contextualProperNouns.add(lower);
          contextualProperNouns.add(next.raw.toLowerCase());
          prevState = 'exempt-proper-noun';
          skipNextAsSurnameGiven = true;
          continue;
        }
        if (CHINESE_TITLE_AFTER_SURNAME.has(next.raw.toLowerCase())) {
          contextualProperNouns.add(lower);
          prevState = 'exempt-proper-noun';
          continue;
        }
      }
      hits.push({ token: tok.raw, suggested: lower });
      prevState = 'none';
      continue;
    }

    prevState = isValidLowercasePinyin(tok.raw) ? 'lowercase-pinyin' : 'none';
  }

  return { hits, contextualProperNouns };
}

/**
 * 扫描文本中的违规大写拼音（支持 NFC/NFD，按 GB/T 16159 豁免专有名词）。
 */
export function findCapitalizedPinyin(
  text: string,
  options: FindCapitalizedPinyinOptions = {},
): PinyinCasingHit[] {
  return scanPinyinTokens(text, options).hits;
}

/** 从同文档/课件的多段文本中收集已确认的专有名词（带调小写），供独立标签/SVG 框复核时豁免。 */
export function collectContextualProperNouns(
  entries: readonly { text: string; isSvg?: boolean; forcePinyinContext?: boolean }[],
): Set<string> {
  const collected = new Set<string>();
  for (const entry of entries) {
    const { contextualProperNouns } = scanPinyinTokens(entry.text, {
      ...(entry.isSvg ? { isSvg: true } : {}),
      ...(entry.forcePinyinContext !== undefined
        ? { forcePinyinContext: entry.forcePinyinContext }
        : {}),
    });
    for (const token of contextualProperNouns) {
      collected.add(token);
    }
  }
  return collected;
}

/** 从生词表/词卡的读音列中提取规范化小写拼音词条。 */
export function extractVocabReadingTokens(reading: string): string[] {
  return (reading.normalize('NFC').match(TOKEN_SCAN_RE) ?? []).map((t) => t.toLowerCase());
}

/** 判断生词表或词汇页的一行是否明确为专有名词/姓氏词条（如「王 / Wáng / 一个姓氏」）。 */
export function isProperNounVocabRow(row: {
  term?: unknown;
  reading?: unknown;
  gloss?: unknown;
}): boolean {
  if (
    typeof row.term !== 'string' ||
    typeof row.reading !== 'string' ||
    typeof row.gloss !== 'string'
  ) {
    return false;
  }
  const term = row.term.trim();
  const gloss = row.gloss.trim();
  const readingLower = row.reading.trim().normalize('NFC').toLowerCase();
  if (!term || !readingLower || !gloss) return false;

  if (
    CHINESE_SURNAMES.has(readingLower) &&
    term !== '姓' &&
    /(?:姓氏?|surname|family\s+name)/i.test(gloss)
  ) {
    return true;
  }
  if (
    term !== '名字' &&
    term !== '名' &&
    /(?:人名|人物名?|专有名词|地名|国名|朝代名?|节日名?|proper\s+noun|given\s+name|character\s+name)/i.test(
      gloss,
    )
  ) {
    return true;
  }
  return false;
}

/** 格式化为简明、可执行的汉语拼音大小写错误提示（去重，最多列出前 6 项）。 */
export function formatPinyinCasingMessage(hits: readonly PinyinCasingHit[]): string {
  const seen = new Set<string>();
  const examples: string[] = [];
  for (const hit of hits) {
    const key = `${hit.token}->${hit.suggested}`;
    if (seen.has(key)) continue;
    seen.add(key);
    examples.push(`「${hit.token}」（应为「${hit.suggested}」）`);
    if (examples.length >= 6) break;
  }
  const suffix = seen.size > examples.length ? ' 等' : '';
  return `包含非专有名词的大写拼音 ${examples.join('、')}${suffix}；按 GB/T 16159，普通词、标题与句首拼音一律全小写（仅人名/地名等专有名词首字母大写）`;
}

/** 根据课程学科与语言分工判断本课是否整体处于汉语/拼音教学语境。 */
export function isChineseOrPinyinLesson(
  meta: { subject: string },
  language: {
    lessonPlan: string;
    slides: string;
    notes: string;
    terminology?: string | undefined;
  },
): boolean {
  if (/中文|汉语|语文|chinese|mandarin|\bhsk\b/i.test(meta.subject)) return true;
  const combined = [
    language.lessonPlan,
    language.slides,
    language.notes,
    language.terminology ?? '',
  ].join(' ');
  return /拼音|pinyin/i.test(combined);
}
