#!/usr/bin/env node
/* 检索质量评测：hit@k / recall@k / MRR / 缺口排除率。
 *
 * 为什么需要这个：此前只有「最终回答对不对」这一层评测。答错时分不清是
 * 「条款没召回」还是「召回了但模型没用好」——这两种原因的修法完全相反。
 * 检索层指标把这两类失败拆开，也是唯一能在不调模型的情况下评估检索改动的办法。
 *
 * 三类指标：
 *   hit@k       top-k 里是否至少有一条黄金条款（看「有没有找到」）
 *   recall@k    top-k 覆盖了黄金条款的几成（多黄金条款时才有区分）
 *   MRR         第一条命中的名次倒数（看「排得够不够前」）
 *   缺口排除率  应判「无对应条款」的题，是否确实没返回任何条款（负向指标）
 *
 * 用法：
 *   node tools/eval-retrieval.mjs                    按包内全部标注评测
 *   node tools/eval-retrieval.mjs --k 3,5            指定 k
 *   node tools/eval-retrieval.mjs --json out.json    落盘结果
 *   node tools/eval-retrieval.mjs --annotate         生成待标注模板
 *
 * 标注文件：data/agent/retrieval-gold.json
 * 规则包来源：rule-files/library/... 的已构建 pack（优先），否则 data/published-rules.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { topClauses, queryVariants } = await import('../server/agent/paths/_shared.js');
/* 加 --multi 走多路检索（原问 + 去疑问词 + 别名扩展），用于和单路对照 */
const MULTI = process.argv.includes('--multi');

const argv = process.argv.slice(2);
const argVal = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const KS = String(argVal('--k', '1,3,5')).split(',').map(Number).filter((n) => n > 0);
const outJson = argVal('--json', '');
const annotate = argv.includes('--annotate');

const readJson = (p, def) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; } };

/* ---------- 规则包 ---------- */

const published = readJson(path.join(ROOT, 'data/published-rules.json'), {});
const libDir = path.join(ROOT, 'rule-files/library');

/* 优先用 rule-files 里的最新版本：它比已发布包新（例如 2026.3 的奖励标准还没全量发布） */
function latestPackFromLib(serviceId) {
  try {
    const groups = fs.readdirSync(libDir);
    let best = null;
    for (const g of groups) {
      const dir = path.join(libDir, g);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const v of fs.readdirSync(dir)) {
        const f = path.join(dir, v, 'rule_pack.json');
        if (!fs.existsSync(f)) continue;
        const p = readJson(f, null);
        if (!p) continue;
        /* 按 service 归属判断：pack.scope 或文件名含该服务 */
        const hit = (p.service_ids || []).includes(serviceId) || String(p.rule_id || '').includes(serviceId.replace('-scholarship', ''));
        if (!hit) continue;
        const ver = String(p.version || '');
        if (!best || ver.localeCompare(best.version, undefined, { numeric: true }) > 0) best = { pack: p, version: ver, file: f };
      }
    }
    return best;
  } catch { return null; }
}

function packFor(serviceId) {
  const fromLib = latestPackFromLib(serviceId);
  if (fromLib) return fromLib;
  const e = published[serviceId];
  return e && e.pack ? { pack: e.pack, version: String(e.pack.version || ''), file: 'data/published-rules.json' } : null;
}

/* ---------- 标注 ---------- */

const goldFile = path.join(ROOT, 'data/agent/retrieval-gold.json');
const gold = readJson(goldFile, { cases: {} });
const casesAll = (() => {
  const d = readJson(path.join(ROOT, 'data/agent/cases/golden-audit-240.tagged.json'), []);
  return Array.isArray(d) ? d : d.cases || [];
})();
const byId = new Map(casesAll.map((c) => [c.case_id, c]));

/* ---------- 生成待标注模板 ---------- */

if (annotate) {
  const have = Object.keys(gold.cases || {});
  const todo = casesAll.filter((c) => !have.includes(c.case_id));
  const bySvc = new Map();
  for (const c of todo) {
    if (!bySvc.has(c.service_id)) bySvc.set(c.service_id, []);
    bySvc.get(c.service_id).push(c);
  }
  console.log('已有标注 ' + have.length + ' 条，待标注 ' + todo.length + ' 条\n');
  for (const [svc, list] of bySvc) {
    const pk = packFor(svc);
    console.log('## ' + svc + '（' + list.length + ' 条' + (pk ? '，条款 ' + pk.pack.clauses.length + ' 条' : '，无规则包') + '）');
    if (pk) for (const cl of pk.pack.clauses) console.log('    ' + cl.clause_id + '  ' + (cl.heading || cl.article) + '  —  ' + String(cl.text || '').slice(0, 46));
    for (const c of list.slice(0, 8)) console.log('  待标: ' + c.case_id + ' | ' + c.question);
    if (list.length > 8) console.log('  …其余 ' + (list.length - 8) + ' 条');
    console.log('');
  }
  process.exit(baselineWorse > 0 ? 1 : 0);
}

