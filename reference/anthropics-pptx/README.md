# Anthropic `pptx` Skill 参考材料（只读）

- 来源：<https://github.com/anthropics/skills/tree/main/skills/pptx>
- 固定提交：`c82f95bc9d46711013adb11f692bcd915f559ce0`（2026-12-10 归档）
- 许可：Apache-2.0，见同目录 [LICENSE.txt](LICENSE.txt)。

这里的文件**只读、不参与构建、不被 import**。

## 归档文件

- `SKILL.md`：创建/编辑/校验/视觉质检 `.pptx` 的完整操作规范。
- `scripts/office/validate.py`：OOXML 结构、关系与图表合法性校验脚本。
- `scripts/slide_text.py`：提取每页文本与演讲者备注做内容复核。

## 核心工程范式

**代码驱动 + 渲染后视觉闭环（Visual QA）**：用 `pptxgenjs` 生成或解包编辑 `.pptx` → 跑 `validate.py` 查 XML/图表缺陷 → 通过 LibreOffice (`soffice`) 转 PDF 再由 `pdftoppm` 转为逐页图片，由模型看图修复溢出/遮挡/排版不一致，**只重修并重渲染有问题页面**。

## 可借鉴机制

1. **PptxGenJS 避坑清单**：`pres.layout` 显式设置、`margin: 0` 对齐、列表用 `bullet: true` + `paraSpaceAfter`（禁止手写 `•`）、禁止 `#` 与 8 位 hex 颜色、不跨调用复用选项对象。
2. **结构化母版与按名填充**：先用 `defineSlideMaster()` 定义命名占位框与 `SchemeColor`，按 `placeholder` 名称填内容，避免散落坐标。
3. **字体度量与安全字号下限**：明确列出在 LibreOffice 下预览失真风险，设定正文字号下限（≥ 14pt）与 10% 冗余意识，到达下限则精简文字或拆页。
4. **结构 QA + 视觉 QA 检查清单**：区分“内容文本检查（`slide_text.py`）”与“逐页渲染看图检查（溢出、截断、行内单位/数字折行、同类页面标题高度漂移）”。
5. **局部分页修复思想**：第一轮允许存在少量视觉/溢出缺陷，质检后只修复并重渲染受影响的页面。

## 与本项目原则冲突、不可照搬的点

- **不照搬模型手写坐标与随意配色**：本项目遵循 `AGENTS.md` 原则 4（"排版交给模板，不交给模型"），模型不输出 `x/y/w/h`、字号或调色盘，必须使用 `templates/<id>/template.json`。
- **不照搬强制 LibreOffice 依赖**：本项目面向中小学教师本地轻量 CLI 运行，不能把重型 LibreOffice 设为必选前置条件；Visual QA 仅适合作为可选精修阶段。
