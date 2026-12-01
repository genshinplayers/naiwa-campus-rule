#!/usr/bin/env node
/* 评估三元组：context / faithfulness / relevance，全部规则实现，零模型调用。
 *
 * 为什么要这三项：总分只告诉你「对了几道」，不告诉你「为什么错」。
 *   context      引用的条款有没有被答案真正用上（引了一堆却没用到 = 检索质量差）
 *   faithfulness 答案里的数字、条款号能不能在引用原文里找到（找不到 = 编造）
 *   relevance    答案与问题的词重合度（很低 = 答非所问）
 * 三项都不需要模型，所以可以每次改完就跑，不烧 token。
 *
 * 用法：
 *   node tools/eval-triplets.mjs data/agent/cases/live-xxx.json [--json out.json]
 */
import fs from 'node:fs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('用法: node tools/eval-triplets.mjs <live-*.json> [--json out.json]');
  process.exit(2);
}
const outJson = args.includes('--json') ? args[args.indexOf('--json') + 1] : '';

const STOP = new Set(['请问', '一下', '什么', '怎么', '如何', '可以', '需要', '多少', '这个', '那个', '还是', '有没有', '我们', '学院', '学生', '学年']);

function toks(s) {
  const t = String(s || '').normalize('NFKC').toLowerCase();
  const out = new Set();
  for (const w of t.split(/[^\u4e00-\u9fa5a-z0-9.]+/)) {
    if (!w) continue;
    if (/^[a-z0-9.]+$/.test(w)) { if (w.length >= 2) out.add(w); continue; }
    for (let i = 0; i < w.length - 1; i++) {
      const x = w.slice(i, i + 2);
      if (!STOP.has(x)) out.add(x);
    }
  }
  return out;
}

/* 先剔除条款号（A-11 里的 11 不是数值），否则每个引用编号都会被当成"无据数字" */
const numbers = (s) => [...String(s || '').replace(/[A-Z]{1,2}-\d{1,2}/g, ' ').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
const clauseRefs = (s) => [...String(s || '').matchAll(/[A-Z]{1,2}-\d{1,2}/g)].map((m) => m[0]);

/* faithfulness：数字有据率。答案里的每个数字，要么出现在引用原文里，要么是问题里给的条件 */
function faithfulness(reply, quotes, question) {
  const ns = numbers(reply);
  if (!ns.length) return { score: 1, checked: 0, unsupported: [] };
  /* 没有引用原文就无法判断有据与否——返回 null 表示不可算，不能算成 0 分 */
  /* 只有标题、没有正文时，数字必然"查不到"，这不叫编造——判为不可算 */
  if (String(quotes.join('')).trim().length < 30) return { score: null, checked: ns.length, unsupported: [], note: '原文不足' };
  const hay = quotes.join(' ') + ' ' + String(question || '');
  const unsupported = ns.filter((n) => !hay.includes(n));
  return { score: +(1 - unsupported.length / ns.length).toFixed(3), checked: ns.length, unsupported };
}

/* context：引用条款被用到的比例。答案里点到条款号就算用到，或引用原文的关键片段出现在答案里 */
function contextUse(reply, citations) {
  if (!citations.length) return { score: 0, cited: 0, used: 0 };
  const refs = new Set(clauseRefs(reply));
  let used = 0;
  for (const c of citations) {
    const id = c.clause_id || c.article || '';
    if (id && refs.has(id)) { used++; continue; }
    const quote = String(c.quote || '').replace(/[，。；：、\s]/g, '');
    /* 引用里 12 字以上的片段出现在答案里，也算用到 */
    for (let i = 0; i + 12 <= quote.length; i += 6) {
      if (String(reply).replace(/[，。；：、\s]/g, '').includes(quote.slice(i, i + 12))) { used++; break; }
    }
  }
  return { score: +(used / citations.length).toFixed(3), cited: citations.length, used };
}

/* relevance：问题词在答案中的覆盖率，做上限截断避免长答案虚高 */
function relevance(reply, question) {
  const q = toks(question);
  if (!q.size) return { score: 0, overlap: 0 };
  const a = toks(reply);
  let hit = 0;
  for (const t of q) if (a.has(t)) hit++;
  return { score: +(hit / q.size).toFixed(3), overlap: hit, q_terms: q.size };
}

const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const cases = Array.isArray(data) ? data : data.cases || [];

const rows = [];
let sumF = 0, sumC = 0, sumR = 0, n = 0, nf = 0;

for (const c of cases) {
  const reply = c.reply || '';
  if (!reply) continue;
  const citations = Array.isArray(c.citations) ? c.citations : [];
  /* 优先用引用原文；历史上的报告只存了 cite_titles，用它兜底 */
  const quotes = citations.length
    ? citations.map((x) => (typeof x === 'string' ? x : x.quote || x.title || ''))
    : (c.cite_titles || []);
  const f = faithfulness(reply, quotes, c.question);
  const ctx = contextUse(reply, citations);
  const r = relevance(reply, c.question);
  rows.push({ case_id: c.case_id, pass: !!c.pass, f: f.score, c: ctx.score, r: r.score, unsupported: f.unsupported, note: f.note || '' });
  if (f.score !== null) { sumF += f.score; nf++; }
  sumC += ctx.score; sumR += r.score; n++;
}

const avg = (x) => (n ? +(x / n).toFixed(3) : 0);
const avgF = (x) => (nf ? +(x / nf).toFixed(3) : 0);
rows.sort((a, b) => a.f - b.f || a.r - b.r);

console.log('\n======== 评估三元组 ========');
console.log('样本 ' + n + ' 条（零模型调用）');
console.log('faithfulness ' + avgF(sumF) + '   数字有据率（可算 ' + nf + ' 条，其余无引用原文）');
console.log('context      ' + avg(sumC) + '   引用被用到比例');
console.log('relevance    ' + avg(sumR) + '   问题词覆盖');

const badF = rows.filter((x) => x.f !== null && x.f < 1);
const badR = rows.filter((x) => x.r < 0.3);
console.log('\n数字无据 ' + badF.length + ' 条  |  相关问题 ' + badR.length + ' 条');
if (badF.length) {
  console.log('\n-- 数字无据（最该先看，属于编造风险） --');
  for (const x of badF.slice(0, 10)) console.log('  ' + x.case_id + '  f=' + x.f + '  无据数字 ' + x.unsupported.slice(0, 4).join(','));
}
if (badR.length) {
  console.log('\n-- 词重合低（可能是答非所问，也可能只是措辞不同） --');
  console.log('  ' + badR.slice(0, 10).map((x) => x.case_id).join(' '));
}

if (outJson) {
  fs.writeFileSync(outJson, JSON.stringify({ at: new Date().toISOString(), source: file, n, avg: { faithfulness: avgF(sumF), context: avg(sumC), relevance: avg(sumR) }, faithfulness_checked: nf, rows }, null, 1));
  console.log('\nJSON 已写入 ' + outJson);
}