/* ---------- 评测 ---------- */

const rows = [];
const skipped = [];
let baselineWorse = 0;

for (const [caseId, goldIds] of Object.entries(gold.cases || {})) {
  const c = byId.get(caseId);
  if (!c) { skipped.push({ caseId, why: '案例不存在' }); continue; }
  const pk = packFor(c.service_id);
  if (!pk) { skipped.push({ caseId, why: '无规则包：' + c.service_id }); continue; }

  const top = topClauses(pk.pack, c.question, Math.max(...KS), MULTI ? { queries: queryVariants(c.question) } : {});
  const gotIds = top.map((x) => x.clause_id || x.article);
  const gaps = goldIds.length === 0;
  const firstHit = goldIds.length ? gotIds.findIndex((id) => goldIds.includes(id)) : -1;

  rows.push({
    case_id: caseId,
    service_id: c.service_id,
    question: c.question,
    gold: goldIds,
    got: gotIds,
    gaps,
    /* 缺口题不计分：它没有正确答案，返回空与返回一条相关条款都能通向正确结论，
     * 给 1 或给 0 都是编的。计入命中率只会让指标好看，掩盖真实召回差距。 */
    hit: Object.fromEntries(KS.map((k) => [k, firstHit >= 0 && firstHit < k])),
    recall: Object.fromEntries(KS.map((k) => [k, gaps ? 0 : (goldIds.filter((id) => gotIds.slice(0, k).includes(id)).length / goldIds.length)])),
    mrr: firstHit >= 0 ? 1 / (firstHit + 1) : 0
  });
}

if (!rows.length) {
  console.log('没有可评测的标注。先跑 --annotate 生成模板，或在 data/agent/retrieval-gold.json 里补 cases。');
  process.exit(0);
}

const pct = (x) => (x * 100).toFixed(1) + '%';
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

console.log('\n======== 检索质量评测 ========');
console.log('题数 ' + rows.length + (skipped.length ? '，跳过 ' + skipped.length : '') + '；k = ' + KS.join('/'));

/* 命中率只在有标注的题上算；缺口题另列 */
const scored = rows.filter((r) => !r.gaps);
console.log('\n-- 总体（' + scored.length + ' 条有标注，' + (rows.length - scored.length) + ' 条缺口题不计分） --');
for (const k of KS) console.log('  hit@' + k + '      ' + pct(mean(scored.map((r) => (r.hit[k] ? 1 : 0)))));
for (const k of KS) console.log('  recall@' + k + '   ' + pct(mean(scored.map((r) => r.recall[k]))));
console.log('  MRR        ' + mean(scored.map((r) => r.mrr)).toFixed(3));

/* 缺口题单独报：把「该给空却给了条款」列出来。
 * 注意这不是纯粹的错——检索层给出条款、由 brief 层判定「这批规则不适用于 2027」也是合法链路。
 * 所以这里只作观察项，不给通过率，避免用一个过严的定义制造假警报。 */
const gapRows = rows.filter((r) => r.gaps);
if (gapRows.length) {
  const empty = gapRows.filter((r) => r.got.length === 0).length;
  console.log('\n-- 缺口题（这批条款里没有答案，' + gapRows.length + ' 条，仅作观察） --');
  console.log('  检索层直接返回空 ' + empty + '/' + gapRows.length + '；其余由 brief 层说明「无对应原文」');
  for (const r of gapRows.filter((x) => x.got.length)) {
    console.log('    给了条款  ' + r.case_id.padEnd(12) + 'C ' + r.got.slice(0, 3).join(',') + '  « ' + r.question.slice(0, 26));
  }
}

/* 按服务：先服务内求率再平均，避免案例多的服务主导（同 compare-runs 的口径） */
const bySvc = new Map();
for (const r of scored) {
  if (!bySvc.has(r.service_id)) bySvc.set(r.service_id, []);
  bySvc.get(r.service_id).push(r);
}
console.log('\n-- 按服务（服务内求率，再对服务平均） --');
const kMain = KS[KS.length - 1];
let macroHit = 0, macroMrr = 0, nSvc = 0;
for (const [svc, list] of bySvc) {
  const h = mean(list.map((r) => (r.hit[kMain] ? 1 : 0)));
  const m = mean(list.map((r) => r.mrr));
  macroHit += h; macroMrr += m; nSvc++;
  console.log('  ' + svc.padEnd(28) + 'n=' + String(list.length).padStart(2) + '  hit@' + kMain + ' ' + pct(h).padStart(6) + '  MRR ' + m.toFixed(3));
}
if (nSvc) console.log('  ' + '（服务口径平均）'.padEnd(28) + '        hit@' + kMain + ' ' + pct(macroHit / nSvc).padStart(6) + '  MRR ' + (macroMrr / nSvc).toFixed(3));

