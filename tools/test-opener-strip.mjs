/* 开头套话剥离的回归测试。
 *
 * 边界很清楚：只剥「我在查库」这类元话语，不碰正文里的引用标识，
 * 也不碰「根据《管理办法》第三条规定」这种带具体出处的句式。
 *
 * 跑法：node tools/test-opener-strip.mjs
 */
import assert from 'node:assert';
import { stripOpener } from '../server/agent/composer.js';

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

console.log('\n[1] 该剥掉的');

ok('根据知识库内容，', () => {
  assert.strictEqual(stripOpener('根据知识库内容，国家奖学金每人每年 8000 元。'), '国家奖学金每人每年 8000 元。');
});

ok('依据上述条款，', () => {
  assert.strictEqual(stripOpener('依据上述条款，国家励志奖学金每人每年 5000 元。'), '国家励志奖学金每人每年 5000 元。');
});

ok('根据您提供的资料，', () => {
  assert.strictEqual(stripOpener('根据您提供的资料，申请需满足年级与成绩两项条件。'), '申请需满足年级与成绩两项条件。');
});

ok('好的 + 我来为你解答：', () => {
  assert.strictEqual(stripOpener('好的，我来为你解答一下：国奖为 8000 元。'), '国奖为 8000 元。');
});

ok('基于检索结果：', () => {
  assert.strictEqual(stripOpener('基于检索结果：综测由学业与素质两部分构成。'), '综测由学业与素质两部分构成。');
});

ok('两层叠加也能剥干净', () => {
  assert.strictEqual(stripOpener('好的，根据资料库内容，国奖为 8000 元。'), '国奖为 8000 元。');
});

console.log('\n[2] 不该动的');

ok('正常回答原样返回', () => {
  const s = '国家奖学金每人每年 8000 元。依据[C-10]。';
  assert.strictEqual(stripOpener(s), s);
});

ok('带具体出处的句式保留', () => {
  const s = '根据《厦门大学本科生国家奖学金管理办法》第三条规定，需二年级以上。';
  assert.strictEqual(stripOpener(s), s);
});

ok('正文中段的引用标识保留', () => {
  const s = '金额为 8000 元，依据[C-10]（2026.3）。';
  assert.strictEqual(stripOpener(s), s);
});

ok('「以下是」引导句保留（有信息量）', () => {
  const s = '以下是国家奖学金的申请条件。';
  assert.strictEqual(stripOpener(s), s);
});

ok('整句都是套话时不剥成空', () => {
  const out = stripOpener('根据资料，如下。');
  assert.ok(out.length > 0, '不能剥成空串');
});

ok('空输入返回空', () => {
  assert.strictEqual(stripOpener(''), '');
  assert.strictEqual(stripOpener(null), '');
});

console.log('\n' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
