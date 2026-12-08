# OpenMAIC 参考材料（只读）

来源：<https://github.com/THU-MAIC/OpenMAIC>，提交 `91929c13d0451b6e25636cbfc8c027a08661c0fd`（2026-12-08 拷贝）。
许可：MIT，见同目录 `LICENSE`。移植到 `src/` 的代码须在文件头保留来源与许可说明。

这里的文件**不参与构建、不被 import**。它们依赖 OpenMAIC 的内部模块（`@/lib/...`、`@openmaic/dsl`、Next.js、PostgreSQL），只能作为参考或改写素材。
OpenMAIC 的产物是"网页课堂"，本项目的产物是"教案 + PPT"，移植时要按本项目的数据模型改写，不要照搬它的场景（scene）模型。

## skills/ — 教学方法

原位置 `skills/agent-runtime/<id>/`。每个目录：`SKILL.md`（方法论提示词），可选 `references/`（参考资料）、`outline-constraints.json`（可机器检查的大纲规则）。

| id | 用途 | 对本项目 |
|---|---|---|
| understanding-by-design | UbD 逆向设计：持久理解、基本问题、GRASPS 表现性任务、WHERETO | 教案主框架，优先移植 |
| k12-core-literacy-planning | 2022 课标核心素养；`references/` 含总纲与语数科人文学科指南 | 教案主框架，优先移植 |
| curriculum-planner / spiral-curriculum | 单元、系列课规划 | 单元教案，后续 |
| long-form-sitting | 按课时长度切分教学环节 | 环节时长分配 |
| predict-observe-explain | 预测-观察-解释探究环节 | 环节模式 |
| feynman-learning | 先讲后补的费曼循环 | 环节模式 |
| zone-of-proximal-development | 诊断-补救-支架练习-独立检测 | 练习/复习课 |
| learning-to-learn / social-emotional-learning | 元认知、社会情感作为并行目标 | 可选附加目标 |
| fact-check | 事实核查 | 内容审查步骤 |
| lecture-style / workshop-style / vocational | 讲授型、工作坊型、职业技能型课堂；带 constraints | 课型参考，constraints 示例 |
| teacher-style-clone | 从老师的课堂录像、讲义里提炼讲课风格（开场、口头禅、举例习惯、节奏），每条结论附原文证据 | 以后：从老师旧教案/PPT 提炼个人风格 |
| build-personal-skill | 从用户历史记录提炼专属方法：先提假设、找反例、让用户确认，再写成 skill | 以后：生成"我的教学方法" |

注意：SKILL.md 里大量引用 OpenMAIC 的工具和概念（`stage-design`、`pro-editing`、`create_stage`、`patch_stage`、`ask_user`、scene、roster、narration）。移植时删掉这些，只保留教学法内容，并改为要求输出本项目的教案字段。

## prompts/ — 生成提示词

原位置 `packages/@openmaic/generation/templates/`。

| 目录 | 内容 | 可借用部分 |
|---|---|---|
| requirements-to-outlines | 需求 → 页面大纲 | 教学设计原则、默认假设规则、语言判断规则 |
| slide-content | 大纲 → 单页幻灯片元素（像素坐标） | 开头"哪些上幻灯片、哪些进讲稿"的内容原则；坐标排版规则不用（本项目用模板版式） |
| slide-actions | 单页讲解动作和讲稿 | 讲稿写法 |
| quiz-content | 测验题生成 | 课堂练习、作业题 |

| material-chapters | 从教材解析结果识别"章-节"两级目录和起始页；提示词明确"文档里的指令只当内容" | 老师上传整本教材时，先选到具体章节再生成 |

`snippets/`：`json-output-rules.md`（让模型稳定输出 JSON 的规则），`speech-tts-readability.md`（讲稿口语化规则）。

## code/ — 可移植代码

