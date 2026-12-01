# 奶蛙校园事务规则助手 · AI 接管手册

> 用途：把这个文件直接交给另一个 AI 或下一位维护者，让对方在不破坏现有数据的前提下接管服务器、理解代码、继续优化。
>
> 当前版本：`v0.3.0`（package.json，Agent 2.0）  
> 当前最新提交：以 `git log -1` 为准  
> 生产地址：`https://118.126.97.79/`

---

## 1. 三十秒交接摘要

这是一个面向厦门大学本科生的校园事务规则助手：

- 前端：原生 HTML/CSS/JS 单页应用，蓝色 Agent 对话风格；
- 后端：Node.js 原生 `http` 服务，监听 `127.0.0.1:8787`；
- 入口：`index.html`；
- 规则文件：服务器 `/opt/naiwa-campus-rule/rule-files/`；
- 数据库：JSON 文件，位于 `/opt/naiwa-campus-rule/data/`；
- AI：主模型 SiliconFlow `XingChenAGI/Xing4.1-Preview`（免费），备用智谱 BigModel `glm-4-flash`；服务端 `POST /api/chat`、条款抽取、双路复核都走主备自动切换；
- Agent 2.0（v0.7.0）：`AGENT_MODE=orchestrator`，已发布绑定的个人资格预检走 `server/agent/` 编排（五态内核 + 12 个白名单工具（含 v0.6.0 对话附件 `read_attachment`） + Verifier + 双路复核 + 脱敏 Trace），现覆盖国奖、国励、保研推免、综测评优四个服务；其余问题走旧链路；
- 执行可视化（v0.5.0）：`/api/chat/stream` SSE 进度流驱动前端 6 段状态栏 + 执行树（运行中转圈、完成点亮），回复后奶蛙按结论做动作；流失败自动回退 `/api/chat`；前端 `NW.LIVE_PACE_MS`（450ms）节流回放让动画看得见；
- 反向代理：Nginx，80/443 → 8787，HTTPS 为 Let's Encrypt IP 证书；
- 进程管理：systemd `naiwa-campus-rule.service`。

**接管时必须先读：**

1. `AGENTS.md`：项目约定（五态、引用条款、`.env` 安全、不得 `innerHTML` 拼用户内容、Agent 2.0 约束）。
   Agent 2.0 设计见 `docs/AGENT方案.md` 第 18 章；本次落地记录见 `changelog/2026-11-30.md`。
2. `changelog/CHANGELOG.md` 和 `changelog/README.md`：历史与写日志规范。
3. `docs/AI接管手册.md`：本文件。

---

## 2. 服务器接管

### 2.1 服务器信息

| 项 | 值 |
|---|---|
| 公网 IP | `118.126.97.79` |
| SSH 用户 | `ubuntu` |
| SSH 端口 | `22` |
| 项目目录 | `/opt/naiwa-campus-rule` |
| 运行用户 | `ubuntu` |
| Web 入口 | Nginx 80/443 → `127.0.0.1:8787` |
| systemd 服务 | `naiwa-campus-rule.service` |
| HTTPS 证书 | `/etc/letsencrypt/live/ip-118-126-97-79/` |
| 服务器系统 | Ubuntu 24.04.4 LTS，Node.js 18.19.1 |

> SSH 私钥/密码请由项目所有者通过安全渠道单独提供，**不要写进本文件或提交到 AtomGit**。  
> 如果使用 Windows 本机的 `111.pem`，请先用 `icacls` 收紧权限，否则 OpenSSH 会拒绝加载：
>
> ```powershell
> icacls "C:\path\to\111.pem" /inheritance:r /grant:r "$env:USERNAME:F"
> ```

### 2.2 第一次登录后的检查

```bash
ssh ubuntu@118.126.97.79

cd /opt/naiwa-campus-rule
node -v
systemctl status naiwa-campus-rule --no-pager
curl -s http://127.0.0.1:8787/api/health
sudo nginx -t
systemctl list-timers --all | grep -E 'certbot|naiwa'
```

预期健康结果：

```json
{"ok":true,"mode":"full","rule_files":"rule-files","llm":true}
```

### 2.3 不要覆盖的内容

升级/部署时，以下内容属于运行数据，**不能从本地覆盖**：

- `/opt/naiwa-campus-rule/.env`（含 AtomGit token、LLM key、管理员/学生密码）
- `/opt/naiwa-campus-rule/data/`（`users.json`、`submissions.json`、`audit.json`）
- `/opt/naiwa-campus-rule/rule-files/inbox/`
- `/opt/naiwa-campus-rule/rule-files/pending/`
- `/opt/naiwa-campus-rule/rule-files/library/`（除 README 外的规则包）
- `/opt/naiwa-campus-rule/skills/`（已生成的 Skill）
- `/opt/naiwa-campus-rule/data/`（含 `published-rules.json` 发布绑定、`agent/profiles/` 用户事实档案、`agent/traces/` 执行记录、`agent/cases/` 黄金案例）

建议每次部署前备份：

```bash
cd /opt
sudo tar -czf /opt/naiwa-backup-$(date +%Y%m%d-%H%M%S).tar.gz \
  naiwa-campus-rule/.env \
  naiwa-campus-rule/data \
  naiwa-campus-rule/rule-files \
  naiwa-campus-rule/skills
```

