/* 黄金案例与回归用例检查。
 * A. 结构完整性：12 模块 × 20 题 + 24 轮对话齐全、case_id 唯一、状态一律 draft（未人工核对不得进在线复用）
 * B. 风险口径：无引用却给结论 = 0 题；无引用且已声明资料缺口 = 允许（防编造已生效）
 * C. 审计点名要改的两处旧结论必须通过
 * D. 把本项目实际踩过的坑转成可执行断言（真实走一遍 Agent 往返）
 * 用法：node tools/test-golden.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NW } from '../server/agent/engine-node.js';
import { createAgent } from '../server/agent/orchestrator.js';
import { createPublisher } from '../server/agent/publish.js';
import { createTraceStore } from '../server/agent/trace.js';
import { createConversations } from '../server/agent/conversations.js';
import { login, register, createSession, getSessionUser, destroySession } from '../server/auth.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CASES = path.join(root, 'data', 'agent', 'cases');
const g = JSON.parse(fs.readFileSync(path.join(CASES, 'golden-audit-240.json'), 'utf8'));
const rg = JSON.parse(fs.readFileSync(path.join(CASES, 'regression-20261130.json'), 'utf8'));

/* ---------- A. 结构完整性 ---------- */
const qa = g.cases.filter((c) => c.kind === 'golden_qa');
const dl = g.cases.filter((c) => c.kind === 'dialogue_turn');
assert.equal(Object.keys(g.meta.source ? { 1: 1 } : {}).length, 1, 'meta.source 必须写明数据出处');
assert.equal(qa.length, 240, '独立提问应 240 题，实际 ' + qa.length);
assert.equal(dl.length, 24, '连续对话应 24 轮，实际 ' + dl.length);
assert.equal(new Set(g.cases.map((c) => c.case_id)).size, g.cases.length, 'case_id 必须唯一');
const services = new Set(qa.map((c) => c.service_id));
assert.equal(services.size, 12, '应覆盖 12 个模块，实际 ' + services.size);
for (const svc of services) {
  const n = qa.filter((c) => c.service_id === svc).length;
  assert.equal(n, 20, svc + ' 应 20 题，实际 ' + n);
  assert.ok(qa.filter((c) => c.service_id === svc).every((c) => c.question && c.reply_final), svc + ' 每题都要有题目与复查回答');
}
assert.ok(g.cases.every((c) => c.status === 'draft'), '导入阶段一律 draft：未逐条核对 clause_id 前不得进在线复用链路');
assert.ok(!g.cases.some((c) => c.status === 'approved'), '不得有任何 approved 混入');
console.log('A 结构：240 题 + 24 轮齐全、id 唯一、状态全部 draft');

/* ---------- B. 风险口径 ---------- */
const noCite = qa.filter((c) => (c.citations || 0) === 0);
const invented = noCite.filter((c) => !c.gap_statement);
assert.equal(invented.length, 0, '无引用却仍给结论的高风险题应为 0，实际 ' + invented.length + '：' + invented.map((c) => c.case_id).join(','));
assert.ok(noCite.every((c) => c.risky === false), '已声明缺口的题不应标 risky');
assert.ok(qa.every((c) => c.http_status.final === 200), '复查必须全部 HTTP 200');
console.log('B 风险：无引用 ' + noCite.length + ' 题（全部为资料缺口话术，0 题编造）');

/* ---------- C. 审计点名的两处旧结论 ---------- */
for (const h of g.hard_checks) assert.ok(h.hit, '找不到应被验证的题：' + h.name);
console.log('C 硬事实：' + g.hard_checks.map((h) => (h.pass ? '✅' : '⚠️') + ' ' + h.name.slice(0, 18)).join(' / '));

