/* AnswerBrief：路径执行器交给 LLM2 的唯一事实来源。
 * 约定：LLM2 只能照这份 brief 写话，不能改结论、数字、引用；
 * 所以 brief 里必须把「允许说的话」和「禁止说的话」显式列出来，供 Verifier 事后核对。
 */
export const BRIEF_FIELDS = [
  'path_id', 'service_id', 'user_question', 'facts', 'conclusion',
  'citations', 'calculations', 'missing_facts', 'allowed_claims', 'forbidden_claims',
  'next_question', 'style', 'notes'
];

const clamp = (s, n) => String(s === undefined || s === null ? '' : s).slice(0, n);

/* 生成一份结构齐备的 brief；缺字段补默认值，避免 LLM2 拿到 undefined */
export function makeBrief(input = {}) {
  const citations = (Array.isArray(input.citations) ? input.citations : [])
    .filter((c) => c && (c.clause_id || c.quote))
    .slice(0, 6)
    .map((c) => ({ clause_id: clamp(c.clause_id, 32), heading: clamp(c.heading, 60), quote: clamp(c.quote, 600), rule_id: clamp(c.rule_id, 64), version: clamp(c.version, 32), page:Number.isInteger(c.page)&&c.page>0?c.page:null,title:clamp(c.title,200),url:clamp(c.url,1000) }));
  const calculations = (Array.isArray(input.calculations) ? input.calculations : [])
    .filter((c) => c && (c.label || c.formula))
    .slice(0, 6)
    .map((c) => ({ label: clamp(c.label, 60), score: c.score === undefined || c.score === null ? null : c.score, formula: clamp(c.formula, 240) }));
  return {
    path_id: clamp(input.path_id, 40),
    service_id: clamp(input.service_id, 64),
    user_question: clamp(input.user_question, 200),
    facts: input.facts && typeof input.facts === 'object' ? input.facts : {},
    conclusion: input.conclusion === undefined ? null : input.conclusion,
    citations,
    calculations,
    missing_facts: Array.isArray(input.missing_facts) ? input.missing_facts.filter(Boolean).slice(0, 8) : [],
    allowed_claims: Array.isArray(input.allowed_claims) ? input.allowed_claims.filter(Boolean).slice(0, 12) : [],
    forbidden_claims: Array.isArray(input.forbidden_claims) ? input.forbidden_claims.filter(Boolean).slice(0, 12) : [],
    next_question: input.next_question && input.next_question.question
      ? { subject: clamp(input.next_question.subject, 40), question: clamp(input.next_question.question, 160), options: Array.isArray(input.next_question.options) ? input.next_question.options.slice(0, 6) : [] }
      : null,
    style: clamp(input.style, 120) || '先给结论，再给依据，控制在 200 字内',
    notes: clamp(input.notes, 400)
  };
}

/* brief 自检：路径实现写错时（例如算分却没给分值）在日志里点名，不让它悄悄流到 LLM2 */
export function validateBrief(brief, meta = {}) {
  const errors = [];
  if (!brief.path_id) errors.push('path_id 为空');
  if (meta.id && brief.path_id !== meta.id) errors.push('path_id 与 meta.id 不一致：' + brief.path_id + ' ≠ ' + meta.id);
  if (!brief.citations.length && !brief.conclusion && !brief.next_question && !brief.notes) errors.push('既没有引用、也没有结论/追问/说明，brief 是空的');
  /* 分值路径允许「没算出分」，但必须明说原因（notes）或追问（next_question） */
  if (brief.path_id === 'score_calculation' && !brief.calculations.length && !brief.next_question && !brief.notes) errors.push('分值计算路径既没给分、也没说明原因');
  if (brief.path_id === 'eligibility_precheck' && !brief.conclusion) errors.push('资格预检路径没有结论');
  return { ok: errors.length === 0, errors };
}

/* 无模型时的确定性渲染：把 brief 直接排版成人话，宁可朴素也不能空着 */
export function renderBriefFallback(brief) {
  const L = [];
  const c = brief.conclusion;
  if (c) L.push('结论：' + c + '。');
  for (const x of brief.calculations) {
    L.push((x.label ? x.label + '：' : '') + (x.score === null ? '' : x.score + ' 分') + (x.formula ? '（' + x.formula + '）' : ''));
  }
  if (brief.allowed_claims.length) L.push(brief.allowed_claims.join('\n'));
  if (brief.notes) L.push(brief.notes);
  if ((brief.calculations.length || brief.allowed_claims.length) && brief.citations.length) L.push('依据：' + brief.citations.map(c => '['+c.clause_id+']（'+c.version+'）').join('、'));
  if (!c && !brief.calculations.length && brief.citations.length) {
    L.push('依据原文：');
    for (const cite of brief.citations.slice(0, 3)) L.push('[' + (cite.clause_id || '条款') + '] ' + cite.quote.slice(0, 220));
  }
  if (brief.missing_facts.length) L.push('还缺：' + brief.missing_facts.join('、') + '。');
  /* 规则答不上来时，官网通知是唯一能帮到学生的线索，必须带上（且标明只是线索） */
  if (Array.isArray(brief.web_notes) && brief.web_notes.length) {
    L.push('官网有相关通知（仅作线索，请以通知原文为准）：');
    for (const n of brief.web_notes.slice(0, 3)) L.push('· ' + n.title + '（' + n.site + '）');
  }
  if (brief.next_question) L.push('先确认一项：' + brief.next_question.question);
  if (!L.length) L.push(brief.notes || '规则库中没有找到可以直接回答这条问题的原文。');
  return L.join('\n');
}

/* 从回复里抽出所有阿拉伯数字与百分数，供 Verifier 和 brief 的白名单比对 */
export function numbersIn(text) {
  const out = new Set();
  const s = String(text || '');
  for (const m of s.matchAll(/\d+(?:\.\d+)?/g)) out.add(m[0]);
  return out;
}
