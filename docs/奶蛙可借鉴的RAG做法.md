# 奶蛙可借鉴的 RAG 做法

素材来自 7 个压缩包：RAG_Techniques（43 项技术）、nano-graphrag、enterprise_document_rag、rag-from-scratch（19 讲）、rag-reference、AI-External-Brain、Wiki.js 3。逐份读实现，不读 README 摘要。

前提：奶蛙不是通用 RAG。语料是 289 条已结构化的规则条款（12 个服务绑定，去重后 9 份规则 213 条），规模小、有 clause_id、有 source_url、要求引用可回溯。所以大部分通用技巧在这里要么已经做了，要么做了反而更差。

**最先要说的是 AI-External-Brain。** 它不在"RAG 技术合集"之列，容易被当成知识库项目跳过，但它有一整套消融与评测的实现和实测结果，是这七个包里唯一能直接回答"你怎么知道自己改对了"的。技术清单排在它后面。

---

## 零 评测方法：比任何单项技术都值钱

出处：`AI-External-Brain-main/benchmarks/`（ablations / evaluators / results / reports）

### 0.1 消融必须锁死预算

`ablations/hybrid_modes.py` 开头的注释把公平性约束写全了：

> 同一批文档、同一批题、同一套 gold 页；同一份上下文预算（所有模式都用 `build_budgeted_context`，同样 1800 tokens，避免"某模式因为多塞了片段而显得答得好"）；同一个 LLM、同一段 prompt；同一套评测器。

最后那句括号是全部价值所在。

**奶蛙这块已经做对了一半**：`tools/eval-retrieval.mjs` 第 123 行用 `Math.max(...KS)` 一次性取候选、再按 k 切片，开不开精排、加不加多查询，候选池和返回条数都由同一个 k 决定。所以"精排让 hit@1 从 80.8% 掉到 76.9%"这个结论在预算上是干净的，不用重跑。

还要核的是另外两处：答完题塞进 prompt 的条款条数（不是召回条数）是否随开关变化；两组用的是否同一段 prompt。这两处一旦不同，"答得好"可能只是"喂得多"。

### 0.2 Hit@k 和 Recall@k 是两件事

`results/topk/topk_full_retrieval_summary.json` 的实测（20 页、50 题、其中 15 道多证据题）：

| k | Recall@k | Hit@k | FullEvidence@k |
|---|---|---|---|
| 1 | 62.9% | 79.6% | **47.7%** |
| 3 | 92.4% | 100% | 84.1% |
| 5 | 95.8% | 100% | 90.9% |

k=3 时"至少命中一条"已经 100%，但"证据齐全"只有 84%。只看 hit 会以为检索完美。

**奶蛙这块也比想象的好**：`eval-retrieval.mjs` 已经同时报 hit@k 和 recall@k（第 137–138 行），还做了失败分类——"一条都没召回"和"召回了但没排进前 k"分开统计（第 191 行），修法确实完全不同。

真正缺的是**分组**：recall 是把所有题平均，多证据题的 0.5 会被大量单证据题的 1.0 稀释掉。AI-External-Brain 是按题型分桶后才看见 cross_document 只有 73.3%。

**要做的事**：在现有脚本上加一列——按每条案例的 `gold` 条数分组（1 条 / 2 条 / 3 条以上），分别报 recall@k。这不需要改检索代码，改完就能看出「大二排名30%家里困难能拿国奖吗」这类多条件题到底差多少。

### 0.3 负例题单列，看拒答率不看召回

同一份摘要里写着：

> 负例题仍召回到片段的比例：100.0%（BM25 无相似度阈值，总会返回 Top-K，此项仅作诊断，不计入 Recall）

这句话把我说服了。BM25 没有相似度阈值，问什么都会返回 k 条，所以"负例被召回"是算法性质，不是缺陷。判负例只能看**回答层敢不敢拒答**——他们报的是"无答案题正确拒答率 100%"。

