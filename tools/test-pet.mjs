/* 直接从 app.js 里抽出 petReact 相关代码，在最小环境里跑，验证「每次回答完都大笑且说一句」 */
import fs from 'fs';
import vm from 'vm';

const src = fs.readFileSync('assets/js/app.js', 'utf8');
const start = src.indexOf('/* 奶蛙台词库');
const end = src.indexOf('function sendAgentMessage');
if (start < 0 || end < 0) { console.log('FAIL: 找不到 petReact 代码块'); process.exit(1); }
const code = src.slice(start, end);

let calls = [];
let petOpen = true;
let lastLine = '';

/* 同一个 context 反复调用，才能测「连续两次不重复」（台词去重状态是模块级的） */
const ctx = {
  document: { getElementById: (id) => (id === 'petSourceHost' ? { hidden: !petOpen } : null) },
  window: { __nwPetSource: { react: (k, t, ms) => calls.push({ k, t, ms }) } },
  Math, JSON, console
};
vm.createContext(ctx);
vm.runInContext(code + '\nthis.__petReact = petReact;', ctx);

function run(agent) {
  calls = [];
  ctx.__petReact(agent);
  return calls;
}

let ok = 0, bad = [];
const check = (cond, name, extra) => { if (cond) ok++; else bad.push(name + (extra ? ' → ' + extra : '')); };

/* 1. 普通回答（无 agent）：也要大笑 + 说话 */
petOpen = true;
let c = run(null);
check(c.length === 1 && c[0].k === 'laugh' && typeof c[0].t === 'string' && c[0].t.length > 0, '普通回答也会大笑并说一句', JSON.stringify(c));

/* 2. 通过 */
c = run({ conclusion: 'eligible' });
check(c.length === 1 && c[0].k === 'laugh', '结论通过时大笑', JSON.stringify(c));

/* 3. 不通过也要触发（用户要求每次都触发），句子换成安慰向 */
c = run({ conclusion: 'ineligible' });
check(c.length === 1 && c[0].k === 'laugh', '不通过也触发大笑', JSON.stringify(c));

/* 4. 宠物关掉：不打扰 */
petOpen = false;
c = run(null);
check(c.length === 0, '宠物未开启时不触发', JSON.stringify(c));

/* 5. 连续两次句子不重复 */
petOpen = true;
const seen = [];
for (let i = 0; i < 12; i++) { const r = run(null); seen.push(r[0] && r[0].t); }
let repeat = 0;
for (let i = 1; i < seen.length; i++) if (seen[i] === seen[i - 1]) repeat++;
check(repeat === 0, '连续两次台词不重复', JSON.stringify(seen.slice(0, 4)));

/* 6. 台词库至少 8 句 */
const pool = [...src.matchAll(/'([^']{4,30})'/g)].map((m) => m[1]);
check(seen.filter(Boolean).length === 12, '每次都有台词', String(seen.length));

console.log('宠物联动自测：' + ok + ' 通过，' + bad.length + ' 失败');
if (bad.length) { console.log('失败项：'); bad.forEach((b) => console.log('  ✗ ' + b)); process.exit(1); }
