/* 槽位闭合的回归测试。
 *
 * 要守住的行为：
 *   问金额、答金额 → 通过
 *   问金额、答了一堆无关内容 → 拦下
 *   问金额、明确说「资料未收录」→ 通过（诚实缺失不算违规）
 *   结论型 brief → 不检查（主诉不是金额）
 *   问分值、回答给的是「80 分」→ 通过
 *
 * 跑法：node tools/test-slot-closure.mjs
 */
import assert from 'node:assert';
import { makeBrief } from '../server/agent/brief.js';
import { verifyBriefReply } from '../server/agent/brief-verify.js';

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

function brief(question, extra = {}) {
  return makeBrief(Object.assign({
    path_id: 'rule_lookup',
    service_id: 'national-scholarship',
    user_question: question,
    conclusion: null,
    citations: [{ clause_id: 'C-10', heading: '奖励标准', quote: '国家奖学金每人每年8000元，国家励志奖学金每人每年5000元。', rule_id: 'xmu-national-scholarship-2026', version: '2026.3' }],
    allowed_claims: ['依据[C-10]：每人每年8000元'],
    forbidden_claims: ['不得编造金额']
  }, extra));
}

const codes = (r) => r.issues.map((i) => i.code);

console.log('\n[1] 问金额');

ok('答了金额 → 通过', () => {
  const r = verifyBriefReply({ reply: '国家奖学金每人每年 8000 元，国家励志奖学金每人每年 5000 元。依据[C-10]。', brief: brief('国奖一年多少钱') });
  assert.deepStrictEqual(codes(r), []);
});

ok('答了金额但用的是「万元」→ 通过', () => {
  const r = verifyBriefReply({ reply: '一年 0.8 万元。', brief: brief('国奖一年多少钱') });
  assert.ok(!codes(r).includes('SLOT_UNCLOSED'));
});

ok('只讲评奖意义、不给金额 → 拦下', () => {
  const r = verifyBriefReply({ reply: '国家奖学金用于奖励品学兼优、全面发展的学生，按学年评定。', brief: brief('国奖一年多少钱') });
  assert.ok(codes(r).includes('SLOT_UNCLOSED'), '实际：' + codes(r).join(','));
});

ok('明确说资料未收录 → 通过', () => {
  const r = verifyBriefReply({ reply: '当前资料库里没有这一项的具体金额规定，建议向学院资助部门核实。', brief: brief('国奖一年多少钱') });
  assert.ok(!codes(r).includes('SLOT_UNCLOSED'));
});

ok('含糊带过、不说没有 → 仍拦下', () => {
  const r = verifyBriefReply({ reply: '金额按学校最新文件执行，请以通知为准。', brief: brief('国奖金额是多少') });
  assert.ok(codes(r).includes('SLOT_UNCLOSED'));
});

console.log('\n[2] 其他槽位');

ok('问分值、答了分数 → 通过', () => {
  const r = verifyBriefReply({ reply: '国家级一等奖加 5 分。', brief: brief('一等奖能加几分', { citations: [{ clause_id: 'R-09', heading: '竞赛加分', quote: '国际/全国赛：一等奖5分。' }] }) });
  assert.ok(!codes(r).includes('SLOT_UNCLOSED'));
});

ok('问分值、没给分 → 拦下', () => {
  const r = verifyBriefReply({ reply: '竞赛加分按获奖级别分档执行。', brief: brief('一等奖能加几分') });
  assert.ok(codes(r).includes('SLOT_UNCLOSED'));
});

ok('问志愿工时、给了小时数 → 通过', () => {
  const r = verifyBriefReply({ reply: '需累计志愿服务满 80 小时。', brief: brief('志愿工时要求多少') });
  assert.ok(!codes(r).includes('SLOT_UNCLOSED'));
});

ok('问截止时间、给了日期 → 通过', () => {
  const r = verifyBriefReply({ reply: '9 月 30 日之前提交材料。', brief: brief('什么时候截止') });
  assert.ok(!codes(r).includes('SLOT_UNCLOSED'));
});

console.log('\n[3] 不该被误伤');

ok('资格预检（有结论）时不检查槽位', () => {
  const r = verifyBriefReply({
    reply: '符合：你的成绩排名与课程情况均满足条件，还需要确认志愿服务时长。',
    brief: brief('我能评国奖吗，多少钱', { conclusion: 'eligible', missing_facts: [] })
  });
  assert.ok(!codes(r).includes('SLOT_UNCLOSED'), '结论型 brief 不该触发槽位检查');
});

ok('普通规则问答（不问数值）不触发', () => {
  const r = verifyBriefReply({ reply: '转专业需在一年级末提出申请，并按学院公布的细则执行。', brief: brief('转专业有什么条件') });
  assert.ok(!codes(r).includes('SLOT_UNCLOSED'));
});

ok('空回复仍走原有的空回复分支', () => {
  const r = verifyBriefReply({ reply: '   ', brief: brief('国奖多少钱') });
  assert.deepStrictEqual(codes(r), ['EMPTY_REPLY']);
});

console.log('\n' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
