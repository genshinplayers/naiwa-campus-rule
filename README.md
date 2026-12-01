# 奶蛙办事处 · 校园事务规则助手

把学校的通知文件变成**能追问、能核对、能解释**的规则引擎——学生问一句「国家奖学金我能申请吗」，系统翻出对应条款、按规则判定、把依据摊开给你看。

> 只做资格预检，不做审批。每条结论附条款号与原文，最终认定以学校主管部门为准。

当前版本 **0.18.6**。

---

## 它解决什么问题

奖学金、保研、综测这类事，答案散在十几份通知里：正文说条件、附件说材料、补充通知又改了口径。学生只能问辅导员，辅导员也只能凭经验答，答完没人知道依据在哪。

系统做三件事：

1. **找得准** —— 从规则库里检索到真正相关的那几条，不是字面相似
2. **判得对** —— 按条款条件做五态判定，缺信息就追问，不硬猜
3. **说得清** —— 每条结论挂条款号和原文，可以直接拿去找老师对质

---

## 现在能做什么

| 能力 | 说明 | 实测 |
|---|---|---|
| 五态判定 | 符合 / 不符合 / 信息缺失 / 适用例外 / 需人工；缺条件时转为追问而非瞎答 | 已接入 12 个服务 |
| 条款有据 | 每条结论带 `clause_id` 与原文摘录，可回看 | 规则库 30 个规则包 |
| Agent 2.0 呈现 | 步骤条（识别事项→检索→读取条件→核对事实→复核→回答）、执行树实时点亮、SSE 进度流、追问选项点选 | — |
| 规则自修 | 点踩工单 → 诊断 Agent 判根因 → 产出补丁草稿 → 三类可一键落地并同步生产绑定 | 8 个只读工具 |
| 混合检索 | 本地关键词 + 向量双路，三闸门截断、预算阶梯、容器降权 | hit@1 **82.7%**，hit@3 **98.1%**，MRR **0.894**（52 条计分题） |
| 联网补充 | 规则库没命中时查官网与站外，按院校一致性过滤后标注来源 | 触发率 3/6，硬超时 3.5 s |
| 多模型容灾 | 主模型失败自动切备用，带熔断、退避、查询降级 | 主 SiliconFlow / 备 智谱 |
| 会话与档案 | 多轮会话、事项标签、历史回溯、登录态持久化 | — |

---

## 架构

三个进程，互不阻塞：

```
浏览器
   │
   ├── naiwa-campus-rule :8787    Node 主服务（零依赖）
   │     ├─ router      判断这是什么事项
   │     ├─ retrieval   检索条款（本地关键词 + 向量）
   │     ├─ engine      五态判定
   │     ├─ composer    生成回答
   │     ├─ verifier    核对引用是否真的支持结论
   │     └─ repair      诊断工单、产出补丁
   │
   ├── naiwa-rag :9188            Python 向量检索 sidecar（rag/sidecar.py）
   └── naiwa-search :8888         SearXNG 站外搜索
```

判定引擎 `shared/engine-core.js` 前后端**同一份代码**——页面上的本地自检和后台出结论走同一套逻辑，不会出现「页面说能办、后台说不能」。

---

## 快速开始

要求 **Node ≥ 18**，**零第三方依赖**，不需要 `npm install`。

```bash
cp .env.example .env      # 填模型 API Key；不填也能跑，只是没有 AI 生成
node server/index.js
# 打开 http://127.0.0.1:8787/
```

首次启动自动建两个账号（可用 `.env` 覆盖，**上线前务必改**）：

| 角色 | 用户名 | 密码 | 能做什么 |
|---|---|---|---|
| 管理员 | `admin` | `admin123` | 审核规则、启动吸收、发布、看工单与诊断 |
| 学生 | `student` | `student123` | 预检、提问、上传规则文件进入待审核 |

可选启动向量检索（需要 Python 3 + `fastembed`，首次运行会下载模型）：

```bash
python3 rag/sidecar.py                 # 默认监听 9188
NAIWA_RAG_PORT=9188 python3 rag/sidecar.py   # 换端口
```

不启动会自动降级为纯本地关键词检索，功能不受影响，只是召回率下降。

---

## 规则长什么样

规则包 `rule_pack.json` 是机器可读的条款集合：