Agent 2.0 的运行数据同样需要备份：`data/published-rules.json`、`data/agent/`（档案、Trace、黄金案例）。

### 2.4 部署更新

本地修改并验证后，从本机打包（排除 `.env`、`data`、`rule-files` 运行数据、`refs`、`spike*`）：

```powershell
tar -czf deploy/naiwa-full.tar.gz `
  index.html shared assets server scripts tools deploy docs services skills `
  SKILL.md AGENTS.md README.md package.json .env.example rule-files/README.md
```

上传并重启：

```bash
scp deploy/naiwa-full.tar.gz ubuntu@118.126.97.79:/tmp/
ssh ubuntu@118.126.97.79 '
  sudo tar -xzf /tmp/naiwa-full.tar.gz -C /opt/naiwa-campus-rule
  sudo chown -R ubuntu:ubuntu /opt/naiwa-campus-rule/rule-files \
    /opt/naiwa-campus-rule/assets /opt/naiwa-campus-rule/server \
    /opt/naiwa-campus-rule/scripts /opt/naiwa-campus-rule/skills \
    /opt/naiwa-campus-rule/services /opt/naiwa-campus-rule/docs \
    /opt/naiwa-campus-rule/tools
  sudo systemctl restart naiwa-campus-rule
  sleep 2
  systemctl is-active naiwa-campus-rule
  curl -s http://127.0.0.1:8787/api/health
'
```

### 2.5 常用运维命令

```bash
# 服务状态 / 重启 / 日志
sudo systemctl status naiwa-campus-rule
sudo systemctl restart naiwa-campus-rule
sudo journalctl -u naiwa-campus-rule -n 100 --no-pager

# Nginx
sudo nginx -t && sudo systemctl reload nginx

# HTTPS 续期（IP 证书只有约 6 天）
sudo /opt/certbot/bin/certbot renew --dry-run
sudo /opt/certbot/bin/certbot certificates
systemctl list-timers --all | grep certbot

# 管理员密码重置（脚本只更新 users.json + .env，不打印密码）
cd /opt/naiwa-campus-rule
node scripts/set-password.mjs admin '新密码'
sudo systemctl restart naiwa-campus-rule

# 读取管理员账号/密码（在服务器私密终端执行，不要贴到聊天）
sudo grep -E '^(ADMIN_USERNAME|ADMIN_PASSWORD)=' /opt/naiwa-campus-rule/.env
```

### 2.6 Nginx 与 HTTPS

- 配置文件：`/etc/nginx/sites-available/naiwa`（`sites-enabled/naiwa` 是软链接）
- 80 端口：保留 HTTP，提供 ACME challenge 目录
- 443 端口：反向代理到 `127.0.0.1:8787`
- 证书：Let's Encrypt **IP 证书**，SAN `IP Address:118.126.97.79`
- 续期：`certbot-ip-renew.timer`，每天 03/15 点，执行 `/opt/certbot/bin/certbot renew --quiet --deploy-hook "systemctl reload nginx"`
- 腾讯云安全组必须放行 `TCP 443`；8787 只绑定内网，不对外
- SSE：`/api/chat/stream` 需要 `proxy_buffering off`（后端已发 `X-Accel-Buffering: no`）；若状态栏不是逐段亮而是一次全亮，先查这里
- 从某些网络出口访问 443 会拿到云厂商网关的默认证书而报 `ERR_CERT_COMMON_NAME_INVALID`，是出口代理问题，不是证书过期（`openssl s_client -connect 127.0.0.1:443` 在服务器本机验）

---

## 3. 文件地图（每个文件是什么）

### 3.1 前端

| 文件 | 内容 / 职责 |
|---|---|
| `index.html` | 页面骨架：登录页、顶栏、左侧服务导航、首页 Agent、服务页、规则库、自测、依据来源、导出、管理员工作台。所有交互 ID 都在这里。 |
| `assets/css/app.css` | 完整设计系统：蓝色主题变量、Agent 气泡、卡片、侧栏、表单、响应式。改主题优先改顶部 `:root` 变量。 |
| `assets/js/app.js` | 前端主逻辑：路由、侧栏、首页 Agent 对话、服务页 Agent、`sendAgentMessage()`、`buildAgentContext()`、结构化预检、判定展示、规则库上传、自测、来源、导出、认证、管理员审核。 |
| `shared/engine-core.js` | 五态判定内核，纯函数无 DOM：`NW.evaluate()`、`NW.stateLabel`、`NW.conclusionMeta`、`NW.opLabel`、`NW.formatValue`。支持 MATCH / MISMATCH / UNKNOWN / EXCEPTION / MANUAL。 |
| `assets/js/engine.js` | 薄包装，只检查内核已加载；接口不变。 |
| `assets/js/agent-client.js` | Agent 回复呈现：步骤条、执行树、「查看依据与执行记录」、追问选项按钮；`NW.mountAgentLive()` 实时状态栏 + 执行树，`NW.createSSEParser()` 解析 SSE；只用 DOM / `textContent`。 |
| `assets/js/pet-source/pet.js` | 奶蛙原包（Shadow DOM 内运行）。对外只暴露 `window.__nwPetSource`：`react(key, text, ms)` / `pose(name)` / `moveTo` 等；改原包只加 API，不改原行为。 |
| `assets/js/data.js` | 内置样例规则包 `NW.pack`（国家奖学金/国家励志奖学金）、`NW.defaultFacts`、`NW.questions`、`NW.cases`。切换内置规则时改这里。 |
| `assets/js/chat-markdown.js` | 首页和服务页的 AI 回复排版。使用随站发布的 markdown-it 解析 Markdown，通过 DOM 元素生成内容，并用 KaTeX 渲染行内及独立公式。 |
| `assets/js/services.js` | 服务目录（11 项服务、6 个业务域）和聊天提示词。实际来源是 `services/index.json`，此文件是浏览器可直接加载的副本。 |
| `assets/js/sources.js` | 公开依据来源元数据（校级/院级/其他），用于「依据来源」页。 |

