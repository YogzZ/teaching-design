# teaching-design

命令行工具：输入课题信息，生成教案（.docx）和配套 PPT（.pptx）。

流程：教案 JSON → 校验 → PPT 页计划 JSON → 套版式渲染。设计说明和开发约定见 [AGENTS.md](AGENTS.md)，实施计划见 [docs/PLAN.md](docs/PLAN.md)。

`reference/openmaic/` 收录了从 [OpenMAIC](https://github.com/THU-MAIC/OpenMAIC)（MIT）拷贝的教学方法、提示词和代码，仅作参考，说明见其中的 README。

## 使用

```
pnpm install              # 未全局安装 pnpm 时可用 npx pnpm@12.26.0 install
cp .env.example .env      # 填写模型地址、密钥、模型名
pnpm td all lesson.yml    # 一键：教案、Word、页计划、PPT，都在 out/<课题>/

# 或者分步：
pnpm td plan lesson.yml   # 生成 out/<课题>/lesson-plan.json
pnpm td check out/浮力/lesson-plan.json -m core-literacy
pnpm td docx out/浮力/lesson-plan.json    # 导出 Word：out/浮力/lesson-plan.docx
pnpm td deck out/浮力/lesson-plan.json    # 生成页计划：out/浮力/deck-plan.json
pnpm td pptx out/浮力/deck-plan.json      # 导出 PPT：out/浮力/deck.pptx

# 质量评测（见 eval/README.md）：
pnpm td eval --only injection-in-materials,hsk3-with-notes
```

`lesson.yml` 示例（`materials` 路径相对于 lesson.yml，目前只支持 .txt / .md）：

```yaml
title: 浮力
stage: 初中
grade: 八年级
subject: 物理
durationMinutes: 45 # 可省略，默认 45
textbook: 人教版八年级下册 第十章第1节 # 可省略，省略时教案不写教材版本
method: core-literacy # 可省略，默认 core-literacy
language: # 可省略；也可简写为单个字符串，例如 "中文授课"
  lessonPlan: 中文
  slides: 中文
  notes: 中文
  terminology: 学科英文术语按教材规范处理 # 可省略
learners: 已学过二力平衡和液体压强
requirements: 希望安排一个学生分组实验
materials:
  - notes.md
```

`td plan`、`td deck` 不会覆盖已有的 `lesson-plan.json`、`deck-plan.json`（可能有你手改的内容），需要重新生成时加 `--force`。`td docx`、`td pptx` 的产物是派生文件，直接覆盖。每轮模型原始输出保存在 `out/<课题>/attempts/<时间>/`。

修改后重跑：

- 改了 `lesson.yml`、资料或 `-m` 且教案未手改时，再运行 `td all` 会自动重新生成教案和页计划；若输入和教案都被改动过，`td all` 会停下来提示冲突，避免覆盖你的修改；
- 只改了 `lesson-plan.json` 后再运行 `td all`，会沿用教案并重新生成页计划和 PPT；
- 只改了 `deck-plan.json` 则不调用模型，只重新导出 PPT。

每步用的模型、方法、提示词版本记录在 `out/<课题>/run.json`。数学与理科公式支持行内 LaTeX（`$...$`），导出时自动转为 Word / PowerPoint 原生可编辑公式（OMML）；PPT 配图支持矢量 SVG 栅格化、AI 生图（`td images`）、Markdown 资料本地原图复用及虚线占位框降级，并提供 `pnpm td web` 本地轻量图形界面。

教学方法（`lesson.yml` 的 `method`，或命令行 `-m`）：

| id                             | 方法                     | 适合                       |
| ------------------------------ | ------------------------ | -------------------------- |
| `core-literacy`                | 核心素养教学设计         | 默认；真实情境、表现性任务 |
| `understanding-by-design`      | 理解本位设计（UbD）      | 大概念、基本问题、逆向设计 |
| `predict-observe-explain`      | 探究课（预测—观察—解释） | 理科现象探究、针对错误认识 |
| `zone-of-proximal-development` | 习题课（最近发展区）     | 练习课、复习课             |
| `feynman-learning`             | 费曼学习法               | 概念理解、让学生讲清楚     |

新增教学方法或 PPT 模板见 [docs/extending.md](docs/extending.md)。

Token 用量：`td plan`、`td deck`、`td all` 结束时显示每一步的输入、输出 token 和调用次数（含被退回重写的轮次）。每步合计写进 `out/<课题>/run.json`，每次调用另追加一行到当前目录的 `out/usage.jsonl`。厂商没有返回用量时显示"未知"。
