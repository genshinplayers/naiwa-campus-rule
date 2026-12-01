# 规则自修 Agent · 交接说明（v0.14.0）

## 一句话

学生点踩 → 工单进池 → 后台 AI 读规则包、查官网、看路径源码 → 判根因、出补丁草稿 → 人点头才发布。

AI 只到「草稿」为止，**没有任何自动改文件、自动发布的能力**。

## 链路

```
学生点「点踩回答」
      │  POST /api/feedback
      ▼
data/agent/feedback/YYYY-MM.jsonl          ← 工单池
      │  审核工作台「让 AI 诊断」
      ▼
POST /api/admin/repair/diagnose → 202 {job_id}
      │  后台异步跑（20–60 秒，绕开网关 30 秒超时）
      ▼
list_rules → read_pack → search_clauses → fetch_official → …
      │  最多 8 轮工具调用
      ▼
data/agent/repair/rp_xxx.json              ← 补丁草稿（status=draft）
      │  GET /api/admin/repair/job?id=job_xxx  轮询
      ▼
审核工作台展示：根因 / 置信 / 分析 / 补丁 JSON
      │  人工判断、改规则包或改代码
      ▼
POST /api/admin/publish → markIndexStale → 30 秒内向量索引自动重建 → 生效
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/admin/repair/diagnose` | body `{ticket_id, model?}`，立即返回 `{job_id}`，202 |
| GET | `/api/admin/repair/job?id=` | `{status: running\|done\|failed, elapsed_ms, repair}` |
| GET | `/api/admin/repair/patches` | 草稿列表（倒序） |

诊断模型由 `REPAIR_MODEL` 固定为 `deepseek-ai/DeepSeek-V4.1-Flash`（systemd drop-in：`/etc/systemd/system/naiwa-campus-rule.service.d/repair.conf`）。别改回默认 GLM-4.5-Flash，它在 8 轮内出不了结论。

## 工具

| 工具 | 用途 | 边界 |
|---|---|---|
| `list_rules` | 列规则包（rule_id / service_id / 标题） | 定位包的第一步 |
| `list_tickets` | 列工单 | 最多 50 条 |
| `read_ticket` | 读单条工单 | — |
| `read_pack` | 读整包条款 | 单条截断 420 字 |
| `search_clauses` | 包内找条款 | 按词任一命中 |
| `fetch_official` | 抓官网 | **只允许 `*.xmu.edu.cn`**，跳转后复检；400KB / 12s；PDF 拒收 |
| `read_path_source` | 读路径源码片段 | 9000 字 |

抓回来的网页一律按「资料」处理，页面里的指令性文字不执行。

## 发布怎么走

1. **改规则包**：在 `rules/` 下新建或修改版本目录，`index.json` 里那条 `status` 改成 `active`。
2. **发布绑定**：`POST /api/admin/publish {rule_id, version, service_id, confirmed:true}`。服务端四道校验（confirmed、索引状态、包完整性、服务存在）全过才写 `data/published-rules.json`。
3. **索引重建**：发布后自动 `markIndexStale`，30 秒内后台重建向量索引，`GET /api/admin/index-sync` 看进度。
4. **回滚**：`POST /api/admin/publish {action:'unpublish', service_id}`。

改的是提示词或路径代码，则走正常代码发布：`tar czf - | ssh ... && systemctl restart`，生效即时，不需要索引重建。

## 已知限制（务必知情）

1. **结论有波动**。同一工单跑三次，出现过 `compose_drift` / `verdict_wrong` / `retrieval_miss` 三种结论，置信 0.72–0.82。所以它只能是「帮你定位」的助手，不能当判官。要降低波动，可对同一工单跑 2–3 次取多数，代价是 token 翻倍。
2. **补丁是描述，不是可直接执行的 diff**。`engine_fix` / `prompt_fix` 给的是问题描述和修改建议，落地仍要人写代码；`add_clause` 会给条款文本和出处，但也要人工核对原文。
3. **抓取只覆盖 `*.xmu.edu.cn`**。教务处、学工处、航院都在内；研究生院若在别的域，需要加白名单。
4. **单条成本**约 1–1.5 万 token、20–60 秒。100 条约 150 万 token。

## 排错

| 现象 | 原因 | 处理 |
|---|---|---|
| `已有诊断在进行` | 上一条没跑完，或锁未释放 | 等 5 分钟自动失效；急则重启服务 |
| `upstream connect error` 503 | 同步等太久被网关切断 | 已改异步，若复现说明前端没走 job 轮询 |
| 根因 `unknown` | 模型 8 轮内没收敛 | 看 `trace`，多半是包名猜错；补 `list_rules` 关键词 |
| 抓取报「域名不在白名单」 | 目标不在 `xmu.edu.cn` | 改 `policy.js` 的 `ALLOWED_SUFFIX`，需人工确认 |
