#!/usr/bin/env node
/* 查询清洗与检索词上限测试
 *
 * cleanQuery 只做一件事：把开头的寒暄剥掉，让检索词落到实词上。
 * 三条不能破的底线：
 *   1 不剥句中——「帮我」出现在句子中间时不能删；
 *   2 剥完不足两字就停，不能把「请问几」之类的短问句剥成空；
 *   3 无寒暄时原样返回，不做任何改写。
 * terms 的上限是防卡死：学生把整份通知贴进来时，2-gram 会爆炸成上万个词。
 */
import { cleanQuery, terms } from '../server/agent/paths/_shared.js';

let pass = 0;
let fail = 0;
function eq(name, actual, expect) {
  if (actual === expect) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + '\n        期望 ' + JSON.stringify(expect) + '\n        实际 ' + JSON.stringify(actual)); }
}
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '\n        ' + extra : '')); }
}

console.log('\n-- 剥开头寒暄 --');
eq('麻烦帮我查一下', cleanQuery('麻烦帮我查一下国奖一年多少钱'), '国奖一年多少钱');
eq('请问+逗号', cleanQuery('请问，国家奖学金的排名要求是什么'), '国家奖学金的排名要求是什么');
eq('你好+我想知道', cleanQuery('你好，我想知道保研需要什么条件'), '保研需要什么条件');
eq('多层嵌套', cleanQuery('你好请问一下国励要求'), '国励要求');
eq('无寒暄原样', cleanQuery('国奖一年多少钱'), '国奖一年多少钱');
eq('全角空格与句号', cleanQuery('　麻烦　挂科了能保研吗'), '挂科了能保研吗');

console.log('\n-- 不该动的地方 --');
eq('句中帮我不能删', cleanQuery('国奖申请能不能帮我列个清单'), '国奖申请能不能帮我列个清单');
eq('剥完不足两字要停', cleanQuery('请问几'), '请问几');
eq('空字符串', cleanQuery(''), '');
eq('纯寒暄不剥成空', cleanQuery('你好'), '你好');

console.log('\n-- 检索词上限 --');
const short = terms('国奖一年多少钱');
ok('常规问句能切出词', short.length >= 3, '实际 ' + short.length + ' 个');
ok('含关键实词', short.includes('国奖') || short.some((t) => t.includes('国奖')), short.join(' '));

const longText = '厦门大学航空航天学院关于开展2026年国家奖学金评审工作的通知'.repeat(60);
const long = terms(longText);
ok('超长文本切词不超过 120', long.length <= 120, '实际 ' + long.length + ' 个');
ok('超长文本仍能切出词', long.length > 0);

const pasted = '各位同学：\n' + '本次评审工作按照学校相关文件执行，请符合条件的学生按时提交材料。\n'.repeat(40) + '请问国奖多少钱？';
const withPaste = terms(pasted);
ok('整段粘贴后仍不越界', withPaste.length <= 120, '实际 ' + withPaste.length + ' 个');

console.log('\n-- 虚词不占位 --');
const stopOnly = terms('请问一下这个那个什么怎么');
ok('虚词被过滤', stopOnly.every((t) => !['请问', '一下', '这个', '那个', '什么', '怎么'].includes(t)), stopOnly.join(' '));

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
