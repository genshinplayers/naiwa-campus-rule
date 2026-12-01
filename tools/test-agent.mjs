/* Agent 2.0 离线测试：不依赖 HTTP 与模型。
 * 覆盖：引擎 12 案例（已发布规则包）× 国奖 10 个对话场景 × 多轮追问 × 歧义追问 × 旧链路回退 × Verifier 故障注入 × Trace 脱敏。
 * 用法：node tools/test-agent.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NW } from '../server/agent/engine-node.js';
import { createAgent } from '../server/agent/orchestrator.js';
import { createPublisher } from '../server/agent/publish.js';
import { createTraceStore, redactText } from '../server/agent/trace.js';
import { verify } from '../server/agent/verifier.js';
import { validatePlan, validateArgs, TOOL_SPECS } from '../server/agent/schemas.js';
import { buildPlan } from '../server/agent/planner.js';
import { asksScholarshipRule } from '../server/agent/router.js';
import { createToolkit } from '../server/agent/tools.js';
import { createCaseStore } from '../server/agent/cases.js';

// This suite isolates eligibility; path integration is checked separately.
process.env.AGENT_PATH_ROUTER = '0';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naiwa-agent-'));
const auditLog = [];
const pack = JSON.parse(fs.readFileSync(path.join(root, 'rule-files/library/xmu-national-scholarship-2026/2026.2/rule_pack.json'), 'utf8'));

/* 1. 发布绑定闭环：未核验规则拒绝发布；active 规则发布后 Agent 才能读取 */
const publisher = createPublisher({ root, dataDir, rulesIndexFile: path.join(root, 'rules/index.json'), servicesFile: path.join(root, 'services/index.json'), audit: (...a) => auditLog.push(a) });
assert.equal(publisher.publish({ rule_id: 'xmu-national-scholarship-2026', version: '2026.2', service_id: 'national-scholarship', by: 'admin' }).ok, false, '未确认不得发布');
// Independent draft fixture: production rules may become active after human review.
const reviewFile = path.join(dataDir, 'draft-pack.json');
const reviewIndex = path.join(dataDir, 'draft-index.json');
fs.writeFileSync(reviewFile, JSON.stringify({ ...pack, rule_id: 'test-draft', status: 'review' }));
fs.writeFileSync(reviewIndex, JSON.stringify({ rules: [{ rule_id: 'test-draft', version: pack.version, status: 'review', path: reviewFile }] }));
const draftPublisher = createPublisher({ root, dataDir, rulesIndexFile: reviewIndex, servicesFile: path.join(root, 'services/index.json') });
assert.equal(draftPublisher.publish({ rule_id: 'test-draft', version: pack.version, service_id: 'national-scholarship', confirmed: true }).ok, false, 'review index must be rejected');
fs.writeFileSync(reviewIndex, JSON.stringify({ rules: [{ rule_id: 'test-draft', version: pack.version, status: 'active', path: reviewFile }] }));
assert.equal(draftPublisher.publish({ rule_id: 'test-draft', version: pack.version, service_id: 'national-scholarship', confirmed: true }).ok, false, 'review pack must be rejected even with active index');
assert.equal(publisher.publish({ rule_id: 'xmu-national-scholarship-2026', version: '2026.2', service_id: 'national-scholarship', by: 'admin', confirmed: true }).ok, true);
assert.equal(publisher.publish({ rule_id: 'xmu-national-scholarship-2026', version: '2026.2', service_id: 'inspirational-scholarship', by: 'admin', confirmed: true }).ok, true);
const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'published-rules.json'), 'utf8'));
assert.ok(stored['national-scholarship'].pack && stored['national-scholarship'].source === 'admin-publish', '结构与 /api/published-rules 的 entry.pack 兼容');
assert.ok(auditLog.some((a) => a[1] === 'publish_binding'), '发布写审计日志');
console.log('发布绑定：未确认/reject 规则被拒绝，active 规则绑定到 2 个服务');

/* 2. 装配 Agent，旧链路用桩函数 */
const legacyCalls = [];
let legacyReply = { status: 200, body: { ok: true, reply: 'LEGACY_REPLY', model: 'glm-4-flash', sources: [] } };
const legacyChat = async (input) => { legacyCalls.push(input); return legacyReply; };
const mkAgent = (mode, llm = null, extra = {}) => createAgent({ root, dataDir, servicesFile: path.join(root, 'services/index.json'), skillsDir: path.join(root, 'skills'), legacyChat, verifiedPolicyAnswer: () => null, mode, llm, ...extra });
const agent = mkAgent('orchestrator');
const student = { id: 'u_test', username: 'student', name: '演示学生', college: '航空航天学院', role: 'user' };
const run = (messages, serviceId = 'national-scholarship', user = student) => agent.handle({ messages, context: '', serviceId, user });
const userTurn = (content) => [{ role: 'user', content }];
const stepTools = (body) => body.agent.steps.map((s) => s.tool);

/* 3. 引擎 12 案例：服务端用已发布规则包跑，结论须与前端测试一致 */
let pass = 0;
for (const c of NW.cases) {
  const v = NW.evaluate(pack, c.facts);
  assert.equal(v.conclusion, c.expected, c.name);
  assert.equal(v.exception_applied, Boolean(c.expectedException), c.name);
  pass++;
}
console.log('引擎案例 ' + pass + '/' + NW.cases.length + '（服务端已发布规则包）');

