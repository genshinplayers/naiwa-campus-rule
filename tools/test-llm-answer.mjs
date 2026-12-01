/* v0.9.5 模型片段归槽（主路径）测试：mock extractAnswerSlots 的 assignments，走完整 orchestrator → router → 引擎链路。
   覆盖：片段归槽并规范化 / 编造片段·重复片段·越界值丢弃 / 模型挂掉回退正则 / unparsed 回显 / 开关关闭 / 档案旧值被本轮覆盖 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgent } from '../server/agent/orchestrator.js';
import { createPublisher } from '../server/agent/publish.js';
import { hashId } from '../server/agent/trace.js';
const profileOf = (dataDir, id) => { const f = path.join(dataDir, 'agent', 'profiles', hashId(id) + '.json'); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).facts : {}; };
const fv = (facts, k) => facts[k] && facts[k].value;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mkData = () => fs.mkdtempSync(path.join(os.tmpdir(), 'naiwa-llm-'));
const servicesFile = path.join(root, 'services/index.json');
const publish = (dataDir) => createPublisher({ root, dataDir, rulesIndexFile: path.join(root, 'rules/index.json'), servicesFile, audit: () => {} }).publish({ rule_id: 'xmu-national-scholarship-2026', version: '2026.2', service_id: 'national-scholarship', by: 'admin', confirmed: true });
const mkAgent = (dataDir, llm) => createAgent({ root, dataDir, servicesFile, skillsDir: path.join(root, 'skills'), legacyChat: async () => ({ status: 200, body: { ok: true, reply: 'LEGACY', sources: [] } }), verifiedPolicyAnswer: () => null, mode: 'orchestrator', llm });
const student = { id: 'u_llm', username: 'student', name: '测试', college: '航空航天学院', role: 'user' };
const lastReply = (out) => out.body.reply || '';

/* 1. 先发一句让 Agent 开始追问（进入 pending 状态） */
const dataDir = mkData();
assert.equal(publish(dataDir).ok, true);
const calls = [];
let nextResult = { assignments: [{ span: '34级', slot: 'grade_year' }, { span: '35%', slot: 'academic_rank_percentile' }, { span: '没有', slot: 'failed_courses_count' }, { span: '没有', slot: 'other_scholarship' }], unparsed: [] };
let shouldThrow = false;
const llm = { extractAnswerSlots: async (args) => { calls.push(args); if (shouldThrow) throw new Error('model down'); return { ...nextResult, model: 'mock' }; }, auditVerdict: async () => ({ agree: true, issues: [] }) };
const agent = mkAgent(dataDir, llm);
const first = await agent.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金，帮我看看我够不够格' }], context: '', serviceId: 'national-scholarship', user: student });
assert.ok(/问|请|？/.test(lastReply(first)), '首轮应进入追问');

/* 2. 模型抽取命中：facts 写入，回显含「年级=大三」「排名=35%」，不再重复追问 */
nextResult = { assignments: [{ span: '是', slot: 'college' }, { span: '34级', slot: 'grade_year' }, { span: '35%', slot: 'academic_rank_percentile' }, { span: '没有', slot: 'failed_courses_count' }, { span: '没有', slot: 'other_scholarship' }], unparsed: [] };
const r2 = await agent.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金，帮我看看我够不够格' }, { role: 'assistant', content: lastReply(first) }, { role: 'user', content: '是 34级 35% 没有 没有' }], context: '', serviceId: 'national-scholarship', user: student });
assert.ok(calls.length >= 1, '应调用模型抽取');
assert.ok(calls.at(-1).slots.some((s) => s.subject === 'grade_year'), '槽位定义应传给模型');
const t2 = lastReply(r2);
assert.ok(!/年级|几年级/.test(t2) || /结论/.test(t2), '回答后不应再追问年级：' + t2.slice(0, 120));

assert.ok(/35%/.test(t2), '回显应含 35%：' + t2.slice(0, 160));

/* 3. 越界值（年级 34、百分比 150、count=false）在校验层丢弃，只收合法值 */
const dataDir3 = mkData(); publish(dataDir3);
const agent3 = mkAgent(dataDir3, { extractAnswerSlots: async () => ({ assignments: [{ span: '34级', slot: 'grade_year' }, { span: '150%', slot: 'academic_rank_percentile' }, { span: '没有', slot: 'failed_courses_count' }, { span: '没有', slot: 'other_scholarship' }, { span: '是', slot: 'college' }, { span: '是', slot: 'has_exceptional_evidence' }, { span: '大三', slot: 'grade_year' }, { span: '不存在的', slot: 'family_financial_hardship' }], unparsed: [], model: 'mock' }), auditVerdict: async () => ({ agree: true }) });
const a3 = await agent3.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }], context: '', serviceId: 'national-scholarship', user: { ...student, id: 'u_llm3' } });
const r3 = await agent3.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }, { role: 'assistant', content: lastReply(a3) }, { role: 'user', content: '是 34级 150% 没有 没有' }], context: '', serviceId: 'national-scholarship', user: { ...student, id: 'u_llm3' } });
const prof3 = profileOf(dataDir3, 'u_llm3');
assert.equal(fv(prof3, 'grade_year'), 3, '34级 由确定性规则规范化为 3');
assert.equal(fv(prof3, 'academic_rank_percentile'), undefined, '百分比 150 越界应丢弃');
assert.equal(fv(prof3, 'failed_courses_count'), 0, '「没有」→ 0 门');
assert.equal(fv(prof3, 'has_exceptional_evidence'), undefined, '「是」已被学院占用，不得复用给突出表现');
assert.equal(fv(prof3, 'family_financial_hardship'), undefined, '原话里没有的片段不得进档案');
assert.equal(fv(prof3, 'other_scholarship'), 'none', '合法选项值应保留');

