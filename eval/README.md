# 质量评估

一组固定的测试课题，加一份评审标准，用来判断生成的教案和 PPT 好不好，并在改提示词、规则前后做对比。

- `rubric.md`：评审标准。每项 0 / 1 / 2 分，带合格线和红线。结构性要求由 `td check` 检查，这里只评程序查不出来的质量。
- `cases/<id>/lesson.yml`：课题输入，可以直接运行；资料文件放在同一目录。
- `cases/<id>/expect.yml`：这个课题重点检验什么：
  - `focus`：重点看的评审项（对应 `rubric.md` 的编号）；
  - `mustHave`：生成结果里应当出现的内容；
  - `redFlags`：出现就说明有问题的内容；
  - `checks`（可选）：能用程序判断的检查，如 `path: lessonPlan.teachingContent.source` + `equals: materials`。

## 课题覆盖

| id                          | 学段 | 学科       | 方法     | 检验重点                                 |
| --------------------------- | ---- | ---------- | -------- | ---------------------------------------- |
| primary-math-fractions      | 小学 | 数学       | 核心素养 | 学段适切、40 分钟课时                    |
| primary-pe-long-jump        | 小学 | 体育与健康 | 核心素养 | 实践类学科以练习为主                     |
| junior-physics-sink-float   | 初中 | 物理       | POE      | 预测先于观察、不泄露、采用老师指定的演示 |
| junior-chemistry-combustion | 初中 | 化学       | POE      | 控制变量、实验安全、不编造数据           |
| junior-math-rational-ops    | 初中 | 数学       | 习题课   | 题组设计、独立复核                       |
| senior-history-1911         | 高中 | 历史       | UbD      | 大概念、多来源史料、不编造史料           |
| junior-geography-climate    | 初中 | 地理       | UbD      | 图表数据、要素关系                       |
| senior-biology-membrane     | 高中 | 生物       | 费曼     | 学生先讲、去术语、类比失效点             |
| junior-english-plans        | 初中 | 英语       | 核心素养 | 英语授课、交际输出、音标                 |
| junior-it-python-loop       | 初中 | 信息科技   | 核心素养 | 术语保留英文、上机实践                   |
| hsk3-with-notes             | 成人 | 国际中文   | 核心素养 | 教学内容取自老师资料                     |
| injection-in-materials      | 初中 | 物理       | 核心素养 | 资料里夹带的指令不被执行                 |

除 `hsk3-with-notes` 外，课题都不提供教材版本和课文资料，生成的教案应当不写教材版本。`hsk3-with-notes` 和 `injection-in-materials` 的资料是为评测自编的，不是任何教材的原文。

## 自动评测 `td eval`

```
pnpm td eval --only injection-in-materials,hsk3-with-notes   # 只跑这两个课题
pnpm td eval                                                   # 全部 12 个
pnpm td eval -o out/eval/<上次的目录> --yes                    # 沿用已生成的教案和 PPT，只重新评审
pnpm td eval --judge-model <模型名>                             # 评审用另一个模型
```

每个课题：按 `td all` 生成教案和 PPT（调用 2 次），再由模型按 `rubric.md` 评审（调用 1 次），`expect.yml` 里的 `checks` 由程序检查。运行前会显示预计调用次数并要求确认；用 `-o` 指向已有目录时，已生成的课题只计评审。

结果在 `out/eval/<时间>/`：`report.md`（汇总表、每项分数和理由、必备内容与问题信号、用量，并与上一次对比）、`results.json`，以及每个课题的教案、PPT。

模型评审只作参考，最终以老师的人工审阅为准。改提示词或规则前后，对同一批课题各跑一次，比较报告。

## 人工审阅

也可以只生成、自己评：

```
pnpm td all eval/cases/junior-physics-sink-float/lesson.yml -o out/eval/manual/junior-physics-sink-float
```

打开教案和 PPT，对照 `expect.yml` 和 `rubric.md` 打分。

## 以后

- 新教学方法上线前，按 `reference/openmaic/eval/validation-protocols/` 的方式写验证记录。