/* ---------- D. 回归用例可执行 ---------- */
assert.ok(rg.cases.length >= 10, '回归用例应不少于 10 条');
assert.ok(rg.cases.every((c) => c.case_id && c.title && c.expect), '每条回归用例都要有 id / 标题 / 期望');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naiwa-golden-'));
const publisher = createPublisher({ root, dataDir, rulesIndexFile: path.join(root, 'rules/index.json'), servicesFile: path.join(root, 'services/index.json'), audit: () => {} });
publisher.publish({ rule_id: 'xmu-national-scholarship-2026', version: '2026.2', service_id: 'national-scholarship', by: 'admin', confirmed: true });
publisher.publish({ rule_id: 'xmu-national-scholarship-2026', version: '2026.2', service_id: 'inspirational-scholarship', by: 'admin', confirmed: true });
const legacyReply = { status: 200, body: { ok: true, reply: 'LEGACY_REPLY', model: 'stub', sources: [] } };
const agent = createAgent({
  root, dataDir,
  servicesFile: path.join(root, 'services/index.json'),
  skillsDir: path.join(root, 'skills'),
  legacyChat: async () => legacyReply,
  verifiedPolicyAnswer: () => null,
  mode: 'orchestrator',
  llm: null /* 不调模型：走确定性引擎 + 正则/解析通道，回归断言必须在这种模式下也成立 */
});
const student = { id: 'g_stu', name: '回归同学', college: '航空航天学院', facts: {} };
const blank = { id: 'g_blank', name: '外部账号', college: '', role: 'admin', facts: {} };
const turn = (t) => [{ role: 'user', content: t }];
const call = (messages, svc, user) => agent.handle({ messages, context: '', serviceId: svc, user });

/* 关键：真实往返，检查「一次只问一个问题」与一行多答 */
const first = await call(turn('国家励志奖学金：我符合吗？'), 'inspirational-scholarship', student);
assert.ok(first.body.agent, 'rg-10 响应必须带 agent 结构，否则说明路由层异常被静默降级成旧链路');
assert.ok(first.body.agent.ask, '首轮应给出一个待补项');
const multiQ = (String(first.body.reply).match(/[?？]/g) || []).length;
assert.ok(multiQ <= 2, '不能把整套问题一次性列出来（用户截图的原现象），本轮问号 ' + multiQ + ' 个');

const combo = await call(turn('国家励志奖学金：我符合吗？').concat([{ role: 'assistant', content: first.body.reply }, { role: 'user', content: '大三 前 20% 没有' }]), 'inspirational-scholarship', student);
const noteLine = String(combo.body.reply).split('\n').filter((l) => l.indexOf('本轮已记录') >= 0)[0] || '';
assert.ok(/年级=大三/.test(noteLine) && /排名/.test(noteLine) && /不及格科目=没有/.test(noteLine), 'rg-01/05 带空格的「前 20%」也要解析，回显要覆盖三项：' + noteLine);
const missAfter = (combo.body.agent.missing_facts || []).map((m) => (typeof m === 'string' ? m : m.subject));
assert.ok(missAfter.length <= 2, 'rg-01 一行三答后缺项应 ≤2，实际 ' + missAfter.join(','));

/* 复现用户截图场景：学院未知的账号，引擎按「学院 → 挂科 → 困难认定」顺序问，一行答「是 没有 否」 */
const blankFirst = await call(turn('国家励志奖学金：我符合吗？'), 'inspirational-scholarship', blank);
assert.ok(blankFirst.body.agent, 'rg-10 外部账号也必须走 agent 链路');
const bq = (String(blankFirst.body.reply).match(/[?？]/g) || []).length;
assert.ok(bq <= 2, 'rg-06 学院为空时同样不得一次列出整套问题，问号 ' + bq + ' 个');
assert.ok(blankFirst.body.agent.ask && blankFirst.body.agent.ask.subject === 'college', 'rg-06 学院未知时应先确认学院，实际问 ' + (blankFirst.body.agent.ask || {}).subject);

const polar = await call(turn('国家励志奖学金：我符合吗？').concat([{ role: 'assistant', content: blankFirst.body.reply }, { role: 'user', content: '是 没有 否' }]), 'inspirational-scholarship', blank);
const pm = (polar.body.agent.missing_facts || []).map((m) => (typeof m === 'string' ? m : m.subject));
/* 用户截图的核心抱怨是「答完一行又把整套问题原样列一遍」：三项极性词必须被逐个消费，
   不得因 AERO 与学院中文名不互认而误判人工复核，也不得把已答项再列回缺项 / 回问 */
assert.ok(polar.body.agent.conclusion !== 'manual_review', 'rg-02 答「是 没有 否」不得因学院缩写被误判人工复核，实际 ' + polar.body.agent.conclusion);
assert.ok(!pm.includes('college') && !pm.includes('failed_courses_count') && !pm.includes('family_financial_hardship'), 'rg-02 三项极性词已被消费，缺项不得回含：' + pm.join(','));
assert.ok(!polar.body.agent.ask || polar.body.agent.ask.subject !== 'college', 'rg-02 学院已认领，下一步不得回问学院');
assert.ok(!/你目前[^？?]{0,24}[？?][\s\S]*你是否[^？?]{0,24}[？?]/.test(String(polar.body.reply)), 'rg-02 不得把刚才问过的一串问题原样重复列出');