/* 4. 模型挂掉 → 回退正则，链路不中断，仍能识别「是 没有 是」 */
const dataDir4 = mkData(); publish(dataDir4);
const agent4 = mkAgent(dataDir4, { extractAnswerSlots: async () => { throw new Error('model down'); }, auditVerdict: async () => ({ agree: true }) });
const u4 = { ...student, id: 'u_llm4' };
const a4 = await agent4.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }], context: '', serviceId: 'national-scholarship', user: u4 });
const r4 = await agent4.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }, { role: 'assistant', content: lastReply(a4) }, { role: 'user', content: '是 没有 是' }], context: '', serviceId: 'national-scholarship', user: u4 });
const prof4 = profileOf(dataDir4, 'u_llm4');
assert.ok(r4.body.agent?.ask?.subject !== 'college', '模型挂掉时正则兜底应仍识别学院（不再追问学院）：' + JSON.stringify(r4.body.agent?.ask?.subject));
/* 注：兜底正则对「多答错位」无能为力（这正是改用模型的原因），此处只要求不崩且学院被认 */

/* 5. unparsed 回显 */
const dataDir5 = mkData(); publish(dataDir5);
const agent5 = mkAgent(dataDir5, { extractAnswerSlots: async () => ({ assignments: [{ span: '大三', slot: 'grade_year' }, { span: '乱码xx', slot: null }], unparsed: [], model: 'mock' }), auditVerdict: async () => ({ agree: true }) });
const u5 = { ...student, id: 'u_llm5' };
const a5 = await agent5.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }], context: '', serviceId: 'national-scholarship', user: u5 });
const r5 = await agent5.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }, { role: 'assistant', content: lastReply(a5) }, { role: 'user', content: '大三 乱码xx' }], context: '', serviceId: 'national-scholarship', user: u5 });
assert.ok(/没听懂：「乱码xx」/.test(lastReply(r5)), 'unparsed 应回显：' + lastReply(r5).slice(0, 160));

/* 6. 开关 AGENT_LLM_ANSWER=0 → 不调模型 */
process.env.AGENT_LLM_ANSWER = '0';
const dataDir6 = mkData(); publish(dataDir6);
let called6 = 0;
const agent6 = mkAgent(dataDir6, { extractAnswerSlots: async () => { called6 += 1; return { assignments: [], unparsed: [] }; }, auditVerdict: async () => ({ agree: true }) });
const u6 = { ...student, id: 'u_llm6' };
const a6 = await agent6.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }], context: '', serviceId: 'national-scholarship', user: u6 });
await agent6.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }, { role: 'assistant', content: lastReply(a6) }, { role: 'user', content: '是' }], context: '', serviceId: 'national-scholarship', user: u6 });
delete process.env.AGENT_LLM_ANSWER;
assert.equal(called6, 0, '开关关闭时不应调用模型');

/* 7. 档案旧值被本轮模型抽取覆盖（15% → 35%） */
const dataDir7 = mkData(); publish(dataDir7);
fs.mkdirSync(path.join(dataDir7, 'agent', 'profiles'), { recursive: true });
const F = (value) => ({ value, source: 'user', evidence: '预置' });
fs.writeFileSync(path.join(dataDir7, 'agent', 'profiles', hashId('u_llm7') + '.json'), JSON.stringify({ facts: { college: F('航空航天学院'), academic_rank_percentile: F(15), failed_courses_count: F(0), other_scholarship: F('none') } }));
const agent7 = mkAgent(dataDir7, { extractAnswerSlots: async () => ({ assignments: [{ span: '大三', slot: 'grade_year' }, { span: '35%', slot: 'academic_rank_percentile' }], unparsed: [] }), auditVerdict: async () => ({ agree: true }) });
const u7 = { ...student, id: 'u_llm7' };
const a7 = await agent7.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }], context: '', serviceId: 'national-scholarship', user: u7 });
const r7 = await agent7.handle({ messages: [{ role: 'user', content: '我想申请国家奖学金' }, { role: 'assistant', content: lastReply(a7) }, { role: 'user', content: '大三 35%' }], context: '', serviceId: 'national-scholarship', user: u7 });
const prof7 = profileOf(dataDir7, 'u_llm7');
assert.equal(fv(prof7, 'academic_rank_percentile'), 35, '本轮 35% 应覆盖档案 15%');

console.log('模型槽位抽取：命中写入 / 越界丢弃 / 模型挂掉回退正则 / unparsed 回显 / 开关关闭 / 档案覆盖，全部通过');
