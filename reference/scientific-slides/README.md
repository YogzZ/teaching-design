# `scientific-slides` Skill 参考材料（只读）

- 来源：<https://github.com/K-Dense-AI/claude-scientific-skills/tree/main/skills/scientific-slides>
- 固定提交：`06ce43d059369d7e1d7c3dad9f9df57c120f9368`（2026-12-10 归档）
- 许可：MIT，见同目录 [LICENSE.md](LICENSE.md)。

这里的文件**只读、不参与构建、不被 import**。

## 归档文件

- `SKILL.md`：学术/理科幻灯片工作流与核心设计原则。
- `references/common_pitfalls.md`：内容、排版与节奏常见陷阱对照清单。
- `references/slide_design_principles.md`：单页一核心、字号层级、行宽与留白规范。
- `references/visual_review_workflow.md`：导出 PDF → 转图片 → 逐页视觉复核流程。
- `assets/powerpoint_design_guide.md`：PptxGenJS 与 python-pptx 模板填充工程指南。

## 核心工程范式

**高密信息降噪 + 数据保真 + 双路线（PptxGenJS / Beamer）+ 视觉审查**：针对数理化生高信息密度场景，强制“每页 3–4 条要点、每条 4–6 个英文词、40–50% 留白、正文字号 ≥ 18–24pt”，严格区分“图元定量数据不可由文生图重绘（必须保留原始资产或代码绘制）”与“概念插图”。

## 可借鉴机制

1. **常见陷阱清单式负向约束（`common_pitfalls.md`）**：把“问题表现 → 判定信号 → 修正动作”结构化写出，可用来对照优化本项目的 `deck-plan/system.md` 教学视觉规范。
2. **科学图表与概念配图的严格分工**：明确“定量数据/精确公式走原生可编辑文本或代码绘矢量图，概念示意图才走 AI 生图”，与本项目 `svg` vs `generate` 分流高度契合，可进一步强化对理科公式/坐标轴勿用 AI 生图的约束。
3. **无障碍与朗读顺序 / 讲稿分离**：强调“听众要么读字、要么听讲，不能两头抢注意力”，只放提示词级要点上屏，完整解释交给演讲者口述。

## 与本项目原则冲突、不可照搬的点

- **不照搬“整页 AI 生成 PNG 拼 PDF”工作流**：图片型幻灯片无法由一线老师在 PowerPoint/WPS 里改字、公式不可编辑、无讲稿备注支持。
- **不照搬模型手写 PptxGenJS 坐标**：`powerpoint_design_guide.md` 让模型直接算 `fitImage` 和 `x/y/w/h`，违反本项目“排版交给模板”原则。