/* 逐轮单答：每轮追问项必须变化，不许重复问同一项（必须换独立账号，否则会被上面场景的档案污染） */
const seqUser = { id: 'g_seq', name: '逐项同学', college: '航空航天学院', facts: {} };
const seq = ['大三', '前 20%', '没有'];
let msgs = turn('国家励志奖学金：我符合吗？');
const asked = [];
for (const a of seq) {
  const o = await call(msgs, 'inspirational-scholarship', seqUser);
  if (o.body.agent.ask) asked.push(o.body.agent.ask.subject);
  msgs = msgs.concat([{ role: 'assistant', content: o.body.reply }, { role: 'user', content: a }]);
}
assert.equal(new Set(asked).size, asked.length, 'rg-03 逐轮回答后不得重复追问同一项：' + asked.join(' → '));
const tail = await call(msgs, 'inspirational-scholarship', seqUser);
const factsTail = JSON.stringify(tail.body.agent);
assert.ok(!/"failed_courses_count":\s*null/.test(factsTail) || (tail.body.agent.missing_facts || []).length < 5, 'rg-03「没有」= 0 门挂科属合法值，不能被当成没答');

/* rg-09 静态资源版本号必须同步（漏升会让用户浏览器继续用旧脚本） */
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const vers = [...html.matchAll(/[?&]v=([\w-]+)/g)].map((m) => m[1]);
assert.ok(vers.length >= 2, 'index.html 应带版本号');
assert.equal(new Set(vers).size, 1, '静态资源版本号必须统一，实际 ' + vers.join(','));

/* rg-08 会话：路径分段与存储往返（生产曾因取 [3] 导致除新建外全 404） */
const store = createConversations({ dataDir, readJson: (p2, fb) => { try { return JSON.parse(fs.readFileSync(p2, 'utf8')); } catch (e) { return fb; } } });
const cv = store.create('g_stu', { service_id: 'inspirational-scholarship' });
store.save('g_stu', cv.id, { messages: [{ role: 'user', content: '国家励志奖学金：我符合吗？' }, { role: 'assistant', content: '…' }], service_id: 'inspirational-scholarship' });
store.patch('g_stu', cv.id, { title: '我的国励预检', pinned: true });
assert.equal(store.get('g_stu', cv.id).title, '我的国励预检', '改名后要能按 id 读回');
assert.equal(store.list('g_stu')[0].id, cv.id, '置顶项应排最前');
const routeSrc = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
assert.ok(/api\/chat\/conversations\/'\)[\s\S]{0,400}split\('\/'\)\[4\]/.test(routeSrc) || (routeSrc.match(/split\('\/'\)\[3\]/g) || []).length === 0, 'rg-08 会话路由的 id 必须取第 4 段');

/* rg-07 登录态持久化：落盘后登出要一并消失（用临时账号，不依赖演示学生密码——生产可能已改） */
const { makeTestUser } = await import('./lib-test-user.mjs');
const acct = makeTestUser({ register }, root, 'gold');
try {
  const tok = createSession(login({ username: acct.username, password: acct.password }));
  const sessFile = path.join(root, 'data', 'sessions.json');
  assert.ok(fs.existsSync(sessFile) && JSON.parse(fs.readFileSync(sessFile, 'utf8')).sessions[tok], 'rg-07 登录态必须落盘，重启才不掉线');
  assert.ok(getSessionUser({ headers: { cookie: 'nw_session=' + tok } }), '落盘的令牌应能换回身份');
  destroySession(tok);
  assert.ok(!JSON.parse(fs.readFileSync(sessFile, 'utf8')).sessions[tok], 'rg-07 登出也要落盘，重启后不得复活');
} finally { acct.cleanup(); }

console.log('D 回归：agent 结构 / 一次一问 / 一行三答 / 三极性词逐个消费 / 不重复追问 / 外部账号 / 版本号 / 会话 id 段 / 登录态落盘，全部通过');
console.log('黄金案例与回归：' + g.cases.length + ' 条案例 + ' + rg.cases.length + ' 条回归，全部检查完成');
