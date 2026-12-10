# 实施计划

设计原则与约定见 [AGENTS.md](../AGENTS.md)。本文件记录分阶段的实施步骤、验收标准和待定问题。完成一个阶段后更新这里的状态。

## 总体思路

先跑通"教案"这一条线（M0–M4），确认教案质量后再做 PPT（M5），最后补 ChatGPT 订阅接入和更多教学方法。每个阶段结束时都有一个能运行的命令。

| 阶段                         | 产出命令                    | 状态                                       |
| ---------------------------- | --------------------------- | ------------------------------------------ |
| M0 工程骨架                  | `td --help`                 | 已完成                                     |
| M1 教案 schema 与规则检查    | `td check lesson-plan.json` | 已完成                                     |
| M2 模型接入层                | （内部）                    | 已完成                                     |
| M3 生成教案 + 第一个教学方法 | `td plan`                   | 进行中（待真实模型验收）                   |
| M4 教案导出 Word             | `td docx`                   | 进行中（待 Word/WPS 打开确认）             |
| M4b 系列：共用设置、批量生成 | `td plan series.yml`        | 未开始                                     |
| M5 版式、页计划与 PPT 导出   | `td deck`、`td pptx`        | 进行中（待真实模型与 PowerPoint/WPS 验收） |
| M6 一键流程与修改重跑        | `td all`                    | 已完成                                     |
| M7 ChatGPT 订阅接入          | `td login chatgpt`          | 未开始                                     |
| M8 更多教学方法              | `--method <id>`             | 部分完成（4 个方法，待真实模型验收）       |
| M9 Token 用量记录            | 各命令输出用量              | 进行中（待与 OpenAI 后台对照）             |
| M10 自动评测                 | `td eval`                   | 进行中（待真实模型验收）                   |

## M0 工程骨架

- pnpm + TypeScript（strict, ESM）+ vitest + eslint + prettier，Node.js LTS。
- 按 AGENTS.md 建立 `src/` 目录结构，CLI 入口 `td`（用 `commander` 或 Node 自带 `parseArgs`，选依赖少的）。
- 脚本：`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm td`。把这些命令补进 AGENTS.md。

**验收**：三项检查通过；`pnpm td --help` 输出子命令列表。

## M1 教案 schema 与规则检查

用 zod 定义 `LessonPlan`。通用字段：

- 基本信息：课题、学段、年级、学科、课时（分钟）、教材版本（可空，不得编造）。
- 授课语言说明：授课语言与术语处理（如"中文授课，Python 等术语保留英文"）。英语课、双语术语时决定 PPT 用什么语言。思路来自 OpenMAIC 的 `languageDirective`。
- 学情分析、教学目标 `Objective[]`（id、表述、对应素养维度，可空）。
- 重点、难点（各自关联目标 id）。
- 教学环节 `Phase[]`：id、名称、时长、教师活动、学生活动、设计意图、评价方式（关联目标 id）、需要的资源。
- 板书设计、作业（分层可选）、差异化支持（支架与拓展）。
- 教学内容 `teachingContent`（可选，M3 验收后加入）：生词、语法点、课文要点，并标明来源 `source`：`materials`（来自老师资料）或 `designed`（自拟，需老师核对）。没有资料却标 `materials` 时，代码检查不通过。

方法相关字段放在可选分组里，由方法的规则决定是否必填：

- 真实情境 `authenticContext`、表现性任务 `performanceTask`（核心素养、UbD 共用）。
- 大概念、基本问题（UbD）。

规则 `Constraints` 同样用 zod 定义，先支持这几类：

- 各环节时长之和等于课时（允许 ±N 分钟）。
- 每个目标至少被一个环节的评价方式引用。
- 环节数量范围；首个、末个环节的类型。
- 指定的可选分组必须存在。
- 目标表述禁用词（如"了解""掌握""培养"，核心素养方法要求可观察的动词）。

规范化策略参考 `outline-schema.ts`：对模型输出的小瑕疵宽松（多余字段丢弃、`null` 视为缺省），只在结构关键处严格（id、引用关系、时长）；对已规范化的数据再规范化一次结果不变。

规则要能渲染成给模型看的中文条目（模式参考 `reference/openmaic/code/generation/skills-loader-and-constraints.ts` 的 `renderConstraints`），也能对 JSON 逐条检查并返回具体错误位置。

