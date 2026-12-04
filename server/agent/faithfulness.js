/* 忠实度兜底：模型写的答案过不了校验时，不直接把它扔掉。
 *
 * 原来只有两档：校验不过 → 重写一次 → 还不过 → 模板排版。
 * 中间少了一档最有用的：把证据原文摘出来直接给。
 * 重写失败往往是因为「这件事 brief 里就没有足够的话可说」，
 * 同一个模型拿同一份 brief 再写一次，多半还是同一套措辞；
 * 而模板排版会把 allowed_claims 逐条列成清单，读起来像内部备忘。
 *
 * 现在四档（对齐 Adaptive-rag 的 self_correct_answer）：
 *   1. 模型成稿且校验通过          → 用稿
 *   2. 不过 → 带 critique 重写一次  → 再校验（composer/path-runtime 原有）
 *   3. 仍不过，但有引用原文        → 摘句拼答案（本文件）
 *   4. 连原文都没有                → 明确说「资料未收录」，不硬凑（本文件）
 *
 * 第 4 档是重点：空证据时最坏的行为不是「答得短」，而是拿相邻条款凑一个像样的答案。
 * 宁可让学生知道这一条没收录，也不能让他拿着一句编出来的规定去交材料。
 */
import { bump, note as noteMetric } from './metrics.js';

/* 摘句：只取原文，不加解释。
 * 每句截到 maxChars，避免一则长条文把气泡撑满；最多 maxClauses 条，够答一个具体问题。 */
export function assembleFromEvidence(brief, { maxClauses = 3, maxChars = 240 } = {}) {
  const cites = (brief && Array.isArray(brief.citations)) ? brief.citations : [];
  const picked = [];
  for (const c of cites) {
    const quote = String((c && c.quote) || '').replace(/[\s\u3000]+/g, ' ').trim();
    if (quote.length < 8) continue;
    const id = (c && (c.clause_id || c.rule_id)) || '条款';
    picked.push('[' + id + '] ' + quote.slice(0, maxChars));
    if (picked.length >= maxClauses) break;
  }
  if (!picked.length) return null;
  const conclusion = String((brief && brief.conclusion) || '').trim();
  const head = conclusion ? '结论：' + conclusion.replace(/[。；;]+$/, '') + '。' : '规则原文是这样写的：';
  return [head, ...picked].join('\n');
}

/* 空证据的拒答：说清楚「没收录」，并给一条可走的路。
 * 不写「暂无法回答」这种空话——学生要的是下一步该去哪儿看。 */
export function refusalForNoEvidence(brief) {
  const raw = String((brief && (brief.user_question || '')) || '').replace(/[？?。！!，,\s]+/g, '').slice(0, 24);
  const L = [];
  L.push(raw ? '规则库里没有收录「' + raw + '」这一条的原文，我不敢拿别的条款替你推。' : '规则库里没有收录这一条的原文，我不敢拿别的条款替你推。');
  if (brief && Array.isArray(brief.web_notes) && brief.web_notes.length) {
    L.push('官网有相关通知（仅作线索，以通知原文为准）：');
    for (const n of brief.web_notes.slice(0, 2)) L.push('· ' + n.title + '（' + n.site + '）');
  }
  if (brief && brief.next_question && brief.next_question.question) L.push('先确认一项：' + brief.next_question.question);
  L.push('也可以换个说法再问，或直接看学院当年发布的原文。');
  return L.join('\n');
}

/* 校验失败后的兜底选择：能摘句就摘句，实在没有证据才拒答。
 * 返回 null 表示「这两档都不适用」，交给 renderBriefFallback 的通用模板。 */
export function faithfulnessFallback({ brief }) {
  if (!brief) return null;
  /* 路径自己写了成稿的话（能力边界、越界说明），优先用它 */
  if (brief.fallback_text) return null;
  const quoted = assembleFromEvidence(brief);
  if (quoted) {
    bump('fallback_total');
    bump('fallback_quote');
    noteMetric('fallback', 'evidence_quote');
    return { reply: quoted, engine: 'evidence-quote' };
  }
  /* 有结论或算分结果，说明规则侧确实算出了东西，模板排版能说清楚，不算空证据 */
  const hasSubstance = Boolean(
    String(brief.conclusion || '').trim()
    || (Array.isArray(brief.calculations) && brief.calculations.length)
  );
  if (hasSubstance) return null;
  bump('fallback_total');
  bump('fallback_no_evidence');
  noteMetric('fallback', 'no_evidence');
  noteMetric('error_code', 'RULE_NOT_FOUND');
  return { reply: refusalForNoEvidence(brief), engine: 'no-evidence' };
}
