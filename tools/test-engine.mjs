import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

globalThis.window = globalThis;
await import('../assets/js/data.js');
await import("../shared/engine-core.js");
await import("../assets/js/engine.js");
await import('../assets/js/scholarship.js');

const nw = globalThis.NW;
const start = performance.now();
for (const item of nw.cases) {
  const verdict = nw.evaluate(nw.pack, item.facts);
  assert.equal(verdict.conclusion, item.expected, item.name);
  assert.equal(verdict.exception_applied, Boolean(item.expectedException), item.name);
}
const elapsed = performance.now() - start;
console.log('资格案例 ' + nw.cases.length + '/' + nw.cases.length + '，规则引擎合计 ' + elapsed.toFixed(1) + ' ms');

const sourcePath = process.argv[2];
if (sourcePath) {
  const normalize = (text) => text.replace(/\s+/g, '');
  const source = normalize(await readFile(sourcePath, 'utf8'));
  for (const clause of nw.pack.clauses) {
    for (const line of clause.text.split('\n')) {
      assert.ok(source.includes(normalize(line)), clause.clause_id + ': ' + line);
    }
  }
  console.log('原文核对 ' + nw.pack.clauses.length + '/' + nw.pack.clauses.length + ' 条');
}
const national = nw.evaluate(nw.pack, nw.cases[0].facts);
const inspirational = nw.evaluate(nw.pack, nw.cases[3].facts);
assert.equal(national.checklist.filter((item) => item.item.includes('成绩单')).length, 1);
assert.ok(national.checklist.every((item) => !/励志|困难/.test(item.item)));
assert.ok(inspirational.checklist.every((item) => !/国家奖学金|突出表现/.test(item.item)));
assert.ok(nw.evaluate(nw.pack, nw.cases[4].facts).checklist.some((item) => item.item.includes('审查通过')));
assert.ok(national.citations.some((item) => item.clause_id === 'C-03'));
assert.ok(inspirational.citations.every((item) => item.clause_id !== 'C-03'));
const deadline = national.deadline;
for (const [offset, expected] of [[-1, '本期未开始'], [0, '本期开放']]) {
  assert.equal(nw.applicationWindowLabel(deadline, Date.parse(deadline.opens_at) + offset), expected);
}
for (const [offset, expected] of [[0, '本期开放'], [1, '本期已截止']]) {
  assert.equal(nw.applicationWindowLabel(deadline, Date.parse(deadline.closes_at) + offset), expected);
}
const question = '航空航天学院大三，专业排名前15%，没有挂科，没有其他奖学金。现在还能申请国奖吗？';
const first = nw.scholarshipIntent(question, '', null);
assert.equal(first.serviceId, 'national-scholarship');
assert.equal(nw.evaluate(nw.pack, first.facts).missing_facts[0].subject, 'has_exceptional_evidence');
const followup = nw.scholarshipIntent('我有突出表现证明', '', null, first);
assert.equal(nw.evaluate(nw.pack, followup.facts).exception_applied, true);
const uncertain = nw.scholarshipIntent('不确定是否有突出表现证明', '', null, followup);
assert.equal(nw.evaluate(nw.pack, uncertain.facts).conclusion, 'need_info');
const noProof = nw.scholarshipIntent('没有突出表现证明', '', null, first);
assert.equal(nw.evaluate(nw.pack, noProof.facts).conclusion, 'ineligible');
const otherCollege = nw.scholarshipIntent(question.replace('航空航天学院', '管理学院'), '', null);
assert.equal(nw.evaluate(nw.pack, otherCollege.facts).scope_state, 'outside');
const oldBatch = nw.scholarshipIntent('2026年上半年的国奖可以申请吗？', '', null);
assert.equal(oldBatch.batchHalf, '上半年');
console.log('材料、条款编号、时限边界及多轮响应通过');