对照奶蛙：「国奖一年多少钱」top1 0.313，条款里没写金额。这个 case 的正确验收方式不是"检索别召回 C-02"，而是"回答里明确说规则没写金额"。A6 那条要按这个口径改。

### 0.4 引用准确率必须从回答正文解析

> 引用指标从回答正文的 `[来源：文档名 · 第N页]` 解析，不使用接口返回的检索上下文页，避免把"检索到了"误算成"引用对了"。

奶蛙 v0.18.8 的黄金片段回填已经撞到同一堵墙（"直接取检索 top1 会错，改成从 `reply_final` 反查事实"），方向一致。但 evidence-map 的其余指标如果还在读检索结果，数值偏高。

### 0.5 按题型分桶

他们的 9 个桶：cross_document / long_distractor / multi_condition / multi_page / negative / numeric / page_citation_trap / paraphrase / single_page。分桶后才看出 cross_document 只有 73.3% Recall@5、paraphrase 的 MRR 只有 0.5667——总分 96% 时这两个短板完全看不见。

**奶蛙查过了，没有分桶。** `golden-audit-240.json` 有 264 条，`kind` 只有 `golden_qa`(240) / `dialogue_turn`(24) 两类，是"问答还是多轮"的区别，不是题型。而且这 264 条里没有 gold 条款字段，只有 `expected_conclusion`——它是答案评测集，不是检索评测集。

两套评测各缺一半：

| 集合 | 规模 | 有的 | 缺的 |
|---|---|---|---|
| 答案评测 | 264 条 | expected_conclusion、citations、耗时 | 题型分桶、gold 条款 |
| 检索评测 | 52 条标注 | gold clause ids、hit@k/recall@k | 只覆盖国奖/保研/综测 3 个服务，其余 9 个未标 |

先做一件小事：给 240 条按"单条件 / 多条件 / 数值 / 负例 / 改写"打上标签（可以让模型先分、人工抽检 30 条）。之后所有改进都能按桶看效果，而不是只看总分。

### 0.6 重复运行，单次结论不算数

`results/meeting_results.repeat1.json`、`repeat2.json` 是同一套题的重复运行。LLM 有随机性，一次跑出来的 96% 可能是运气。

奶蛙的测试是单次执行，没有重复性验证。至少对"答案正确率"这类含模型的指标跑三次取区间。

### 0.7 记录分位数与降级

每条查询都记 P50/P95、候选数、返回数、是否降级。奶蛙有 `trace` 和 SSE 耗时字段，但没有汇总成分位数，也没有"本轮是否降级"的显式计数——降级发生时用户看不出来，事后也统计不到。

---

## 一 先看伤口，再谈借鉴

在本机仓库对 `data/published-rules.json` 实测（BM25 通道，`scoreClauses`）：

| 问句 | top1 | 分数 | 判断 |
|---|---|---|---|
| 我有违纪记录还能拿奖学金吗 | A-01 不得参评… | 5.447 | 正常 |
| 综测怎么算 | A-09 评选依据 | 1.856 | 正确条款 A-11 排第 4（1.774） |
| **综合测评怎么算** | A-05 优秀三好学生 | **0.024** | 几乎全灭 |
| 我大二排名30%家里困难能拿国奖吗 | C-06 家庭经济困难认定 | 2.201 | 答错，应为 C-03/C-04 |
| **国奖一年多少钱** | C-02 评审对象 | **0.313** | 该包里根本没有奖励标准条款 |

三个结论：

1. **说全称比说缩写更差**。「综测怎么算」得 1.774，「综合测评怎么算」只剩 0.024。因为包标题「…综合素质测评实施细则」被拼进每条索引当上下文前缀，全称成了包内高频词，IDF 趋近 0，反而失去区分度。这个副作用是引入 `buildIndex` 的 head 前缀时没料到的。
2. **复合条件问句会排错**。「大二 + 排名 30% + 困难」三个条件同时出现，单路检索把「家庭经济困难认定」顶到第一，而它只是国励的前置条件，不是国奖条件。
3. **分数绝对值不能用来判断"有没有答案"**。「多少钱」0.313 是数据缺口，「综合测评怎么算」0.024 是表述失配——两个都低分，但一个该说"没写"、一个该给条款。想靠一个阈值分开，做不到。