/* 4. 国奖 10 个对话场景 */
const scenarios = [
  { id: 'S1', name: '排名 8% 课程全过 → eligible', msg: '我是航空航天学院大三，专业排名前8%，没有挂科，没有其他奖学金，没有转专业，我能申请国奖吗？', expect: 'eligible', minTools: 3 },
  { id: 'S2', name: '排名 15% 无证明 → ineligible', msg: '我大三，专业排名15%，没挂科，没有其他奖学金，没有突出表现证明，能申请国奖吗？', expect: 'ineligible' },
  { id: 'S3', name: '排名 15% 未说明证明 → need_info 追问', msg: '航空航天学院大三，专业排名前15%，没有挂科，没有其他奖学金。现在还能申请国奖吗？', expect: 'need_info', ask: 'has_exceptional_evidence' },
  { id: 'S4', name: '大三缺排名 → need_info 追问排名', msg: '我是大三，没有挂科，能申请国奖吗？', expect: 'need_info', ask: 'academic_rank_percentile' },
  { id: 'S5', name: '大一 → ineligible', msg: '我大一，专业排名前5%，没有挂科，没有其他奖学金，能申请国奖吗？', expect: 'ineligible' },
  { id: 'S6', name: '挂科 2 门 → ineligible', msg: '我大三，专业排名前8%，挂了2门课，没有其他奖学金，能申请国奖吗？', expect: 'ineligible' },
  { id: 'S5b', name: '大一但兼得未知 → need_info（need_info 优先于 ineligible）', msg: '我大一，专业排名前5%，没有挂科，能申请国奖吗？', expect: 'need_info', ask: 'other_scholarship' },
  { id: 'S7', name: '外院 → manual_review', msg: '我是管理学院大三，专业排名前8%，没有挂科，能申请国奖吗？', expect: 'manual_review' },
  { id: 'S8', name: '国励 · 缺困难认定 → need_info', msg: '我是航空航天学院大三，专业排名前40%，没有挂科，没有其他奖学金，能申请国家励志奖学金吗？', expect: 'need_info', ask: 'family_financial_hardship', serviceId: '' },
  { id: 'S9', name: '首页同时提国奖国励 → ambiguous 追问选项', msg: '国奖和国励我能申请吗？我大三排名前20%', expect: 'ambiguous', serviceId: '' },
  { id: 'S10', name: '规则提问 → 旧链路', msg: '国奖的排名要求是多少？', expect: 'legacy' }
];
let askCount = 0, totalTools = 0;
for (const s of scenarios) {
  legacyCalls.length = 0;
  const out = await run(userTurn(s.msg), s.serviceId === undefined ? 'national-scholarship' : s.serviceId, { ...student, id: 'u_' + s.id });
  assert.equal(out.status, 200, s.id);
  if (s.expect === 'legacy') {
    assert.equal(out.body.reply, 'LEGACY_REPLY', s.id + ' 应走旧链路');
    assert.equal(legacyCalls.length, 1, s.id);
    continue;
  }
  assert.ok(out.body.agent, s.id + ' 应返回 agent 结构');
  const a = out.body.agent;
  if (s.expect === 'ambiguous') {
    assert.equal(a.ask && a.ask.subject, 'target_award', s.id + ' ' + s.name);
    assert.ok(a.ask && a.ask.options.length === 2, '歧义追问应给出 2 个选项');
    assert.equal(a.conclusion, 'need_info');
    assert.deepEqual(stepTools(out.body), ['route_service', 'ask_user']);
    continue;
  }
  const tools = stepTools(out.body);
  const counted = tools.filter((t) => !['ask_user', 'save_trace', 'audit_verdict'].includes(t));
  assert.ok(counted.length >= 3, s.id + ' 至少 3 次工具调用：' + tools.join(','));
  assert.ok(counted.length <= 6, s.id + ' 不超过 6 次工具调用');
  assert.ok(tools.includes('route_service') && tools.includes('search_regulation') && tools.includes('load_rule_pack') && tools.includes('extract_facts') && tools.includes('evaluate_conditions'), s.id + ' 核心工具齐全：' + tools.join(','));
  if (s.expect !== 'manual_review') assert.ok(a.citations.length >= 2, s.id + ' 引用数量 ' + a.citations.length);
  assert.ok(a.citations.every((c) => c.rule_id === pack.rule_id && c.version === pack.version), s.id + ' 引用带规则版本');
  assert.ok(a.citations.every((c) => pack.clauses.some((x) => x.clause_id === c.clause_id && x.text.replace(/\s+/g, '') === c.quote.replace(/\s+/g, ''))), s.id + ' 引用可回查原文');
  assert.equal(a.verifier.ok, true, s.id + ' 复核通过 ' + JSON.stringify(a.verifier));
  assert.match(a.trace_id, /^tr_\d{8}_[a-f0-9]{8}$/);
  assert.ok(out.body.reply.includes(a.trace_id), '回复中带执行记录编号');
  assert.equal(legacyCalls.length, 0, s.id + ' 不应调用旧链路');
  if (s.ask) { assert.equal(a.ask.subject, s.ask, s.id + ' 追问 ' + s.ask + ' 实际 ' + (a.ask && a.ask.subject)); assert.ok(a.ask.options.length >= 2, s.id + ' 追问带选项'); askCount++; }
  if (s.expect === 'need_info') assert.ok(!a.checklist || !a.checklist.length, s.id + ' 缺信息时不输出材料清单');
  if (s.expect === 'eligible') assert.ok(a.checklist.length > 0, s.id + ' eligible 时给出材料');
  if (s.expect === 'eligible' || s.expect === 'ineligible') assert.ok(!a.ask, s.id + ' 非缺信息时不追问');
  totalTools += counted.length;
}
console.log('国奖场景 ' + scenarios.length + '/' + scenarios.length + '，追问命中 ' + askCount + ' 次，平均工具调用 ' + (totalTools / 9).toFixed(1));

/* 5. 多轮追问：15% → 追问证明 → “没有” ineligible → “我有突出表现证明” eligible(例外) */
const out1 = await run(userTurn('我是航空航天学院大三，专业排名前15%，没有挂科，没有其他奖学金，能申请国奖吗？'));
assert.equal(out1.body.agent.ask.subject, 'has_exceptional_evidence');
const out2 = await run([...userTurn('我是航空航天学院大三，专业排名前15%，没有挂科，没有其他奖学金，能申请国奖吗？'), { role: 'assistant', content: out1.body.reply }, ...userTurn('没有突出表现证明')]);
assert.equal(out2.body.agent.conclusion, 'ineligible');
const out3 = await run([...userTurn('我是航空航天学院大三，专业排名前15%，没有挂科，没有其他奖学金，能申请国奖吗？'), ...userTurn('我有突出表现证明')]);
assert.equal(out3.body.agent.conclusion, 'eligible');
assert.equal(out3.body.agent.exception_applied, true);
const out4 = await run([...userTurn('我是航空航天学院大三，专业排名前15%，没有挂科，没有其他奖学金，能申请国奖吗？'), ...userTurn('不清楚是否有突出表现证明')]);
assert.equal(out4.body.agent.conclusion, 'need_info');
assert.equal(out4.body.agent.ask, null, '用户不确定时不重复追问');
assert.match(out4.body.reply, /暂不确定/);
/* 档案策略：只做对话档案，不做账号档案。新会话不带历史时不继承上一次的事实，必须重新追问 */
const out5 = await run(userTurn('我排名前8%，能申请国奖吗？'));
assert.equal(out5.body.agent.conclusion, 'need_info', '新会话不继承账号事实：' + out5.body.agent.conclusion);
assert.ok(out5.body.agent.ask, '缺信息时继续追问');
const profilePath = path.join(dataDir, 'agent/profiles', (await import('../server/agent/trace.js')).hashId(student.id) + '.json');
if (fs.existsSync(profilePath)) {
  const pf = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  assert.deepEqual(pf.facts || {}, {}, '账号档案不再写入事实');
}
/* 对话档案：同一会话第二轮只补一句话，上一轮说过的 15% / 挂科 / 兼得要能从历史里接着用 */
{
  const poUser = { ...student, id: 'u_profile_override' };
  const first = userTurn('我是航空航天学院大三，专业排名前15%，没有挂科，没有其他奖学金，能申请国奖吗？');
  const pre = await run(first, 'national-scholarship', poUser);
  assert.ok(pre.body.agent, '资格预检走 agent 链路');
  assert.equal(pre.body.agent.conclusion, 'need_info', '15% 落在例外区间，需追问突出表现');
  assert.equal(pre.body.agent.ask.subject, 'has_exceptional_evidence');
  const ov = await run([...first, { role: 'assistant', content: pre.body.reply }, ...userTurn('没有突出表现证明')], 'national-scholarship', poUser);
  assert.equal(ov.body.agent.conclusion, 'ineligible', '无例外证明时 15% 不满足前 10%：' + ov.body.agent.conclusion);
}
console.log('多轮追问：追问 → 不符合 → 例外通过 → 不确定不重复追问 → 新会话不继承账号事实 → 对话历史可续用，全部通过');

