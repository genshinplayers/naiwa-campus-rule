# AGENTS.md

## 入口

- 工程手册：`docs/工程手册.md`（页面 / 功能 / 数据 / API / 目录 / 红线的权威说明，改完必须更新）
- 网页：`index.html`（服务大厅 + 左侧服务菜单 + 服务页；工具：规则库/自测/依据来源/导出）
- 服务目录：`services/index.json`（菜单与聊天提醒词的唯一来源）
- 服务端：`node server/index.js`（默认 `http://127.0.0.1:8787`）
- Skill 入口：`SKILL.md`；每条规则：`skills/<rule_id>/SKILL.md`
- 机器规则：`rules/library/<rule_id>/<version>/rule_pack.json`

## 约定

1. **五态**：`MATCH / MISMATCH / UNKNOWN / EXCEPTION / MANUAL`。`UNKNOWN` 不得折叠成 `MISMATCH` 或 `MATCH`。
   - 预检数值缺失用空值传给引擎。申请状态按规则条款的申请窗口计算，与资格结论分别展示。
2. 每条结论必须带 `clause_id` 与原文 `quote`；无依据就明确说「未找到依据」。
3. 自动抽取的规则包 `status: review`，未经人工核验不得当作最终依据。
4. 前端渲染只用 DOM API / `textContent`，禁止把上传内容或模型输出拼进 `innerHTML`。
5. Token 只通过请求头或 `.env` 传入，不写入仓库、不写日志。
6. **更新三件套（强制）**：每次改代码、配置、规则或部署，必须同时完成：
   - 在 `changelog/` 新增 `YYYY-MM-DD.md`，并更新 `changelog/CHANGELOG.md`（详见 `changelog/README.md`）；
   - **更新 `docs/工程手册.md`**：改到哪个页面 / 功能 / API / 数据结构 / 文件 / 部署 / 测试，就改对应章节，并在第 13 章「变更登记」加一行；
   - 升 `package.json` 版本号（功能 +0.1.0，修复 +0.0.1），同步手册顶部版本号。
7. 接管服务器、改部署方式或新增接口时，同步更新 `docs/AI接管手册.md`（运维视角）与 `docs/工程手册.md`（系统结构视角）。
8. 动手前先读 `docs/工程手册.md` 第 0、3、11 章。

## 国奖和国励预检

- 规则提问走带来源的问答。个人资格请求与补充个人条件仍走资格预检。

- 首页和服务页识别对话中明确提供的事实，以相同的五态引擎判定。缺少事实时追问，超出适用学院或批次时提示核实。
- 已吸收的提交进入「条款待核验」。管理员对照原文确认后，将版本绑定到学生端服务。草稿保存在规则库，当前生效版本保存在 data/published-rules.json。
- 资格、申请窗口以及材料清单分别核对。材料可按奖项与例外条件筛选，引用记录原文摘录。

## 官网资料与引用

- 官网导入文件的核验结果按规则版本登记在 rule-files/import-reviews/index.json。审核工作台可对照原文和摘录；查阅结论独立于自动预检发布。

- 公开资料目录保留官网标题、日期、对象和附件链接。问答引用按批次及 PDF 原页码区分。
- 公开通知可供查阅及问答。纳入自动资格预检前仍按结构化规则发布流程核验。
- 包含学生姓名、学号的候选名单不进入网站目录和问答索引。

## 保研推免和竞赛

- 泛问竞赛方向时展示官方名单中的代表性赛事、赛事级别及页码。竞赛目录支持按官方分类浏览。

- 展示校内推荐和招生接收的适用范围。竞赛库、年度立项、创新学分及综测原件用于相应查询，不能自动折算成航院推免分。
- 保研竞赛引用务必保留官方赛事全名、原件页码或表格、赛事级别和届次。
- Mathor Cup 问答应引用航院 2025-2026 推免竞赛认定库。全国三等奖个人基准为3分；团队总分为3分乘认定人数，再由指导教师按贡献认定最终个人分数。不得将特定赛事另表的5分套用于MathorCup，同时核对证书全称和适用届次。
- 计算综测或推免加分时，如无当年加分文件，可按适用对象和计分口径相符的最近往年文件给出参考计算；必须标明文件年份，并注明“按往年文件参考计算，待当年文件确认”。不得把往年分值说成当年已确认，也不得混用综测与推免口径。

## 认证与角色

- 学生 `role=user`：使用基础功能 + 上传规则文件（进入 `pending` 待审核）；
- 管理员 `role=admin`：审核通过/驳回；通过后可「启动 AI 吸收」，生成规则包与 Skill；
- 会话：HttpOnly `nw_session` Cookie；密码 scrypt+盐；`/api/admin/*` 服务端校验；
- 初始账号自动 seed：`admin/admin123`、`student/student123`，上线前必须修改；
- 数据：`data/users.json`、`data/submissions.json`、`data/audit.json`（均已忽略）。

