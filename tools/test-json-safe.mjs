#!/usr/bin/env node
/* 模型输出 JSON 的容错解析测试
 *
 * 重点不是「正常 JSON 能解析」，而是那些真实发生过的破损形态：
 * 代码块围栏、JSON 后面跟一句「以上」、尾随逗号、外面包一层数组、逐行 NDJSON。
 * 还有一条容易被改坏的正向用例：字符串内部含逗号和右括号时，
 * 去尾逗号与截取成对片段都必须保持原文不变。
 */
import { parseJsonLoose, parseJsonObject } from '../server/json-safe.js';

let pass = 0;
let fail = 0;
function eq(name, actual, expect) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  if (a === e) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + '\n        期望 ' + e + '\n        实际 ' + a); }
}

console.log('\n-- 正常与轻微破损 --');
eq('纯 JSON', parseJsonLoose('{"a":1}'), { a: 1 });
eq('```json 围栏', parseJsonLoose('```json\n{"a":2}\n```'), { a: 2 });
eq('``` 无语言标识', parseJsonLoose('```\n{"a":3}\n```'), { a: 3 });
eq('前后带说明文字', parseJsonLoose('好的，结果如下：\n{"a":4}\n希望对你有帮助'), { a: 4 });
eq('尾随逗号（对象）', parseJsonLoose('{"a":5,"b":6,}'), { a: 5, b: 6 });
eq('尾随逗号（数组）', parseJsonLoose('[1,2,3,]'), [1, 2, 3]);
eq('JSON 后有半句总结', parseJsonLoose('{"clauses":[{"clause_id":"C-01"}]}\n以上共 1 条'), { clauses: [{ clause_id: 'C-01' }] });
eq('外层包数组', parseJsonObject('[{"a":7}]'), { a: 7 });
eq('NDJSON 两行', parseJsonLoose('{"a":8}\n{"b":9}'), [{ a: 8 }, { b: 9 }]);
eq('空输入', parseJsonLoose(''), null);
eq('完全不是 JSON', parseJsonLoose('模型今天不想干活'), null);

console.log('\n-- 不得误伤字符串内容 --');
eq('字符串内含逗号与右括号', parseJsonLoose('{"note":"前50%，含（一）(二)",}'), { note: '前50%，含（一）(二)' });
eq('字符串内含 } 与 ,', parseJsonLoose('{"s":"a}b,c"}'), { s: 'a}b,c' });
eq('字符串内含转义引号', parseJsonLoose('{"s":"他说\\"好\\""}'), { s: '他说"好"' });

console.log('\n-- 嵌套与多值 --');
eq('嵌套对象', parseJsonLoose('{"a":{"b":[1,{"c":2}]}}'), { a: { b: [1, { c: 2 }] } });
eq('已有对象直接返回', parseJsonLoose({ a: 1 }), { a: 1 });
eq('截取到配平括号为止', parseJsonLoose('{"a":1} 后面还有一堆 {{{ 不配平'), { a: 1 });

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