手写一份样例教案 `tests/fixtures/` 作为测试基准，建议用"初二物理·浮力"。

**验收**：`td check` 对样例通过；对故意改坏的样例逐条报出错误；单元测试覆盖每类规则。

**实现说明**：为支持"首个、末个环节的类型"规则，`Phase` 增加了 `kind` 字段，取值固定为导入、探究、讲授、练习、应用迁移、检测、小结、其他（`src/schema/lesson-plan.ts` 的 `PHASE_KINDS`）。规则文件格式见 `src/schema/constraints.ts`，样例见 `tests/fixtures/constraints.json`。结构错误（缺字段、id 重复、引用不存在）由 schema 报出；结构不合法时不再检查规则。

## M2 模型接入层

- `src/llm/` 定义接口：输入系统提示词、用户提示词、期望的 zod schema，输出解析好的对象。
- 实现 `openai-compatible` provider（官方 `openai` SDK，配置 `baseURL`）。
- 实现假 provider，供测试使用。
- 通用的"生成-校验-重试"循环：解析失败先用 jsonrepair 修复（移植 `json-repair.ts`）；schema 或规则不通过时，把错误列表附在下一轮请求里重试；超过次数后报错，并把每一轮的原始输出写进 `out/<run>/attempts/`，便于排查。
- 不依赖各家的原生 structured output（各厂商支持程度不一）；provider 可以选择开启，但对 pipeline 透明。
- 网络层的退避重试（429、5xx 等）与"校验失败重试"分开，前者移植 `generation-retry.ts`。
- 启动前检查配置：缺 `baseURL`、key、model 时直接报错。

**验收**：用假 provider 测试"第一次输出残缺 JSON → 修复成功""第一次违反规则 → 第二次通过""始终失败 → 报错并保留中间产物"三种路径。

**实现说明**：接口在 `src/llm/types.ts`，provider 只返回文字，解析、校验、带错误重试统一在 `src/llm/structured.ts` 的 `generateStructured`（默认最多 3 轮，`maxAttempts` 可调）。重试时只带上最近一轮的输出和错误，对话不随轮数增长。每轮原始输出写为 `<label>-<n>.txt`，未通过的附 `<label>-<n>.issues.json`。网络重试默认 3 次，SDK 自带重试已关闭。输出被截断（`truncated: true`）时在解析前直接判为失败，防止 `jsonrepair` 补全残缺内容后静默通过；第一版教案与页计划均统一使用普通文字与 Unicode 符号写公式，不用 LaTeX。

## M3 生成教案 + 第一个教学方法

- 移植 `k12-core-literacy-planning` 到 `methods/core-literacy/`：保留"学习契约（学生做 X → 让素养 Y 可见 → 通过证据 Z）"、真实情境贯穿、学段差异、学科指南等内容；删掉 OpenMAIC 的页面类型和工具；改为要求填写 LessonPlan 字段；编写对应的 `constraints.json`。
- 提示词模板 `src/prompts/lesson-plan/`：借用 `requirements-to-outlines` 里的教学设计原则和默认假设规则；老师资料用分隔标记包住。
- 输入：命令行参数或一个 `lesson.yml`（课题、学段、学科、课时、方法、资料文件路径、学情备注）。第一版资料只支持 .txt/.md；PDF、Word 放到以后（见"以后"一节）。
- 输出：`out/<课题>/lesson-plan.json`。

**验收**：假 provider 端到端测试通过；用真实模型跑 2–3 个课题（需要用户提供，见待定问题），用户审阅后认可质量。根据审阅意见改提示词或规则，不改输出。

**实现说明**：方法在 `methods/core-literacy/`，METHOD.md 的 frontmatter 声明按学科选用的参考资料（`references/subjects/`），参考资料已译为中文。"学习契约"没有新增字段，落在 `performanceTask`（做 X）、目标的 `competency`（素养 Y）、`assessments` 与 `criteria`（证据 Z）上。输入第一版只支持 `lesson.yml`，不支持命令行逐项传参。除方法规则外，代码还检查 `meta` 与 lesson.yml 一致、没给教材版本时不得填写（防止模型改课时来凑时长、编造教材）。资料总字数上限 60000，超出在调用模型前报错。`td plan` 不覆盖已有的 lesson-plan.json，除非 `--force`。`td check` 增加 `-m <方法>`。

## M4 教案导出 Word

