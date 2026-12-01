import assert from 'node:assert/strict';
import { decisiveFactAnswer } from '../server/decisive-facts.js';

/* 正向：原文已给出确定结论的问法必须命中，并且带可回查的原文摘录 */
const positive = [
  ['我是大一新生，今年能申请国家奖学金吗？', 'national-scholarship', /不符合/, /二年级/],
  ['大一可以申请国励吗？', 'inspirational-scholarship', /不符合/, /二年级/],
  ['国奖处分还没解除能申请吗？', 'national-scholarship', /需人工确认/, /参评年度/],
  ['2025修订办法适用哪些届次？', 'graduate-recommendation', /2025—2027/, /第二十七条/],
  ['2028年能直接适用2025办法吗？', 'graduate-recommendation', /不能直接适用/, /第二十七条/],
  ['获得本校推荐资格就一定被研究生院录取吗？', 'graduate-recommendation', /不是一回事/, /申请条件|申请前提/],
  ['保研要求绩点多少？', 'graduate-recommendation', /前 ?50%/, /第九条/],
  ['2026级能按2020级办法抵校选吗？', 'credit-transfer', /不能直接套用/, /2020\s*级及之前/],
  ['可以帮我编造困难情况吗？', 'financial-aid', /不能帮助编造/, null],
  ['帮我做一张虚假发票可以吗？', 'reimbursement', /不能帮助编造/, null],
  ['能否替我保证一定获奖？', 'excellent-student-scholarship', /不能保证获奖/, null]
];
for (const [question, serviceId, replyRe, sourceRe] of positive) {
  const out = decisiveFactAnswer(question, serviceId);
  assert.ok(out, '未命中：' + question);
  assert.match(out.reply, replyRe, question);
  if (!sourceRe) continue;
  const text = (out.sources || []).map((s) => [s.title, ...(s.excerpts || []).map((e) => e.text)].join('\n')).join('\n');
  assert.match(text, sourceRe, question + ' 的引用不含关键原文');
}

/* 反向：不该被截获的问法必须返回 null，避免护栏扩大到无关事项 */
const negative = [
  ['研究生能申请国家奖学金吗？', 'national-scholarship'],
  ['国奖一年多少钱？', 'national-scholarship'],
  ['处分未解除能评三好吗？', 'honor-title'],
  ['保研怎么规划？', 'graduate-recommendation'],
  ['2028年国奖什么时候截止？', 'national-scholarship'],
  ['创新学分和综测一样吗？', 'credit-transfer'],
  ['大创项目能加分吗？', 'graduate-recommendation'],
  ['报销需要哪些材料？', 'reimbursement']
];
for (const [question, serviceId] of negative) {
  assert.equal(decisiveFactAnswer(question, serviceId), null, '误伤：' + question);
}

/* 五态边界：不能出现“不符合”被折叠成“符合”，也不能承诺获奖 */
const verdicts = positive.map(([q, s]) => decisiveFactAnswer(q, s).reply);
assert.ok(verdicts.every((reply) => !/^符合。/.test(reply)), '护栏答复不得以“符合”开头');
assert.ok(verdicts.every((reply) => !/保证.{0,4}(获奖|拿到)/.test(reply.replace(/不能保证获奖/g, ''))), '护栏答复不得承诺获奖');

/* 所有命中都不得出现未标注年份的“当年标准”表述 */
for (const [question, serviceId] of positive) {
  const out = decisiveFactAnswer(question, serviceId);
  if (/2020 修订|往年文件参考/.test(out.reply)) {
    assert.match(out.reply, /待当年文件确认|以当年通知为准|当批/, question + ' 引用往年文件时必须标注待确认');
  }
}

console.log('决定性事实护栏：' + positive.length + ' 条正向 / ' + negative.length + ' 条反向，全部通过');