## 上传与发布流程

```
前端选择文件
  → POST /api/ingest（原始字节 + X-Filename）
  → 服务端抽取文本（docx 零依赖解析；doc/pdf 给出人话提示）
  → 按「第X条」切分
  → 生成 rules/library/<id>/<ver>/rule_pack.json + source.md
  → 生成 skills/<id>/SKILL.md
  → 更新 rules/index.json
  → 若带 AtomGit 配置：上传原件 + 提交上述文件
```

## AtomGit

- API base：`https://api.atomgit.com/api/v5`
- 认证：`Authorization: Bearer <token>`
- 新建/更新文件：`POST/PUT /repos/{owner}/{repo}/contents/{path}`
- 附件：`POST /repos/{owner}/{repo}/file/upload`（≤20MB）
- 更新文件必须带原文件 Blob SHA（`publish-atomgit.mjs` 已处理）

## 规则文件目录

服务器上统一放在 `/opt/naiwa-campus-rule/rule-files/`：

- `pending/`：学生上传、待审核的原始文件
- `inbox/`：已通过审核并完成 AI 吸收的原始文件
- `imports/`：从厦大官网抓取的公开依据原文（HTML/PDF）与 `source.txt`
- `library/<rule_id>/<version>/`：`rule_pack.json`、`source.md`、`meta.json`

本地开发默认使用项目根目录下的 `rule-files/`，可通过 `RULE_FILES_DIR` 覆盖。该目录已加入静态路径屏蔽，外网不可直接下载。

## AI 条款抽取

