# 扩展指南

新增**教学方法**或 **PPT 模板**的接入清单（具体 schema 以代码为准；`tests/unit/prompts-contract.test.ts` 与 `tests/unit/eval-logic.test.ts` 会自动扫描并校验全部 `methods/*/` 与 `templates/*/` 目录）。

## 一、新增教学方法

在 `methods/<id>/` 下创建目录：

1. **`METHOD.md`（必填）**：结构见 [src/methods/load.ts](../src/methods/load.ts)，正文直接渲染进教案系统提示词的「教学方法」一节。
2. **`constraints.json`（可选）**：机器校验规则见 [src/schema/constraints.ts](../src/schema/constraints.ts) 与 [src/methods/constraints.ts](../src/methods/constraints.ts)。
3. **评测与样例**：
   - 在 [eval/rubric.md](../eval/rubric.md)「二、方法符合度（M）」下新增 `### M-简写 中文名称（<id>）` 与 `- **M-简写-1 条目标题**：说明文字`（解析规则见 [src/eval/rubric.ts](../src/eval/rubric.ts)）；
   - 在 `eval/cases/` 补充对应课题，并在 `tests/fixtures/methods/<id>.lesson-plan.json` 补充样例教案。

## 二、新增 PPT 模板

在 `templates/<id>/template.json` 创建模板定义（schema 与容量规则见 [src/schema/layout.ts](../src/schema/layout.ts) 与 [templates/default/template.json](../templates/default/template.json)），加入后通过 `td deck <lesson-plan.json> -t <id>` 或 `td all <lesson.yml> -t <id>` 使用。
