#!/usr/bin/env node
/* 两轮回归配对对比：四格表 + McNemar 精确检验 + Wilson 置信区间 + 双口径
 *
 * 用法：
 *   node tools/compare-runs.mjs <baseline.json> <current.json>
 *   node tools/compare-runs.mjs data/agent/cases/live-A.json data/agent/cases/live-B.json --json out.json
 *
 * 为什么要配对：单看两轮总分，+6 题可能只是噪声（240 题时 95% 区间半宽约 ±5pt）。
 * 只有逐题配对，「修好几道 / 弄坏几道」才能分清；退步的题往往比进步更值得看。
 */
import fs from 'node:fs';

const argv = process.argv.slice(2);
const files = argv.filter((a) => !a.startsWith('--'));
if (files.length < 2) {
  console.error('用法: node tools/compare-runs.mjs <baseline.json> <current.json> [--json out.json]');
  process.exit(2);
}
const outJson = argv.includes('--json') ? argv[argv.indexOf('--json') + 1] : '';

function load(p) {
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  const arr = Array.isArray(d) ? d : d.cases || [];
  const m = new Map();
  for (const c of arr) m.set(c.case_id, c);
  return { meta: d.meta || {}, cases: m, raw: arr };
}

/* Wilson 区间：比正态近似稳，成功率接近 0 或 1 时也不会算出负数 */
function wilson(k, n, z = 1.96) {
  if (!n) return { p: 0, lo: 0, hi: 0 };
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const s = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { p, lo: (c - s) / d, hi: (c + s) / d };
}

/* 组合数，逐项乘避免阶乘溢出 */
function comb(n, i) {
  let r = 1;
  for (let j = 0; j < i; j++) r = (r * (n - j)) / (j + 1);
  return r;
}

/* McNemar 精确二项：只统计两轮不一致的题（b=只A过, c=只B过） */
function mcnemarExact(b, c) {
  const n = b + c;
  if (!n) return 1;
  const k = Math.min(b, c);
  let tail = 0;
  for (let i = 0; i <= k; i++) tail += comb(n, i);
  return Math.min(1, (2 * tail) / Math.pow(2, n));
}

const A = load(files[0]);
const B = load(files[1]);

/* 只比两轮都有的题，避免样本集不同导致口径漂移 */
const ids = [...A.cases.keys()].filter((id) => B.cases.has(id));
if (!ids.length) {
  console.error('两轮没有共同的 case_id，无法配对');
  process.exit(2);
}

let both = 0, aOnly = 0, bOnly = 0, neither = 0;
const regressed = [];   // A 过、B 不过 —— 最需要看的
const fixed = [];       // A 不过、B 过
const gapIds = [];

for (const id of ids) {
  const a = A.cases.get(id);
  const b = B.cases.get(id);
  if (a.expected === 'gap') gapIds.push(id);
  const pa = !!a.pass;
  const pb = !!b.pass;
  if (pa && pb) both++;
  else if (pa && !pb) { aOnly++; regressed.push(id); }
  else if (!pa && pb) { bOnly++; fixed.push(id); }
  else neither++;
}

const n = ids.length;
const pA = wilson(both + aOnly, n);
const pB = wilson(both + bOnly, n);
const p = mcnemarExact(aOnly, bOnly);
const net = bOnly - aOnly;

/* 双口径：把「未收录 / gap」单独拎出来，避免兜底话术抬高或压低主分 */
function twoWay(C) {
  let total = 0, pass = 0, realTotal = 0, realPass = 0, gapTotal = 0, gapPass = 0;
  for (const id of ids) {
    const c = C.cases.get(id);
    total++;
    if (c.pass) pass++;
    if (c.expected === 'gap') { gapTotal++; if (c.pass) gapPass++; }
    else { realTotal++; if (c.pass) realPass++; }
  }
  return {
    overall: { pass, total, rate: total ? pass / total : 0 },
    substantive: { pass: realPass, total: realTotal, rate: realTotal ? realPass / realTotal : 0 },
    gap: { pass: gapPass, total: gapTotal, rate: gapTotal ? gapPass / gapTotal : 0 }
  };
}

const wA = twoWay(A);
const wB = twoWay(B);

/* 服务口径：先在每个服务内部求通过率，再对服务取算术平均。
 *
 * 为什么需要这一口径：12 个服务的案例数差得很远（国奖 80 条、学分认定 6 条）。
 * 直接算总通过率时，案例多的服务主导结果——某个只有 6 条的服务整体崩掉，
 * 总分会掉不到 1 个百分点，看起来「没什么变化」。
 *
 * 两种口径都要报，且明说它们的含义不同：总通过率回答「学生随机问一题，答对概率多少」，
 * 服务口径回答「任选一个事项，这个事项的平均表现如何」。任一单看都会误导。
 */
function byService(C) {
  const m = new Map();
  for (const id of ids) {
    const c = C.cases.get(id);
    const s = c.service_id || '(未标注)';
    if (!m.has(s)) m.set(s, { pass: 0, total: 0 });
    const e = m.get(s);
    e.total++;
    if (c.pass) e.pass++;
  }
  const arr = [...m.entries()]
    .map(([k, v]) => ({ service: k, pass: v.pass, total: v.total, rate: v.total ? v.pass / v.total : 0 }))
    .sort((a, b) => a.rate - b.rate);
  const macro = arr.length ? arr.reduce((s, x) => s + x.rate, 0) / arr.length : 0;
  return { services: arr, macro, count: arr.length };
}

