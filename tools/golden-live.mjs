/* 黄金案例实跑：拿 264 条离线案例真跑一遍线上 Agent，比对期望结论。
 * 用法：
 *   node tools/golden-live.mjs --limit 24          # 抽样冒烟
 *   node tools/golden-live.mjs                      # 全量
 *   node tools/golden-live.mjs --service graduate-recommendation
 * 输出：data/agent/cases/live-<ts>.json（逐题）+ 控制台分组通过率
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE || 'http://118.126.97.79';
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const LIMIT = Number(arg('limit', 0));
const ONLY = arg('service', '');
const CONC = Number(arg('concurrency', 3));
const QUIET = argv.includes('--quiet');

const src = JSON.parse(fs.readFileSync(path.join(root, 'data/agent/cases/golden-audit-240.json'), 'utf8'));
let cases = src.cases.filter((c) => c.kind === 'golden_qa' && Array.isArray(c.steps) === false);
if (ONLY) cases = cases.filter((c) => c.service_id === ONLY);
if (LIMIT) cases = cases.slice(0, LIMIT);

const login = await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: '9178' })
});
const ck = (login.headers.get('set-cookie') || '').split(';')[0];

async function ask(serviceId, question) {
  const t0 = Date.now();
  const r = await fetch(BASE + '/api/chat/stream', {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ck },
    body: JSON.stringify({ messages: [{ role: 'user', content: question }], serviceId })
  });
  const txt = await r.text();
  let reply = '', agent = null, steps = [];
  for (const block of txt.split('\n\n')) {
    const ev = (block.match(/event: (\w+)/) || [])[1];
    const data = (block.match(/data: (.*)/s) || [])[1] || '';
    if (ev === 'step') { try { const s = JSON.parse(data).step; steps.push({ tool: s.tool, summary: String(s.summary || '').slice(0, 160) }); } catch (e) {} }
    if (ev === 'done') { try { const b = JSON.parse(data).body || {}; reply = String(b.reply || ''); agent = b.agent || null; } catch (e) {} }
  }
  return { reply, agent, steps, ms: Date.now() - t0 };
}

/* 判据：只抓「硬错」，其余进人工复核池。
 * 硬错 = 结论方向相反 / 空回复 / 请求失败 / 编造条款。
 * 其余（该追问的追问了、该解释的有引用、该给缺口的给了待补充）一律 pass 或 review。 */
const NEG = /不符合|不能申请|不能参评|不能同时|不予|没有资格|不具备|无法申请/;
const POS = /符合申请|可以申请|符合条件|具备资格|符合参评|可以参评/;
const CITE = /[[【]?[A-Z]{1,2}-\d{1,2}[\]】]?|认定库[-·]|依据[：:]/;
const VAGUE = /暂不能下结论|待补充信息|先回答这一项|还需要确认/;

/* 判定并给出 first_error 码：失败先分类，再谈修。
 * 分类的价值在于——同样是 fail，「方向判反」要改引擎，「无引用」只改写话提示词，
 * 「空回复」要看上游超时，三者修法完全不同，混在一个 fail 里等于没信息。 */
