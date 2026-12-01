/* 可插拔路径自测：注册表 / brief 契约 / 各路径在真实规则包上的产出 / Verifier 拦截。
 * 全部确定性，不调模型；跑 node tools/test-paths.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPathRegistry } from '../server/agent/paths/index.js';
import { makeBrief, validateBrief, renderBriefFallback } from '../server/agent/brief.js';
import { verifyBriefReply } from '../server/agent/brief-verify.js';
import { heuristicPath } from '../server/agent/path-runtime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const published = JSON.parse(fs.readFileSync(path.join(root, 'data', 'published-rules.json'), 'utf8'));
const services = JSON.parse(fs.readFileSync(path.join(root, 'services', 'index.json'), 'utf8')).services;

let pass = 0; const fails = [];
const ok = (cond, name, detail = '') => { if (cond) pass++; else fails.push(name + (detail ? ' → ' + detail : '')); };

const registry = await createPathRegistry({ log: { log() {}, error: (m) => fails.push('registry: ' + m), warn() {} } });

/* ---------- 1. 注册表 ---------- */
ok(registry.paths.length >= 10, '注册核心路径及扩展路径', '实际 ' + registry.paths.length);
ok(registry.errors.length === 0, '注册表零错误', registry.errors.join(';'));
for (const id of ['eligibility_precheck', 'rule_lookup', 'score_calculation', 'material_checklist', 'deadline_window', 'followup_answer', 'correction', 'comparison', 'chitchat', 'out_of_scope']) {
  ok(Boolean(registry.get(id)), '路径存在：' + id);
}
ok(registry.promptBlock.includes('score_calculation') && registry.promptBlock.includes('例：'), 'LLM1 提示词含路径示例');

/* ---------- 2. brief 契约 ---------- */
const bogus = makeBrief({ path_id: 'score_calculation', service_id: 'x', user_question: 'q' });
ok(validateBrief(bogus, { id: 'score_calculation' }).errors.some((e) => e.includes('既没给分')), 'brief 自检拦住空计算');
const mismatch = validateBrief(makeBrief({ path_id: 'a', conclusion: '符合' }), { id: 'b' });
ok(mismatch.errors.some((e) => e.includes('meta.id')), 'brief 自检拦住 path_id 不一致');

/* ---------- 3. 路径执行（真实规则包） ---------- */
const packs = Object.values(published).filter((b) => b && b.pack).map((b) => Object.assign({ service_id: b.service_id }, b.pack));
ok(packs.length > 0, '有已发布规则包可用', '0 个');
const pack = packs[0];
const ctxFor = (text, p = pack) => ({ text, serviceId: p.service_id, pack: p, packs, services, expansions: [], envelope: {}, memory: null, user: {} });

/* 规则查询：应当给出引用，且不输出五态 */
const r1 = await registry.run('rule_lookup', ctxFor('国家奖学金排名要求是什么'));
ok(r1.ok, 'rule_lookup brief 合法', (r1.errors || []).join(';'));
ok(r1.brief && r1.brief.citations.length > 0, 'rule_lookup 命中条款');
ok(r1.brief && r1.brief.conclusion === null, 'rule_lookup 不输出五态结论');

/* 分值计算（用 mock 推免包，验证抽分与「不猜级别」） */
const mockPack = {
  rule_id: 'aero-graduate-recommendation-2025', version: '2025.7', service_id: 'graduate-recommendation',
  title: '航空航天学院推荐免试研究生实施细则',
  clauses: [
    { clause_id: 'R-09', heading: '学业竞赛个人基准分', text: '国际/全国赛：一等奖 5 分、二等奖 4 分、三等奖 3 分；区域/省赛：一等奖 3 分、二等奖 2 分、三等奖 1 分；市赛/校赛：一等奖 1 分、二等奖 0.5 分、三等奖 0 分。单项竞赛中的各级别赛事获奖，不累计加分，取最高级别加分计算。' }
  ]
};
const r2b = await registry.run('score_calculation', ctxFor('我拿了一等奖，保研可以加多少分', mockPack));
ok(r2b.ok, 'score_calculation（级别不明）brief 合法', (r2b.errors || []).join(';'));
/* 级别不明时不再空手追问：先查条文，把各档分值摆出来，再问是哪一档 */
ok(r2b.brief && r2b.brief.calculations.length > 0, '级别不明时也先查条文给分值', JSON.stringify(r2b.brief && r2b.brief.calculations));
ok(r2b.brief && r2b.brief.calculations.some((c) => c.score === 5) && r2b.brief.calculations.some((c) => c.score === 3), '级别不明时给出 5 分与 3 分两档', JSON.stringify(r2b.brief && r2b.brief.calculations));
ok(r2b.brief && r2b.brief.next_question && /级/.test(String(r2b.brief.next_question.question)), '两档并列时追问是哪一级', JSON.stringify(r2b.brief && r2b.brief.next_question));

/* 亚太杯：学院认定库把它列为省级，按 3 分给，且不再反问级别 */
const r2d = await registry.run('score_calculation', ctxFor('我刚刚参加了apmcm，获得了一等奖，请问保研可以加多少分', mockPack));
ok(r2d.brief && r2d.brief.calculations.length === 1 && r2d.brief.calculations[0].score === 3, 'APMCM 按认定库省级给 3 分', JSON.stringify(r2d.brief && r2d.brief.calculations));
ok(r2d.brief && !r2d.brief.next_question, 'APMCM 不再反问级别', JSON.stringify(r2d.brief && r2d.brief.next_question));