这三条决定了后面清单的取舍。

---

## 二 A 类：现在就该做

### A1 条款条件结构化（289 条里只有 29 条有）

现状：`conditions` 字段只有 29/289 条有内容，共 36 个条件。7 个服务（荣誉称号、校级奖学金、优秀学生奖学金、困难认定、学分转换、转专业、缓考）**0 覆盖**，共 205 条条款没有任何机器可读的条件。

出处：`RAG_Techniques/all_rag_techniques/proposition_chunking.ipynb`

做法：命题化 prompt 的五条约束——单一事实、脱离上下文可懂、不用代词用全称、带限定语、单主谓——正是把「第四条：参评年度内有下列情形之一者不得参评…（一）违纪（二）挂科…」拆成五条独立条件所需的约束。奶蛙已有 `{cond_id, subject, label, op, value}` 的 schema，缺的只是把长条款喂给模型抽出来。

不要照搬它的"重建索引"部分。奶蛙的 clause 已经是引用单位，拆成命题再入索引会破坏 `source_url + clause_id` 的定位。正确做法是**只产出 conditions，索引不动**。

成本：205 条 × 一次抽取，离线一次性。可以复用刚做的「规则体检」面板：扫描发现"条件未结构化"→ 生成提案 → 人工确认 → 应用。

### A2 复合条件问句拆开检索

实测支持：单路检索处理「大二 + 排名 30% + 困难」时 top1 错。

出处：`RAG_Techniques/.../query_transformations.ipynb` 的 `decompose_query`（把问句拆成若干子问题，各自检索后合并）。

奶蛙对应：`queryVariants` 现在是"同一问题的不同说法"，不是"一个问题的不同侧面"。两者不同：变体是并联冗余，分解是串联覆盖。

落地：先用纯规则拆（按"、"和"且/也/还"切分 + 条件词识别），不要一上来就调模型。拆出来 2-3 个子查询，各自 BM25，按条款被命中的子查询数加权——被两个条件同时命中的条款，大概率才是答案。

### A3 别名叫双向补，不只补缩写→全称

现状 `ALIASES` 全是"缩写→全称"（国奖→国家奖学金）。但实测显示反方向同样必要：学生用全称时反而更差。

做法：给包标题里的高频词建立"全称→缩写"映射（综合素质测评→综测、推荐免试→保研），查询侧两个方向都展开。或者更省事：`buildIndex` 的 head 前缀不参与 IDF 统计，只做 0 权重的兜底召回。

出处：这一条不是抄来的，是 head 前缀引入后的副作用，`RAG_Techniques/.../contextual_chunk_headers.py` 只讲了"加标题提升相似度"，没讲它会污染 IDF。

### A4 跨服务关系表是空的

现状：12 个包的 `conflicts` 全部为 `[]`，`alternatives` 只有 3 个包各 1 条。

学生最高频的问题恰恰是关系型的：「国奖和国励能同时拿吗」「拿不到国奖还有什么」。

出处：`nano-graphrag/nano_graphrag/prompt.py` 的 claim 抽取（subject / object / claim_type / claim_status / 日期区间），`light_rag.py` 的 relationship（source / target / description / keywords）。

不用建图。建一张两列的表就够：`{from_service, to_service, type: exclusive|alternative|prerequisite, clause_id, evidence}`。数据来源是条款里已经写着的"不得兼得""可同时获得"——现在这些只躺在正文里，没有被抽成结构。

### A5 别名改用 LLM 反查，替掉正则猜的

现状：刚上线的「规则体检」用 `ALIAS_HINTS` 正则生成别名，66 条提案里 63 条别名提案全部是 `confidence: low`，因为「课程合格 → 挂科、不及格、补考」这种映射是猜的。