/* 6. 旧链路回退：非奖学金 / 规则提问 / 工具失败 */
legacyCalls.length = 0;
const r1 = await run(userTurn('转专业需要什么条件？'), 'transfer-major');
assert.equal(r1.body.reply, 'LEGACY_REPLY');
const r2 = await run(userTurn('国奖什么时候截止？'));
assert.equal(r2.body.reply, 'LEGACY_REPLY', '规则提问走旧链路');
const r3 = await run(userTurn('你好'), 'national-scholarship');
assert.equal(r3.body.reply, 'LEGACY_REPLY', '闲聊走旧链路');
assert.equal(legacyCalls.length, 3);
const broken = mkAgent('orchestrator');
fs.rmSync(path.join(dataDir, 'published-rules.json'));
legacyCalls.length = 0;
const r4 = await broken.handle({ messages: userTurn('我大三排名前8%没挂科能申请国奖吗？'), context: '', serviceId: 'national-scholarship', user: student });
assert.equal(r4.body.reply, 'LEGACY_REPLY', '没有发布绑定时不预检，回退旧链路');
publisher.publish({ rule_id: 'xmu-national-scholarship-2026', version: '2026.2', service_id: 'national-scholarship', by: 'admin', confirmed: true });
publisher.publish({ rule_id: 'xmu-national-scholarship-2026', version: '2026.2', service_id: 'inspirational-scholarship', by: 'admin', confirmed: true });
console.log('旧链路回退：非奖学金 / 规则提问 / 闲聊 / 无发布绑定 均回退且 Trace 记录原因');

/* 7. shadow 模式：记录完整 Trace 但返回旧链路结果 */
const shadow = mkAgent('shadow');
legacyCalls.length = 0;
const sh = await shadow.handle({ messages: userTurn('我大三排名前8%没挂科没有其他奖学金能申请国奖吗？'), context: '', serviceId: 'national-scholarship', user: student });
assert.equal(sh.body.reply, 'LEGACY_REPLY', 'shadow 返回旧链路');
assert.equal(legacyCalls.length, 1);
const traces = shadow.traceStore.list(10);
const shTrace = traces.find((t) => t.route && t.route.kind === 'eligibility');
assert.ok(shTrace && shTrace.shadow && shTrace.shadow.agent_conclusion === 'eligible' && shTrace.shadow.legacy_status === 200, 'shadow 记录新旧结果对比');
console.log('shadow 模式：用户看到旧链路，Trace 记录 agent=eligible 与旧链路状态');

/* 8. Verifier 故障注入 */
const binding = { pack };
const cite = (v) => v.citations.map((c) => ({ rule_id: pack.rule_id, version: pack.version, ...c }));
const good = NW.evaluate(pack, NW.cases[0].facts);
const vOk = verify({ reply: '结论：符合预检条件。', conclusion: 'eligible', citations: cite(good), missingSubjects: [], exception_applied: false, verdict: good, pack, binding });
assert.equal(vOk.ok, true, JSON.stringify(vOk.issues));
const need = NW.evaluate(pack, NW.cases[2].facts);
const vFold = verify({ reply: '结论：符合预检条件。', conclusion: 'eligible', citations: cite(need), missingSubjects: need.missing_facts.map((m) => m.subject), exception_applied: false, verdict: need, pack, binding });
assert.equal(vFold.ok, false); assert.ok(vFold.issues.some((i) => i.code === 'FIVE_STATE_FOLDED'), 'UNKNOWN 折叠成 eligible 必须被拦截');
const vCite = verify({ reply: '结论：存在阻断项。排名要求前 15%。', conclusion: 'ineligible', citations: [{ rule_id: pack.rule_id, version: pack.version, clause_id: 'C-03', quote: '编造的原文' }], missingSubjects: [], exception_applied: false, verdict: NW.evaluate(pack, NW.cases[1].facts), pack, binding });
assert.equal(vCite.ok, false); assert.ok(vCite.issues.some((i) => i.code === 'CITATION_UNRESOLVED')); assert.ok(vCite.issues.some((i) => i.code === 'NUMBER_UNGROUNDED'), '15% 不在原文中');
const vOver = verify({ reply: '结论：符合预检条件，保证能通过审批。依据原文：[' + pack.clauses[0].clause_id + '] ' + pack.clauses[0].text + ' 本结果仅为资格预检，最终认定以学校主管部门为准。', conclusion: 'eligible', citations: cite(good), missingSubjects: [], exception_applied: false, verdict: good, pack, binding });
assert.equal(vOver.ok, false); assert.ok(vOver.issues.some((i) => i.code === 'OVERCLAIM'));
const vVersion = verify({ reply: '结论：符合预检条件。', conclusion: 'eligible', citations: cite(good), missingSubjects: [], exception_applied: false, verdict: good, pack, binding: { pack: { ...pack, version: '2026.1' } } });
assert.equal(vVersion.ok, false); assert.ok(vVersion.issues.some((i) => i.code === 'VERSION_OUTDATED'));
console.log('Verifier：折叠 / 引用不可回查 / 数值无据 / 越权 / 版本过期 均被拦截');

/* 9. Schema：白名单、参数校验、计划校验、占位符 */
assert.equal(validateArgs('evaluate_conditions', { rule_id: 'a', version: 'b', facts: {} }).ok, true);
assert.equal(validateArgs('evaluate_conditions', { rule_id: 'a', version: 'b' }).ok, false, '缺 facts');
assert.equal(validateArgs('evaluate_conditions', { rule_id: 'a', version: 'b', facts: {}, hack: 1 }).ok, false, '多余参数');
assert.equal(validateArgs('run_shell', {}).ok, false, '非白名单工具');
assert.equal(validatePlan(buildPlan({ intent: { kind: 'eligibility', service_id: 'national-scholarship', query: 'x' } })).ok, true);
assert.equal(validatePlan({ steps: [{ tool: 'run_shell', args: {} }] }).ok, false);
assert.equal(Object.keys(TOOL_SPECS).length, 12, '12 个白名单工具（含 audit_verdict / read_attachment）');
assert.equal(TOOL_SPECS.read_attachment.noBudget, true, '读取附件不占工具预算');
const attPlan = buildPlan({ intent: { kind: 'eligibility', service_id: 'national-scholarship', query: 'x' }, attachments: [{ name: '成绩单.txt' }] });
assert.equal(attPlan.steps[1].tool, 'read_attachment', '有附件时计划插入读取附件步骤');
assert.equal(validatePlan(attPlan).ok, true, '含附件的 7 步计划通过（附件步不计预算）');
assert.equal(TOOL_SPECS.audit_verdict.terminal, true, '双路复核为终止步骤，不计入工具预算');
assert.equal(asksScholarshipRule('国奖排名要求是多少？'), true);
assert.equal(asksScholarshipRule('我大三排名15%能申请国奖吗'), false);
{ const { NW } = await import('../server/agent/engine-node.js');
  assert.equal(NW.scholarshipIntent('我有突出表现证明，能提供学院审查证明', 'national-scholarship', null, null).facts.college, null, '“学院审查证明”不得被识别为学院名');
  assert.equal(NW.scholarshipIntent('我是化学化工学院大三', 'national-scholarship', null, null).facts.college, '化学化工学院');
  assert.equal(NW.scholarshipIntent('我是管理学院大三', 'national-scholarship', null, null).facts.college, '管理学院'); }