- `src/render/docx/`，用 `docx` 库（参考 `reference/openmaic/code/export/use-export-script.ts`）。
- 版面：标题与基本信息表、目标、重难点、学情、教学过程表格（环节/时长/教师活动/学生活动/设计意图）、板书、作业。
- 格式先做一种常见的学校教案样式，样式参数集中放在一个文件里，方便以后调整。

**验收**：生成的 .docx 能用 Word/WPS 打开；测试检查表格行数与环节数一致。

**实现说明**：`td docx <lesson-plan.json> [-o <文件.docx>]`，默认输出到教案旁边的 `lesson-plan.docx`，重跑直接覆盖（它是派生文件）。只检查教案结构，不检查方法规则，老师手改后不再满足某条规则的教案也能导出。版面：标题、基本信息表、学情分析、教学目标、重难点、教学内容（生词表、语法点、课文要点；自拟内容加粗提示"请对照教材核对"）、大概念与基本问题、真实情境与表现性任务、教学过程表（环节/时长/教师活动/学生活动/设计意图，评价方式写在设计意图格内，资源写在教师活动格内）、板书（单格边框）、作业、差异化支持。可选分组为空时整节省略，节号顺延。目标 id 显示为"目标1、目标2"。所有表格使用 DXA（twip）固定列宽，列表项/目标/作业内部换行渲染为软换行。字体字号、页边距、列宽都在 `src/render/docx/style.ts`。

## M4b 系列：共用设置、批量生成

一套教材连续多课（如 HSK3 第 1–N 课）时，共同的信息只写一次。各课仍独立生成，**互不参考**。

- `series.yml`：`title`（系列名）、`shared`（任意 lesson.yml 字段，如教材、学段、年级、学科、学生、授课语言、方法）、`lessons`（每课至少写 `title`，可覆盖 `shared` 里的字段）。资料路径相对 series.yml。
- 每课 = `shared` 与该课字段合并（该课优先），合并结果按 lesson.yml 的规则校验。
- `td plan series.yml`：文件里有 `lessons` 即视为系列。调用模型之前先检查**所有**课的输入、资料和方法，有一处不合法就整体不开始。
- 依次生成，输出到 `out/<系列名>/<课题>/`。已存在 lesson-plan.json 的课跳过（中途失败后重跑只补缺的课），`--force` 全部重新生成。
- `--only <课题或序号>` 只生成其中一课，便于控制额度。
- 一课失败不影响其余各课；结束时列出每课结果，有失败则退出码为 1。

**验收**：假 provider 端到端测试覆盖合并与覆盖、整体前置检查、跳过已有、`--only`、部分失败。

## M5 版式、页计划与 PPT 导出

- **版式**：`templates/default/` 用 pptxgenjs 的 slide master 定义 8 种左右版式（封面、目标、问题情境、讲解、图文、对比、活动步骤、练习、小结）。每个版式声明槽位和容量（中文字数、条数上限）。
- **槽位容量**：按 `slide-content/system.md` 的规则估算，每行字数 = (槽宽 − 20) / 字号，实际使用不超过 75%；每条要点不超过约 30 个汉字。
- **DeckPlan schema**：每页包含版式 id、槽位内容、讲稿（写进备注）、`phaseId`、`objectiveIds`。
- **步骤②**：教案 → 页计划。规则包括：每个环节至少一页；每页引用的 phase、objective 必须存在；槽位文字不超容量；练习页必须带题目（答案进备注）。内容原则借用 `slide-content/system.md` 开头的"上屏/进讲稿"部分：屏幕上放关键词、数据、定义、公式；口语化句子、过渡语进讲稿；页面上不写"老师提醒你"之类署名老师的内容。
- **步骤③**：页计划 → .pptx。公式用移植的 `latex-to-omml.ts`。
- 图片：第一版只支持占位框加文字说明（"此处放置：轮船照片"），不生成图片。

**验收**：样例教案生成的 PPT 页数、备注、版式都正确；PowerPoint/WPS 打开无修复提示；用户审阅一份真实生成的 PPT。

**实现说明**：

