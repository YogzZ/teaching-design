# `marp-slides` Skill 参考材料（只读）

- 来源：<https://github.com/robonuggets/marp-slides>
- 固定提交：`7ef93e98bcc728d4c2f0a8ea83b0d1ed8982ceef`（2026-12-10 归档）
- 许可：MIT（见 [UPSTREAM_README.md](UPSTREAM_README.md) `## License`）。

这里的文件**只读、不参与构建、不被 import**。

## 归档文件

- `SKILL.md`：MARP 幻灯片语法、CSS 变量、SVG 图表与组件设计规则。
- `UPSTREAM_README.md`：上游仓库说明与 MIT 许可声明。
- `examples/marp_language.md`、`examples/marp_comparison.md`：2 份代表性示例（语言学习与对比展示，原文含 22 份）。

## 核心工程范式

**声明式 Markdown + CSS 主题变量 + 少样本示例驱动**：通过精简的 `SKILL.md` 声明组件原子（状态点、对比分栏、SVG 图表数学公式、每页最多 6 行），再要求模型生成前先读 2–3 份同风格高质量示例（few-shot）对齐节奏与留白。

## 可借鉴机制

1. **示例驱动对齐节奏**：`SKILL.md` 明确指出光给组件说明不够，读 2–3 份样例比堆砌几百行文字规则更能稳定输出密度与结构。这与本项目目前 `deck-plan/system.md` 纯文字约束、缺乏“1–2 页标准 JSON 样例”形成鲜明对比。
2. **明确写清溢出静默截断风险与行数硬上限**：在规则第 1、4 条直白写明“一页一个观点，溢出会被静默裁切；列表页最多 6 行”，提醒模型主动控制密度。
3. **轻量 SVG 视觉词汇**：用小体量内联 SVG（进度条、流程图、对比卡片）替代纯文字堆砌。

## 与本项目原则冲突、不可照搬的点

- **不照搬 Marp Markdown + 原始 HTML/CSS 混写**：Marp 导出可编辑 `.pptx` 依赖 LibreOffice（`--pptx-editable`），且模型混写 CSS 容易打破本项目“模型只填槽位、模板控制样式”的边界。
