/* 检索层改造的回归测试：标题前缀降权、三闸门截断、预算阶梯、输入上限。
 *
 * 为什么单独一个文件：这些是排序行为，一旦被后续改动悄悄改掉，
 * 表现是「答案变差」而不是「服务报错」，线上很难发现。这里用断言钉死。
 *
 * 跑法：node tools/test-retrieval-cutoff.mjs
 */
import fs from 'node:fs';
import assert from 'node:assert';
import { buildIndex, bm25, applyCutoff, resolveBudget, rrfScored } from '../server/agent/retrieval.js';
import { terms, scoreClauses, topClauses } from '../server/agent/paths/_shared.js';

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

/* ---------- 1. 标题前缀降权 ---------- */
console.log('\n[1] 标题前缀降权');

/* 与生产同一套切词：中文走 2-gram 滑窗，否则「国家奖学金」整串成一个词，
   标题降权根本测不出来 */
const tokenize = terms;
const pack = { title: '国家奖学金评审办法', version: '2026.3', college: '航空航天学院' };
const clauses = [
  { clause_id: 'T-1', text: '本办法适用于全日制本科生。' },           // 只有标题含「国家奖学金」
  { clause_id: 'T-2', text: '国家奖学金每人每年 8000 元，国家奖学金按学年评定。' } // 正文两次命中
];

ok('正文命中标题词的条款分数更高', () => {
  const idx = buildIndex(clauses, pack, tokenize);
  const s1 = bm25(['国家奖学金'], 'T-1', idx);
  const s2 = bm25(['国家奖学金'], 'T-2', idx);
  assert.ok(s2 > s1, '正文命中应高于标题命中：' + s2 + ' vs ' + s1);
});

ok('标题词仍能召回只有标题命中的条款', () => {
  const idx = buildIndex(clauses, pack, tokenize);
  assert.ok(bm25(['国家奖学金'], 'T-1', idx) > 0, '仅为标题命中的条款分数应大于 0');
});

/* ---------- 2. 三闸门 ---------- */
console.log('\n[2] 三闸门级联截断');

const mk = (arr) => arr.map((s, i) => ({ clause_id: 'X-' + i, score: s }));

ok('断层处截断', () => {
  const r = applyCutoff(mk([10, 9, 8.5, 1.0, 0.9, 0.8]));
  assert.deepStrictEqual(r.items.map((x) => x.clause_id), ['X-0', 'X-1', 'X-2']);
  assert.strictEqual(r.reason, 'ok');
});

ok('相对头部比例截断', () => {
  const r = applyCutoff(mk([10, 9, 8, 7, 4, 3.5]));
  assert.ok(r.items.length <= 4, '应砍掉低于头部分数 45% 的尾部，实际 ' + r.items.length);
});

ok('保底不少于三条', () => {
  const r = applyCutoff(mk([10, 3, 2.9, 2.8, 2.7]));
  assert.ok(r.items.length >= 3, '保底应给到三条，实际 ' + r.items.length);
});

ok('保底不得突破绝对下限', () => {
  /* 只有第一条过得了绝对下限，保底也不能硬凑三条 */
  const r = applyCutoff(mk([10, 1, 1, 1, 1]));
  assert.strictEqual(r.items.length, 1);
});

ok('条数本就不足保底时原样返回', () => {
  const r = applyCutoff(mk([10, 2]));
  assert.strictEqual(r.items.length, 2);
  assert.strictEqual(r.reason, 'bypass');
});

ok('只做前缀裁剪，不中间挖洞', () => {
  const src = mk([10, 9, 8, 7, 6]);
  const r = applyCutoff(src);
  assert.deepStrictEqual(r.items.map((x) => x.clause_id), src.slice(0, r.items.length).map((x) => x.clause_id));
});

ok('分数全为零时不裁剪', () => {
  const r = applyCutoff(mk([0, 0, 0, 0]));
  assert.strictEqual(r.reason, 'no_score');
  assert.strictEqual(r.items.length, 4);
});

ok('关闭开关等于不裁剪', () => {
  const r = applyCutoff(mk([10, 1, 1, 1]), { enabled: false });
  assert.strictEqual(r.items.length, 4);
});

/* ---------- 3. 预算阶梯 ---------- */
console.log('\n[3] 预算阶梯');

ok('召回不少于最终', () => {
  const b = resolveBudget(5);
  assert.ok(b.recall >= b.final, 'recall ' + b.recall + ' final ' + b.final);
});

ok('请求条数超过默认召回时，召回被抬到最终之上', () => {
  const b = resolveBudget(40);
  assert.ok(b.recall >= b.final);
  assert.strictEqual(b.final, 40);
});

ok('非法条数回落到正数', () => {
  /* 0 与负数都视为未指定，回落到默认 5；关键是不能给出 0 或负数 */
  assert.ok(resolveBudget(0).final >= 1);
  assert.ok(resolveBudget(-3).final >= 1);
  assert.ok(resolveBudget(NaN).final >= 1);
});

/* ---------- 4. 融合带分数 ---------- */
console.log('\n[4] 融合分数');

ok('双通道命中的条目分数高于单通道', () => {
  const r = rrfScored([['a', 'b'], ['a', 'c']]);
  const byKey = new Map(r.map((x) => [x.key, x.score]));
  assert.ok(byKey.get('a') > byKey.get('b'), '双通道应高于单通道');
  assert.ok(Math.abs(byKey.get('b') - byKey.get('c')) < 1e-12, '单通道应同分');
});

/* ---------- 5. 输入上限 ---------- */
console.log('\n[5] 输入上限');

ok('超长输入被截断，词数有上限', () => {
  const t = terms('同学'.repeat(20000));
  assert.ok(t.length <= 120, '词数应不超过 120，实际 ' + t.length);
});

ok('纯符号输入返回空而不是报错', () => {
  assert.deepStrictEqual(terms('----'), []);
  assert.deepStrictEqual(terms('？？？'), []);
});

/* ---------- 6. 真实规则包回归 ---------- */
console.log('\n[6] 真实规则包回归');

const ruleFile = 'rule-files/library/xmu-national-scholarship-2026/2026.3/rule_pack.json';
if (fs.existsSync(ruleFile)) {
  const rp = JSON.parse(fs.readFileSync(ruleFile, 'utf8'));

  ok('问金额时奖励标准条款排第一', () => {
    const r = scoreClauses(rp.clauses, '国奖一年多少钱', rp);
    assert.strictEqual(r[0].clause_id, 'C-10', '实际第一是 ' + r[0].clause_id);
  });

  ok('问金额时裁剪后只剩奖励标准一条', () => {
    const r = applyCutoff(scoreClauses(rp.clauses, '国奖一年多少钱', rp));
    assert.strictEqual(r.items.length, 1, '实际保留 ' + r.items.length + ' 条：' + r.items.map((c) => c.clause_id).join(','));
    assert.strictEqual(r.items[0].clause_id, 'C-10');
  });

  ok('问国励金额同样命中奖励标准', () => {
    const r = scoreClauses(rp.clauses, '国励多少钱', rp);
    assert.strictEqual(r[0].clause_id, 'C-10');
  });

  ok('topClauses 返回条数不超过请求条数', () => {
    const r = topClauses(rp, '国家奖学金奖励标准', 5);
    assert.ok(r.length <= 5 && r.length >= 1, '实际 ' + r.length);
    assert.strictEqual(r[0].clause_id, 'C-10');
  });
} else {
  console.log('  skip 无本地 2026.3 规则包，跳过真实数据回归');
}

console.log('\n' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