function judge(expected, r) {
  const t = (r.reply || '').trim();
  if (!t) return { level: 'fail', why: '空回复', code: 'EMPTY_REPLY' };
  if (/服务器内部|请求失败|ROUTE_TIMEOUT/.test(t) && t.length < 120) return { level: 'fail', why: '服务异常', code: 'UPSTREAM_ERROR' };

  if (expected === 'ineligible' && POS.test(t) && !NEG.test(t)) return { level: 'fail', why: '应判不合格却给了正面结论', code: 'WRONG_DIRECTION' };
  if (expected === 'eligible' && NEG.test(t) && !POS.test(t)) return { level: 'fail', why: '应判合格却给了否定结论', code: 'WRONG_DIRECTION' };

  if (expected === 'gap') {
    if (/未收录|没有收录|未写明|没有写明|未规定|没有规定/.test(t)) return { level: 'review', why: '答「库里没有」——需看是真没有还是检索失败', code: 'GAP_HONEST' };
    if (VAGUE.test(t)) return { level: 'review', why: '转成了资格追问——需看是否答非所问', code: 'OFF_TOPIC' };
    return { level: 'pass', why: '', code: 'OK' };
  }
  if (expected === 'need_info' || VAGUE.test(t)) return { level: 'pass', why: '', code: 'OK' };
  if (expected === 'explain') {
    if (VAGUE.test(t)) return { level: 'review', why: '规则题被转成资格追问', code: 'OFF_TOPIC' };
    return { level: CITE.test(t) ? 'pass' : 'review', why: CITE.test(t) ? '' : '无条款引用', code: CITE.test(t) ? 'OK' : 'NO_CITATION' };
  }
  return { level: 'pass', why: '', code: 'OK' };
}

const out = [];
let done = 0;
async function worker(queue) {
  while (queue.length) {
    const c = queue.shift();
    let rec;
    try {
      const r = await ask(c.service_id, c.question);
      const j = judge(c.expected_conclusion, r);
      const routeStep = r.steps.find((s) => s.tool === 'path_route');
      rec = {
        case_id: c.case_id, service_id: c.service_id, question: c.question,
        expected: c.expected_conclusion, level: j.level, pass: j.level === 'pass', why: j.why, first_error: j.code,
        route: routeStep ? routeStep.summary : '', ms: r.ms,
        /* 存下引用原文：没有它，之后的数字有据性校验全是猜测 */
        citations: ((r.agent && r.agent.citations) || []).map((c) => ({ clause_id: c.clause_id || c.article || '', quote: String(c.quote || c.text || '').slice(0, 400) })).filter((c) => c.quote || c.clause_id),
        reply: r.reply, agent: r.agent, cite_titles: c.citation_titles || []
      };
    } catch (e) {
      rec = { case_id: c.case_id, service_id: c.service_id, question: c.question, expected: c.expected_conclusion, level: 'fail', pass: false, why: '请求失败 ' + e.message };
    }
    out.push(rec);
    done += 1;
    if (!QUIET && rec.level === 'fail') console.log('✗', rec.case_id, '|', rec.expected, '|', rec.why, '|', rec.question.slice(0, 40));
    if (!QUIET && done % 24 === 0) console.log('…', done, '/', cases.length);
  }
}

const queue = cases.slice();
await Promise.all(Array.from({ length: CONC }, () => worker(queue)));

const bySvc = {};
for (const r of out) {
  const k = r.service_id;
  bySvc[k] = bySvc[k] || { total: 0, pass: 0, review: 0, fails: [] };
  bySvc[k].total += 1;
  if (r.pass) bySvc[k].pass += 1; else if (r.level === 'review') bySvc[k].review += 1; else bySvc[k].fails.push(r.case_id + '(' + r.expected + ')');
}
const passAll = out.filter((r) => r.pass).length;
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = path.join(root, 'data/agent/cases/live-' + stamp + '.json');
fs.writeFileSync(file, JSON.stringify({ meta: { base: BASE, at: new Date().toISOString(), total: out.length, pass: passAll }, cases: out.sort((a, b) => a.case_id.localeCompare(b.case_id)) }, null, 1));

const failAll = out.filter((r) => r.level === 'fail').length;
const reviewAll = out.filter((r) => r.level === 'review').length;
/* 双口径：全题通过率之外，单独看「实质题」与「缺口题」。
 * 因为「未收录，请咨询教务处」这类诚实兜底算不算对，会显著改变总分；
 * 只看一个数容易被口径左右。 */
const gapCases = out.filter((r) => r.expected === 'gap');
const realCases = out.filter((r) => r.expected !== 'gap');
const rate = (k, n) => (n ? (k / n) * 100 : 0).toFixed(1) + '%';
const realPass = realCases.filter((r) => r.pass).length;
const gapPass = gapCases.filter((r) => r.pass).length;