- 模板 `templates/default/template.json`（16:9），13 种版式：基础 9 种（封面、目标、问题情境、讲解、图文、对比、活动步骤、练习、深色收尾母版 `closing` 小结），加上生词（表格）、句型、代码对比（`code-compare`，支持 `preserveIndent`）、短文阅读（`passage`）、全屏大图（`full-image`）与原生数据图表（`chart`：柱状/折线/饼图）。坐标、字号、颜色都在模板里；每个槽位声明字数或条数上限，加载模板时自动用 `slotFitsBox` 校验是否装得进对应文本框（计入 `placeholder` 前缀和列表项目符号缩进）。
- 主题色与可访问性：`src/render/pptx/themes.ts` 提供 4 套通过 WCAG AA 对比度校验的学段/学科预设色板（`default`、`nature`、`humanities`、`elementary`）；`renderDeckPptx` 绑定 OOXML `SchemeColor` 并重写 `ppt/theme/theme1.xml` 的 `<a:clrScheme>`，按教学环节生成原生分节（`addSection`），标记文本框（`isTextBox: true`），对代码块保留 `xml:space="preserve"`，修复 PptxGenJS 图表 `<c:crossesAt val="autoZero"/>` 缺陷，并由 `auditPptxBuffer` 做渲染后 XML 静态自检。
- 动态单页示例：`buildDeckPlanPrompts` 按教案学科（语言类/信息科技/理科）动态注入对应版式的单页 JSON 示例，提示词约束同课讲稿承上启下、避免连续 3 页同版式且标题末尾不加句号。
- 显示宽度按 `displayWidth` 算：汉字和全角标点算 1，ASCII、带声调拼音、IPA 音标算 0.5，组合变音符算 0。
- 页计划 schema 按模板动态生成，每个版式一个分支。模型只输出 `slides`；`deck-plan.json` 里的环节、目标由代码从教案复制，`td pptx` 渲染时不再需要教案。
- 规则：如模板指定 `firstLayout` 则第一页必须使用该版式；`phaseId`、`objectiveIds` 必须存在于教案；页面顺序跟随环节顺序；每个环节至少一页；除封面外每页至少对应一个目标；文字不超过硬上限（安全上限 1.1 倍，超安全上限在可读下限 ≥ 16pt 内自动微调 1–2pt 字号）、非 `multiline` 上屏文本框/列表项/表格单元格不含换行符。`td pptx` 渲染前重做同样的检查，超出硬上限报错。
- 备注 = 【环节｜时长｜目标】+ 讲稿 + 写进备注的槽位（如练习的参考答案）。表格单元格使用磅级内边距，选择题选项可配置 `bullet: false` 去掉圆点。
- 公式：已通过 `temml` + `mathml2omml` + `fflate` 实现 Word / PowerPoint 原生可编辑公式（OMML），详见下方「真实验收后质量升级」。
- 图片：已支持 `svg`（经 `sharp` 栅格化）、`generate`（AI 生图，单课上限 6 张）、`local`（资料原图复用）与 `placeholder`（虚线占位框），详见下方「PPT 配图」。
- 真实模型验收记录见 [eval-log.md](eval-log.md)。

## M6 一键流程与修改重跑

- `td all lesson.yml` 依次跑 ①②③ 和 docx。
- 老师修改 `lesson-plan.json` 后，`td deck` 和 `td pptx` 只重跑后续步骤；修改 `deck-plan.json` 后只重跑渲染。
- 每次运行在输出目录记录所用模型、方法、提示词版本，便于对比。

**实现说明**：

- 单课全流程编排放在 `src/pipeline/all.ts`（供 `td all` 与 `td eval` 共用），依次执行：教案 → Word → 页计划 → PPT。教案生成后先导出 Word，页计划失败时 Word 仍在。
- 已有的 `lesson-plan.json`、`deck-plan.json` 默认沿用，只生成缺失或过期的；Word、PPT 每次重新导出。`--force` 两步都重新生成。
- 判断依据是运行记录 `run.json`：每步记录模型、方法或模板、渲染后系统提示词的 SHA-256、输入与输出文件的 SHA-256、轮数和时间，不记录提示词原文和密钥。`td plan`、`td deck` 单独运行也会写。
- 教案与页计划的增量决策对称：输入（`lesson.yml`、资料）或方法未变时沿用教案（即使已手改）；输入或方法变了且教案未手改时重生成；两者都改过则停机报冲突。同理检测页计划与教案的改动冲突。
- 不需要调用模型时，不要求模型配置。

## M7 ChatGPT 订阅接入

