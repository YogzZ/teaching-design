# Agent Guidance

## 产物边界

- 只生成**教案**（`.docx`）和配套 **PPT**（`.pptx`）（允许轻量本地 Web 启动器与 macOS 独立打包外壳：`src/web/`、`scripts/build-mac-app.ts`），均由 `lesson-plan.json` / `deck-plan.json` 驱动并支持单步重跑。不做网页课堂、AI 讲课、语音、视频、互动小程序或多用户系统；需求超范围先问用户。阶段完成后更新 [docs/PLAN.md](docs/PLAN.md)。

## 设计判断

- **先 schema 与提示词，后代码**：数据结构用 Zod 兼作生成 Schema 与运行时校验；修复生成质量优先改提示词或 schema，不用正则或启发式后补丁。
- **教案单一信源与前置确定性检查**：`DeckPlan` 由教案派生；参数、配置、文件可读性与容量检查在模型调用或渲染前完成，模型不输出坐标、字号与颜色。
- **方法局部性与语言**：单方法独有规则只写进对应 `methods/<id>/`；提示词与生成内容默认简体中文，代码标识符与文件名使用英文。
- **OpenMAIC 移植溯源**：从 `reference/openmaic/` 移植代码到 `src/` 或 `methods/` 时改写为本项目术语，并在文件头保留 `// Adapted from OpenMAIC (MIT, THU-MAIC) <原路径>@91929c1`。

## 安全与运维底线

- 日志、运行记录与报错信息绝不打印密钥、token 或完整请求体。
- 未来新增外部 URL 抓取必须校验仅允许 `http`/`https` 并拦截内网与本机地址（复用 `src/image/safe-fetch.ts`）。

## 交付判断

- 依赖从严：新增依赖前确认确有必要，优先复用现有依赖（`pptxgenjs`、`docx`、`jsonrepair`、`zod`、`temml`、`mathml2omml`、`fflate`、`sharp`）。
- 不做未要求的功能扩展或顺手重构；改动影响生成或渲染时，补跑假 provider 端到端测试并说明对 `.docx`/`.pptx` 产物的具体影响。提交前需通过 `pnpm typecheck && pnpm lint && pnpm test`。
