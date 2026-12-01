/* 裸答案解析测试：node tools/test-answer.mjs */
import assert from 'node:assert/strict';
import { resolveAnswer, looksLikeAnswer, describeAnswers } from '../server/agent/answer.js';
const OPT = {
  college: [{ label: '我是航空航天学院本科生' }, { label: '其他学院' }],
  grade_year: [{ label: '大一', value: 1 }, { label: '大三', value: 3 }],
  academic_rank_percentile: [{ label: '前 5%' }, { label: '前 15%', value: undefined }],
  failed_courses_count: [{ label: '没有挂科，没有不及格科目', value: 0 }, { label: '有 1 门挂科', value: 1 }, { label: '不清楚是否有挂科', value: null }],
  other_scholarship: [{ label: '没有其他奖学金', value: 'none' }, { label: '已获得文庆、本栋或亚南三大奖', value: 'wenqing' }],
  family_financial_hardship: [{ label: '已通过家庭经济困难认定', value: true }, { label: '没有通过家庭经济困难认定', value: false }]
};
const known = {};
assert.equal(looksLikeAnswer('是 没有 是 没有其他奖学金'), true);
assert.equal(looksLikeAnswer('我是航空航天学院大三，专业排名前8%，没挂科'), false);
let r = resolveAnswer('是 没有 是 没有其他奖学金', { pending: { subject: 'college' }, options: OPT, known });
console.log(JSON.stringify(r.answers));
assert.deepEqual(r.facts.other_scholarship, 'none');
assert.deepEqual(r.facts.college, '航空航天学院');
r = resolveAnswer('大三', { pending: { subject: 'grade_year' }, options: OPT, known }); assert.equal(r.facts.grade_year, 3, '大三');
r = resolveAnswer('前15%', { pending: { subject: 'academic_rank_percentile' }, options: OPT, known }); assert.equal(r.facts.academic_rank_percentile, 15, '前15%');
r = resolveAnswer('没有', { pending: { subject: 'failed_courses_count' }, options: OPT, known }); assert.equal(r.facts.failed_courses_count, 0, '没有→0 门');
r = resolveAnswer('是', { pending: { subject: 'failed_courses_count' }, options: OPT, known }); assert.equal(r.facts.failed_courses_count, 1, '是→1 门');
r = resolveAnswer('不清楚', { pending: { subject: 'failed_courses_count' }, options: OPT, known }); assert.equal(r.facts.failed_courses_count, null, '不清楚→null');
r = resolveAnswer('是', { pending: { subject: 'family_financial_hardship' }, options: OPT, known }); assert.equal(r.facts.family_financial_hardship, true);
r = resolveAnswer('否', { pending: { subject: 'family_financial_hardship' }, options: OPT, known }); assert.equal(r.facts.family_financial_hardship, false);
r = resolveAnswer('是', { pending: { subject: 'college' }, options: OPT, known: { college: '航空航天学院' } }); assert.equal(r.facts.college, undefined, '已有值不覆盖');
r = resolveAnswer('其他学院', { pending: { subject: 'college' }, options: OPT, known }); assert.equal(r.facts.college, '其他学院');
r = resolveAnswer('是', { pending: null, options: OPT, known }); assert.equal(r.answers.length, 0, '没有待答项时不猜');
r = resolveAnswer('没有挂科，没有不及格科目', { pending: { subject: 'grade_year' }, options: OPT, known }); assert.equal(r.facts.grade_year, undefined, '不误答年级'); assert.equal(r.facts.failed_courses_count, 0, '点选项发来的原文命中挂科项');
r = resolveAnswer('前 15%', { pending: null, options: OPT, known }); assert.equal(r.facts.academic_rank_percentile, 15, '选项档位无 value 时从 label 取数');
r = resolveAnswer('我是航空航天学院本科生', { pending: { subject: 'college' }, options: OPT, known }); assert.equal(r.facts.college, '航空航天学院', '学院选项无 value');
console.log('裸答案解析：选项 / 数字 / 极性 / 待答项限定 / 不覆盖已有值，全部通过');
/* 一行多答：按引擎问序逐个消费，并回显给用户核对 */
{
  const OPT2 = { other_scholarship: [{ label: '没有其他奖学金', value: 'none' }] };
  const r = resolveAnswer('是 没有 否', { pending: { subject: 'college' }, queue: ['college', 'failed_courses_count', 'family_financial_hardship'], options: OPT2, known: {} });
  assert.deepEqual(r.answers.map((a) => a.subject), ['college', 'failed_courses_count', 'family_financial_hardship'], JSON.stringify(r.answers));
  assert.equal(r.facts.failed_courses_count, 0, '第 2 个词落到挂科');
  assert.equal(r.facts.family_financial_hardship, false, '第 3 个词落到困难认定');
  const note = describeAnswers(r.answers, OPT2);
  assert.ok(/学院=航空航天学院/.test(note) && /不及格科目=没有/.test(note) && /=否/.test(note), note);

  const mixed = resolveAnswer('大三 前 10% 没有 是 没有其他奖学金', { pending: { subject: 'grade_year' }, queue: ['grade_year', 'academic_rank_percentile', 'failed_courses_count', 'family_financial_hardship', 'other_scholarship'], options: OPT2, known: {} });
  assert.equal(mixed.facts.grade_year, 3); assert.equal(mixed.facts.academic_rank_percentile, 10);
  assert.equal(mixed.facts.failed_courses_count, 0); assert.equal(mixed.facts.other_scholarship, 'none');
  assert.equal(mixed.facts.family_financial_hardship, true, '第 4 个词落到困难认定');

  /* 生产实测：用户答「是 34级 35% 没有 没有」，「34级」是「3、4 级」连写（顿号丢失），此前被当未识别词跳过 */
  const joined = resolveAnswer('是 34级 35% 没有 没有', { pending: { subject: 'college' }, queue: ['college', 'grade_year', 'academic_rank_percentile', 'failed_courses_count', 'other_scholarship'], options: {}, known: {} });
  assert.equal(joined.facts.college, '航空航天学院'); assert.equal(joined.facts.grade_year, 3, '「34级」要识别为年级 3'); assert.equal(joined.facts.academic_rank_percentile, 35);
  assert.equal(joined.facts.failed_courses_count, 0); assert.equal(joined.facts.other_scholarship, 'none');
  assert.deepEqual(joined.unparsed, [], '不得残留未识别词：' + JSON.stringify(joined.unparsed));

  const stop = resolveAnswer('是 这个要看情况', { pending: { subject: 'college' }, queue: ['college', 'family_financial_hardship'], options: {}, known: {} });
  assert.deepEqual(stop.answers.map((a) => a.subject), ['college'], '认不出的词不消费槽位：' + JSON.stringify(stop.answers));
  const none = resolveAnswer('是', { pending: null, queue: [], options: {}, known: {} });
  assert.equal(none.answers.length, 0, '既无待答也无队列时一律不猜');
  console.log('一行多答：' + note + ' / 数字与极性混排 / 认不出不消费 / 无队列不猜，全部通过');
}