出处：`RAG_Techniques/.../document_augmentation.py` 的 `generate_questions`（对每段生成"可能被问的问题"），`HyPE_Hypothetical_Prompt_Embeddings.py`（用假设问题当索引代理）。

做法：每条条款让模型生成 5-8 个学生真会问的说法，人工过一遍。这比正则准得多，而且产出直接就是 `keywords` 字段要的格式。213 条去重条款 × 一次生成，离线。

这条是对上一轮工作的直接升级——同一张体检面板，换掉生成器。

### A6 把"这个服务没写这类条款"变成可判定

实测：「国奖一年多少钱」top1 只有 0.313，因为国奖 2026 包 9 条条款里确实没有奖励标准。

现在系统会硬答（或用 `answer_not_in_pack` 事后标记）。更好的做法是检索前就知道：每个服务维护一份「条款主题清单」（从 heading 聚合），问句的主题不在清单里，直接回"这个服务的规则里没有涉及奖励金额，可以看优秀学生奖学金"。这不是阈值判断，是**主题覆盖判断**，比分数据可靠。

出处反面教材：`crag.py` 用 LLM 给 0-1 相关性分 + 0.7/0.3 两档阈值。奶蛙规模下逐条打分太贵，而且上面已经证明分数不能当判据。

---

## 三 B 类：值得试，但要先评测

| # | 做法 | 出处 | 为什么可能有用 | 验证方式 |
|---|---|---|---|---|
| B1 | 查询抽两层关键词（具体实体 / 主题） | `light_rag.py` `QueryKeywords` | 主题层能救「综合测评怎么算」这类只有主题没有实体的问法 | 拿 52 条标注集对比 hit@1 |
| B2 | 引用精确到句 | `explainable_retrieval.py` | 现在 evidence-map 只到条款级，学生要自己在 300 字里找依据 | 人工抽 20 条看定位准不准 |
| B3 | 答错反馈回流成评测样本 | `retrieval_with_feedback_loop.py` | 240 条黄金案例是静态的，线上错例没有回流通道 | 统计一周内新增样本数 |
| B4 | 检索结果做多样性去重 | `multi_faceted_filtering.py` 的 `apply_diversity_filter`（余弦 ≥0.9 视为重复） | 跨服务全站搜索时，同一份规则的两个服务绑定会各出一条 | 造 10 个跨服务问句看重复率 |
| B5 | 条款级生效区间 | `nano-graphrag` claim 的 start/end date | 现在只有包级 `effective_from/to`，改版时无法标"这条是新增的" | 拿国奖 2026.2 vs 2026.3 对比 |
| B6 | 服务级摘要做路由 | `hierarchical_indices.py`（文档摘要 → 文档内检索） | 「我这种情况能申请什么」这类宽问题现在没有入口 | 10 个宽问题看路由准确率 |
| B7 | 生成的问题-答案对也入索引 | `document_augmentation.py` 第二层 | 命中问题即命中条款，补 keywords 覆盖不到的极端说法 | 与 A5 合并做，A/B 对比 |
| B8 | 条款补章节地址 | `enterprise_document_rag/app/chunking/section_builder.py`（`section_path`） | 现在只有 `article: 第四条`，不知道属于哪一章；跨页切断时无法判断归属 | 检查 26 条保研细则的章节归属 |

B1 注意：奶蛙已实测"多查询变体"导致 hit@1 下降 5.9pt，说明"多路"本身不是银弹，加之前必须有对照。

---

## 四 C 类：明确不做，附理由

