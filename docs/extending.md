# 扩展指南

本文档说明如何向项目中新增**教学方法**或 **PPT 模板**，以及对应的机器校验契约。

## 一、新增教学方法

目录结构：`methods/<id>/`（`<id>` 只能含小写字母、数字和 `-`）。

### 1. `METHOD.md`（必填）

文件顶部必须包含 YAML frontmatter（schema 见 `src/methods/load.ts`）：

```yaml
---
title: 方法中文名称
description: 一句话说明适用场景
source: 可选，注明出处
references:
  always:
    - common.md # 相对 references/ 的 .md 路径（小写字母、数字、-、/）
  bySubject:
    subjects/science.md: [物理, 化学, 生物, 科学] # 学科名包含任一关键词即加载（不区分大小写）
---
```

frontmatter 之后是方法论正文，直接写进教案生成系统提示词的“教学方法”一节。方法独有的规则写在这里，不要写进全局提示词。

### 2. `constraints.json`（可选）

可机器检查的结构规则（schema 见 `src/schema/constraints.ts`，规则检查与提示词渲染见 `src/methods/constraints.ts`）：

| 字段                      | 说明                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `phaseDurationSum`        | `{ "toleranceMinutes": N }`：各环节时长之和与课时的允许误差（分钟）                                                                   |
| `everyObjectiveAssessed`  | `true`：每个教学目标至少被一个环节的 `assessments` 引用                                                                               |
| `phaseCount`              | `{ "min"?: N, "max"?: N }`：环节数量范围                                                                                              |
| `firstPhaseKinds`         | 首个环节允许的类型，取值自 `lead-in`、`exploration`、`instruction`、`practice`、`application`、`assessment`、`summary`、`other`       |
| `lastPhaseKinds`          | 末个环节允许的类型                                                                                                                    |
| `requiredPhaseKinds`      | 这些类型的环节每种至少出现一次                                                                                                        |
| `requiredSections`        | 必须填写的教案可选分组：`authenticContext`、`performanceTask`、`bigIdeas`、`essentialQuestions`、`differentiation`、`teachingContent` |
| `forbiddenObjectiveWords` | 目标表述中不允许作为行为动词出现的词（如 `["了解", "掌握", "培养"]`）                                                                 |

### 3. 配套评测与测试

1. 在 `eval/rubric.md` 的「二、方法符合度（M）」下增加方法小节，**严格遵守解析正则**：
   - 小节标题：`### M-简写 中文名称（<id>）`
   - 评审条目：`- **M-简写-1 条目标题**：说明文字`
2. 在 `eval/cases/` 至少添加一个使用该方法的新课题（或更新现有课题），并运行 `pnpm test`（`tests/eval-cases.test.ts` 会自动校验 `rubric.md` 与 `expect.yml` 一致性）。
3. 建议在 `tests/fixtures/methods/` 放一份该方法的手写样例教案，并用 `td check <样例> -m <id>` 验证通过。

---

## 二、新增 PPT 模板

目录结构：`templates/<id>/template.json`（`<id>` 只能含小写字母、数字和 `-`，须与 JSON 内 `id` 字段一致）。

### 1. 顶层结构与主题色

schema 见 `src/schema/layout.ts`：

- `slide`: `{ width, height }`（单位：英寸，16:9 通常为 `13.333 × 7.5`）。
- `theme.colors`: 6 位十六进制 RGB 字符串（不带 `#`）。**必须包含以下 7 个键**（母版与渲染器直接引用）：
  `primary`、`accent`、`text`、`muted`、`light`、`white`、`line`。
- `firstLayout`（可选）：若指定，第一页必须使用该版式。

### 2. 版式（`layouts`）与槽位（`slots`）

- `master`: `'cover'`（深色底）或 `'content'`（白底带顶部栏与页码）。
- `objectivesOptional`: 封面等不要求绑定教学目标的版式设为 `true`。
- 槽位 `kind` 支持三种类型：
  - `text`：单段文本；设置 `"target": "notes"` 时不上屏而写入演讲者备注（此时不得配 `box`）；`box.style: "placeholder"` 会渲染虚线框并自动加 `"此处放置："` 前缀。
  - `list`：项目列表；可选 `minItems`、`numbered: true`（编号列表）、`bullet: false`（无符号列表，如选择题选项）。
  - `table`：表格；`columns` 定义列 id（camelCase 且不能重复）、列标题、`maxChars`、列宽比例 `width`。

### 3. 容量规则与自动校验

- 显示宽度（`displayWidth`）：汉字与全角标点算 `1`；ASCII、带声调拼音与 IPA 音标算 `0.5`；组合变音符算 `0`。
- `loadTemplate` 加载模板时会自动调用 `slotFitsBox` 校验每个槽位声明的 `maxChars` / `maxItemChars` / `maxRows` 是否装得进对应 `box`（按每行可用宽度的 75% 计算，并扣减内边距、`placeholder` 前缀和列表项目符号缩进）。
- 校验通过后，可通过 `td deck <lesson-plan.json> -t <id>` 或 `td all <lesson.yml> -t <id>` 使用新模板。
