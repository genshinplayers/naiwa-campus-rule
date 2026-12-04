/* 诊断队列：把「点踩了但没人管」的工单自动往前推，并且先治好误判根因的毛病。
 *
 * 现存问题（来自 13 份真实草稿）：根因判成 unknown 的有 5 份，占 38%。
 * 这些工单里有一部分其实是「我们明明有答案」，只是模型手里没有对照物——
 * 它只有一个工单和一堆规则，不知道这条问句在标注集/FAQ 里已经出现过、答案是哪条。
 *
 * 所以这里在调诊断 Agent 之前加一道「同题核对」：
 *   - 命中 FAQ 或标注集（同一件事问过、答案已知）→ 直接归因成
 *     「答案有、但这次没用上」，并指明是哪条条款，不再让它瞎猜；
 *   - 没命中才真的交给诊断 Agent 去查证据、抓官网。
 *
 * 另外两条纪律：
 *   1. 每轮最多真跑 DIAGNOSE_LIMIT 条（默认 2）——诊断一次要调 4-8 次模型，
 *      夜间把额度跑光，白天学生问答就会降级；
 *   2. 已经诊断过的工单不重复诊断，按 ticket 去重，避免同一件事反复烧钱。
 */
import fs from 'node:fs';
import path from 'node:path';
import { diagnose } from '../repair/diagnose.js';
import { jaccard } from './common.js';

const DIAGNOSE_LIMIT = Number(process.env.OPS_DIAGNOSE_LIMIT || 2);

function readJson(p, d) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return d; }
}

/* 已诊断过的工单号：读 repair 目录下所有草稿，取 ticket_id */
function diagnosedTickets(root) {
  const dir = path.join(root, 'data/agent/repair');
  const set = new Set();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'applied.json'); } catch (e) { return set; }
  files.forEach((f) => {
    const d = readJson(path.join(dir, f), null);
    if (d && d.ticket_id) set.add(String(d.ticket_id));
  });
  return set;
}

/* 同题核对：FAQ（知识库）+ 标注集，两处任一命中就说明「答案本来就有」 */
export function findKnownAnswer({ root, question, gold }) {
  const q = String(question || '').trim();
  if (q.length < 4) return null;
  const kb = readJson(path.join(root, 'data/agent/knowledge.json'), {});
  const faq = Array.isArray(kb.faq) ? kb.faq : [];
  let best = null;
  faq.forEach((f) => {
    const s = jaccard(q, f.q || '');
    if (s >= 0.72 && (!best || s > best.score)) best = { type: 'faq', score: s, question: f.q, clause: (f.keys || [])[0] || '', case_id: f.case_id || '' };
  });
  (gold || []).forEach((g) => {
    const s = jaccard(q, g.question || '');
    if (s >= 0.8 && (!best || s > best.score)) best = { type: 'gold', score: s, question: g.question, clause: (g.clauses || [])[0] || '', case_id: g.id || '' };
  });
  return best;
}

export async function runDoctor({ root, feedback, gold, budget, limit = DIAGNOSE_LIMIT }) {
  const open = (feedback || []).filter((f) => f && f.question && (f.status === 'open' || !f.status));
  const done = diagnosedTickets(root);
  const pending = open.filter((f) => !done.has(f.id));
  const out = { open: open.length, already: open.length - pending.length, checked: 0, known: [], diagnosed: [], skipped: 0, failed: [] };

  for (const f of pending) {
    if (out.diagnosed.length >= limit) { out.skipped += 1; continue; }
    out.checked += 1;
    const known = findKnownAnswer({ root, question: f.question, gold });
    if (known) {
      /* 有答案却没答到：归因固定为「答案存在但没被用上」，并给出条款号，
         管理员照着这条去查检索/生成，比看一句「无法判定」有用得多 */
      out.known.push({
        ticket: f.id,
        question: f.question,
        matched_type: known.type,
        matched_question: known.question,
        clause: known.clause,
        score: Number(known.score.toFixed(2)),
        verdict: '答案已有（' + (known.clause || known.case_id) + '），这次没用上：先查检索是否召回到这条，再查生成是否引用了它'
      });
      continue;
    }
    try {
      const r = await diagnose({ root, ticketId: f.id, model: '' });
      if (r && r.ok) {
        out.diagnosed.push({ ticket: f.id, question: f.question, root_cause: (r.record && r.record.root_cause) || '', patch: (r.record && r.record.patch && r.record.patch.type) || 'none' });
      } else {
        out.failed.push({ ticket: f.id, question: f.question, message: (r && r.message) || '诊断未返回结果' });
      }
    } catch (e) {
      out.failed.push({ ticket: f.id, question: f.question, message: (e && e.message) || String(e) });
    }
  }
  out.note = pending.length > limit ? '还有 ' + (pending.length - limit) + ' 条排队，下一轮继续' : '';
  return out;
}
