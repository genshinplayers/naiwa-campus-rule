/* 三项质量巡检：回答抽检、FAQ 增长、多轮条件继承。
 *
 * 共同点：全部不调模型，只读线上真实数据做统计。
 * 理由很实际——模型预算要留给「召回修复」和「缺口雷达」，
 * 这两项才需要判断力；剩下三项是数数，数错了比不数还糟，所以宁可写死口径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { jaccard } from './common.js';

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return d; } };

function recentTraceFiles(root, days = 2) {
  const dir = path.join(root, 'data/agent/traces');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().reverse(); } catch (e) { return []; }
  return files.slice(0, Math.max(1, days));
}

function readTraces(root, days) {
  const out = [];
  recentTraceFiles(root, days).forEach((f) => {
    let lines = [];
    try { lines = fs.readFileSync(path.join(root, 'data/agent/traces', f), 'utf8').split('\n').filter(Boolean); } catch (e) { return; }
    lines.forEach((l) => { try { out.push(JSON.parse(l)); } catch (e) { /* 跳过坏行 */ } });
  });
  return out;
}

/* 一 回答抽检
 * 口径（每条都能从轨迹里直接读到，不猜）：
 *   no_cite    —— 给了回答却一条引用都没有
 *   repaired   —— 复核阶段发现过问题并修过（说明生成层不稳）
 *   fallback   —— 走了兜底链路（往往是没召回到）
 *   slow       —— 超过 15 秒（体验上就是「卡住了」）
 */
export function auditSample({ root, days = 2, limit = 200 }) {
  const traces = readTraces(root, days).slice(-limit);
  if (!traces.length) return { total: 0, note: '最近没有问答轨迹' };
  const stat = { total: traces.length, no_cite: 0, repaired: 0, fallback: 0, verifier_fail: 0, slow: 0, avg_ms: 0 };
  const noCite = [];
  const slowest = [];
  let sumMs = 0;
  traces.forEach((t) => {
    const ms = Number(t.duration_ms || 0);
    sumMs += ms;
    const cites = Number((t.result && t.result.citations) || 0);
    const hasReply = Number((t.result && t.result.reply_chars) || 0) > 0;
    if (hasReply && cites === 0) { stat.no_cite += 1; if (noCite.length < 5) noCite.push({ question: t.question || '', path: (t.result && t.result.path_id) || (t.route && t.route.path_id) || '' }); }
    if (t.verifier && t.verifier.repaired) stat.repaired += 1;
    if (t.verifier && t.verifier.ok === false) stat.verifier_fail += 1;
    if (t.fallback) stat.fallback += 1;
    if (ms > 15000) { stat.slow += 1; if (slowest.length < 5) slowest.push({ question: t.question || '', ms }); }
  });
  stat.avg_ms = Math.round(sumMs / traces.length);
  const rate = (n) => Math.round((n / stat.total) * 1000) / 10;
  return {
    total: stat.total,
    avg_ms: stat.avg_ms,
    no_cite: { n: stat.no_cite, pct: rate(stat.no_cite), samples: noCite },
    repaired: { n: stat.repaired, pct: rate(stat.repaired) },
    verifier_fail: { n: stat.verifier_fail, pct: rate(stat.verifier_fail) },
    fallback: { n: stat.fallback, pct: rate(stat.fallback) },
    slow: { n: stat.slow, pct: rate(stat.slow), samples: slowest }
  };
}

/* 二 FAQ 增长
 * 只从「已经有确定答案」的两处取：标注集（人标过条款）+ 已通过的条款讨论。
 * 与现有 52 条做同题去重，重复的不进候选——FAQ 层一旦塞进重复问句，
 * 命中率不会涨，反而把真正的同义说法挤出去。
 */
export function faqGrow({ root, gold, limit = 40 }) {
  const kb = readJson(path.join(root, 'data/agent/knowledge.json'), {});
  const existing = (Array.isArray(kb.faq) ? kb.faq : []).map((f) => String(f.q || ''));
  const dis = readJson(path.join(root, 'data/agent/clause-discussions.json'), { items: [] });
  const published = (dis.items || []).filter((x) => x && x.status === 'published' && x.kind === 'question');

  const cands = [];
  const seen = new Set();
  const dup = (q) => existing.some((e) => jaccard(e, q) >= 0.7) || cands.some((c) => jaccard(c.q, q) >= 0.7);

  (gold || []).forEach((g) => {
    const q = String(g.question || '').trim();
    if (q.length < 5 || seen.has(q) || dup(q)) return;
    seen.add(q);
    cands.push({ q, from: 'gold', case_id: g.id, clause: (g.clauses || [])[0] || '' });
  });
  published.forEach((d) => {
    const q = String(d.text || '').trim();
    if (q.length < 6 || seen.has(q) || dup(q)) return;
    seen.add(q);
    cands.push({ q, from: 'discussion', case_id: d.id, clause: d.clause_id || '' });
  });

  const out = cands.slice(0, limit).map((c) => Object.assign(c, {
    keys: c.clause ? [] : [],
    status: 'candidate'
  }));
  const file = path.join(root, 'data/agent/ops', 'faq-candidates.json');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ generated_at: new Date().toISOString(), existing: existing.length, items: out }, null, 1), 'utf8');
  } catch (e) { /* 写失败不影响报告 */ }
  return { existing: existing.length, candidates: out.length, sample: out.slice(0, 5).map((c) => c.q), file: 'data/agent/ops/faq-candidates.json' };
}

/* 三 多轮条件继承
 * 找「用户只回了一句话（如「那我呢」「没有」），系统却又把已经答过的条件重问一遍」的轮次。
 * 这是学生最容易烦躁的场景：前面说过的话被当成没说过。
 * 判定只看回复里有没有「还需要确认 / 请补充」这类话术，不猜语义。
 */
const REASK = /还需要确认|请补充|先回答这一项|需要你确认|还差\s*\d+\s*项/;

export function contextCheck({ root, limit = 50 }) {
  const dir = path.join(root, 'data/agent/conversations');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch (e) { return { sessions: 0, notes: '没有会话数据' }; }
  let turns = 0, shortFollow = 0, reask = 0;
  const samples = [];
  files.slice(0, limit).forEach((f) => {
    const d = readJson(path.join(dir, f), null);
    (d && d.conversations ? d.conversations : []).forEach((c) => {
      const msgs = c.messages || [];
      for (let i = 1; i < msgs.length; i++) {
        if (msgs[i].role !== 'user') continue;
        const text = String(msgs[i].content || '');
        turns += 1;
        if (text.length > 12) continue;
        shortFollow += 1;
        const reply = String((msgs[i + 1] && msgs[i + 1].role === 'assistant' && msgs[i + 1].content) || '');
        if (REASK.test(reply)) {
          reask += 1;
          if (samples.length < 5) samples.push({ session: c.id, said: text.slice(0, 20), reply_head: reply.slice(0, 60).replace(/\s+/g, ' ') });
        }
      }
    });
  });
  return {
    sessions: files.length,
    turns,
    short_followups: shortFollow,
    reask_after_short: reask,
    pct: shortFollow ? Math.round((reask / shortFollow) * 1000) / 10 : 0,
    samples
  };
}
