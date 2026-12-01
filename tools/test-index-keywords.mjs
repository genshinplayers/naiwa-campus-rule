#!/usr/bin/env node
/* 索引用词的截断测试
 *
 * 回归的是一个真实 bug：keywords 拼在条款正文末尾，而索引侧曾复用查询侧的 120 词上限，
 * 于是长条款（综测竞赛加分表正文近 500 字）的别名被整段切掉——人工写进去的关键词等于没写，
 * 表现是「国奖的别名生效、综测的别名失效」，查起来毫无头绪。
 *
 * 这里用一条超长正文 + 一个绝不可能出现在正文里的别名来验证：只要别名进了索引，
 * 就能用别名检索到这条；同时查询侧仍必须受限，防止整段粘贴把检索拖死。
 */
import { buildIndex, rankAll } from '../server/agent/retrieval.js';
import { terms, termsForIndex } from '../server/agent/paths/_shared.js';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '\n        ' + extra : '')); }
}

const LONG = '学术竞赛指学校支持的学科最高级别比赛，按等级与名次折算个人分数，团队人数有上限，超出按上限合计后分配。'.repeat(14);
const ALIAS = '奶蛋专用别名';

const clauses = [
  { clause_id: 'L-01', article: '第一条', heading: '超长条款', text: LONG, keywords: [ALIAS] },
  { clause_id: 'S-01', article: '第二条', heading: '短条款', text: '每人每年 8000 元。', keywords: ['多少钱'] }
];

console.log('\n-- 索引侧不得截断 --');
ok('超长正文确实超过查询上限', LONG.length > 400, '长度 ' + LONG.length);
const idxToks = termsForIndex(LONG + ' ' + ALIAS);
ok('termsForIndex 能切出尾部别名', idxToks.includes(ALIAS), '共 ' + idxToks.length + ' 词');
/* 用真正互不相同的词验证上限差异：重复文本去重后词数上不去，测不出截断 */
const CH = '一二三四五六七八九十百千万亿兆京垓秭穰沟涧正载极恒河沙';
const many = [];
for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) many.push(CH[i] + CH[j]);
const manyText = many.join(' ') + ' ' + ALIAS;
const idxAll = termsForIndex(manyText);
const qAll = terms(manyText);
ok('索引切词不受 120 上限', idxAll.length > 120, '实际 ' + idxAll.length);
ok('索引切词保住了尾部别名', idxAll.includes(ALIAS));
ok('查询切词会被截断', qAll.length <= 120, '实际 ' + qAll.length);

console.log('\n-- 别名真的能被检索到 --');
const idx = buildIndex(clauses, { title: '测试办法', version: '1.0' }, termsForIndex);
const ranked = rankAll(terms(ALIAS), idx);
ok('用别名能召回长条款', ranked.length > 0 && ranked[0].key === 'L-01', JSON.stringify(ranked.slice(0, 2)));
ok('长条款词表里含该别名', idx.tf.get('L-01').has(ALIAS));

const rankedShort = rankAll(terms('多少钱'), idx);
ok('短条款别名同样生效', rankedShort.length > 0 && rankedShort[0].key === 'S-01', JSON.stringify(rankedShort.slice(0, 2)));

console.log('\n-- 查询侧仍受限 --');
const hugeQuery = '国家奖学金'.repeat(200);
ok('超长查询被截到 120 词以内', terms(hugeQuery).length <= 120, '实际 ' + terms(hugeQuery).length);

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
