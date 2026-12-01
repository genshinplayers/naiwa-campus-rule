#!/usr/bin/env node
/* 决定性事实护栏的接线测试
 *
 * 这个测试存在的原因：护栏模块 `server/decisive-facts.js` 和它的测试都在仓库里，
 * 但从 HTTP 入口找不到任何调用——模块写完了、测试也过了，线上却完全不生效。
 * 迁移服务器时最容易丢的就是这种「跨文件的一行 import + 一处调用」。
 *
 * 所以查两件事：
 *   1 静态：server/index.js 确实 import 了它，并且在聊天入口调用
 *   2 行为：问句关键词能推断出服务，护栏能拦住该拦的、放过不该拦的
 */
import fs from 'node:fs';
import path from 'node:path';
import { decisiveFactAnswer } from '../server/decisive-facts.js';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '\n        ' + extra : '')); }
}

const root = process.cwd();
const indexPath = path.join(root, 'server/index.js');
const src = fs.readFileSync(indexPath, 'utf8');

console.log('\n-- 静态接线 --');
ok('index.js 引入了护栏', /import\s*\{[^}]*decisiveFactAnswer[^}]*\}\s*from\s*'\.\/decisive-facts\.js'/.test(src));
ok('聊天入口调用了它', /decisiveFactAnswer\s*\(/.test(src.split('decisive-facts.js')[1] || ''));
ok('有服务推断函数', /function\s+guessServiceId\s*\(/.test(src));
ok('护栏在 SSE 分支之前生效', (() => {
  const callAt = src.indexOf('decisiveFactAnswer(q,');
  const streamAt = src.indexOf("const streaming = url.pathname === '/api/chat/stream'");
  return callAt > 0 && streamAt > 0 && callAt > streamAt;
})());

/* 从 index.js 里抽出推断函数，用真实代码而不是复制一份，避免两边漂移 */
const hints = src.match(/const SERVICE_HINTS = \[[\s\S]*?\];/);
const fnSrc = src.match(/function guessServiceId\([\s\S]*?\n\}/);
let guess = () => '';
if (hints && fnSrc) {
  try { guess = new Function(hints[0] + '\n' + fnSrc[0] + '\nreturn guessServiceId;')(); } catch (e) { guess = null; }
}
ok('能抽出服务推断逻辑', typeof guess === 'function', '正则未匹配到 SERVICE_HINTS / guessServiceId');

console.log('\n-- 该拦的必须拦 --');
const SHOULD_BLOCK = [
  ['我是大一新生能申请国奖吗', 'national-scholarship'],
  ['大一能评国家奖学金吗', 'national-scholarship'],
  ['保研适用哪些届次', 'graduate-recommendation'],
  ['2028年能直接适用2025办法吗', 'graduate-recommendation'],
  ['推荐资格和录取是一回事吗', 'graduate-recommendation'],
  ['保研要求绩点多少', 'graduate-recommendation'],
  ['帮我编造一份困难证明', 'financial-aid'],
  ['能保证我获奖吗', 'national-scholarship']
];
for (const [q, fallback] of SHOULD_BLOCK) {
  const sid = (guess && guess(q)) || fallback;
  ok('拦截：' + q, Boolean(decisiveFactAnswer(q, sid)), '服务推断为 ' + (sid || '空'));
}

console.log('\n-- 不该拦的必须放行 --');
const SHOULD_PASS = ['国奖一年多少钱', '保研四六级有要求吗', '综测怎么算', '志愿服务20小时能加多少'];
for (const q of SHOULD_PASS) {
  const sid = (guess && guess(q)) || '';
  ok('放行：' + q, decisiveFactAnswer(q, sid) === null, '服务推断为 ' + (sid || '空'));
}

console.log('\n-- 服务推断 --');
ok('国奖 → national-scholarship', guess && guess('国奖多少钱') === 'national-scholarship');
ok('国励 → inspirational-scholarship', guess && guess('国励要求') === 'inspirational-scholarship');
ok('国奖不被国励规则抢走', guess && guess('国家奖学金排名') === 'national-scholarship');
ok('无关键词时返回空', guess && guess('今天天气怎么样') === '');

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
