# 评测产物目录

本目录用于存放**可复核**的评测产物。规则只有一条：**报告里出现的数字，必须能从这里找到原始数据复跑出来。**

## 目录约定

```
evaluation/
├── README.md            本文件
├── runs/                每次全量或抽样的原始结果（live-*.json 可直接从 data/agent/cases/ 复制）
├── compare/             配对对比结果（tools/compare-runs.mjs 输出的 JSON）
└── stability/           重复运行（Pass^k）的原始记录
```

## 当前状态（2026-12-01）

`changelog/2026-12-01.md` 的 v0.12.6 条目记载「82 题各 5 次共 410 次、pass^5=82/82、中位 8.5s、P95=15.031s、模板降级 155 次，数据见 evaluation/stability-report.json 与 live-results.jsonl」。

**这两个文件目前在本仓库与生产服务器上都不存在**（`tools/run-stability.py`、`tools/build-stability-suite.mjs` 同样缺失）。因此该结论**目前无法从仓库自证**，只能作为历史记录引用。

补齐方式（任务 21）：把当时的原始 jsonl 找回归档；找不到就重跑一次 82×5，用下面的命令产出，并在此处登记。

## 常用命令

```bash
# 全量回归（会真实调用线上 API，注意 token 成本）
node tools/golden-live.mjs --service <service_id> --limit 20

# 与上一轮配对对比（纯离线，不花 token）
node tools/compare-runs.mjs data/agent/cases/live-A.json data/agent/cases/live-B.json \
  --json evaluation/compare/A-vs-B.json

# 带门禁的回归：相对基线显著退步则 exit 1
node tools/golden-live.mjs --baseline data/agent/cases/live-base.json
```

## 口径说明（必须同时报三个数）

| 口径 | 算法 | 说明 |
|---|---|---|
| 全题通过率 | 通过 / 总题数 | 业务口径：学生这一次能不能拿到答案 |
| 实质通过率 | 通过 / (总题数 − gap 题) | 能力口径：扣掉「库里没有」类，与 RAG 论文对齐 |
| 缺口合格率 | 缺口题通过 / 缺口题总数 | 边界感：诚实兜底做得好不好 |

只报一个数会让口径变成可选项——「请咨询教务处」算对还是算错，直接改变总分。

## 统计注意

- 240 题时 95% 置信区间半宽约 **±5 个百分点**，小于该幅度的差异不能当作提升。
- 判断改动效果用**配对分析**（`compare-runs.mjs`），不要只看两轮总分。
- 参考：2026-11-30 第三轮到第四轮，修好 20 题、弄坏 19 题，净 +1，McNemar p=1.000——总分看似上升，实为零和洗牌。