/* 校赛：认定库目录三档里最末一档，1 分 */
const r2s = await registry.run('score_calculation', ctxFor('校赛一等奖加多少分', mockPack));
ok(r2s.brief && r2s.brief.calculations.length === 1 && r2s.brief.calculations[0].score === 1, '校赛一等奖计 1 分', JSON.stringify(r2s.brief && r2s.brief.calculations));

const r2 = await registry.run('score_calculation', ctxFor('CMC 拿了个省一，保研可以加多少分', mockPack));
ok(r2.ok, 'score_calculation（省一）brief 合法', (r2.errors || []).join(';'));
ok(r2.brief && r2.brief.facts.award_level === 'provincial_first', 'score_calculation 认出省级一等奖', JSON.stringify(r2.brief && r2.brief.facts));
ok(r2.brief && r2.brief.calculations.length > 0 && r2.brief.calculations.some((c) => c.score === 3), 'score_calculation 从原文抽出 3 分', JSON.stringify(r2.brief && r2.brief.calculations));

/* 库里没有该赛事认定时，必须拒绝估算 */
const r2c = await registry.run('score_calculation', ctxFor('我拿了个省一', { rule_id: 'x', version: '1', title: '无关规则', clauses: [{ clause_id: 'X-01', heading: '其他', text: '本条规定与竞赛无关。' }] }));
ok(r2c.ok && !r2c.brief.calculations.length, '无依据时不给分值', JSON.stringify(r2c.brief && r2c.brief.calculations));

/* 材料 / 时限：允许没命中，但 brief 必须合法可选 */
const r3 = await registry.run('material_checklist', ctxFor('国家奖学金要交什么材料'));
ok(r3.ok, 'material_checklist brief 合法', (r3.errors || []).join(';'));
const r4 = await registry.run('deadline_window', ctxFor('国家奖学金什么时候截止'));
ok(r4.ok, 'deadline_window brief 合法', (r4.errors || []).join(';'));

/* 闲聊/范围外：必须给引导，不能空 */
const r5 = await registry.run('chitchat', ctxFor('你好'));
ok(r5.ok && r5.brief.notes, 'chitchat 有引导语');
const r6 = await registry.run('out_of_scope', ctxFor('报销怎么弄'));
ok(r6.ok && /财务|报销/.test(r6.brief.allowed_claims.join(' ')), 'out_of_scope 指向正确部门');

/* ---------- 4. Verifier ---------- */
const briefForScore = makeBrief({
  path_id: 'score_calculation', service_id: 's', user_question: '省一加几分',
  calculations: [{ label: '省级一等奖', score: 3, formula: '省赛一等奖 3 分' }],
  citations: [{ clause_id: 'R-09', quote: '省赛一等奖 3 分' }],
  allowed_claims: ['省级一等奖 3 分'], conclusion: null
});
const good = verifyBriefReply({ reply: '省级一等奖按 R-09 计 3 分。', brief: briefForScore });
ok(good.ok, 'Verifier 放行正确回复', good.issues.map((i) => i.code).join(','));
const badNum = verifyBriefReply({ reply: '省级一等奖可以加 8 分。', brief: briefForScore });
ok(!badNum.ok && badNum.issues.some((i) => i.code === 'NUMBER_NOT_IN_BRIEF'), 'Verifier 拦住改分值');
const badState = verifyBriefReply({ reply: '符合。你按 R-09 计 3 分。', brief: briefForScore });
ok(!badState.ok && badState.issues.some((i) => i.code === 'FIVE_STATE_LEAK'), 'Verifier 拦住五态泄漏');
const badCite = verifyBriefReply({ reply: '按 [R-99] 计 3 分。', brief: briefForScore });
ok(!badCite.ok && badCite.issues.some((i) => i.code === 'CITATION_UNKNOWN'), 'Verifier 拦住编造条款号');

/* ---------- 5. 模板兜底 ---------- */
const fb = renderBriefFallback(briefForScore);
ok(/3 分/.test(fb), '模板兜底带出分值', fb);

/* ---------- 6. 启发式判路 ---------- */
ok(heuristicPath('保研可以参考哪些竞赛和活动？') === 'rule_lookup', '启发式：规则提问 → rule_lookup', heuristicPath('保研可以参考哪些竞赛和活动？'));
ok(heuristicPath('我能申请国家奖学金吗') === 'eligibility_precheck', '启发式：个人资格 → 预检');
ok(heuristicPath('CMC 拿了一等奖，保研可以加多少分？') === 'score_calculation', '启发式：加分 → 分值', heuristicPath('CMC 拿了一等奖，保研可以加多少分？'));
ok(heuristicPath('大三', { hasPending: true }) === 'followup_answer', '启发式：待答状态 → 追问回答');
ok(heuristicPath('你好') === 'chitchat', '启发式：寒暄 → 闲聊');

console.log('\n路径自测：' + pass + ' 通过，' + fails.length + ' 失败');
if (fails.length) { console.log('失败项：'); for (const f of fails) console.log('  ✗ ' + f); process.exit(1); }
console.log('sample brief:', JSON.stringify(registry.brief = null || (await registry.run('score_calculation', ctxFor('CMC 拿了一等奖，保研可以加多少分'))).brief, null, 1).slice(0, 700));
