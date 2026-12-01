/* Intent Router：事项识别 / 服务路由 / 歧义追问。
 * 资格预检只对「已发布绑定」的服务生效；规则提问、其他事项全部走 legacy 问答链路。
 * 事项域在 domains/index.js 注册（奖学金 / 保研 / 综测），Router 本身不关心具体事实键。
 */
import { buildDomains } from './domains/index.js';
import { looksLikeAnswer, resolveAnswer, describeAnswers } from './answer.js';

const UNCERTAIN = /不清楚|不知道|不确定|不明确|忘了|记不清/;
const PERSONAL = /(?:我|本人).{0,12}(?:能|可|符合|有资格|申请|参评|申报|评上|拿到)|(?:还能|还可以|是否可以|能否|可以|能不能|可不可以).{0,6}(?:申请|申报|参评|评上)|预检|帮我判断|帮我看看|帮我核对|我符合|我有资格|我够不够|够不够格/;
const EXCLUDED = /原文|附件|下载|文件|查找.{0,5}通知|竞赛库|人工智能挑战赛/;

/* 与前端 app.js 的 asksScholarshipRule 保持一致：问的是制度条件，不是个人资格 */
export function asksScholarshipRule(message) {
  const text = String(message || '').normalize('NFKC').trim();
  if (/志愿|义工|工时/.test(text)) return true;
  if (PERSONAL.test(text)) return false;
  const asksQuestion = /[?？]|吗[。！!]?$|么[。！!]?$|什么|哪些|多少|几|怎么|如何|是否|有无|有没有/.test(text);
  return asksQuestion && /要求|条件|门槛|标准|排名|绩点|挂科|不及格|年级|截止|时间|材料|流程|怎么申请|如何申请|兼得|冲突|金额|比例|加分|计分|构成|名额|怎么算|如何算|计算方法/.test(text) &&
    !/(?:我有|我没有|我已|我是|本人|我目前)|(?:前|排名)\s*\d+(?:\.\d+)?\s*%/.test(text);
}

/* 按时间顺序把最近多条用户消息串起来抽取事实；后续消息覆盖先前值 */
export function extractChain(NW, userMessages, serviceId, college, domain) {
  let previous = null;
  let clarification = null;
  let evidence = {};
  if (!domain) return { previous, clarification, evidence };
  for (const message of userMessages) {
    const before = previous && previous.facts ? previous.facts : {};
    const r = domain.intent(message, serviceId, college || null, previous);
    if (!r) continue;
    if (r.clarification) { clarification = r.clarification; previous = r; continue; } /* 保留已抽取事实，澄清后接着用 */
    for (const [k, v] of Object.entries(r.facts)) {
      if (JSON.stringify(v) !== JSON.stringify(before[k]) && k !== 'target_award') evidence[k] = String(message).slice(0, 60);
    }
    previous = r;
    clarification = null;
  }
  return { previous, clarification, evidence };
}

