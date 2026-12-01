import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  verifiedPolicyAnswer as serverVerified
} from '../server/verified-answers.js';
import {
  officialEvidence as serverEvidence
} from '../server/official-evidence.js';
import {
  recommendationAnswer as serverRecommend
} from '../server/recommendation-evidence.js';
import { verifiedPolicyAnswer as rootVerified } from '../verified-answers.js';
import { officialEvidence as rootEvidence } from '../official-evidence.js';
import { recommendationAnswer as rootRecommend } from '../recommendation-evidence.js';

/* 1. 根目录三个文件只能是转发壳，不能再有实现（否则又会出现两份口径各自演化） */
const shims = ['verified-answers.js', 'official-evidence.js', 'recommendation-evidence.js'];
for (const file of shims) {
  const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  assert.match(text, /export \* from '\.\/server\//, file + ' 必须转发到 server/ 下的实现');
  assert.ok(!/readFileSync/.test(text), file + ' 不应再自行读数据文件');
}

/* 2. 根目录旧入口导入不再报 ENOENT（此前 recommendation-evidence 用错 ../assets 路径） */
assert.equal(typeof rootVerified, 'function');
assert.equal(typeof rootEvidence, 'function');
assert.equal(typeof rootRecommend, 'function');

/* 3. 转发前后结果一致，确认不是空壳 */
const cases = [
  ['我是大一新生，今年能申请国家奖学金吗？', 'national-scholarship'],
  ['国家奖学金一年多少钱？', 'national-scholarship'],
  ['MathorCup个人三等奖推免加多少？', 'graduate-recommendation']
];
for (const [question, serviceId] of cases) {
  assert.equal(JSON.stringify(rootVerified(question, serviceId)), JSON.stringify(serverVerified(question, serviceId)), question);
}
assert.equal(JSON.stringify(rootEvidence('国家奖学金 金额', 'national-scholarship')), JSON.stringify(serverEvidence('国家奖学金 金额', 'national-scholarship')));
assert.equal(JSON.stringify(rootRecommend('保研有哪些竞赛', 'graduate-recommendation')), JSON.stringify(serverRecommend('保研有哪些竞赛', 'graduate-recommendation')));

console.log('单一实现：3 个根目录壳转发正常，结果与 server/ 一致');
