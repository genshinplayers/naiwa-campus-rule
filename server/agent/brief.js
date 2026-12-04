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
  /* 清单型 brief 要一次给 6-10 条依据（每项奖一条），普通问答仍卡 6 条：
   * 普通问题多给的引用只是噪音，清单问题少给就会漏项。 */
  const listMode = Boolean(input.list_mode);
  const citations = (Array.isArray(input.citations) ? input.citations : [])
    .filter((c) => c && (c.clause_id || c.quote))
    .slice(0, listMode ? 10 : 6)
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
    style: clamp(input.style, 200) || '先给结论，再给依据，控制在 200 字内',
    list_mode: listMode,
    notes: clamp(input.notes, 400),
    /* 成稿话术：gate 拦下时不走模板拼装，直接用这段（能力边界类回答只需要一两句话） */
    fallback_text: clamp(input.fallback_text, 600)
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
  /* 路径可以直接给一段成稿的话：能力边界类回答（「暂不支持」）只需要一句话，
     走模板会把 allowed_claims 逐条列成清单，读起来像内部备忘 */
  if (brief.fallback_text) return String(brief.fallback_text).trim();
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

/* 清单型回答的确定性排版。
 *
 * 为什么不让模型写：实测让它按 8 条依据列成一行一条，它会漏掉一半，
 * 还会把别份文件的数字凑进来，随后被校验按「新数字」拦下、重写、再失败，
 * 最后退到「摘原文」，学生看到三条带编号的碎片，既不是清单也没答全。
 * 清单的价值就是一条不漏、一个字不编，这件事模板比模型可靠。
 */
export function renderListReply(brief) {
  const b = brief || {};
  const cites = Array.isArray(b.citations) ? b.citations : [];
  const lines = [];
  const seen = new Set();
  for (const c of cites) {
    if (!c) continue;
    /* 同一句话会被两份办法各收一次（国奖金额既在评审办法、也在当年的评审通知里），
     * 按内容前 26 字去重，否则清单第一条和第三条一模一样。 */
    const clean = String(c.quote || '')
      .replace(/[\[［]\s*[A-Za-z]{1,6}\s*[-－]?\s*\d+\s*[\]］]/g, '')
      .replace(/\s*\[[A-Za-z]{1,6}[-－]\d+\]\s*$/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^第[一二三四五六七八九十百]+条[\s、，:：]*/, '')
      .trim();
    const key = clean.slice(0, 26);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const name = String(c.heading || '').replace(/^第[一二三四五六七八九十百]+条[\s、，:：]*/, '').replace(/^[（(][^）)]{0,12}[）)]/, '').slice(0, 26)
      || String(c.title || '').replace(/^(厦门大学|关于)/, '').slice(0, 22);
    const body = clean.slice(0, 220);
    if (!body) continue;
    /* 标题常常就是正文第一句：先去重再拼，否则一行里同一句话写两遍 */
    const head = name && !body.startsWith(name.slice(0, 12)) ? name + '：' : '';
    lines.push((lines.length + 1) + '. ' + head + body + '（' + String(c.clause_id || c.title || '') + '）');
  }
  if (!lines.length) return '';
  const head = '资料库里能查到金额依据的奖助项目共 ' + lines.length + ' 条，括号里是出处编号：';
  return head + '\n\n' + lines.join('\n') + '\n\n库里没有写明金额的项目没有列在这里。要查某一项的条件或材料，把名称发我即可。';
}