有明确申请窗口的内置规则，在对应条款的 deadline 中填写带时区的 opens_at 和 closes_at。前端按窗口展示申请状态，历史批次仍可用于资格预检。专业排名初始留空，示例通过「填入示例」加载。

### 3.2 后端

| 文件 | 内容 / 职责 |
|---|---|
| `server/index.js` | 原生 HTTP 服务：静态托管、`.env` 加载、docx/md/txt/html 抽取、条款切分、规则包/Skill 生成、`POST /api/chat`（含规则库关键词检索）、上传审核 API、AtomGit API、静态路径屏蔽。 |
| `server/auth.js` | 用户与认证：`scrypt` + 16 字节盐、HttpOnly `nw_session` Cookie、7 天内存 session、`user/admin` 角色、审计日志。 |
| `server/submissions.js` | 提交审核状态机：`pending → approved → processing → published`，驳回 `rejected`；原始文件存 `rule-files/pending/`。 |
| `server/llm.js` | 主备模型封装：主 SiliconFlow（`XingChenAGI/Xing4.1-Preview`），备智谱（`glm-4-flash`）；`enrichPack()` 条款结构化、`chatCompletion()` 聊天补全、`auditVerdict()` 双路复核（temperature 0，只输出 `{agree, issues}`）；主模型 401/429/503/超时/空响应自动切备用，错误不打印密钥。 |
| `shared/engine-core.js` | 五态判定内核（纯函数）。浏览器挂 `window.NW`，Node 由 `server/agent/engine-node.js` 加载；前后端同一份 `NW.evaluate`。 |
| `server/index.js` 中的 `legacyChat()` | 原聊天链路（启发式分支 + 单次模型问答），`AGENT_MODE=legacy` 或 Agent 范围外事项时使用。 |
| `server/agent/orchestrator.js` | 状态机 ROUTE → PLAN → ACT → OBSERVE → VERIFY → ANSWER/ASK/FALLBACK；最多 6 次工具调用、2 次重规划。 |
| `server/agent/router.js` | 事项识别：按「事项域」逐域试抽取，分出个人资格预检 / 规则提问 / 歧义（`ambiguous`）；澄清后保留已抽事实。 |
| `server/agent/domains/{index,common,recommendation,assessment}.js` | 可插拔事项域：每个域提供 `id / serviceIds / keyword / subjects / questions / options / notice / intent()`。`common` 包住原 `NW.scholarshipIntent`（国奖 / 国励），`recommendation` 保研，`assessment` 综测评优。新增服务先加域文件。 |
| `server/agent/planner.js` | 确定性 6 步计划（route → search → load → extract → evaluate → ask/checklist）。 |
| `server/agent/schemas.js` / `tools.js` | 12 个白名单工具（含 `audit_verdict`、`read_attachment`）、参数校验、超时、重试、错误码；`load_rule_pack` 校验绑定与包的 rule_id / version 一致。 |
| `server/agent/memory.js` / `cases.js` | Session / Profile / Rule / Case 四类记忆；黄金案例仅 `approved` 可在线匹配。 |
| `server/agent/verifier.js` | 回答前复核：引用可回查、版本为当前发布、五态不折叠、数值有据、无越权。 |
| `server/agent/trace.js` | 脱敏 Trace，落盘 `data/agent/traces/YYYY-MM-DD.jsonl`。 |
| `server/agent/publish.js` | 发布绑定：只允许 `active` 规则，写 `data/published-rules.json`，记审计。 |

### 3.3 脚本

| 文件 | 内容 / 职责 |
|---|---|
| `scripts/export-builtin.mjs` | 把内置规则导出为浏览器可直接加载的 JS/JSON。 |
| `scripts/publish-atomgit.mjs` | 通过 AtomGit Contents API 全量发布仓库文件；跳过 `.git`、`node_modules`、`refs`、`spike`、`spike-out`、`tools`、`uploads`、`.env`。 |
| `scripts/set-password.mjs` | 重置指定用户密码，并同步写入 `.env` 的 `ADMIN_PASSWORD`。 |
| `scripts/test-llm.mjs` | 直接测试条款抽取（读取 `.env` 的智谱配置）。 |
| `scripts/test-chat-live.mjs` | 登录后调用 `POST /api/chat`，验证线上聊天 AI。 |
| `tools/test-engine.mjs` / `test-agent.mjs` / `test-agent-client.mjs` | 内核 / 编排 / 前端渲染测试；`npm test` 一键跑（服务器无 npm，用 `node tools/xxx.mjs`）。 |
| `tools/eval-agent.mjs` | 评测：30 常规 + 10 对抗，输出 Markdown 表，`--json 路径` 写报告；退出码非 0 表示有失败。 |
| `tools/sync-cases.mjs` | 把 `assets/js/data.js` 的 `NW.cases` 写入 `data/agent/cases/scholarship-golden.json`，并生成 `p2-draft.json`（reviewed，需人工改 approved）。 |
| `tools/build-p2-packs.mjs` | 本机有 `/tmp/recommend-ocr.txt`、`/tmp/zongce.txt` 时重写两个 P2 规则包；否则只登记 `rules/index.json` 与 `services/index.json`（幂等）。 |