const sA = byService(A);
const sB = byService(B);
const pct = (x) => (x * 100).toFixed(1) + '%';

console.log('\n======== 配对回归报告 ========');
console.log('基线: ' + files[0]);
console.log('当前: ' + files[1]);
console.log('共同题数: ' + n + (A.cases.size !== B.cases.size ? '（各自题数 ' + A.cases.size + ' / ' + B.cases.size + '）' : ''));

console.log('\n-- 整体通过率与 95% 置信区间 --');
console.log('  基线  ' + (both + aOnly) + '/' + n + '  ' + pct(pA.p) + '  [' + pct(pA.lo) + ', ' + pct(pA.hi) + ']');
console.log('  当前  ' + (both + bOnly) + '/' + n + '  ' + pct(pB.p) + '  [' + pct(pB.lo) + ', ' + pct(pB.hi) + ']');
const overlap = pA.lo <= pB.hi && pB.lo <= pA.hi;
console.log('  区间' + (overlap ? '重叠 → 差异可能只是噪声' : '不重叠 → 差异超出抽样波动'));

console.log('\n-- 配对四格表 --');
console.log('  两轮都过  ' + both);
console.log('  只基线过  ' + aOnly + '   ← 退步（回归）');
console.log('  只当前过  ' + bOnly + '   ← 修好');
console.log('  两轮都不过 ' + neither);
console.log('  净变化    ' + (net >= 0 ? '+' : '') + net + ' 题');
console.log('\n  McNemar 精确检验 p = ' + p.toFixed(3) + '  ' + (p < 0.05 ? '→ 显著（改动有效）' : '→ 不显著（无法与噪声区分）'));

console.log('\n-- 双口径（全题 / 实质 / 缺口） --');
const line = (name, w) =>
  '  ' + name.padEnd(4) + ' 全题 ' + w.overall.pass + '/' + w.overall.total + ' ' + pct(w.overall.rate) +
  '  |  实质 ' + w.substantive.pass + '/' + w.substantive.total + ' ' + pct(w.substantive.rate) +
  '  |  缺口 ' + w.gap.pass + '/' + w.gap.total + ' ' + pct(w.gap.rate);
console.log(line('基线', wA));
console.log(line('当前', wB));
console.log('  说明：实质口径扣掉 expected=gap 的题；缺口口径只看这些题。三个数应同时报。');

console.log('\n-- 服务口径（服务内求率、再对服务取平均） --');
console.log('  基线  ' + pct(sA.macro) + '（' + sA.count + ' 个服务）  当前  ' + pct(sB.macro) + '（' + sB.count + ' 个服务）');
console.log('  说明：总通过率回答「随机问一题答对概率」，服务口径回答「任选一个事项的平均表现」。');
console.log('        案例多的服务会主导总通过率，两者差距大说明分布不均，需分开看。');
const worst = sB.services.slice(0, 4);
if (worst.length) {
  console.log('  当前最弱的服务：');
  for (const s of worst) console.log('    ' + s.service.padEnd(30) + s.pass + '/' + s.total + '  ' + pct(s.rate));
}
/* 服务级退步：同一服务内通过率下降，比总分的净变化更接近「哪个事项坏了」 */
const sMapA = new Map(sA.services.map((x) => [x.service, x]));
const sDropped = sB.services
  .map((x) => {
    const a = sMapA.get(x.service);
    return a ? { service: x.service, before: a.rate, after: x.rate, delta: x.rate - a.rate } : null;
  })
  .filter((x) => x && x.delta < -0.05)
  .sort((a, b) => a.delta - b.delta);
if (sDropped.length) {
  console.log('  服务级退步（降幅超过 5 个百分点）：');
  for (const s of sDropped.slice(0, 6)) {
    console.log('    ' + s.service.padEnd(30) + pct(s.before) + ' → ' + pct(s.after) + '  (' + (s.delta * 100).toFixed(1) + 'pt)');
  }
}

if (regressed.length) {
  console.log('\n-- 退步清单（' + regressed.length + ' 条，优先排查） --');
  for (const id of regressed.slice(0, 15)) {
    const b = B.cases.get(id);
    console.log('  ' + id.padEnd(12) + (b.service_id || '').padEnd(26) + (b.question || '').slice(0, 34));
  }
  if (regressed.length > 15) console.log('  …其余 ' + (regressed.length - 15) + ' 条见 JSON');
}

if (fixed.length) {
  console.log('\n-- 修好清单（' + fixed.length + ' 条） --');
  console.log('  ' + fixed.slice(0, 15).join(' ') + (fixed.length > 15 ? ' …' : ''));
}

if (outJson) {
  fs.writeFileSync(
    outJson,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        baseline: files[0],
        current: files[1],
        n,
        table: { both, aOnly, bOnly, neither },
        net,
        mcnemar: { chi2: 'exact-binomial', p },
        ci: { baseline: pA, current: pB, overlap },
        twoWay: { baseline: wA, current: wB },
        byService: { baseline: sA, current: sB, dropped: sDropped },
        regressed,
        fixed
      },
      null,
      1
    )
  );
  console.log('\nJSON 已写入 ' + outJson);
}

/* 退出码：明显退步时给 1，便于接进门禁。
 * 判据同时看「净变化为负」和「统计显著」，避免被单题波动打断。 */
const regressedSignificantly = net < 0 && p < 0.05;
process.exit(regressedSignificantly ? 1 : 0);