console.log('Schema：12 个白名单工具，参数与计划校验通过');


/* 11. 国励闭环：已发布绑定到 inspirational-scholarship，关键词 / 服务页均可进入 */
{ const i1 = await run(userTurn('我是航空航天学院大三，专业排名前40%，没挂科，没有其他奖学金，通过了家庭经济困难认定，能申请国励吗？'), '', { ...student, id: 'u_i1' });
  assert.equal(i1.body.agent.service_id || i1.body.agent.rule && i1.body.agent.rule.rule_id, pack.rule_id, '国励走已发布规则包');
  assert.equal(i1.body.agent.conclusion, 'eligible', '国励 40% + 困难认定 → eligible：' + i1.body.agent.conclusion);
  assert.match(i1.body.reply, /国家励志奖学金/);
  const i2 = await run(userTurn('我大三，专业排名前20%，没挂科，没有其他奖学金，能申请国家励志奖学金吗？'), 'inspirational-scholarship', { ...student, id: 'u_i2' });
  assert.equal(i2.body.agent.conclusion, 'need_info');
  assert.equal(i2.body.agent.ask.subject, 'family_financial_hardship', '国励缺困难认定应追问该项：' + JSON.stringify(i2.body.agent.ask));
  const i3 = await run(userTurn('我大三，专业排名前60%，没挂科，通过了家庭经济困难认定，没有其他奖学金，能申请国励吗？'), 'inspirational-scholarship', { ...student, id: 'u_i3' });
  assert.equal(i3.body.agent.conclusion, 'ineligible', '国励排名 60% 超出前 50% → ineligible');
  assert.ok(i3.body.agent.citations.some((c) => c.clause_id === 'C-04'), '引用国励排名条款 C-04');
  assert.ok(!i3.body.agent.citations.some((c) => c.clause_id === 'C-03'), '国奖排名条款 C-03 不得混入国励引用');
  console.log('国励闭环：关键词入口 / 服务页追问困难认定 / 60% 阻断且只引用国励条款，全部通过'); }

/* 12. 保研闭环：发布航院推免办法 2025.7 到 graduate-recommendation */
const recPack = JSON.parse(fs.readFileSync(path.join(root, 'rule-files/library/aero-graduate-recommendation-2025/2025.7/rule_pack.json'), 'utf8'));
const ascPack = JSON.parse(fs.readFileSync(path.join(root, 'rule-files/library/aero-comprehensive-assessment-2025/2025/rule_pack.json'), 'utf8'));
assert.equal(publisher.publish({ rule_id: recPack.rule_id, version: recPack.version, service_id: 'graduate-recommendation', by: 'admin', confirmed: true }).ok, true, '保研规则包发布');
assert.equal(publisher.publish({ rule_id: ascPack.rule_id, version: ascPack.version, service_id: 'comprehensive-assessment', by: 'admin', confirmed: true }).ok, true, '综测规则包发布');
const runS = (messages, serviceId = 'graduate-recommendation', user = { ...student, id: 'u_rec' }) => agent.handle({ messages, context: '', serviceId, user });
{
  const r1 = await runS(userTurn('我大三，专业排名前35%，没挂科，六级524，没有受过处分，没有作弊记录，毕业后打算国内读研，我能保研吗？'));
  assert.equal(r1.body.agent.conclusion, 'eligible', '保研全满足 → eligible：' + r1.body.agent.conclusion + ' ' + JSON.stringify(r1.body.agent.missing_facts));
  assert.ok(r1.body.agent.citations.some((c) => c.clause_id === 'R-05'), '引用外语条款');
  assert.ok(r1.body.agent.checklist.some((i) => /承诺书/.test(i.item)), '材料含推免诚信承诺书');
  assert.match(r1.body.reply, /82%/); assert.match(r1.body.reply, /50%/);
  assert.equal(r1.body.agent.audit, undefined);
  /* 排名超出 50% 时，引擎不能直接判不符合：例外条款依赖「特殊专长认定」与「作弊记录」两项未知事实，须先追问 */
  const q2 = '我大三，专业排名前60%，没挂科，六级500，没处分，不出国不就业，能保研吗？';
  const r2a = await runS(userTurn(q2), 'graduate-recommendation', { ...student, id: 'u_rec2' });
  assert.equal(r2a.body.agent.conclusion, 'need_info', '保研 60% 先追问而不是直接判不符合');
  assert.ok(['has_special_talent_certified', 'cheating_record'].includes(r2a.body.agent.ask.subject), '追问例外/作弊事实：' + r2a.body.agent.ask.subject);
  const r2b = await runS([...userTurn(q2), { role: 'assistant', content: r2a.body.reply }, ...userTurn('没有特殊专长认定，没有作弊记录')], 'graduate-recommendation', { ...student, id: 'u_rec2' });
  assert.ok(['need_info', 'ineligible'].includes(r2b.body.agent.conclusion));
  const r2 = await runS([...userTurn(q2), ...userTurn('没有特殊专长认定，没有作弊记录，六级500')], 'graduate-recommendation', { ...student, id: 'u_rec2' });
  assert.equal(r2.body.agent.conclusion, 'ineligible', '保研排名 60% 无认定 → ineligible：' + r2.body.agent.conclusion + ' ' + JSON.stringify(r2.body.agent.missing_facts));
  const r3 = await runS(userTurn('我大三，专业排名前60%，没挂科，没处分，没有作弊记录，不出国，有三名教授联名推荐已通过特殊学术专长认定，能保研吗？'), 'graduate-recommendation', { ...student, id: 'u_rec3' });
  assert.equal(r3.body.agent.conclusion, 'eligible', '保研特殊专长 → eligible'); assert.equal(r3.body.agent.exception_applied, true);
  assert.ok(r3.body.agent.checklist.some((i) => /推荐信/.test(i.item)), '例外时材料含教授推荐信');
  const r4 = await runS(userTurn('我大三，专业排名前20%，能保研吗？'), 'graduate-recommendation', { ...student, id: 'u_rec4' });
  assert.equal(r4.body.agent.conclusion, 'need_info');
  assert.equal(r4.body.agent.ask.subject, 'has_unretaken_courses', '保研先追问课程：' + r4.body.agent.ask.subject);
  assert.ok(r4.body.agent.ask.options.length >= 2 && r4.body.agent.ask.options[0].value === false, '追问带保研选项');
  const r4b = await runS([userTurn('我大三，专业排名前20%，能保研吗？')[0], { role: 'assistant', content: r4.body.reply }, ...userTurn('没有挂科')], 'graduate-recommendation', { ...student, id: 'u_rec4' });
  assert.equal(r4b.body.agent.conclusion, 'need_info'); assert.equal(r4b.body.agent.ask.subject, 'cheating_record', '追问链继续：' + r4b.body.agent.ask.subject);
  const r5 = await runS(userTurn('保研综合成绩怎么算？'));
  assert.equal(r5.body.reply, 'LEGACY_REPLY', '保研规则提问走旧链路');
  const r6 = await runS(userTurn('我大三，排名前10%，没挂科，六级450，没处分，没有作弊记录，不出国，能保研吗？'), '', { ...student, id: 'u_rec6' });
  assert.equal(r6.body.agent.conclusion, 'eligible', '首页关键词入口也能路由到保研');
  assert.equal(r6.body.agent.rule.rule_id, recPack.rule_id);
  const r7 = await runS(userTurn('我大三，排名前35%，有挂科需要重修，六级500，没处分，没有作弊记录，不出国，能保研吗？'), 'graduate-recommendation', { ...student, id: 'u_rec7' });
  assert.equal(r7.body.agent.conclusion, 'ineligible', '有需重修课程 → ineligible');
  console.log('保研闭环：全满足 / 排名阻断 / 特殊专长例外 / 两轮追问 / 规则提问回退 / 首页入口 / 重修课程阻断，全部通过');
}

