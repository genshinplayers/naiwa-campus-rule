/* 片段归槽对抗评测：对 variants.json 每条跑 extractAnswerSlots（模型只做片段→槽位）+ validateSlots（确定性规范化），逐槽位比对，输出准确率与错例。
   用法（服务器）：set -a; . ./.env; set +a; node tools/eval-answer-slots.mjs /tmp/variants.json */
import { readFileSync } from 'node:fs';
import { extractAnswerSlots } from '../server/llm.js';
import { createRouter } from '../server/agent/router.js';

const file = process.argv[2];
const variants = JSON.parse(readFileSync(file, 'utf8'));

const SLOTS = [
  { subject: 'college', question: '你是航空航天学院本科生吗？', type: 'bool', options: [] },
  { subject: 'grade_year', question: '你现在是本科几年级？', type: 'year', options: [] },
  { subject: 'academic_rank_percentile', question: '同年级本专业学业排名百分比（例如前 15%）。', type: 'percent', options: [] },
  { subject: 'failed_courses_count', question: '目前不及格科目门数（含应重修）？', type: 'number', options: [] },
  { subject: 'other_scholarship', question: '同一学年是否已获得其他奖学金？', type: 'option', options: [{ label: '没有其他奖学金', value: 'none' }] },
];
const COLLEGE = '航空航天学院';
const norm = (subject, v) => {
  if (subject === 'college') return v === true || v === COLLEGE ? true : (v === false || v === '其他学院' ? false : v);
  return v;
};
const router = createRouter({ NW: { cases: () => [], evaluate: () => ({}) }, memory: { Session: { pendingFor: () => null }, Rule: { serviceIds: () => [], get: () => null }, Profile: { facts: () => ({}) } } });
const validate = router._validateSlotsForTest;
if (!validate) { console.error('router 未暴露 _validateSlotsForTest'); process.exit(2); }

let total = 0, ok = 0, unparsedOk = 0, unparsedTotal = 0;
const misses = [];
for (const v of variants) {
  const r = await extractAnswerSlots({ slots: SLOTS, text: v.text, recent: [] });
  const { facts: got } = validate(r, SLOTS, { scope: { college: COLLEGE } }, v.text, 'college');
  for (const [s, ev] of Object.entries(v.expect)) {
    total += 1;
    const gv = norm(s, got[s]);
    if (Array.isArray(ev) ? ev.includes(gv) : (gv === ev || String(gv) === String(ev))) ok += 1;
    else misses.push({ text: v.text, slot: s, expect: ev, got: got[s] === undefined ? '<缺>' : got[s], raw: (r.assignments || []).find((a) => a.slot === s) });
  }
  /* 模型多填（expect 里没有的槽位）单独统计 */
  for (const s of Object.keys(got)) if (!(s in v.expect)) misses.push({ text: v.text, slot: s, expect: '<不应填>', got: got[s], raw: (r.assignments || []).find((a) => a.slot === s) });
  if ((r.unparsed || []).length) { unparsedTotal += 1; }
}
console.log(`槽位准确率 ${ok}/${total} = ${(100 * ok / total).toFixed(1)}%  多填/错填 ${misses.filter((m) => m.expect === '<不应填>').length} 条`);
for (const m of misses) console.log(`✗ [${m.slot}] 「${m.text}」 expect=${JSON.stringify(m.expect)} got=${JSON.stringify(m.got)} raw=${JSON.stringify(m.raw)}`);
process.exit(ok / total >= Number(process.env.EVAL_MIN || 0.9) ? 0 : 1);
