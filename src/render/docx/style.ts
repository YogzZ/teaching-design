/**
 * Word 教案的版面参数，集中放在这里，调整样式只改这个文件。
 * 字号单位是"半磅"（docx 的约定）：五号 = 10.5pt = 21，小四 = 12pt = 24，三号 = 16pt = 32。
 * 长度单位是 twip（1/20 磅）：1 厘米 ≈ 567 twip。
 */
export const DOCX_STYLE = {
  font: {
    body: { eastAsia: '宋体', ascii: 'Times New Roman', hAnsi: 'Times New Roman' },
    heading: { eastAsia: '黑体', ascii: 'Arial', hAnsi: 'Arial' },
  },
  size: {
    title: 36, // 小二
    heading: 28, // 四号
    subheading: 24, // 小四
    body: 24, // 小四
    table: 21, // 五号
  },
  /** 行距，240 = 单倍。 */
  lineSpacing: 300,
  /** 段落间距（twip）。 */
  paragraphAfter: 60,
  headingBefore: 240,
  headingAfter: 120,
  page: {
    /** A4 纵向（210mm × 297mm），宽度 11906 twip；上下 2.54 厘米、左右 2.2 厘米。 */
    width: 11906,
    margin: { top: 1440, bottom: 1440, left: 1247, right: 1247 },
  },
  table: {
    /** 表头底色。 */
    headerShading: 'D9E2F3',
    borderColor: '808080',
    /** 基本信息表：标签列与内容列交替，百分比。 */
    infoColumns: [15, 35, 15, 35],
    /** 教学过程表：环节、时长、教师活动、学生活动、设计意图，百分比。 */
    processColumns: [14, 8, 28, 28, 22],
    /** 生词表：词语、读音、释义、例句，百分比。 */
    vocabularyColumns: [16, 18, 26, 40],
  },
  /** 列表项前缀。 */
  bullet: '•',
} as const;