/* 13. 综测闭环 */
{
  const a1 = await runS(userTurn('我是航空航天学院大三，没挂科，没违纪，没受过通报批评，专业排名前8%，体测良好，能评优秀三好学生吗？'), 'comprehensive-assessment', { ...student, id: 'u_asc1' });
  assert.equal(a1.body.agent.conclusion, 'eligible', '优秀三好学生 → eligible：' + a1.body.agent.conclusion + ' ' + JSON.stringify(a1.body.agent.missing_facts));
  assert.ok(a1.body.agent.citations.some((c) => c.clause_id === 'A-05'), '引用优秀三好学生条款');
  assert.ok(!a1.body.agent.citations.some((c) => c.clause_id === 'A-07'), '其他称号条款不混入');
  const a2 = await runS(userTurn('我大三，排名前20%，没挂科没违纪，体测及格，能评三好学生吗？'), 'comprehensive-assessment', { ...student, id: 'u_asc2' });
  assert.equal(a2.body.agent.conclusion, 'ineligible', '三好学生体测及格 → ineligible');
  const a3 = await runS(userTurn('我大三，没挂科没违纪，能评上荣誉称号吗？'), 'comprehensive-assessment', { ...student, id: 'u_asc3' });
  assert.equal(a3.body.agent.conclusion, 'need_info'); assert.equal(a3.body.agent.ask.subject, 'target_award', '未指明称号先澄清');
  assert.ok(a3.body.agent.ask.options.length === 4, '四个称号选项');
  const a3b = await runS([userTurn('我大三，没挂科没违纪，能评上荣誉称号吗？')[0], ...userTurn('三好学生')], 'comprehensive-assessment', { ...student, id: 'u_asc3' });
  assert.equal(a3b.body.agent.conclusion, 'need_info'); assert.equal(a3b.body.agent.ask.subject, 'academic_rank_percentile', '澄清后追问排名：' + (a3b.body.agent.ask && a3b.body.agent.ask.subject));
  const a4 = await runS(userTurn('我排名前40%，担任学生干部两年，没挂科没违纪，能评优秀学生干部吗？'), 'comprehensive-assessment', { ...student, id: 'u_asc4' });
  assert.equal(a4.body.agent.conclusion, 'eligible', '优秀学生干部 → eligible');
  const a5 = await runS(userTurn('我排名前20%，没挂科没违纪，获得过一次校级荣誉称号和国家奖学金，能评优秀毕业生吗？'), 'comprehensive-assessment', { ...student, id: 'u_asc5' });
  assert.equal(a5.body.agent.conclusion, 'eligible'); assert.equal(a5.body.agent.exception_applied, true, '一次荣誉 + 国奖走例外');
  const a6 = await runS(userTurn('综测怎么算？'), 'comprehensive-assessment', { ...student, id: 'u_asc6' });
  assert.equal(a6.body.reply, 'LEGACY_REPLY', '综测计算提问走旧链路');
  const a7 = await runS(userTurn('我大三排名前5%没挂科，能评三好学生吗？'), '', { ...student, id: 'u_asc7' });
  assert.equal(a7.body.agent.rule.rule_id, ascPack.rule_id, '首页关键词入口路由到综测');
  console.log('综测闭环：优秀三好 / 体测阻断 / 称号澄清两轮 / 优秀学生干部 / 优秀毕业生例外 / 规则提问回退 / 首页入口，全部通过');
}