/* 失败分类：区分「一条都没召回」与「召回了但没排进前 k」——修法完全不同 */
const miss = rows.filter((r) => !r.gaps && !r.hit[kMain]);
if (miss.length) {
  const none = miss.filter((r) => r.mrr === 0);
  const lowRank = miss.filter((r) => r.mrr > 0);
  console.log('\n-- 失败分类（未进 top-' + kMain + '，共 ' + miss.length + ' 条） --');
  console.log('  完全没召回  ' + none.length + ' 条  → 查切分、别名、同义词');
  console.log('  召回了但靠后 ' + lowRank.length + ' 条  → 查打分权重、融合、截断');
  for (const r of miss.slice(0, 10)) {
    console.log('    ' + r.case_id.padEnd(12) + 'gold ' + (r.gold.join(',') || '-').padEnd(10) + 'got ' + (r.got.join(',') || '空').slice(0, 30) + '  « ' + r.question.slice(0, 22));
  }
}

/* top-1 未命中：hit@k 已经饱和时，真正的改进空间全在这里。
 * 列出的每条都能直接看出「正确答案排第几、被谁挤到了后面」，
 * 比笼统的 MRR 更容易定位到是正文没命中标题词，还是短条款吃亏。 */
const notFirst = scored.filter((r) => !r.hit[1] && r.mrr > 0);
if (notFirst.length) {
  console.log('\n-- 未排第一（' + notFirst.length + ' 条，直接影响首条依据） --');
  for (const r of notFirst.slice(0, 12)) {
    const rank = Math.round(1 / r.mrr);
    console.log('    ' + r.case_id.padEnd(12) + '第 ' + rank + ' 位  gold ' + r.gold.join(',') + '  首条 ' + (r.got[0] || '空') + '  « ' + r.question.slice(0, 20));
  }
}

if (skipped.length) {
  console.log('\n-- 跳过 --');
  for (const s of skipped.slice(0, 8)) console.log('  ' + s.caseId + '  ' + s.why);
}

/* 基线对比：任何一次「优化」都必须证明没有把别的指标弄差。
 * 实测教训：把 BM25 的长度归一化系数从 0.75 调到 0.6 时，单看失败样例是「修好了短条款占便宜」，
 * 但 hit@1 与 MRR 实际双双下降——没有基线就看不出来。 */
const baseFileArg = argVal('--baseline', '');
if (baseFileArg) {
  const baseFile = baseFileArg;
  let base = null;
  try { base = JSON.parse(fs.readFileSync(path.resolve(ROOT, baseFile), 'utf8')); } catch { base = null; }
  if (!base || !base.overall) {
    console.log('\n-- 基线对比 --');
    console.log('  基线文件读不到或格式不认识：' + baseFile);
  } else {
    console.log('\n-- 基线对比（基线 ' + (base.n || '?') + ' 题 / 当前 ' + rows.length + ' 题） --');
    if (base.n !== rows.length) console.log('  注意：题数不同，差异可能来自标注变化而非检索改动');
    let worse = 0;
    const cmp = (label, cur, old) => {
      const d = cur - old;
      const arrow = d > 0.0005 ? '↑' : (d < -0.0005 ? '↓' : '=');
      if (d < -0.005) worse++;
      console.log('  ' + label.padEnd(10) + pct(old).padStart(6) + ' → ' + pct(cur).padStart(6) + '  ' + arrow + ' ' + (d * 100).toFixed(1) + 'pt');
    };
    for (const k of KS) {
      if (base.overall.hit && typeof base.overall.hit[k] === 'number') cmp('hit@' + k, mean(scored.map((r) => (r.hit[k] ? 1 : 0))), base.overall.hit[k]);
    }
    if (typeof base.overall.mrr === 'number') cmp('MRR', mean(scored.map((r) => r.mrr)), base.overall.mrr);
    console.log(worse ? '  结论：有 ' + worse + ' 项下降超过 0.5pt' : '  结论：没有指标明显下降');
    baselineWorse = worse;
  }
}

if (outJson) {
  fs.writeFileSync(path.join(ROOT, outJson), JSON.stringify({
    at: new Date().toISOString(),
    ks: KS,
    n: rows.length,
    scored: scored.length,
    /* 与终端展示保持同一口径：缺口题不计分 */
    overall: {
      hit: Object.fromEntries(KS.map((k) => [k, mean(scored.map((r) => (r.hit[k] ? 1 : 0)))])),
      recall: Object.fromEntries(KS.map((k) => [k, mean(scored.map((r) => r.recall[k]))])),
      mrr: mean(scored.map((r) => r.mrr))
    },
    gap: { total: gapRows.length, correct: gapRows.filter((r) => r.got.length === 0).length },
    by_service: Object.fromEntries([...bySvc].map(([s, l]) => [s, { n: l.length, hit: mean(l.map((r) => (r.hit[kMain] ? 1 : 0))), mrr: mean(l.map((r) => r.mrr)) }])),
    rows
  }, null, 1));
  console.log('\nJSON 已写入 ' + outJson);
}