| 做法 | 出处 | 不做的理由 |
|---|---|---|
| RAPTOR 聚类树 | `raptor.py`（GMM 聚类 + 递归摘要） | 213 条条款、12 个服务本身就是一级簇。聚类出来的"主题摘要"没有学生问法对应 |
| 全量 GraphRAG / 社区报告 | `graph_rag.py`、`Microsoft_GraphRag.ipynb` | 建图要逐 chunk 抽实体，成本按条款数线性涨；产出是"社区综述"，奶蛙要的是"这条能不能办" |
| 精排全量重排 | `reranking.py`（Cohere rerank） | 已实测：0.5/0.5 加权让 hit@1 从 80.8% 掉到 76.9%，且权重 0.2-1.0 五个取值指标一模一样——权重不敏感说明排序逻辑本身错了 |
| 多查询继续加路数 | `fusion_retrieval.py` | 已实测 hit@1 降 5.9pt。四路是上限，再加就摊薄 |
| Milvus 原生混合检索 | `enterprise_document_rag/app/retrieval/native_hybrid.py` | 把 RRF 交给数据库，换取性能但丢掉每路排序，无法调试。奶蛙 289 条条款，没有性能问题 |
| nDCG@k | `enterprise_document_rag/app/evaluation/retrieval_metrics.py` | 需要分级相关度（0/1/2/3），奶蛙标注是二值的（对/不对） |
| 语义分块 | `semantic_chunking.py` | 条款已经按"第X条"切好，再按语义切会破坏引用边界 |
| LLM 上下文压缩 | `contextual_compression.py` | 奶蛙的 `clipForQuery` 用规则挑句子窗口，零延迟零成本，效果够用 |
| 条件标签注入索引 | 本次实测 | 把 `conditions.label` 拼进 `text` 后，「我有违纪记录」5.447→5.365，略降。条款正文已经覆盖这些词，加了只是稀释 |
| 绝对分阈值判"未收录" | `crag.py` 的 0.7/0.3 | 「多少钱」0.313 和「综合测评怎么算」0.024 都低分，但一个是缺数据、一个是表述失配，阈值分不开 |

---

## 五 建议的先后顺序

**先做第零章，再动检索代码。** 0.1（回头核对两次消融是否锁了预算）最便宜，且可能推翻已下的两个否决结论；0.2（补 FullEvidence@k）决定后面 A1/A2 的改动能不能被验证出来。

1. A3（双向别名 + head 不参与 IDF）—— 半天，直接修「综合测评怎么算」0.024 这种硬伤
2. A1（条件结构化，先补 3 个高频服务）—— 一周，收益最大但工作量大
3. A2（复合条件拆解）—— 两天，先纯规则版
4. A4（关系表）—— 三天，先用条款里现成的"不得兼得"文本抽
5. A5（LLM 反查别名）—— 与 A1 同批跑，共用抽取管线
6. B1（双层关键词）—— 有 A2 之后再看，避免重复建设

A6 放在 A1 之后：有了 conditions，主题覆盖判断会自动变准。

---

## 六 出处索引

| 包 | 关键文件 | 读到的内容 |
|---|---|---|
| RAG_Techniques | `all_rag_techniques_runnable_scripts/*.py`（21 个） | 切分、改写、融合、精排、自评、图谱 |
| RAG_Techniques | `all_rag_techniques/*.ipynb`（43 个） | 含 runnable 里没有的 proposition_chunking、contextual_chunk_headers |
| nano-graphrag | `nano_graphrag/prompt.py` | claim 抽取格式（tuple_delimiter 分隔而非 JSON）、状态与日期区间 |
| enterprise_document_rag | `app/chunking/section_builder.py`、`app/retrieval/native_hybrid.py`、`app/evaluation/retrieval_metrics.py` | 章节骨骼、原生混合、评测指标 |
| rag-from-scratch | `lessons/01-19*.md` | 中文教程，第 7 讲 RRF、第 9 讲 MultiQuery 与奶蛙 v0.18.8 的实测结论可对照 |
| rag-reference | `rag_reference/*` | 极简参考实现，无超出以上三者的机制 |
| AI-External-Brain | `benchmarks/ablations/hybrid_modes.py`、`benchmarks/results/rag_summary.md`、`benchmarks/results/topk/*` | 消融公平性约束、9 类题型分桶、hit/recall/full_evidence 三套指标、引用解析口径 |
| wiki-scarlett (Wiki.js 3) | `backend/helpers/contentFixes.ts` | 已在 v0.18.9 借用（纯函数 + 先预览后保存） |
