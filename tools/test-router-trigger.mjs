#!/usr/bin/env node
/* 路由触发评测：区分「问制度」与「说个人情况」
 *
 * 为什么单独测这一层：判错方向的代价不对称——把规则问答判成个人陈述，
 * 用户问「评审对象包括大一新生吗」会被要求先填一堆档案；把个人陈述判成规则问答，
 * 用户说「我排名前20%」会被回一段条文。两种都比检索错一条条款更伤体验。
 *
 * 负例刻意用「近似误判」而不是明显无关的句子：拿「今天天气怎么样」当负例永远能过，
 * 真正会出错的是「挂科了还能申请吗」这种既像规则又像个人的边界句。
 *
 * 最后一段校验前端 assets/js/app.js 里的同名函数与后端判断一致——
 * 两边各写一份词表，改一边忘另一边，用户会看到前端先拦后放或先放后拦的抖动。
 */
import fs from 'node:fs';
import path from 'node:path';
import { asksScholarshipRule } from '../server/agent/router.js';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  >> ' + extra : '')); }
}

/* [问题, 期望是否规则问答, 类型说明] */
const CASES = [
  /* 规则问答：问制度怎么写 */
  ['国奖的排名要求是什么', true, '排名条款'],
  ['国家奖学金一年多少钱', true, '奖励标准'],
  ['保研需要什么条件', true, '条件'],
  ['综测怎么算', true, '计算方式'],
  ['国奖和国励可以兼得吗', true, '兼得限制'],
  ['志愿服务要多少小时', true, '志愿时长'],
  ['申请材料有哪些', true, '材料'],
  ['转专业的学生怎么算', true, '转专业'],
  ['截止时间是什么时候', true, '时限'],
  ['国家奖学金的评审对象包括大一新生吗', true, '评审范围'],
  ['国奖评审对象是哪些人', true, '评审范围'],
  ['国励的名额比例是多少', true, '名额'],
  ['加分是怎么构成的', true, '加分构成'],

  /* 个人情况：说自己，需要预检而不是查条文 */
  ['我排名前20%能拿国奖吗', false, '个人条件'],
  ['我是大一的能申请国奖吗', false, '个人条件'],
  ['我挂过一科还能保研吗', false, '个人条件'],
  ['我家经济困难可以申请国励吗', false, '个人条件'],
  ['帮我判断我能不能评国奖', false, '预检请求'],
  ['帮我看看我的材料齐不齐', false, '预检请求'],
  ['我有资格申报吗', false, '预检请求'],
  ['我绩点3.8排名5%', false, '个人陈述'],
  ['我有处分', false, '个人陈述'],
  ['我没有突出表现', false, '个人陈述'],
  ['我叫张三学号12345678', false, '个人信息'],

  /* 边界：带「还能/可否」的规则问句在两边都成立，这里锁死当前口径为个人预检，
     与 PERSONAL 里「还能…申请」的判断一致；若日后要改口径，这条会先红 */
  ['挂科了还能申请吗', false, '边界·按个人处理']
];

console.log('\n-- 后端判断 --');
let wrong = 0;
for (const [q, expect, kind] of CASES) {
  const got = asksScholarshipRule(q);
  if (got !== expect) {
    wrong++;
    console.log('  FAIL  [' + kind + '] ' + q + '  期望 ' + expect + ' 实际 ' + got);
  }
}
ok('后端 ' + CASES.length + ' 条用例', wrong === 0, wrong + ' 条不符');

console.log('\n-- 前后端一致 --');
const appPath = path.join(process.cwd(), 'assets/js/app.js');
let frontend = null;
try {
  const src = fs.readFileSync(appPath, 'utf8');
  const m = src.match(/function asksScholarshipRule\(message\)\s*\{[\s\S]*?\n  \}/);
  if (m) {
    const body = m[0].replace(/^function asksScholarshipRule\(message\)\s*\{/, '').replace(/\}\s*$/, '');
    frontend = new Function('message', body);
  }
} catch (e) {
  frontend = null;
}
ok('能从 app.js 提取前端函数', typeof frontend === 'function');
if (typeof frontend === 'function') {
  const diff = CASES.filter(([q, expect]) => { try { return frontend(q) !== expect; } catch { return true; } });
  ok('前端 ' + CASES.length + ' 条用例', diff.length === 0, diff.map((d) => d[0]).join(' | '));
  const mismatch = CASES.filter(([q]) => { try { return frontend(q) !== asksScholarshipRule(q); } catch { return true; } });
  ok('前后端逐条判断一致', mismatch.length === 0, mismatch.map((d) => d[0]).join(' | '));
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