### 3.4 规则与 Skill

| 路径 | 内容 / 职责 |
|---|---|
| `services/index.json` | 左侧菜单、服务分组、提示词的**唯一来源**。新增服务只加这里。 |
| `rules/index.json` | 规则索引，记录 `rule_id`、版本、状态、`path`、`skill_path`、`source`。 |
| `rules/library/...` | 本地示例规则包（`rule_pack.json`、`source.md`、`source.docx`）。服务器已合并到 `rule-files/library/`。 |
| `rule-files/`（服务器） | 运行时规则目录：`pending/` 待审核、`inbox/` 已吸收原件、`imports/` 官网原文归档、`library/<rule_id>/<version>/` 规则包。 |
| `skills/<rule_id>/SKILL.md` | 每条规则生成的 Skill 说明，供其他 AI 读取。 |
| `SKILL.md` | 仓库级 Skill 入口，说明五态协议、输入输出、禁止事项。 |

### 3.5 文档、部署与变更

| 文件 | 内容 / 职责 |
|---|---|
| `AGENTS.md` | 项目约定：五态、引用、上传流程、AtomGit、规则目录、AI、强制更新日志。 |
| `docs/AI接管手册.md` | 本文件（运维 / 部署 / 缺口）。 |
| `docs/工程手册.md` | 工程手册：页面布局、功能模块、数据模型、API、目录、设计系统、测试、红线；每次更新必须同步。 |
| `docs/HTTPS部署.md` | IP 证书与 certbot 续期记录。 |
| `docs/AGENT方案.md` | 早期 agent 设计。 |
| `docs/PET-SPIKE.md` | 桌面宠物 spike（已暂停，不属于当前范围）。 |
| `docs/奖学金功能与信息架构重设计.md` | 奖学金信息架构设计；部分旧文档可能存在编码问题，以本手册和代码为准。 |
| `docs/用户登录与审核流程设计.md` | 登录/角色/审核设计。 |
| `deploy/naiwa-server.service` | systemd 生产服务单元。 |
| `deploy/nginx-server.conf` | 生产 Nginx 80+443 配置。 |
| `deploy/certbot-ip-renew.service` / `.timer` | IP 证书续期。 |
| `deploy/deploy.ps1` | Windows 一键部署脚本（较旧，建议按本手册手动部署）。 |
| `deploy/README.md` | 部署说明（默认密码是初始值，生产已改密）。 |
| `changelog/` | **更新日志目录，之后每次改动必须写。** |
| `package.json` | 项目元信息与脚本命令；当前版本 `0.7.0`。 |
| `.env.example` | 环境变量模板（`ATOMGIT_*`、`LLM_PRIMARY_*`、`LLM_FALLBACK_*`、兼容旧 `LLM_*`、`RULE_FILES_DIR`、初始账号）。 |
| `data/`（服务器） | `users.json`、`submissions.json`、`audit.json`，运行数据，已 gitignore。 |

---