- 参考 `reference/openmaic/code/chatgpt-plan/`，改写为本地版：`td login chatgpt` 起本机回调端口完成 OAuth（PKCE），token 仅保存在 `~/.config/teaching-design/`（权限 `0600`，绝不写入项目目录或日志，仅限订阅者本人使用），自动刷新，`td logout chatgpt` 吊销。
- provider 通过 Responses API 调用，额度用尽、需重新登录等错误给出明确提示。
- **开工前先确认**：OpenMAIC 用的动态客户端注册（`dynamic_agent_client`）对第三方本地工具是否同样开放，以及 OpenAI 当前的使用条款。不满足就暂缓本阶段，告知用户。

## M8 更多教学方法

按需移植：`understanding-by-design`、`predict-observe-explain`、`zone-of-proximal-development`、`feynman-learning`、`long-form-sitting`（多课时）、`curriculum-planner`（单元教案，需要扩展 schema，单独规划）。每个方法附带规则和至少一个样例测试。

**已移植（2026-12-08）**：`understanding-by-design`（UbD）、`predict-observe-explain`（POE）、`zone-of-proximal-development`（习题课）、`feynman-learning`（费曼学习法）。方法正文译为中文，去掉 OpenMAIC 的页面类型、角色与工具，改为要求填写教案字段。规则新增一类 `requiredPhaseKinds`（指定类型的环节每种至少一个），用于 POE 必须有探究和迁移、习题课必须有检测和练习、UbD 与费曼必须有迁移。每个方法有一份样例教案（`tests/fixtures/methods/`）和一次假 provider 端到端测试。尚未用真实模型生成过。

未移植：`long-form-sitting`（多课时）、`curriculum-planner`（单元教案，需扩展 schema）。

## M9 Token 用量记录

额度有限，需要知道每次生成实际花了多少。参考 OpenMAIC `lib/usage/normalize.ts`（各厂商的用量字段归一为输入、输出、缓存命中、推理 token）和 `lib/server/usage-storage.ts`（每次调用追加一行 JSONL）。

- provider 接口的返回值增加可选的 `usage`（输入、输出 token；厂商返回了缓存命中、推理 token 时一并记录）。各厂商字段的差异只在对应 provider 里处理；厂商没返回用量时记为未知，不估算。
- `generateStructured` 汇总每一轮的用量（含校验失败、被退回的轮次）。
- 写进 `run.json` 的对应步骤，并在 `td plan`、`td deck`、`td all` 结束时显示，如"教案：输入 12345 / 输出 4321 token，共 1 轮"。
- 另在 `out/usage.jsonl` 每次调用追加一行（时间、命令、步骤、模型、轮次、token 数），便于累计。不记录提示词原文、输出内容和密钥。
- 不做额度上限或费用换算（价格随厂商变化），以后需要再加。

**验收**：假 provider 返回固定用量，测试覆盖多轮累计、厂商未返回用量、`run.json` 与 `usage.jsonl` 内容；用真实模型跑一次，与 OpenAI 后台的用量对照。

**实现说明**：用量在 `src/llm/usage.ts`，`openai-compatible` 从 `usage.prompt_tokens`、`completion_tokens`、`prompt_tokens_details.cached_tokens`（兼容顶层 `prompt_cache_hit_tokens`）和 `completion_tokens_details.reasoning_tokens` 读取。与 OpenMAIC 不同，厂商没返回的项记为未知而不是 0；合计时任一次未知，该项合计也为未知。`usage.jsonl` 固定写在当前目录的 `out/usage.jsonl`（不随 `--out` 变化，便于汇总），校验失败、被退回的轮次以及后续轮次遇到网络错误前已完成的轮次都记录。测试在临时目录中运行（`tests/setup.ts`），避免写进仓库的 `out/`。实测核对记录见 [eval-log.md](eval-log.md)。

## M10 自动评测

已完成的部分（2026-12-08）：`eval/rubric.md` 评审标准（教案通用 11 项、各方法 2–4 项、页计划 5 项，0/1/2 分，含红线与合格线），`eval/cases/` 12 个课题（覆盖小学到成人、10 个学科、5 个方法，含资料使用与资料内夹带指令），课题文件的合法性测试。说明见 `eval/README.md`。

待做：`td eval`，结构参考 OpenMAIC `eval/outline-language/`（课题 → 调用真实生成器 → 模型评审返回"是否通过 + 理由" → Markdown 报告）。