- 主 Provider：SiliconFlow（OpenAI 兼容），免费模型 `XingChenAGI/Xing4.1-Preview`
- 主 Base URL：`https://api.siliconflow.cn/v1`
- 备用 Provider：智谱 BigModel，`glm-4-flash`
- 备用 Base URL：`https://open.bigmodel.cn/api/paas/v4`
- 调用顺序：主模型失败（401/429/503/超时/空响应）自动切备用
- 环境变量：`LLM_PRIMARY_BASE_URL`、`LLM_PRIMARY_MODEL`、`LLM_PRIMARY_API_KEY`；`LLM_FALLBACK_BASE_URL`、`LLM_FALLBACK_MODEL`、`LLM_FALLBACK_API_KEY`；兼容旧 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY`（只写入 `.env`，不提交、不打印）

## 聊天 Agent

- 聊天记录和奖学金追问条件保存在当前浏览器，按登录账号 ID 和会话恢复。服务器仍只接收回答所需的近期消息。

- AI 回复通过 assets/js/chat-markdown.js 渲染 Markdown 和 LaTeX 公式。用户输入和预检结果按文本显示，官网依据继续使用现有引用组件。

- 前端首页与服务页使用对话式 Agent：提示词在输入框上方，回答以聊天气泡呈现。
- `POST /api/chat`（需登录）：接收 `messages` 与可选 `context`，由服务端调用主/备模型 `chat/completions` 返回 `reply`；返回带 `model / provider / fallback` 便于核对实际使用哪一路。
- 服务页会把当前规则条款拼进 `context`；无依据时模型必须明确回答「未找到依据」。

## 当前范围

- 已支持：docx/md/txt/html 抽取、条款切分、规则包/Skill 生成、五态判定、追问、导出、AtomGit 提交。
- 可选：配置主模型或备用模型 key 后，上传时自动把条款抽成条件；未配置则生成 `status: review` 的条款包。
- 未支持：PDF、旧版 `.doc`（提示转存）。
- 宠物功能：左侧栏工具列表中的「启动奶蛙宠物」开关；原包运行代码在 `assets/pet-source/`，由 `assets/js/pet-source.js` 通过 Shadow DOM 加载，保留 6 帧走路、大笑、拖动、动作面板（含睡觉/起床）并放大思考气泡；原包右上角头像和底部状态工具条隐藏，改由主站顶部 Agent 头像和聊天「奶」头像提供左键互动选项、右键头像切换；任意位置右键会取消选中并停止走路，取消后点其他位置不移动，点击奶蛙恢复选中。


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

## Agent 2.0（2026-11-30，v0.3.0）

- 五态判定内核在 `shared/engine-core.js`，前端 `<script>` 与服务端 `server/agent/engine-node.js` 共用；禁止在别处复制判定逻辑。
- `server/agent/`：`router`（事项识别）→ `planner`（确定性 6 步计划）→ `tools`（白名单、超时、错误码）→ `verifier`（引用 / 版本 / 五态 / 数值 / 越权复核）→ Trace。是否满足条件只由引擎决定，模型不得直接给出资格结论，也不得改写引擎结论。
- **Agent 只读取已发布绑定**：`data/published-rules.json`。发布入口 `POST /api/admin/publish`（管理员，需 `confirmed:true`，规则必须 `status=active`）；`rules/index.json` 的 active 不等于已发布。
- 工具预算：每次请求最多 6 次工具调用、2 次重规划；`ask_user` 结束本轮，缺事实时 `need_info` 是合法终点，不得为了答完而猜测。
- 每条 Profile 事实必须带 `source / confidence / updated_at / evidence`，只写用户明确说过的事实；新回答覆盖旧值；「不清楚」记为未知而不是删除。
- 黄金案例只有 `status=approved` 且规则版本一致、事实键完全匹配时才可在线复用；不得把「存问答」称为蒸馏。
- Trace 落盘 `data/agent/traces/YYYY-MM-DD.jsonl`，姓名 / 学号 / 手机 / 邮箱 / Token 必须脱敏；管理员回放 `GET /api/admin/traces`、`GET /api/admin/traces/:id`。
- `AGENT_MODE=legacy|shadow|orchestrator`（`.env`）：legacy 为默认与回退路径；shadow 只记录不改用户可见结果；orchestrator 仅接管已发布绑定的奖学金个人资格预检，其余事项走旧链路。
- 改动 `server/agent/`、`shared/engine-core.js` 或 `/api/chat` 契约后必须运行 `npm test`，并更新 `docs/AI接管手册.md`。

## Agent 2.0 P2（2026-11-30，v0.4.0）

- 事项域在 `server/agent/domains/`（`common` 奖学金 / `recommendation` 保研 / `assessment` 综测）。新增一个可预检服务的步骤：写规则包 → `rules/index.json` 标 `active` → `services/index.json` 绑 `rule_refs` → 新建域文件并在 `index.js` 注册 → 补 `test-agent.mjs` 与 `eval-agent.mjs` 案例 → 发布绑定。不要回到在 `router.js` 里写关键词硬编码的做法。
- 已发布绑定的服务：`national-scholarship`、`inspirational-scholarship`（国奖包 2026.2）、`graduate-recommendation`（推免包 2025.7）、`comprehensive-assessment`（综测包 2025）。Agent 只认 `data/published-rules.json`。
- 双路复核：`ineligible` 或 `exception_applied` 必经 `audit_verdict`；模型 `agree:false` 一律降为 `manual_review`，不得由模型直接改结论；模型不可用时 `skipped` 并维持引擎结论，不算失败。`AGENT_DUAL_AUDIT=0` 仅用于调试。
- 规则库里「综测」的两条旧条目是错导入（研究生联培 / 公示名单），不要引用；综测依据只认 `aero-comprehensive-assessment-2025`。推免依据只认 `aero-graduate-recommendation-2025`（扫描件 OCR，改动数值须回原 PDF 核对）。
- 黄金案例：`data/agent/cases/*.json` 只用 `tools/sync-cases.mjs` 写入，手改须同步 `assets/js/data.js`；`reviewed` 不在线命中，改 `approved` 前必须人工逐条核对。
- 改动 Agent 后必跑 `npm run test:agent`（含 `eval-agent` 40 条）；评测不过不得部署。

## Agent 执行可视化（2026-11-30，v0.5.0）

- `POST /api/chat/stream`（需登录，入参同 `/api/chat`）：SSE 进度流，帧序 `start` → `step`×N → `done{status, body}` / `error{message}`。响应头 `X-Accel-Buffering: no`，Nginx 需对该路径 `proxy_buffering off`。
- 进度事件来自 `orchestrator.handle({ onStep })`：`route / plan / step / verify / fallback / done`。只含工具名、阶段、状态、摘要、耗时、序号；禁止把模型思维链、用户原文、Prompt 放进事件。
- 新增工具必须同时在 `server/agent/schemas.js`（TOOL_SPECS）、`assets/js/agent-client.js`（TOOL_TEXT / TOOL_HINT / stageOfTool）登记，否则执行树没有中文名和阶段归属。
- 前端只用 `textContent / createElement`，禁止 `innerHTML`；`tools/test-agent-client.mjs` 的 DOM 垫片会对 `innerHTML` 抛错。
- 奶蛙联动：`window.__nwPetSource.react(key, text, ms)`，key ∈ `laugh | think | nod`；宠物未加载时静默跳过。改动宠物原包只加外部 API，不改原包行为。
- 对话附件（v0.6.0）：前端只传 `attachments:[id]`，正文由服务端从 `data/agent/attachments/` 加载；意图判定只看用户原话，附件正文只用于抽事实和旧链路提示词；事件 / Trace 不记正文。
- 本地测试：`npm test`（引擎 / Agent / 前端呈现层）、`npm run test:agent`（含 SSE 端到端与评测）。`tools/test-chat-stream.mjs` 会在 127.0.0.1:8797 起服务并写本地 `data/`。