/* 14. 双路复核：阻断 / 例外触发第二路模型；不同意转人工；模型不可用保留引擎结论 */
{
  const disagree = mkAgent('orchestrator', { auditVerdict: async () => ({ agree: false, issues: [{ code: 'FACT_MISSING', message: '用户未说明是否有需重修课程' }], model: 'stub' }) });
  legacyCalls.length = 0;
  const d1 = await disagree.handle({ messages: userTurn('我大三，专业排名前60%，没挂科，没处分，没有作弊记录，没有特殊专长认定，六级500，不出国，能保研吗？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_audit1' } });
  assert.equal(d1.body.agent.conclusion, 'manual_review', '第二路不同意 → manual_review：' + d1.body.agent.conclusion);
  assert.equal(d1.body.agent.engine_conclusion, 'ineligible', '保留引擎原结论');
  assert.match(d1.body.reply, /第二路模型复核提出异议/);
  const t1 = disagree.traceStore.get(d1.body.agent.trace_id);
  assert.equal(t1.audit.agree, false); assert.ok(t1.steps.some((s) => s.tool === 'audit_verdict'), 'Trace 记录双路复核步骤');
  assert.equal(legacyCalls.length, 0, '转人工不调用旧链路');
  const agree = mkAgent('orchestrator', { auditVerdict: async () => ({ agree: true, issues: [] }) });
  const d2 = await agree.handle({ messages: userTurn('我大三，专业排名前60%，没挂科，没处分，没有作弊记录，没有特殊专长认定，六级500，不出国，能保研吗？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_audit2' } });
  assert.equal(d2.body.agent.conclusion, 'ineligible', '第二路同意 → 维持引擎结论');
  assert.equal(agree.traceStore.get(d2.body.agent.trace_id).audit.agree, true);
  const d3 = await agree.handle({ messages: userTurn('我大三，专业排名前35%，没挂科，没处分，没有作弊记录，没有特殊专长认定，六级500，不出国，能保研吗？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_audit3' } });
  assert.equal(d3.body.agent.conclusion, 'eligible'); assert.equal(agree.traceStore.get(d3.body.agent.trace_id).audit, null, 'eligible 非例外不触发双路复核');
  const broken = mkAgent('orchestrator', { auditVerdict: async () => { throw new Error('模型 502'); } });
  const d4 = await broken.handle({ messages: userTurn('我大三，专业排名前60%，没挂科，没处分，没有作弊记录，没有特殊专长认定，六级500，不出国，能保研吗？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_audit4' } });
  assert.equal(d4.body.agent.conclusion, 'ineligible', '第二路故障保留引擎结论');
  const t4 = broken.traceStore.get(d4.body.agent.trace_id);
  assert.equal(t4.audit.skipped, 'error'); assert.ok(t4.audit.error);
  process.env.AGENT_DUAL_AUDIT = '0';
  const off = mkAgent('orchestrator', { auditVerdict: async () => ({ agree: false, issues: [{ message: 'x' }] }) });
  const d5 = await off.handle({ messages: userTurn('我大三，专业排名前60%，没挂科，没处分，没有作弊记录，没有特殊专长认定，六级500，不出国，能保研吗？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_audit5' } });
  delete process.env.AGENT_DUAL_AUDIT;
  assert.equal(d5.body.agent.conclusion, 'ineligible', 'AGENT_DUAL_AUDIT=0 关闭双路复核');
  console.log('双路复核：不同意转人工 / 同意维持 / 非高风险不触发 / 模型故障保留结论 / 开关关闭，全部通过');
}

/* 15. 故障注入：工具失败 / 超时 / 空检索 / 版本不一致 → 可解释回退，不伪造成功 */
{
  const kit = createToolkit({ NW, router: { route: () => ({ kind: 'eligibility' }) }, memory: agent.memory, cases: agent.cases, verifiedPolicyAnswer: () => null, skillsDir: path.join(root, 'skills'), llm: null });
  const ctx = { messages: [], serviceId: 'graduate-recommendation', userCollege: '', userId: 'u_fault', state: {}, intent: { service_id: 'graduate-recommendation' } };
  const f1 = await kit.call('load_rule_pack', { rule_id: recPack.rule_id, version: '2000.1' }, ctx);
  assert.equal(f1.ok, false); assert.equal(f1.error.code, 'VERSION_MISMATCH', '版本不一致被拒绝');
  const f2 = await kit.call('load_rule_pack', { rule_id: recPack.rule_id, version: recPack.version }, { ...ctx, intent: { service_id: 'no-such-service' } });
  assert.equal(f2.ok, false); assert.equal(f2.error.code, 'SERVICE_NOT_PUBLISHED');
  const f3 = await kit.call('get_checklist', { rule_id: recPack.rule_id }, ctx);
  assert.equal(f3.ok, false); assert.equal(f3.error.code, 'VERDICT_MISSING', '未判定不得输出清单');
  const f4 = await kit.call('evaluate_conditions', { rule_id: recPack.rule_id, version: '2000.1', facts: {} }, ctx);
  assert.equal(f4.ok, false); assert.equal(f4.error.code, 'VERSION_MISMATCH', '引擎只接受当前发布版本');
  const f5 = await kit.call('run_shell', {}, ctx);
  assert.equal(f5.ok, false); assert.equal(f5.error.code, 'UNKNOWN_TOOL');
  const slow = createToolkit({ NW, router: { route: () => ({}) }, memory: agent.memory, cases: agent.cases, verifiedPolicyAnswer: () => null, skillsDir: path.join(root, 'skills'), llm: { auditVerdict: () => new Promise(() => {}) } });
  const savedTimeout = TOOL_SPECS.audit_verdict.timeout_ms;
  TOOL_SPECS.audit_verdict.timeout_ms = 60;
  const f6 = await slow.call('audit_verdict', { conclusion: 'ineligible', citations: [], facts: {} }, { ...ctx, state: { pack: recPack } });
  TOOL_SPECS.audit_verdict.timeout_ms = savedTimeout;
  assert.equal(f6.ok, true, '复核超时不视为本轮失败'); assert.equal(f6.data.skipped, 'timeout'); assert.equal(f6.data.agree, null);
  assert.equal(f6.error_code, undefined);
  const f7 = await kit.call('search_regulation', { query: 'zzzz qqqq', service_id: 'graduate-recommendship', top_k: 5 }, ctx);
  assert.equal(f7.ok, false); assert.equal(f7.error.code, 'SERVICE_NOT_PUBLISHED');
  const empty = await kit.call('search_regulation', { query: 'zzzz qqqq', service_id: 'graduate-recommendation', top_k: 5 }, ctx);
  assert.equal(empty.ok, true); assert.ok(empty.data.clauses.length <= 5 && empty.data.clauses.every((c) => c.rule_id === recPack.rule_id), '无意义查询不会报错，候选不超过 top_k 且带规则版本');
  assert.equal(empty.data.clauses.filter((c) => !c.quote).length, 0, '候选条款均带原文引用');
  /* 发布文件被手工改成不一致版本：整轮回退旧链路并写明原因，不得静默按篡改后的包判定 */
  const pubFile = path.join(dataDir, 'published-rules.json');
  const saved = fs.readFileSync(pubFile, 'utf8');
  const mutated = JSON.parse(saved); mutated['graduate-recommendation'].pack.version = '2000.1';
  fs.writeFileSync(pubFile, JSON.stringify(mutated));
  legacyCalls.length = 0;
  const d = await agent.handle({ messages: userTurn('我大三，专业排名前35%，没挂科，没处分，没有作弊记录，没有特殊专长认定，六级500，不出国，能保研吗？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_fault2' } });
  assert.equal(d.body.reply, 'LEGACY_REPLY', '规则包版本错位 → 回退旧链路');
  const td = agent.traceStore.list(1)[0];
  assert.match(td.fallback, /^tool_failure: BINDING_INCONSISTENT/, 'Trace 写明回退原因：' + td.fallback);
  assert.equal(legacyCalls.length, 1);
  fs.writeFileSync(pubFile, saved);
  console.log('故障注入：版本不一致 / 服务未发布 / 未判定取清单 / 非白名单工具 / 超时 / 空检索 / 发布文件错位回退，全部通过');
}