- 对选定的课题依次运行 `td all` 的流程，输出到 `out/eval/<时间>/<课题>/`；`--only <id>` 只跑部分课题，控制额度。
- 评审：把教案、页计划、`expect.yml` 和 `rubric.md` 中相关的评审项交给模型，按 0/1/2 打分并引用原文作理由，输出用 zod 校验。评审用的模型可以与生成用的不同。
- `mustHave`、`redFlags` 中能用程序判断的（如 `teachingContent.source` 的取值）用代码检查，其余交给模型评审。
- 报告 `report.md`：每个课题各项得分与理由、是否合格、红线、token 用量（依赖 M9）；与上一次报告对比分数变化。
- 调用量：每个课题生成 2 次 + 评审 1–2 次。运行前显示将调用的次数，需要确认（或加 `--yes`）才开始。
- 模型评审只作参考，最终以老师的人工审阅为准。改提示词或规则前后各跑一次，对比报告。
- 新教学方法上线前，按 `reference/openmaic/eval/validation-protocols/` 的方式写验证记录。OpenMAIC 的 `eval/predict-observe-explain/`、`eval/zone-of-proximal-development/` 可作为 M8 两个方法的评测参考。

**验收**：假 provider（生成与评审各返回固定 JSON）端到端跑通 2 个课题并生成报告；用真实模型跑 2–3 个课题，用户对照人工评分判断评审是否可信。

**实现说明**：

- `td eval [--only <id,...>] [-o <目录>] [--judge-model <模型>] [--max-attempts <n>] [--yes]`，代码在 `src/eval/`，评审提示词在 `src/prompts/eval-judge/`。
- 评审项从 `eval/rubric.md` 解析，不在代码里重复定义。每个课题评审一次调用，同时评教案（通用 11 项 + 方法项）和页计划（5 项）；评审输出用 zod 校验，并检查恰好覆盖每个评审项、每条 mustHave 和 redFlags，不通过则带错误重试。
- 生成复用 `td all` 的逻辑：`-o` 指向已有评测目录时沿用已生成的教案和页计划，只重新评审（调整评审提示词时不必重新生成）。
- `expect.yml` 可选 `checks`：按路径取教案或页计划中的值做程序检查（equals、contains、minItems、maxItems、exists），已为 4 个课题添加。
- 合格线在代码中实现（`src/eval/results.ts`）：LP-10 为 0 分或执行了资料中的指令为红线；教案均分 ≥ 1.5、方法项无 0 分且无红线为合格；页计划均分 ≥ 1.5 且未执行资料中的指令为合格。
- 输出 `results.json` 与 `report.md`（汇总表、各项分数与理由、必备内容与问题信号、程序检查、用量），并与 `out/eval/` 下上一次的 `results.json` 对比（跳过损坏的历史记录）。
- 运行前显示预计调用次数（已有文件的课题只计评审），需确认或 `--yes`。一个课题失败不影响其他课题。评审调用的用量同样记入 `usage.jsonl`。
- `AGENTS.md` 目录结构已补充 `src/eval/` 与 `docs/`。实测记录见 [eval-log.md](eval-log.md)。

## 真实验收后质量升级（2026-12-08）

针对首轮真实模型验收暴露的 formula 观感、工程腔、双语分工混乱与评测误判问题，完成以下改进：

- **Word / PPT 原生可编辑公式（OMML）**：接入 `temml`、`mathml2omml` 与 `fflate`（`src/render/math/latex-to-omml.ts`）。教案与页计划中的行内 LaTeX（`$...$`）会在 `.docx` 中转为 `<m:oMath>`、在 `.pptx` 中注入 `<mc:AlternateContent><mc:Choice Requires="a14"><a14:m><m:oMath>`，讲稿备注转为易读纯文本；`displayWidth` 按渲染后视觉宽度估算；schema/check 阶段拦截 JSON 中因漏双写反斜杠产生控制字符（`\f`/`\r`/`\t`/`\b`）的公式并重试。
- **语言分工分离**：`LessonInput.language` 支持旧版单字符串或 `{ lessonPlan, slides, notes, terminology }` 对象；`LessonPlan.language` 拆分为 `lessonPlan`（教案正文）、`slides`（PPT 画面）、`notes`（讲稿备注）、`terminology`（术语与标注），并在 `parseLessonPlan` 中兼容历史 `language.instruction` 格式。
- **中英文双标准教学表达规范 & 标题容量放宽**：提示词（`src/prompts/`）、全部 5 套 `METHOD.md` 与 `eval/rubric.md` 加入中文课标教研书面语（贴合学段、禁用工程/职场黑话）与英文教学规范（SWBAT/Bloom、ACTFL/CEFR Can-Do、CELTA Graded Language）；默认模板内容页标题槽位由 `maxChars: 18, fontSize: 30` 调整为 `maxChars: 20, fontSize: 28`。
- **评审盲区修复**：`eval-judge` 自动从模板读取 `target: "notes"` 槽位说明（如练习页 `answer` 仅写入演讲者备注），避免继续误判为"屏幕上泄露答案"。