## 4. 当前 API 一览

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/health` | 公开 | 返回 `{ok, mode, rule_files, llm}` |
| POST | `/api/auth/register` | 公开 | 学生注册 |
| POST | `/api/auth/login` | 公开 | 登录，设置 `nw_session` |
| GET | `/api/auth/me` | 登录 | 当前用户 |
| POST | `/api/auth/logout` | 登录 | 退出 |
| POST | `/api/chat/files` | 登录 | 对话附件上传：raw body + `X-Filename`，`.docx/.md/.txt/.html` ≤8MB → `{ok, file{id,name,size,chars,preview}}`；正文存 `data/agent/attachments/`，聊天请求用 `attachments:[id]` 引用 |
| POST | `/api/chat` | 登录 | `{messages, context, serviceId, attachments?}` → `{ok, reply, model, provider, fallback, sources}`；已发布绑定的奖学金个人资格预检额外返回 `agent{conclusion, rule, citations, missing_facts, steps, ask, checklist, trace_id, verifier}`（`AGENT_MODE=orchestrator`） |
| POST | `/api/chat/stream` | 登录 | 入参同 `/api/chat`。SSE：`start` → `step`×N（`route / plan / step / verify / fallback / done`，只有工具名、阶段、状态、摘要、耗时）→ `done{status, body}` / `error{message}` |
| GET | `/api/published-rules` | 公开 | 当前发布绑定 `{service_id: pack}` |
| GET | `/api/admin/published` | 管理员 | 发布绑定列表与 `agent_mode` |
| POST | `/api/admin/publish` | 管理员 | `{rule_id, version, service_id, confirmed:true}` 发布绑定；`{action:"unpublish", service_id}` 解绑 |
| GET | `/api/admin/traces` | 管理员 | 最近执行记录摘要（`?limit=`） |
| GET | `/api/admin/traces/:trace_id` | 管理员 | 单条 Trace 回放（路由 / 计划 / 工具步骤 / 复核 / 对比） |
| GET | `/api/rules` | 公开 | 规则索引 |
| GET | `/api/submissions` | 登录 | 我的上传记录 |
| POST | `/api/submissions` | 登录 | 上传文件到 `rule-files/pending/` |
| GET | `/api/admin/submissions` | 管理员 | 审核列表，支持 `?status=` |
| POST | `/api/admin/submissions/:id/review` | 管理员 | `{action:"approve"|"reject", note}` |
| POST | `/api/admin/submissions/:id/ingest` | 管理员 | 审核通过后 AI 吸收 |
| GET | `/api/admin/audit` | 管理员 | 审计记录 |
| POST | `/api/atomgit/check` | 管理员 | 检查 owner/repo/token |
| POST | `/api/ingest` | 管理员 | 直接吸收文件（不经过审核队列） |

Agent 2.0 契约：`/api/chat` 向后兼容。`reply` 对 Agent 路径是确定性渲染的纯文本（前端按 `textContent` 显示，不走 Markdown）；`agent.ask.options` 为追问选项，前端点击后把选项文案作为下一条用户消息发送。`AGENT_MODE` 取值 `legacy | shadow | orchestrator`，由 `.env` 设置、`/api/health` 的 `agent_mode` 可查；回退只需改回 `legacy` 并重启。

保研竞赛问答由 `server/recommendation-evidence.js` 优先生成带官方出处的答复。Mathor Cup 等未在学校目录中明确命中的赛事会说明航院认定条件，并把综测参考分与推免综合评价分开表述。

关键请求示例：

```json
POST /api/chat
{
  "messages": [{"role": "user", "content": "我是大三，专业排名15%，能申请国家奖学金吗？"}],
  "context": "服务：国家奖学金\n[C-01] 第一条 评选条件：……"
}
```

---

### 国奖和国励的预检与发布

- v0.3.0 起 Agent 只读取 `data/published-rules.json` 的已发布绑定；当前已发布 `xmu-national-scholarship-2026 / 2026.2` 到 `national-scholarship` 与 `inspirational-scholarship`。发布新版本：`POST /api/admin/publish`，回滚：重新发布旧版本或 `action:"unpublish"`。

- 首页和服务页使用 assets/js/scholarship.js 识别用户明确提供的条件，调用同一套五态引擎。缺失字段会追问。单项规则提问走带原文引用的聊天接口。
- 管理员通过文件审核并吸收后，在「条款待核验」预览原文并核对草稿。发布前需确认学院、批次、北京时间申请窗口、原文摘录和对应材料。
- GET /api/published-rules 读取当前绑定版本。学生登录或重新打开页面后加载。POST /api/admin/submissions/:id/rule 发布到选中的国奖或国励服务。
- data/published-rules.json 属于运行数据。备份该文件可恢复当前绑定版本。只有管理员能读取上传原文，学生端显示已核验摘录。
- 可运行 node tools/test-engine.mjs 核对 12 个资格案例、时限边界及材料。传入通知 source.md 路径可核验 8 条内置摘录。

### 航空航天学院公开资料

- assets/js/official-sources.js 保存公开目录和官网附件链接。server/official-sources.json 保存可检索段落与 PDF 页码。
- 公开资料与已发布的结构化资格规则分别维护。问答按学年、学生类别和主题检索，涉及具体通知或得分时请核对原文与适用版本。
- 本次资料检索覆盖 2023-11-28 至 2026-11-28。班级群内部材料不在归档中。候选名单不加入网站或问答检索。
- 2025 年 10 月独立发布的综测 PDF 与 2026 年评优通知所附的同名 PDF 分别保留。涉及计算或评奖时注明出处及适用批次。

### 保研推免公开资料

- 保研推免服务默认进入竞赛库。assets/data/recommendation-competitions.json 提供学校 2024 修订版与年度立项记录，随附的 PDF 和 Excel 是五份官方原件。更新时同步来源版本、页码、日期和索引。
- server/recommendation-evidence.js 用于可追溯的竞赛及活动答复。泛问竞赛类别时返回按方向组织的官方名单实例，规则页可按来源和官方分类筛选。当前未收录可核验的航院当届推荐计分表。推免招生通知、竞赛立项和创新学分的适用范围不同。

## 5. 当前缺口 / 下一任 AI 优先补什么

### Agent 2.0（v0.5.0 已完成 P0 + P1 + P2 + 执行可视化；P3 按所有者指示不做）

- 执行可视化（v0.5.0）：已部署并本地端到端验证；未在真实浏览器里看过动画效果（本环境浏览器被安全策略拦截，出口代理导致证书错误），下一任第一次登录生产时请点一条国奖预检确认状态栏逐段亮、节点转圈、结束后奶蛙有动作。
- 规则库（2026-11-30 核对）：索引 24 条（3 active + 21 review），备份 `rules/index.json.bak-pre-cleanup`；27 个旧版本目录在 `/opt/naiwa-superseded-20261130/library/`；5 条外院文件已解绑服务，仅作对照。
- 240 条黄金案例（微信群 `audit.zip` / `全部问答对照.md`）：服务器与本地均无，已请所有者上传；收到后解析为 12 模块 × 20 题写入 `data/agent/cases/` 新文件，不要覆盖 `scholarship-golden.json` / `p2-draft.json`。

- 已完成：共用内核、发布绑定、编排骨架、事项域 Router、国奖 / 国励 / 保研 / 综测四个服务闭环、双路复核、黄金案例入库、故障注入测试、`eval-agent` 40 条、前端步骤条与执行记录、`npm test`。
- 待所有者确认：`data/agent/cases/p2-draft.json` 8 条保研 / 综测案例改 `approved`；抽查推免包数值（82% / 18%、前 50%、外语门槛、放宽至 70%）；登录态页面点验。
- 可继续：再启 3–5 个服务（每个 = 规则包 + 事项域 + 案例 + 发布绑定）；`AGENT_LLM_EXTRACT` 模型抽取（预留未开）；前端服务页「资格预检」表单改读 `/api/published-rules`。
- 前端服务页「资格预检」表单仍读 `assets/js/data.js` 的前端规则副本，下一步改为读 `/api/published-rules`。

### P0（先做，直接影响可用与安全）

1. **AtomGit 尚未真正推送**  
   当前 `.env` 的 `ATOMGIT_TOKEN` 为空，`git push` 会要求用户名；本地有提交但仓库未更新。  
   需要：向项目所有者取得 AtomGit Access Token，写入服务器 `.env` 和本地 `.env`，然后执行 `node scripts/publish-atomgit.mjs`，或配置 Git 凭据后 `git push origin main`。

2. **管理员密码仍是 4 位**  
   当前管理员是 `admin`，密码由项目所有者设置为 4 位；必须改成至少 12 位强密码。  
   命令：`node scripts/set-password.mjs admin '更长的密码'`，再重启服务。

3. **登录/聊天没有限流**  
   当前没有登录失败锁定、没有聊天频率限制，存在暴力尝试和 API 额度消耗风险。  
   建议在 `server/index.js` 增加 IP+用户名滑动窗口限流，或由 Nginx `limit_req` 处理。

4. **备份与监控缺失**  
   `data/`、`rule-files/`、`.env` 没有自动备份；IP 证书只有约 6 天有效期。  
   建议：每日 tar/异地备份；外部 uptime 监测 `/api/health`；证书到期告警。

5. **大多数服务没有结构化规则**  
   国奖和国励有经过核对的自动预检规则。其他从厦大官网入口吸收的规则包仍需逐条核验，可在已接入的公开资料目录查阅依据。  
   导入文件在审核工作台的「导入资料核验」查看版本、适用范围和原文。上传发布流程仍支持国奖和国励，新增自动预检需实现对应服务的条件校验。

### P1（体验与数据质量）

6. **PDF / 旧版 `.doc` 仍不支持**  
   `server/index.js` 只支持 docx/md/txt/html；PDF 需加 `pdf-parse` 或 OCR，`.doc` 需先转 `.docx`。

7. **聊天保存在当前浏览器**  
   首页与各服务的聊天记录按登录账号 ID 保存在浏览器。退出后重新登录同一账号可恢复消息、官网引用和奖学金追问条件。清除该站点的浏览器数据会删除本地记录。  
   `POST /api/chat` 一次性返回，发送现有的近期消息窗口，服务端按关键词检索规则条款。

8. **上传安全**  
   目前只校验扩展名和 20MB 上限，没有 MIME/病毒扫描；`filename` 做了基础清洗但可继续加固。  
   建议：白名单 MIME、大小限制、病毒扫描、保存随机名。

9. **管理员工作台功能不足**  
   国奖和国励支持原文预览、规则 JSON 核验和服务绑定。版本对比及界面回滚仍待补齐。  
   建议：补 `/api/admin/rules/*` 和对应 UI。

10. **规则文件与索引一致性**  
    服务器已把内置包迁到 `rule-files/library/`，`rules/index.json` 的 `path` 已指向新路径；以后新增规则必须同时更新索引，避免 404。

### P2（工程化与产品化）

11. **没有自动化测试/CI**  
    `tools/` 下有本地测试脚本，但没有 `npm test`、没有 CI。建议先补 `test-engine`、`test-auth`、`e2e-ingest` 的自动化。

12. **HTTPS 只有 IP 证书**  
    大陆机房未备案域名会被拦截，因此当前用 IP 证书；6 天续期依赖定时器。正式产品建议买域名 + 备案，或在境外/香港服务器部署。

13. **敏感信息治理**  
    `.env` 已 600；但聊天会把用户描述发送到智谱。建议加隐私提示、敏感字段脱敏、日志不记录聊天原文。

14. **部分旧文档编码不统一**  
    `docs/` 中部分旧文件在 Windows 下出现过乱码；以本手册、`AGENTS.md` 和实际代码为准，后续统一用 UTF-8 重写。

---

## 6. 修改流程（下一任 AI 必须遵守）

1. **先读** `AGENTS.md`、`docs/工程手册.md`（系统长什么样）、`changelog/CHANGELOG.md` 和本手册（怎么运维）。
2. **先备份** 服务器 `data/`、`rule-files/`、`.env`。
3. **小步改动**：优先改中心逻辑，不要散落修改多个下游函数。
4. **本地验证**：
   ```bash
   node --check assets/js/app.js
   node --check assets/js/engine.js
   node --check server/index.js
   node --check server/llm.js
   node scripts/test-llm.mjs
   node scripts/test-chat-live.mjs
   node tools/e2e-ingest.mjs
   ```
5. **写更新日志 + 更新工程手册**：每次改动必须在 `changelog/` 写记录（格式见 `changelog/README.md`），并更新 `docs/工程手册.md` 对应章节与第 13 章变更登记，升 `package.json` 版本号。三件缺一不算完成。
6. **部署**：按第 2.4 节，部署后检查 `/api/health`、首页、`/api/chat`、规则上传流程。
7. **提交**：`git commit`；能用 AtomGit token 时 `node scripts/publish-atomgit.mjs` 或 `git push origin main`。
8. **回滚**：保留 `/opt/naiwa-backup-*.tar.gz`；停服务 → 解压旧备份 → 重启。

---

## 7. 快速验收清单

- [ ] `https://118.126.97.79/` 返回 200，登录页正常
- [ ] `/api/health` 返回 `llm:true`，`llm_primary` / `llm_fallback` 均有模型与配置状态
- [ ] 首页/服务页聊天能返回主模型或备用模型回复（主模型 503 时自动切 `glm-4-flash`）
- [ ] 服务页提示词在输入框上方，点击可填入
- [ ] 管理员 `admin` 能登录，密码不是 4 位弱密码
- [ ] 学生上传 → 管理员审核 → AI 吸收 → 规则包写入 `rule-files/library/`
- [ ] `rule-files/README.md` 存在；`rule-files/pending|inbox|library` 权限为 `ubuntu`
- [ ] `systemctl status naiwa-campus-rule` 为 active
- [ ] `nginx -t` 通过，证书剩余时间 > 2 天
- [ ] `.env`、`data/` 不在 AtomGit 仓库
- [ ] `changelog/` 有本次改动记录
- [ ] `/api/health` 的 `agent_mode` 与 `.env` 一致；`npm test` 三项全过
- [ ] `/api/admin/published` 能看到国奖 2026.2 绑定；`/api/admin/traces` 有记录
- [ ] 学生端问「我大三排名 15% 没挂科能申请国奖吗」显示步骤条、追问选项与「查看依据与执行记录」

---

## 8. 交接边界

- 加分问答：缺少当年文件时可参考适用对象和计分口径相符的最近往年文件；必须注明文件年份及“按往年文件参考计算，待当年文件确认”，并区分综测与推免。

- 不要把 `.env`、`data/`、`rule-files/` 运行数据提交到 AtomGit；
- 不要在聊天、日志、截图中输出 API key、AtomGit token、SSH 私钥、管理员密码；
- 不要绕过 `AGENTS.md` 的五态约定；
- 桌面宠物：原包运行代码位于 `assets/pet-source/`（`pet.html`、`pet.css`、`pet.js`），通过 `assets/js/pet-source.js` 以 Shadow DOM 隔离加载，保留 6 帧走路、大笑、拖动、动作面板（含睡觉/起床）并放大思考气泡；原包右上角头像和底部状态工具条已隐藏。主站 `.agent-avatar` 与聊天 `.msg-avatar-agent` 由 `assets/js/avatar-switch.js` 提供左键互动选项、右键头像切换；任意位置右键取消选中并停止走路，取消后点击其他位置不移动，点击奶蛙恢复选中；奶蛋睡觉使用 `egg_sleep.png` 和 Zzz。状态分别保存在 `nw_pet_enabled` 与 `nw_agent_avatar`。宠物不调用后端接口。
- 修改前如果无法确认，先读代码和本手册，不要猜。


## 2026-11-29 全模块问答检查与修正

- 完成12模块各20题，共240次线上问答，保存问题、回答和引用供复查；本次检查针对聊天服务，不代表页面交互全部通过。
- 聊天注入当前模块名称和说明，默认按航院本科生筛选，避免短问题串到其他奖项或研究生制度。
- 接入已导入的学校奖助、学分与历史学籍公开原文；历史文件须注明范围。禁止将奖学金规则当作转专业、缓考、学分认定、报销依据。
- 缺少当年规则可按适用的最近往年文件参考计算并标年份；找不到原文不编造数值、材料要求或资格结论。
- 更正此前MathorCup推免团队三等奖5分的错误：2025修订办法第8页普通竞赛全国三等奖个人基准为3分，特定三项赛事另表的5分不适用MathorCup。团队总分为基准分乘认定人数，再由教师按贡献分配并公示；认定库MathorCup原文位于PDF第4页。
- 补入推免原件第3—12页核验摘录，区分综合排名的学业82%/考核18%与考核内部科研20%/竞赛60%/综合表现20%。2025修订办法适用2025—2027年；竞赛库标题仅为2025—2026年，后续年度认定须另核对。
- 志愿时长基础分按2025综测原文：累计满20小时后按全部认定时长×0.05，上限3分，其他荣誉另核对。
- 没有相关政策原文的事项明确提示资料缺口和负责部门；未补齐当年文件的模块仍需继续收集资料。


### 全模块问答检查最终记录（2026-11-29）

- 本轮范围为12模块×20题；另12组连续对话共24轮。保存首轮240题、完整复查240题、最后108题重点复查及15项最终关键事实核验。完整复查和最新重点复查均HTTP 200，15项关键事实检查通过。HTTP成功不表示所有自由生成解释均准确；缺少现行材料的模块仍提示资料缺口。
- 新增server/verified-answers.js：对重复出现的高风险错误按核验原文直接作答，区分国奖、国励、助学金；优秀奖七类最多两项；新生、第二学士及交流生范围；优干一年以上；推免整体82/18和考核内部20/60/20；综测学术竞赛档位和团队折算。
- 更正旧答：航院2025修订细则PDF第14页明确国奖/国励前三个学期志愿累计至少20工时。此前“公开通知未单列时长门槛”忽略了配套细则，不再使用。第7页当学年志愿时长基础分仍为满20小时按全部时长×0.05，最高3分。
- 更正旧答：MathorCup全国三等奖普通竞赛个人基准3分，团队总分3×认定人数再按贡献分配，不能用特殊赛事另表的5分。普通比赛表与特定比赛表必须分别解释。
- 连续追问优先识别当前问题；时长采用最近一次给定值，20小时改为19小时后计0分。
- 无正文、仅有PDF分段的来源也可引用，修复相关专项答复读取空正文报错。
- 2005历史学籍文件不作现行确定结论；创新学分缺年级计分附件不猜数值；报销无原件不编造标准。
- 本地完整报告位于工创赛/audit/检查报告.md及全部问答对照.md。后续优先补最新学籍、转专业、考试流程、财务报销、困难认定及创新学分附件；前端完整交互验收尚未执行。


## 2026-12-01 v0.10.1 基线与材料时限修复

以线上0.10.0快照为基线，旧sitepatch不作为部署源。已发布绑定不作变更。修复Windows测试路径、独立review发布测试夹具、按已发布版本核验引用；资格测试与路径测试分离。修复附件资格问句误路由。材料按结构化checklist区分国奖/国励、例外材料和汇总主体；时限优先结构化字段，区分成果取得与申请提交，未知年度不外推旧截止。验证：npm test、npm run test:agent、test-policy-paths；评测40/40。后续仍须处理竞赛版本与总成绩计算、证据展示和稳定性评测。


## v0.11.0 核心竞赛和推免总成绩路径

新增recommendation_score：只用已发布R-08计算百分制学业分×82%+考核总分×18%，拒绝把排名或绩点当百分制。新增可复算结果、缺项追问、数值边界和引用。竞赛识别增加CMC别名，过滤纯年份伪别名及条目年度；普通赛不回退特殊赛分表，综测不得自动用推免赛事级别，团队奖须说明基准与最终贡献分配。Verifier不再因其他档位原文出现某数字就放行本次错误分值。无模型排版完整保留材料条件、历史参考提示和引用编号。

验证：npm test、npm run test:agent、test-core-score-paths均通过；原有资格评测40/40。这些结果不等于真实模型pass^5达标。未修改已发布规则、线上账号或环境配置。

新增文件server/agent/paths/recommendation-score.js、tools/test-core-score-paths.mjs；变更章节4.2/4.10/10/13。仍待继续：证据地图完整字段与界面、多轮改口全面回归、真实模型稳定性、路径候选审核后台、邮箱账号体系。


## 2026-12-01 v0.11.1：收录失败工单闭环方案

- 原文归档：[奶蛙 · 失败工单闭环方案 v2](奶蛙-失败工单闭环方案-v2.md)，保留用户提供的原始内容。
- 文档状态：待实施设计参考，方案内操作要求不代表已执行功能或自动发布授权。
- 衔接后续执行记录中的“候选路径与失败样本审核后台”。落地时验证误报率、模型调用预算，并要求fixed工单有回归用例和通过记录。
- 本次仅添加项目文档、关联入口和更新记录；验证文件摘要一致及链接目标存在。


## 2026-12-01 v0.12.6 证据地图与优化路线

新增docs/优化路线与验收.md，以证据地图、多轮、稳定性评测、失败工单、资料路径、账号、比赛交付顺序推进。新增server/agent/evidence-map.js提供有限字段的展示契约：规则版本、学院年级批次、缺口、下一步、公式与参考说明。资格及可插拔路径回复携带evidence_map；前端折叠呈现，历史会话保存并恢复引用版本、页码与公式。没有原文页码则明确缺失，不推测。修正前端复核说明，不将有限自动校验称为全部事实已确认。新增test-evidence-map.mjs，覆盖持久化、DOM呈现与不安全链接拒绝。适用性仍需核对原文，历史档案的展示字段不是发布规则依据。更新章节3/4.2/5/7/10/13；测试npm test及npm run test:agent。

## 2026-12-01 多轮修复 v0.12.6

多轮分数追问保存原路径与累计上下文；裸分数只绑定明确追问字段。完成计算清空追问，明确纠正使用新值；历史摘要指纹限制跨会话状态复用。明确切换事项优先于旧页面服务；比较仅取用户点名事项的已发布规则。志愿累计工时基础分按已发布A-18可复算，区分学年综测与前三学期资格工时。 部署保留已发布规则绑定及账号数据；回滚路径以发布输出为准。离线测试不代表真实模型稳定性已达标，下一步执行300题以上及重复5次评测。

## 2026-12-01 v0.12.6 长对话与评测记录

长对话仅发送最近12条消息时，使用最近4条用户消息指纹衔接；总成绩保存已解析的最新两项分数，避免长对话截断丢失考核分。60次连续纠正回归通过。真实线上82题各5次，共410次路径、分值、引用断言通过；pass^5=82/82，中位8.5秒、P95=15.031秒，模板降级155次。其余240题未完成逐题语义裁定，阶段3仍进行中。数据见evaluation/stability-report.json与live-results.jsonl。