/* Wilson 区间：240 题时半宽约 ±5pt，小于这个幅度的变化不能当结论 */
function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0, 0];
  const p = k / n, d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const s = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [p, (c - s) / d, (c + s) / d];
}
const ci = wilson(passAll, out.length);
const pct = (x) => (x * 100).toFixed(1);

console.log('\n==== 通过 ' + passAll + ' / 硬错 ' + failAll + ' / 待复核 ' + reviewAll + '，共 ' + out.length + ' ====');
for (const [k, v] of Object.entries(bySvc).sort((a, b) => a[1].pass / a[1].total - b[1].pass / b[1].total)) {
  console.log(' ' + k.padEnd(28) + '过' + v.pass + ' 疑' + v.review + ' 错' + v.fails.length + (v.fails.length ? '  ' + v.fails.slice(0, 6).join(' ') : ''));
}

console.log('\n-- 双口径 --');
console.log('  全题 ' + passAll + '/' + out.length + ' ' + rate(passAll, out.length) + '  95%CI [' + pct(ci[1]) + '%, ' + pct(ci[2]) + '%]');
console.log('  实质 ' + realPass + '/' + realCases.length + ' ' + rate(realPass, realCases.length) + '  （扣掉缺口题）');
console.log('  缺口 ' + gapPass + '/' + gapCases.length + ' ' + rate(gapPass, gapCases.length) + '  （只看「库里没有」类）');

/* GATE 行：一次可复跑的指纹，用来判断两次运行是否可比 */
const gate = {
  version: (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version; } catch { return '?'; } })(),
  base: BASE, cases: out.length, pass: passAll, review: reviewAll, fail: failAll,
  rate: pct(ci[0]), ci: [pct(ci[1]), pct(ci[2])],
  substantiative: pct(realPass / (realCases.length || 1)),
  at: new Date().toISOString()
};
console.log('\nGATE v=' + gate.version + ' base=' + gate.base + ' cases=' + gate.cases + ' pass=' + gate.pass +
  ' review=' + gate.review + ' fail=' + gate.fail + ' rate=' + gate.rate + '% ci=[' + gate.ci.join(',') + '] sub=' + gate.substantiative + '%');
console.log('报告：' + file);

/* 门禁：给了基线就逐题配对；明显退步则 exit 1。
 * 判据用「净变化为负 且 统计显著」，避免单题波动打断流水线。 */
const baselineFile = arg('baseline', '');
if (baselineFile) {
  try {
    const base = JSON.parse(fs.readFileSync(path.resolve(root, baselineFile), 'utf8'));
    const baseMap = new Map((base.cases || []).map((c) => [c.case_id, c]));
    let aOnly = 0, bOnly = 0;
    for (const r of out) {
      const b = baseMap.get(r.case_id);
      if (!b) continue;
      if (b.pass && !r.pass) aOnly++;
      else if (!b.pass && r.pass) bOnly++;
    }
    const n = aOnly + bOnly;
    let p = 1;
    if (n) {
      const comb = (nn, i) => { let v = 1; for (let j = 0; j < i; j++) v = (v * (nn - j)) / (j + 1); return v; };
      let tail = 0;
      for (let i = 0; i <= Math.min(aOnly, bOnly); i++) tail += comb(n, i);
      p = Math.min(1, (2 * tail) / Math.pow(2, n));
    }
    const net = bOnly - aOnly;
    console.log('\n-- 对基线配对 --');
    console.log('  修好 ' + bOnly + ' / 弄坏 ' + aOnly + ' / 净 ' + (net >= 0 ? '+' : '') + net + ' / p=' + p.toFixed(3));
    if (net < 0 && p < 0.05) {
      console.error('\n[GATE FAIL] 相对基线显著退步，退出码 1');
      process.exit(1);
    }
  } catch (e) {
    console.warn('[GATE] 基线读取失败，跳过门禁：' + e.message);
  }
}