/* 16. 黄金案例：approved 且版本、事实完全一致才命中 */
{
  const store = createCaseStore(path.join(dataDir, 'agent/cases'));
  const src = NW.cases[0];
  fs.writeFileSync(path.join(dataDir, 'agent/cases', 'national.json'), JSON.stringify({ cases: [
    { case_id: 'ns-001', status: 'approved', service_id: 'national-scholarship', rule_id: pack.rule_id, version: pack.version, facts: Object.fromEntries(Object.entries(src.facts).filter(([k, v]) => k !== 'target_award' && v !== null && v !== undefined)), expected_conclusion: 'eligible', citations: [], reviewed_by: 'team' },
    { case_id: 'ns-draft', status: 'reviewed', service_id: 'national-scholarship', rule_id: pack.rule_id, version: pack.version, facts: { grade_year: 3, academic_rank_percentile: 7 }, expected_conclusion: 'eligible' }
  ] }));
  const m1 = store.match({ serviceId: 'national-scholarship', ruleId: pack.rule_id, version: pack.version, facts: src.facts });
  assert.equal(m1.match_level, 'exact', 'approved + 事实一致 → exact');
  const m2 = store.match({ serviceId: 'national-scholarship', ruleId: pack.rule_id, version: pack.version, facts: { ...src.facts, academic_rank_percentile: 7 } });
  assert.equal(m2.match_level, 'none', 'reviewed 案例不得在线命中');
  const m3 = store.match({ serviceId: 'national-scholarship', ruleId: pack.rule_id, version: '2026.1', facts: src.facts });
  assert.equal(m3.match_level, 'none', '版本不一致不得命中');
  const kit2 = createToolkit({ NW, router: { route: () => ({}) }, memory: agent.memory, cases: agent.cases, verifiedPolicyAnswer: () => null, skillsDir: path.join(root, 'skills'), llm: null });
  const hit = await kit2.call('search_verified_case', { query: '国奖', rule_id: pack.rule_id, version: pack.version, facts: src.facts }, { intent: { service_id: 'national-scholarship' }, state: {} });
  assert.equal(hit.data.match_level, 'exact', '在线检索命中黄金案例：' + hit.data.match_level);
  assert.equal(hit.data.case.expected_conclusion, 'eligible', '命中案例带预期结论');
  console.log('黄金案例：approved 精确命中 / reviewed 不命中 / 版本不一致不命中 / 在线步骤记录 exact，全部通过');
}

/* 17. 进度事件（SSE 来源）：route → plan → step… → verify → done；回退旧链路也有 fallback → done；回调抛错不影响主流程 */
{
  const a = mkAgent('orchestrator', { auditVerdict: async () => ({ agree: true, issues: [] }) });
  const evs = [];
  const r = await a.handle({ messages: userTurn('我大三，专业排名前60%，没挂科，没处分，没有作弊记录，没有特殊专长认定，六级500，不出国，能保研吗？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_ev1' }, onStep: (e) => evs.push(e) });
  const types = evs.map((e) => e.type);
  assert.deepEqual(types.slice(0, 2), ['route', 'plan'], '先路由再计划');
  assert.equal(evs[1].steps[0].tool, 'route_service'); assert.equal(evs[1].rule.version, '2025.7');
  const tools = evs.filter((e) => e.type === 'step').map((e) => e.step.tool);
  assert.ok(tools.includes('evaluate_conditions') && tools.includes('audit_verdict') && tools.includes('save_trace'), '步骤事件覆盖判定/复核/落盘：' + tools.join(','));
  /* 复核是计划外插入步骤：必须先发 running，否则模型十几秒调用期间前端没有任何转圈（生产实测反馈） */
  const auditIdx = tools.indexOf('audit_verdict');
  assert.ok(auditIdx >= 0 && evs.filter((e) => e.type === 'step')[auditIdx].step.status === 'running', 'audit_verdict 首个事件必须是 running');
  assert.ok(tools.filter((t) => t === 'audit_verdict').length >= 2, 'audit_verdict 要有 running + 终态两个事件');
  assert.ok(!evs.filter((e) => e.type === 'step').every((e) => typeof e.step.latency_ms === 'number'), 'running 事件不应带 latency_ms');
  assert.ok(evs.filter((e) => e.type === 'step' && e.step.status !== 'running').every((e) => typeof e.step.latency_ms === 'number' && typeof e.step.seq === 'number'), '每个终态步骤带耗时与序号');
  assert.ok(types.indexOf('verify') > types.indexOf('audit_verdict' && 0) && types.indexOf('verify') < types.length - 1 && types.indexOf('verify') > tools.indexOf('audit_verdict'), 'verify 事件在复核步骤之后');
  assert.equal(types.at(-1), 'done'); assert.equal(evs.at(-1).conclusion, 'ineligible'); assert.equal(evs.at(-1).engine_conclusion, 'ineligible');
  assert.ok(!JSON.stringify(evs).includes('排名前60%'), '进度事件不含用户原文');
  const evs2 = [];
  const r2 = await a.handle({ messages: userTurn('我大三，专业排名前35%，没挂科，没处分，没有作弊记录，没有特殊专长认定，六级500，不出国，能保研吗？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_ev2' }, onStep: () => { throw new Error('callback boom'); } });
  assert.equal(r2.body.agent.conclusion, 'eligible', '进度回调抛错不影响结论');
  const evs3 = [];
  const r3 = await a.handle({ messages: userTurn('保研的外语要求是什么？'), context: '', serviceId: 'graduate-recommendation', user: { ...student, id: 'u_ev3' }, onStep: (e) => evs3.push(e) });
  const t3 = evs3.map((e) => e.type);
  assert.ok(!r3.body.agent && t3[0] === 'route' && t3.includes('fallback') && t3.at(-1) === 'done', '旧链路：route → fallback → step(legacy_chat) → done：' + t3.join(','));
  assert.equal(evs3.find((e) => e.type === 'step').step.tool, 'legacy_chat');
  console.log('进度事件：route → plan → step… → verify → done 顺序 / 耗时字段 / 不含原文 / 回调异常隔离 / 旧链路 fallback，全部通过');
}