```json
{
  "rule_id": "xmu-national-scholarship-2026",
  "version": "2026.2",
  "title": "2026 年国家奖学金评审通知",
  "clauses": [
    {
      "clause_id": "C-02",
      "article": "第三条",
      "text": "申请者上一学年学业成绩排名须位于本专业前 10%……",
      "conditions": [{ "field": "rank_percent", "op": "<=", "value": 10 }],
      "exceptions": [],
      "keywords": ["国奖", "成绩排名", "前10%"],
      "source_url": "https://…"
    }
  ]
}
```

生产环境读的是 `data/published-rules.json` 里内嵌的 **pack 副本**，不是 `rules/` 下的文件——这样发布是一次原子替换，回滚也是。

---

## 规则自修怎么工作

这套系统里比较特别的一块：**AI 不只答问题，还能改规则，但改到什么程度是划死的。**

```
学生点踩 → 工单落盘
   ↓
诊断 Agent（8 个只读工具：list_rules / read_ticket / read_pack /
            read_published / search_clauses / fetch_official / …）
   ↓
判根因：rule_missing | retrieval_miss | verdict_wrong | compose_drift
   ↓
产出补丁草稿（不落盘、不发布）
   ↓
管理员审阅 → 三类可一键落地
```

| 补丁类型 | 能自动落地 | 说明 |
|---|---|---|
| `add_alias` | ✅ | 给条款补关键词，修召回 |
| `edit_clause` | ✅ | 改条款正文，修表述漂移 |
| `add_clause` | ✅ | 新增条款，**必须带 http 出处** |
| `prompt_fix` / `engine_fix` | ❌ | 属于改代码，退回人工 |

落地时同时改两处（规则库文件 + 生产绑定副本），写前备份、临时文件 + rename 原子写入、同一条草稿不可重复应用。

---

## 目录

```
server/
  index.js              主服务入口（HTTP + SSE）
  agent/
    orchestrator.js     编排主循环
    router.js           事项识别
    retrieval.js        条款检索
    composer.js         回答生成
    path-runtime.js     可插拔判定路径
    websearch.js        站外搜索 + 院校一致性过滤
    repair/             诊断与补丁（diagnose / tools / apply）
  auth.js               账号、注册、邮箱验证码
  llm.js                多模型调用与容灾
shared/engine-core.js   前后端共用的五态判定核心
assets/                 前端（原生 JS，无框架）
  js/app.js             页面与交互
  js/agent-client.js    步骤条、执行树、追加问答
  css/                  主题样式
  pet-source/           奶蛙宠物原包（Shadow DOM 隔离加载）
rules/index.json        规则索引
rules/library/          规则包文件
rule-files/             上传的原始通知文件
data/published-rules.json   生产生效的规则绑定（含 pack 副本）
services/index.json     服务目录
prompts/                提示词（带版本管理）
tools/                  构建、评测、巡检脚本（73 个）
docs/                   交接文档与设计说明
```

---

## 测试与评测

```bash
npm test                 # 全量：引擎、检索、Agent、前端契约、宠物
npm run test:agent       # Agent 链路
npm run eval:retrieval   # 检索指标
npm run pack:check       # 规则包体检
```

评测不是摆设——改检索或提示词后，都拿同一批 52 条计分题和 240 条黄金案例回归，指标掉了不合并。

---

## 部署

三个 systemd 服务：

```ini
naiwa-campus-rule.service   # node server/index.js         :8787
naiwa-rag.service           # python3 rag/sidecar.py       :9188
naiwa-search.service        # SearXNG                      :8888
```

详细步骤、HTTPS、证书续期见 `docs/HTTPS部署.md` 与 `docs/AI接管手册.md`。

---

## 文档

| 文件 | 内容 |
|---|---|
| `docs/AI接管手册.md` | 换一个 AI 或人来接手，按这个走 |
| `docs/Agent2.0-AI-HANDOFF.md` | Agent 2.0 的编排设计与交接 |
| `docs/可插拔判定路径-落地说明.md` | 新增一类事项怎么接进判定 |
| `docs/RAG-参考与取舍.md` | 向量检索为什么这么设计、放弃了什么 |
| `docs/优化路线与验收.md` | 待办与验收口径 |
| `changelog/` | 按日期的完整变更记录 |

---

## 边界

- **不做审批**，只做资格预检，最终以学校主管部门认定为准
- **不编造条款**，新增条款必须给出可核验出处，给不出就不进规则库
- **不替代老师**，五态里的「需人工判断」就是明确交回人的那一态
- 宠物形象（奶蛙/奶龙）为第三方版权素材，仅用于本项目展示，不随代码授权

---

## 许可

代码仅用于校内学习与事务辅助，未开放商业使用。