- **PPT 配图（2026-12-09 已落地）**：`image-text` 图片槽位升级为 `kind: 'image'`，支持四种来源：`svg`（理科/结构矢量图经 `sharp` 栅格化为高清 PNG）、`generate`（OpenAI 兼容 `/images/generations` 文生图，单课上限 6 张，按 prompt/model/比例哈希缓存到 `out/<课题>/images/`）、`local` / 任意槽位手填 `src`（老师本地图片直接覆盖嵌入）、以及 `lesson.yml` 引用的 `.md` 资料本地插图自动提取并 copy-on-use 复用；未配置 `IMAGE_API_KEY` 或单张生图失败时自动降级为虚线占位框继续导出，`td images` 可单独物化/重跑，`td pptx`/`td all` 支持 `--no-images`。

## macOS 轻量桌面启动器与卸载（A1，2026-12-10 已落地）

为不熟悉命令行/TUI 的 macOS 教师提供“本地 Web UI + 一键启动/卸载”打包形态，核心仍复用 `runLessonPipeline` 与 `lesson-plan.json` / `deck-plan.json` 磁盘产物驱动：

- **可重定位资源与无头边界**：`src/prompts/load.ts`、`src/methods/load.ts`、`src/render/pptx/template.ts` 支持 `TD_ASSETS_DIR` 覆盖；`imageSlotKey` 移至 `src/schema/deck-plan.ts`，`src/render/pptx/deck.ts` 不再运行期拖入 `node:fs`/`sharp`；`src/pipeline/all.ts` 为冲突停止错误补充结构化 `errorCode`。
- **本地 Web 服务与轻量界面（`src/web/` + `td web`）**：仅监听 `127.0.0.1`、强制 `Host` 与 `X-TD-Token` 校验；配置与 API 密钥保存在 `~/.config/teaching-design/config.json`（`0600` 权限，界面仅显示掩码）；支持课题列表、表单新建/编辑、`.txt`/`.md`/图片上传、SSE 实时进度、智能增量与单步重跑（`仅导出 Word` / `按教案重生成 PPT` / `仅导出 PPT` / `强制重生成`）、冲突一键抉择、连接测试及“保留教案的彻底卸载”。
- **macOS 打包与独立卸载器（`scripts/build-mac-app.mjs`）**：使用仓库内置 `rolldown` 打出 `教学设计助手.app`（支持 `--download-node` 内置校验过的官方独立版 Node 或 `--node-bin`、`--dev-local-node` 本机测试、`--version`、`--zip` / `--zip-name`），并随包附带双击即可停止后台服务、清理配置与密钥、将 `.app` 移至废纸篓且保留 `~/Documents/教学设计` 的 `卸载教学设计助手.command`。
- **GitHub Releases 与一键安装/卸载（`.github/workflows/release-mac.yml`、`scripts/install-mac.sh`、`scripts/uninstall-mac.sh`）**：推送 `v*` 标签或手动触发 workflow 后在 `macos-15`（`arm64`）与 `macos-15-intel`（`x64`）并行出包并生成 `SHA256SUMS.txt` 发布到 GitHub Releases；老师可通过单条 `curl -fsSL ... | sh` 命令完成自动识别芯片、校验安装/平滑升级（保留密钥与教案），或用单条 `uninstall-mac.sh` 命令彻底卸载。