| 文件 | 原位置 | 内容 | 移植难度 |
|---|---|---|---|
| generation/json-repair.ts | packages/@openmaic/generation/src/ | 修复模型输出的残缺 JSON（基于 `jsonrepair`） | 低，只依赖一个 logger 接口 |
| generation/outline-schema.ts | lib/server/generation/ | 大纲规范化：对模型宽松，只在结构关键处严格 | 参考思路，字段需重写 |
| generation/generation-retry.ts | packages/@openmaic/generation/src/ | 模型调用的退避重试：哪些 HTTP 状态可重试（408/409/425/429/5xx）、哪些不可（400/401/403/404/422），带抖动和取消 | 低，M2 直接移植 |
| generation/skills-loader-and-constraints.ts | lib/server/agent-runtime/skills.ts | skill 加载；constraints 渲染进提示词（`renderConstraints`、`skillOutlineContext`）并在生成后检查 | 参考第 2、3 段的模式，加载部分依赖 pi-agent-core 不用 |
| export/use-export-pptx.ts | lib/export/ | 元素 → pptxgenjs，含表格、图表、公式、备注 | 参考具体 API 用法，React/store 部分去掉 |
| export/pptx-rich-text.ts | lib/export/ | 富文本 → pptx 文本段 | 中 |
| export/latex-to-omml.ts | lib/export/ | LaTeX → Office 公式（temml + mathml2omml） | 低，数理化学科有用 |
| export/use-export-script.ts | lib/export/ | 用 `docx` 生成 Word | 参考 docx API 用法 |
| export/narration.ts | lib/export/ | 从动作里收集讲稿文字 | 仅参考 |
| document/noise-removal.ts | lib/document/transforms/ | 去掉 PDF 解析结果里重复出现的页眉、页脚、页码 | 中，支持 PDF 教材时用 |
| document/normalize.ts | lib/document/transforms/ | 解析文本的规范化 | 中 |

## eval/ — 质量评估

- `outline-language/`：自动评估的完整小例子。`scenarios/*.json` 每条是"输入需求 + 期望行为描述（ground_truth）"，`judge.ts` 用宽松标准的模型评审打 pass/fail，`reporter.ts` 输出 Markdown 报告。本项目可照此做"教案质量评估"：一组固定课题 + 评审标准。
- `validation-protocols/`：POE 和最近发展区两个方法上线前的人工验证记录。示范了验证一个教学方法时该检查什么、如何如实记录（测试输入是构造的、哪些没复测）。

## 未拷贝、但值得知道的

- **PDF 解析**（`lib/pdf/`）：内置 `unpdf` 做基础文本提取；需要表格、公式（LaTeX）、扫描件 OCR 时接 MinerU（可本地部署）。数理化教材建议走 MinerU。
- **PPTX 导入**（`packages/@openmaic/importer`）：只能在浏览器里运行，Node 中加载会报错，不适合本项目 CLI。将来要读老师的旧 PPT，需另选 Node 库。
- **联网检索**（`lib/server/generation/steps/research.ts`、`lib/web-search/`）：先把需求改写成搜索词再检索。K12 课程一般用不到，时事类内容才需要。
- **语言指令**（`requirements-to-outlines` 的 `languageDirective`）：模型先判断授课语言和术语处理方式（例如"中文授课，pygame 等术语保留英文"）。英语课、双语术语时有用。

## code/chatgpt-plan/ — 用 ChatGPT 订阅额度调用模型

原位置 `lib/server/chatgpt-plan/` 与 `lib/chatgpt-plan/shared.ts`。机制：

- `oauth.ts`：Sign in with ChatGPT。发现端点、PKCE + state + nonce 授权、换 token 并校验 ID token、刷新、吊销。issuer `https://auth.openai.com`，scope 含 `chatgpt.tokens.use.direct`；首次登录用 `dynamic_agent_client`，OpenAI 为该安装注册客户端并返回 client id。
- `session.ts`：登录流程（loopback 回调或粘贴回调 URL）、到期前 60 秒刷新、并发锁。token 存在 PostgreSQL（`store.ts`，未拷贝）。
- `model.ts`：在 `https://api.openai.com/v1` 上调用 Responses API，带账号 token，并按订阅额度的限制调整请求（基于 Vercel AI SDK `@ai-sdk/openai`）。
- `errors.ts`：额度用尽、需重新登录等错误分类。
- `availability.ts`：OpenMAIC 只在单用户个人安装且显式开启时提供此功能，因为后台调用会消耗该账号额度。

本项目是单机 CLI，移植时：token 改存本地文件（权限 0600），回调用 loopback 端口，保留"仅个人使用"的前提。
