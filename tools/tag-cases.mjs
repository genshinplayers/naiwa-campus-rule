#!/usr/bin/env node
/* 案例标签补全：给 240 题打上问题类型 / 难度 / 是否可回答 / 分诊标记
 *
 * 为什么需要：现在所有题混在一个池子里算总分，于是「问流程」和「问资格」
 * 的失败互相稀释，看不出到底是哪一类在拖后腿。打了标签才能按类看。
 *
 * 不改原文件，输出 *.tagged.json，保持原始数据可追溯。
 *
 *   node tools/tag-cases.mjs [输入] [输出]
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const input = process.argv[2] || path.join(root, 'data/agent/cases/golden-audit-240.json');
const output = process.argv[3] || input.replace(/\.json$/, '') + '.tagged.json';

/* 已知口径冲突、暂不参与统计的题 */
const DISPUTED = new Set(['ga-ns-10', 'ga-il-09']);

const RULES = [
  { type: 'numeric', re: /多少|几分|分值|比例|百分之|%|金额|元|名额|几名|几个人|多久|几月|截止/ },
  { type: 'eligibility', re: /能不能|能吗|可以吗|是否符合|有资格|能评|能申请|能拿|会影响|算不算|有没有资格|兼得|同时/ },
  { type: 'procedure', re: /怎么|如何|流程|材料|步骤|手续|报名|申请方式|要交|准备什么/ },
  { type: 'comparison', re: /区别|一样吗|哪个|对比|不同|还是|相比/ }
];

function classify(q) {
  const t = String(q || '');
  for (const r of RULES) if (r.re.test(t)) return r.type;
  return 'fact';
}

/* 难度是启发式，不是标注真值：条件多、含否定、一次问两件事，都更容易答错 */
function difficulty(q, expected) {
  const t = String(q || '');
  let score = 0;
  if (t.length > 28) score++;
  if ((t.match(/[，,]/g) || []).length >= 2) score++;
  if (/不|没|未|除|除非|以外/.test(t)) score++;
  if (/同时|都|和.*吗.*还|另外/.test(t)) score++;
  if (expected === 'gap') score++;
  return score >= 2 ? 'hard' : score === 1 ? 'medium' : 'easy';
}

const data = JSON.parse(fs.readFileSync(input, 'utf8'));
const cases = Array.isArray(data) ? data : data.cases || [];

const tagged = cases.map((c) => {
  const disputed = DISPUTED.has(c.case_id);
  return Object.assign({}, c, {
    qtype: classify(c.question),
    difficulty: difficulty(c.question, c.expected_conclusion),
    answerable: c.expected_conclusion !== 'gap',
    triage: disputed ? 'disputed' : 'active',
    tags_note: disputed ? '口径冲突：expected_conclusion 与 conclusion_targeted 不一致，需人工裁定' : ''
  });
});

const out = Array.isArray(data) ? tagged : Object.assign({}, data, { cases: tagged });
fs.writeFileSync(output, JSON.stringify(out, null, 1));

const count = (key) => {
  const m = {};
  for (const c of tagged) m[c[key]] = (m[c[key]] || 0) + 1;
  return m;
};

console.log('已写入 ' + output);
console.log('总数 ' + tagged.length);
console.log('问题类型 ' + JSON.stringify(count('qtype')));
console.log('难度     ' + JSON.stringify(count('difficulty')));
console.log('可回答   ' + JSON.stringify(count('answerable')));
console.log('分诊     ' + JSON.stringify(count('triage')));