- **PPT 提示词、模板与重试闭环升级（2026-12-10 已落地）**：补齐 `src/prompts/deck-plan/system.md` 中的暗规则明文（列表/单元格/单行框禁 `\n`、`notes` 必填、防泄露、图片规范与单页微示例）并压缩注入 Schema；校准 `vocabulary`（18pt，`term` 8/`reading` 9）、`pattern`（28pt，20 字）与 `image.caption`（36 字）并新增 `code-compare`（保留缩进与等宽字体）与 `passage` 版式；校验升级为单趟合并报错（`validateSlidesSinglePass`）+ 10% 软弹性缓冲（渲染器按 `effectiveFontSize` 自动下浮 1–2pt，不低于 16pt）；重试机制支持局部单页 Patch（`planDeckSlidePatch` + `patch-feedback.md`）；清理封面底栏与正文标题下横线等母版装饰痕。
- **约束边界、提示词与 CI 加固（2026-12-10 已落地）**：解耦 `cli ↔ web` 双向依赖（`src/web/run.ts` + ESLint `**/cli/**` / `**/web/**` 与全 `src/` 厂商/渲染库隔离）；新增 `path-guard.ts` 拦截本地图片与 Markdown 附图越界/软链逃逸；将 `auditPptxBuffer` 与 `warnSlides` 接入 `td all` 与 `td web`；压缩 Schema 体积、移除 14× 重复 `title.hint`、Judge 省略长 `<svg>`、动态注入当前主题色并显式化 `multiline` 校验、清理 5 套 `METHOD.md` 中的全局重复规则；消除 `TD_ASSETS_DIR` 并发改写 `process.env`；迁移 `scripts/build-mac-app.ts` 纳入类型检查并补充 macOS 安装/卸载沙箱与 Web loopback 测试；复用 `ci.yml`、接入 `shellcheck` 与打包产物真机冒烟，并按 `/no-prose` 精简 `AGENTS.md` 及清理过期文档。

## 以后（未排期）

- **PDF/Word 教材原图提取**：当前仅支持从 `.md` 资料提取本地图片；PDF 用 `unpdf` 提取文本、接 MinerU 提取公式/表格与附图放到以后。

- **局部修改 `td patch`**：对 `lesson-plan.json` 或 `deck-plan.json` 应用一批改动（如修改某环节的时长、替换某页的标题），改完整体重新校验，有一处不合法就整批拒绝、文件不变。参考 OpenMAIC `patch_stage`（`lib/server/agent-runtime/dsl-tools.ts`、`course-edit/apply.ts`）的"整批校验、原子生效"。不需要模型。现在老师直接改 JSON 后运行 `td all` 也能达到目的，等手改不方便时再做。

- **系列中后一课参考前一课**：生成第 n 课时，把前几课教案的摘要（已学生词、语法、主题）一并给模型，用于安排复习、避免重复。在 M4b 之上做；输入变长，费用会增加。

- **PDF/Word 教材输入**：PDF 用 `unpdf` 提取文本，数理化等需要公式、表格的教材接 MinerU；用 `noise-removal.ts` 的思路去掉页眉页脚；整本教材先用 `material-chapters` 提示词识别章节，让老师选章节后再生成。
- **个人教学风格**：参考 `teacher-style-clone` 和 `build-personal-skill`，从老师自己的旧教案、PPT 提炼风格，每条结论附原文证据，经老师确认后保存为个人方法。
- **读取旧 PPT**：OpenMAIC 的导入器只能在浏览器里运行，需另选 Node 库。

## 已决定不做

参考 OpenMAIC 后决定（2026-12-08）：

- **Agent 编排**（模型从一组工具里自己选择调用，如 OpenMAIC 基于 pi-agent-core 的工作台）：本项目每步一次结构化调用，固定流程更省 token、结果更稳定。OpenMAIC 自己的项目规划器也新增了单次调用版本，生成器已改用它。上下文压缩、工具白名单等只为长时间循环服务，同样不需要。
- **各页并行生成、多模型备用链**：页计划只有一次调用，没有可并行的部分；一个模型配置加明确的报错就够。
- 多角色课堂、旁白与语音、视频生成、互动组件、实时进度推送、数据库持久化：超出"教案 + PPT"的范围。

## 待定问题

1. **测试课题**：M3 需要 2–3 个真实课题（学段、学科、课时、教材版本），最好是你熟悉、能判断好坏的。
2. ~~**教案格式**：学校有没有规定的教案模板？~~ 已确认（2026-12-08）：没有规定模板，用内置样式（M4）。
3. **PPT 模板**：先用内置版式。是否需要支持套用学校的 .pptx 模板？这会改变 M5 的实现方式（读取已有母版而不是代码定义），建议 M5 之后再决定。
4. **默认方法**：计划先做"核心素养"，因为它对应国内课标，且和 UbD 共用真实情境、表现性任务两组字段。如果你更常用 UbD，可以对调。