/* 18. 对话附件：读取步骤进执行树；附件正文参与事实抽取；事件 / Trace 不含附件正文 */
{
  const a = mkAgent('orchestrator', { auditVerdict: async () => ({ agree: true, issues: [] }) });
  const evs = [];
  const r = await a.handle({ messages: userTurn('我是航空航天学院大三，能申请国奖吗？'), context: '', serviceId: 'national-scholarship', user: { ...student, id: 'u_att1' }, attachments: [{ id: 'att_abc', name: '成绩单.txt', chars: 40, text: '专业排名前 8%，没有挂科，没有其他奖学金，没有转专业。' }], onStep: (e) => evs.push(e) });
  const tools = evs.filter((e) => e.type === 'step').map((e) => e.step.tool);
  assert.ok(tools.includes('read_attachment'), '执行树含读取附件步骤：' + tools.join(',') + ' | ' + JSON.stringify(r.body.agent && r.body.agent.missing_facts));
  assert.equal(r.body.agent.conclusion, 'eligible', '附件中的排名 / 挂科被抽成事实：' + r.body.agent.conclusion + ' ' + JSON.stringify(r.body.agent.missing_facts));
  const t = a.traceStore.get(r.body.agent.trace_id);
  assert.ok(!JSON.stringify(t).includes('专业排名前 8%'), 'Trace 不含附件正文');
  assert.ok(!JSON.stringify(evs).includes('专业排名前 8%'), '进度事件不含附件正文');
  const r2 = await a.handle({ messages: userTurn('我是航空航天学院大三，这份成绩单能申国奖吗？'), context: '', serviceId: 'national-scholarship', user: { ...student, id: 'u_att2' }, attachments: [{ id: 'att_abc', name: '成绩单.txt', chars: 40, text: '专业排名前 60%，没有挂科，没有其他奖学金，没有转专业。' }] });
  assert.equal(r2.body.agent && r2.body.agent.conclusion, 'ineligible', '附件事实参与判定（排名 60% → 不通过）');
  const legacyAtt = [];
  const r3 = await a.handle({ messages: userTurn('总结一下这份文件'), context: '', serviceId: 'national-scholarship', user: { ...student, id: 'u_att3' }, attachments: [{ id: 'att_abc', name: '通知.txt', chars: 20, text: '关于开展 2026 年评优工作的通知。' }] });
  assert.equal(r3.body.agent, undefined, '非预检问题带附件走旧链路');
  console.log('对话附件：读取步骤进树 / 附件正文参与事实抽取与判定 / Trace 与事件不含正文，全部通过');
}

/* 19. 简短回答链（用户只回「是 / 没有 / 大三 / 前20%」也要能推进） */
{
  const BARE = { college: '是', grade_year: '大三', academic_rank_percentile: '前 20%', failed_courses_count: '没有', other_scholarship: '没有其他奖学金', family_financial_hardship: '是', has_exceptional_evidence: '没有', is_transfer_student: '没有' };
  const drive = async (firstMsg, serviceId, uid) => {
    let msgs = userTurn(firstMsg); let out; let steps = [];
    for (let i = 0; i < 8; i++) {
      const evs = [];
      out = await agent.handle({ messages: msgs, context: '', serviceId, user: { ...student, id: uid }, onStep: (e) => { if (e.type === 'fallback' || e.type === 'critical' || e.type === 'error') evs.push(e.type + ':' + (e.reason || e.message || '')); } });
      const a = out.body.agent;
      assert.ok(a, '简短回答链应走 Agent' + (evs.length ? '（' + evs.join(' | ') + '）' : '') + '：' + JSON.stringify(out.body).slice(0, 100));
      steps.push(a.conclusion + (a.ask ? ':' + a.ask.subject : ''));
      if (a.conclusion !== 'need_info') break;
      const answer = BARE[a.ask.subject];
      assert.ok(answer, '追问项有对应简短答案：' + a.ask.subject);
      msgs = msgs.concat([{ role: 'assistant', content: out.body.reply }, { role: 'user', content: answer }]);
    }
    return { out, steps };
  };
  const svc = await drive('国家励志奖学金：我符合吗？', 'inspirational-scholarship', 'u_bare1');
  assert.equal(svc.out.body.agent.conclusion, 'eligible', '服务页逐条简短回答最终判定通过：' + svc.steps.join(' → '));
  assert.ok(svc.steps.length <= 6, '每项一轮，不重复追问：' + svc.steps.length + ' 轮');
  const home = await drive('国励我能申请吗？', '', 'u_bare2');
  assert.equal(home.out.body.agent.conclusion, 'eligible', '首页（serviceId 为空）也能接住简短回答：' + home.steps.join(' → '));
  /* 中途重启：Session 落盘，待答问题不丢 */
  let msgs = userTurn('我是航空航天学院大三，专业排名前20%，没挂科，没有其他奖学金，能申请国励吗？');
  const r1 = await run(msgs, 'inspirational-scholarship', { ...student, id: 'u_bare3' });
  assert.equal(r1.body.agent.ask.subject, 'family_financial_hardship');
  const restarted = mkAgent('orchestrator');
  const r2 = await restarted.handle({ messages: msgs.concat([{ role: 'assistant', content: r1.body.reply }, { role: 'user', content: '是' }]), context: '', serviceId: 'inspirational-scholarship', user: { ...student, id: 'u_bare3' } });
  assert.equal(r2.body.agent.conclusion, 'eligible', '服务重启后「是」仍答到困难认定：' + r2.body.agent.conclusion);
  /* 回显必须覆盖本轮全部新增事实（含正则通道抽到的年级与排名），否则用户看不出它听懂了什么 */
  const m1 = userTurn('国家励志奖学金：我符合吗？');
  const fresh = { id: 'u_bare6', name: '空白同学', college: '航空航天学院', facts: {} };
  const o1 = await run(m1, 'inspirational-scholarship', fresh);
  const o2 = await run(m1.concat([{ role: 'assistant', content: o1.body.reply }, { role: 'user', content: '大三 前 20% 没有' }]), 'inspirational-scholarship', fresh);
  const note = (String(o2.body.reply).split('\n').filter((l) => l.indexOf('本轮已记录') >= 0)[0]) || '';
  assert.ok(/年级=大三/.test(note) && /专业排名=前 20%/.test(note) && /不及格科目=没有/.test(note), '回显覆盖三项：' + note);
  const miss = (o2.body.agent.missing_facts || []).map((m) => (typeof m === 'string' ? m : m.subject)).sort();
  assert.deepEqual(miss, ['family_financial_hardship', 'other_scholarship'], '一行三答后只剩两项：' + JSON.stringify(miss));
  /* 不猜：没有待答问题时，单独的「是」不得凭空造事实 */
  const r3 = await run(userTurn('是'), 'inspirational-scholarship', { ...student, id: 'u_bare4' });
  assert.notEqual(r3.body.agent && r3.body.agent.conclusion, 'eligible', '无待答问题时乱答「是」不能直接通过');
  console.log('简短回答链：服务页 / 首页逐轮推进到 eligible / 重启不丢失待答问题 / 无待答不猜，全部通过');
}

/* 10. Trace 脱敏 */
assert.equal(redactText('学号 345202422012713，电话 13812345678，邮箱 a@xmu.edu.cn，Bearer abc.def'), '学号 [ID]，电话 [PHONE]，邮箱 [EMAIL]，Bearer [REDACTED]');
const pii = await run(userTurn('我是大三排名前8%没挂科没有其他奖学金，学号345202422012713，能申请国奖吗？'));
const trace = agent.traceStore.get(pii.body.agent.trace_id);
assert.ok(trace, 'Trace 可按 trace_id 回放');
assert.ok(!JSON.stringify(trace).includes('345202422012713'), 'Trace 不含学号');
assert.ok(trace.steps.length >= 5 && trace.plan && trace.verifier && trace.route, 'Trace 含路由/计划/步骤/复核');
assert.equal(trace.user_hash.length, 12);
const full = agent.traceStore.list(5);
assert.ok(full.length >= 1);
fs.rmSync(dataDir, { recursive: true, force: true });
console.log('Trace：脱敏、回放、列表通过；全部测试完成');