export function createRouter({ NW, memory, llm }) {
  const domains = buildDomains(NW);

  /* 模型槽位抽取（主路径）：用户回答 → 模型 → 固定 JSON → 合法性校验。
     不再用正则穷举写法；正则 resolveAnswer 只在模型不可用时兜底。
     返回 null 表示「本轮不需要 / 不能用模型」，调用方回退正则。 */
  async function resolveWithModel({ messages, serviceId = '', userId = '', text }) {
    if (!llm || typeof llm.extractAnswerSlots !== 'function') return null;
    const last = String(text || ((messages || []).filter((m) => m && m.role === 'user').at(-1) || {}).content || '').normalize('NFKC').trim();
    if (!last || last.length > 200) return null;                       /* 长句是完整陈述，交给正则链路抽事实 */
    const pending = memory.Session.pendingFor(userId, serviceId);
    const pendingQ = pending && pending.pending_question;
    /* 「是否在回答」用宽松判定，不用 looksLikeAnswer（它对「是 34级 35% 没有 没有」返回 false，是四次正则修复都漏掉的根因）：
       有 pending 一定是回答；无 pending 时，短句 + 含极性词 / 数字 / 年级词 / 选项关键词也算 */
    const SHORT_ANSWER = /(是|对|没有|没|无|不|否|嗯|ok|好)|(大[一二三四五六]|[1-6]\s*级|年级)|\d+(\.\d+)?\s*[%％]?|奖|挂科|困难|认定|证明|外院|航空/;
    const isAnswer = (Boolean(pendingQ) && last.length <= 60 && !asksScholarshipRule(last)) || (last.length <= 30 && SHORT_ANSWER.test(last) && !/[？?]|怎么|如何|什么|哪些|能不能|可以吗|吗[。!！]?$/.test(last));
    const bound = new Set(memory.Rule.serviceIds());
    const ordered = domains.filter((d) => d.serviceIds.some((id) => bound.has(id)));
    const domain = ordered.find((d) => d.serviceIds.includes(serviceId)) || ordered.find((d) => d.serviceIds.includes((pending && (pending.service_id || pending.serviceId)) || '')) || null;
    if (!domain) return null;
    const binding = memory.Rule.get(domain.serviceIds.includes(serviceId) ? serviceId : domain.serviceIds[0]);
    if (!binding || !binding.pack) return null;
    const known = Object.assign({}, memory.Profile.facts(userId) || {});
    let missing = [];
    try { missing = ((NW.evaluate(binding.pack, Object.assign({}, known)) || {}).missing_facts || []).map((m) => m.subject); } catch (e) { missing = []; }
    /* 引擎缺项之外，domain 定义的全部问项里凡档案无值的也纳入槽位：
       用户常一口气答完所有问题（「是 大三 35% 没有 没有」），只给缺项会让多余答案无处安放 */
    const allSubjects = Object.keys(domain.options || {});
    const unknown = allSubjects.filter((x) => known[x] === undefined || known[x] === null || known[x] === '');
    if (!known.college && binding.pack.scope && binding.pack.scope.college) missing.unshift('college');
    /* 槽位顺序 = 上一轮正在问的排第一，然后引擎缺项，再其余未答问项；极性词按这个顺序分配 */
    const order = [pendingQ && pendingQ.subject].concat(missing, unknown).filter((x, i, a) => x && a.indexOf(x) === i);
    const slotType = (subject, opts) => {
      if (subject === 'college') return 'college';
      if (/percentile/.test(subject)) return 'percent';
      if (/year|grade/.test(subject)) return 'year';
      if (/count|times|years|_n$/.test(subject)) return 'number';
      const vals = (opts || []).map((o) => (typeof o === 'object' && o ? o.value : o));
      if (vals.length && vals.every((v) => typeof v === 'boolean')) return 'bool';
      if (vals.length && vals.every((v) => typeof v === 'number')) return 'number';
      return 'option';
    };
    const mkSlot = (subject) => { const opts = (domain.options && domain.options[subject]) || []; return { subject, question: SUBJECT_LABEL[subject] || subject, type: slotType(subject, opts), options: opts }; };
    const slots = order.map(mkSlot);
    /* 校验用全集：模型若给「档案里已有值」的槽位填了新值（用户改口，如 15% → 35%），也要允许并通过校验 */
    const allSlots = allSubjects.map(mkSlot);
    const recent = (messages || []).filter((m) => m && m.role === 'assistant').slice(-1).map((m) => String(m.content || '').split('\n').filter((l) => /[？?]/.test(l)).slice(-3).join(' / '));
    const t0 = Date.now();
    const r = await llm.extractAnswerSlots({ slots, text: last, recent });
    const facts = validateSlots(r.facts || {}, allSlots, binding.pack, last);
    return { facts, unparsed: r.unparsed || [], via: 'llm', model: r.model, latency_ms: Date.now() - t0 };
  }

  /* 模型输出合法性校验：槽位不存在 / 类型不对 / 超范围的一律丢弃，不让幻觉进 facts */
  const SAYS_YES = /(^|[\s，,。.、;；!！?？])(是|对|是的|对的|没错|本院|本学院|航空|航空航天学院|不是外院|不是其他学院|非外院)(?=$|[\s，,。.、;；!！?？]|的|阿|啊|呀|哦|哈|呢|吧)/;
  const OPTION_KEYWORDS = { other_scholarship: ['奖', 'scholar', '国励', '国奖', 'none', 'no', '没得', '没拿', '没获'], has_exceptional_evidence: ['证明', '材料', '突出', '奖', '论文', '专利', '竞赛'] };
  function validateSlots(facts, slots, pack, text = '') {
    const out = {};
    const CN = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '大一': 1, '大二': 2, '大三': 3, '大四': 4, '大五': 5, '研一': 1, '研二': 2, '研三': 3 };
    const num = (v) => {
      if (typeof v === 'number') return v;
      const t = String(v == null ? '' : v).replace(/[%％]/g, '').replace(/^(前|约|大概|Top|top)/, '').trim();
      if (CN[t] !== undefined) return CN[t];
      const m = t.match(/-?\d+(\.\d+)?/);
      return m ? Number(m[0]) : NaN;
    };
    for (const s of slots) {
      if (!Object.prototype.hasOwnProperty.call(facts, s.subject)) continue;
      const v = facts[s.subject];
      if (v === null || v === undefined || v === '') continue;
      if (s.subject === 'college') {
        const t = String(v).trim();
        if (/不是外院|不是其他学院|非外院|就是航空/.test(text)) { out.college = (pack.scope || {}).college || '航空航天学院'; continue; }
        if (typeof v === 'boolean' || /^(是|对)$/.test(t)) {
          /* 纯极性：原话里必须真有「是 / 对 / 本院 / 不是外院」这类肯定，否则模型可能把「我」当「是」 */
          if (!SAYS_YES.test(text)) continue;
          if (typeof v === 'boolean' && v === false) out.college = '其他学院';
          else out.college = (pack.scope || {}).college || '航空航天学院';
        } else if (/其他|非航空|外院|不是/.test(t)) out.college = '其他学院';
        else if (/航空|本科/.test(t)) out.college = (pack.scope || {}).college || '航空航天学院';
        continue;
      }
      if (s.type === 'year') { const n = num(v); if (Number.isInteger(n) && n >= 1 && n <= 6) out[s.subject] = n; continue; }
      if (s.type === 'percent') { const n = num(v); if (Number.isFinite(n) && n >= 0 && n <= 100) out[s.subject] = n; continue; }
      if (s.type === 'number') { if (typeof v === 'boolean') continue; const n = num(v); if (Number.isFinite(n) && n >= 0 && n <= 100) out[s.subject] = n; continue; }
      if (s.type === 'bool') {
        if (typeof v === 'boolean') out[s.subject] = v;
        else if (/^(是|对|有|已|true|有挂科|有不及格)$/i.test(String(v).trim())) out[s.subject] = true;
        else if (/^(否|没有|无|不|未|false|没挂|没挂科)$/i.test(String(v).trim())) out[s.subject] = false;
        continue;
      }
      /* 选项类：命中某个选项的 label / value */
      const t = String(v).trim();
      const hit = (s.options || []).find((o) => { const lab = typeof o === 'string' ? o : o && o.label; const val = typeof o === 'object' && o ? o.value : undefined; return (lab && (t === lab || t.includes(lab) || lab.includes(t))) || (val !== undefined && String(val) === t); });
      if (hit) {
        /* 原话必须真的提到了这个槽位的关键词（奖学金 / 名次 / 等），防模型从「没挂科」推断「没奖学金」 */
        const kw = OPTION_KEYWORDS[s.subject] || [];
        const mentioned = !kw.length || kw.some((k) => text.includes(k));
        if (mentioned) out[s.subject] = typeof hit === 'string' ? hit : (hit.value !== undefined ? hit.value : hit.label);
      }
    }
    return out;
  }

  const SUBJECT_LABEL = { college: '学院', grade_year: '年级', academic_rank_percentile: '专业排名', failed_courses_count: '不及格科目', family_financial_hardship: '困难认定', other_scholarship: '其他奖学金', has_exceptional_evidence: '突出表现证明' };

  /* messages：判定意图用（用户原话）；factMessages：抽事实用（原话 + 附件正文），缺省同 messages */
  function route({ messages, serviceId = '', userCollege = '', userId = '', factMessages, llmFacts = null }) {
    const userMessages = (messages || []).filter((m) => m && m.role === 'user').map((m) => String(m.content || '')).slice(-8);
    const factTexts = (factMessages || messages).filter((m) => m && m.role === 'user').map((m) => String(m.content || '')).slice(-8);
    const last = userMessages.at(-1) || '';
    const text = last.normalize('NFKC').trim();
    const bound = new Set(memory.Rule.serviceIds());
    const live = domains.filter((d) => d.serviceIds.some((id) => bound.has(id)));
    const candidates = live.flatMap((d) => d.serviceIds);

    const base = { service_id: serviceId || '', confidence: 0, candidates, reason: '' };
    if (!live.length) return { ...base, kind: 'legacy', reason: 'no_published_binding' };
    if (EXCLUDED.test(text)) return { ...base, kind: 'legacy', reason: 'excluded_topic' };

    /* 追问状态先算：服务页与首页的 serviceId 口径不同，pendingFor 会回退到该用户最近一次待答问题。
       放在选域之前，否则用户在首页只回一个「是 / 没有」时会被当成越界话题，退回旧链路重复发问。 */
    const pending = memory.Session.pendingFor(userId, serviceId);
    const pendingQ = pending && pending.pending_question;
    const pendingService = (pending && (pending.service_id || pending.serviceId)) || '';
    const isAnswer = Boolean(pendingQ) && text.length <= 60 && !asksScholarshipRule(last);
    if (!isAnswer && asksScholarshipRule(last)) return { ...base, kind: 'legacy', reason: 'rule_question' };

    /* 候选域：当前服务页所在域 > 待答问题所属域 > 关键词命中 */
    const ordered = [];
    const ctxDomain = live.find((d) => d.serviceIds.includes(serviceId));
    if (ctxDomain) ordered.push(ctxDomain);
    if (!ordered.length && isAnswer) {
      const pendingDomain = live.find((d) => d.serviceIds.includes(pendingService));
      if (pendingDomain) ordered.push(pendingDomain);
    }
    for (const d of live) if (d.keyword.test(text) && !ordered.includes(d)) ordered.push(d);
    if (!ordered.length) return { ...base, kind: 'legacy', reason: 'not_in_scope' };

    /* 逐个域试抽取：返回澄清或事实的域胜出；都没有则按第一个候选域走「无意图」 */
    let picked = null;
    for (const domain of ordered) {
      const sid = domain.serviceIds.includes(serviceId) ? serviceId : '';
      const chain = extractChain(NW, factTexts, sid, userCollege, domain);
      if (chain.clarification && !isAnswer) { picked = { domain, chain, sid, ambiguous: true }; break; }
      if (chain.previous) { picked = { domain, chain, sid, ambiguous: false }; break; }
    }
    if (!picked) {
      const domain = ordered[0];
      return { ...base, kind: 'legacy', service_id: domain.serviceIds.includes(serviceId) ? serviceId : domain.serviceIds[0], reason: 'no_intent' };
    }
    const { domain, chain } = picked;
    const r = chain.previous;

    if (picked.ambiguous) {
      return { ...base, kind: 'ambiguous', confidence: 0.5, domain, service_id: picked.sid || '', reason: 'multiple_targets', question: chain.clarification, options: domain.awardOptions };
    }

    const binding = memory.Rule.get(r.serviceId);
    let answerNote = '';
    let answerOptions = {};
    let factsBefore = null;
    if (!binding || !binding.pack) return { ...base, kind: 'legacy', service_id: r.serviceId, reason: 'service_not_published' };
    const pack = binding.pack;

    /* 简短回答（是 / 否 / 没有 / 大三 / 前 15%）补成事实：
       选项原文优先，数字其次，极性词只交给上一轮正在问的那一项，不猜别的项 */
    if ((looksLikeAnswer(text) || isAnswer) && r) {
      const profileFacts = memory.Profile.facts(userId) || {};
      /* 模型槽位抽取（主路径）：facts 已校验合法，直接写入；本轮原话覆盖档案旧值 */
      if (llmFacts && Object.keys(llmFacts.facts || {}).length) {
        for (const [subject, value] of Object.entries(llmFacts.facts)) {
          r.facts[subject] = value;
          chain.evidence[subject] = String(last).slice(0, 60);
        }
        try { factsBefore = Object.assign({}, memory.Profile.facts(userId) || {}); } catch (e) { factsBefore = {}; }
        const added = Object.entries(llmFacts.facts).map(([subject, value]) => ({ subject, value, via: 'llm' }));
        if (added.length) answerNote = describeAnswers(added, domain.options || {}, (pack.scope || {}).college || '航空航天学院');
        if ((llmFacts.unparsed || []).length) answerNote += (answerNote ? ' ' : '') + '没听懂：「' + llmFacts.unparsed.join('」「') + '」，请换个说法或点击选项。';
        answerOptions = domain.options || {};
      } else {
      /* 正则兜底（模型不可用 / 没抽出东西） */
      const known = Object.assign({}, profileFacts, r.facts || {});
      const knownThisTurn = Object.assign({}, r.facts || {});
      /* 其余待补项按引擎问序排队，供「是 没有 否」这种一行多答逐项消费 */
      let queue = [];
      try { queue = ((NW.evaluate(pack, Object.assign({}, known)) || {}).missing_facts || []).map((m) => m.subject); } catch (e) { queue = []; }
      /* 学院是 scope 前置项，不在 clause 条件里、不会进 missing_facts；缺学院时插到队首，
         让「是 没有 是」的首个「是」先认领学院，而不是被后面的年级/排名槽位吞掉 */
      if (!known.college && pack.scope && pack.scope.college && !queue.includes('college')) queue.unshift('college');
      const resolved = resolveAnswer(text, {
        pending: pendingQ ? { subject: pendingQ.subject } : null, queue,
        options: domain.options || {}, known: knownThisTurn,
        scopeCollege: (pack.scope || {}).college || '航空航天学院'
      });
      /* 回显要覆盖本轮全部新增事实，正则通道抽到的（年级、排名）也算，不只解析器认领的那几项 */
      const addedFromChain = Object.entries(r.facts || {})
        .filter(([k, v]) => k !== 'target_award' && k !== 'college' && (known[k] === undefined || known[k] === null) && v !== undefined && v !== null && v !== '')
        .map(([k, v]) => ({ subject: k, value: v, via: 'fact' }));
      const merged = addedFromChain.concat((resolved.answers || []).filter((a) => !addedFromChain.some((x) => x.subject === a.subject)));
      answerOptions = domain.options || {};
      /* 基准只能取上一轮的持久档案：known 已含本轮正则通道抽到的值，拿它做 diff 会恒空 */
      try { factsBefore = Object.assign({}, memory.Profile.facts(userId) || {}); } catch (e) { factsBefore = {}; }
      if (merged.length) answerNote = describeAnswers(merged, answerOptions, (pack.scope || {}).college || '航空航天学院');
      for (const a of resolved.answers) {
        if (a.subject === 'college' && a.value === 'AERO') a.value = (pack.scope || {}).college || '航空航天学院';
        r.facts[a.subject] = a.value;
        chain.evidence[a.subject] = String(last).slice(0, 60);
      }
      }
    }

    const statedFacts = Object.entries(r.facts || {}).filter(([k, v]) => !['target_award', 'college'].includes(k) && v !== null && v !== undefined && v !== '');
    const personal = isAnswer || PERSONAL.test(text) || domain.keyword.test(text) || statedFacts.length > 0;
    if (!personal) return { ...base, kind: 'legacy', service_id: r.serviceId, reason: 'no_personal_facts' };

    const scope = pack.scope || {};
    if ((r.batchYear && scope.batch_year && r.batchYear !== scope.batch_year) || (r.batchHalf && scope.batch && !String(scope.batch).includes(r.batchHalf))) {
      return { ...base, kind: 'legacy', service_id: r.serviceId, reason: 'batch_out_of_scope' };
    }

    const inScopeService = domain.serviceIds.includes(serviceId);
    const confidence = inScopeService ? 1 : 0.9;
    return {
      kind: 'eligibility', service_id: r.serviceId, rule: { rule_id: pack.rule_id, version: pack.version }, confidence, candidates, domain,
      facts: r.facts, evidence: chain.evidence, batchYear: r.batchYear || null, batchHalf: r.batchHalf || null, query: last,
      uncertain: UNCERTAIN.test(text), answer_note: answerNote || '', answer_options: answerOptions, facts_before: factsBefore || {}, reason: inScopeService ? 'service_context' : 'keyword'
    };
  }

  return { route, resolveWithModel, domains, _validateSlotsForTest: validateSlots };
}
