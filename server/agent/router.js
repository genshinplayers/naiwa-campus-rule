/* Intent Router：事项识别 / 服务路由 / 歧义追问。
 * 资格预检只对「已发布绑定」的服务生效；规则提问、其他事项全部走 legacy 问答链路。
 * 事项域在 domains/index.js 注册（奖学金 / 保研 / 综测），Router 本身不关心具体事实键。
 */
import { buildDomains } from './domains/index.js';
import { looksLikeAnswer, resolveAnswer, describeAnswers, numberFor, POLARITY_VALUES } from './answer.js';
import { factsFromMessages, factsBeforeTurn } from './transcript.js';

const UNCERTAIN = /不清楚|不知道|不确定|不明确|忘了|记不清/;
const PERSONAL = /(?:我|本人).{0,12}(?:能|可|符合|有资格|申请|参评|申报|评上|拿到)|(?:还能|还可以|是否可以|能否|可以|能不能|可不可以).{0,6}(?:申请|申报|参评|评上)|预检|帮我判断|帮我看看|帮我核对|我符合|我有资格|我够不够|够不够格/;
const EXCLUDED = /原文|附件|下载|文件|查找.{0,5}通知|竞赛库|人工智能挑战赛/;

/* 与前端 app.js 的 asksScholarshipRule 保持一致：问的是制度条件，不是个人资格 */
/* 上下文两道守卫：条数 + 字数。
 * 2026-12-03 起默认放开为「完整上下文」：24 条 / 12000 字，单条 1200 字。
 * 旧口径是 8 条 / 1600 字 / 400+160，第 8 条以前的内容全部丢弃——
 * 多轮里「我大二、航院、专业前 10%」这类信息过两轮就没了，学生被迫重复交代，
 * 而且同一会话前后两问可能落在不同的事实集上，答案自然对不上。
 * 需要省 token 时设 NAIWA_CTX_FULL=0 退回旧口径。 */
function budgetMessages(list, opts = {}) {
  const full = String(process.env.NAIWA_CTX_FULL || '1') !== '0';
  const {
    maxItems = full ? 24 : 8,
    headCap = full ? 1200 : 400,
    tailCap = full ? 600 : 160,
    maxTotal = full ? 12000 : 1600
  } = opts;
  const src = (list || []).slice(-maxItems);
  const out = [];
  let total = 0;
  for (let i = src.length - 1; i >= 0; i--) {
    const raw = String(src[i] || '');
    /* 最后两条是当前语境，给足字数；更早的只保留开头，避免长文占满预算 */
    const cap = i >= src.length - 2 ? headCap : tailCap;
    const piece = raw.length > cap ? raw.slice(0, cap) + '…' : raw;
    if (total + piece.length > maxTotal && out.length) break;
    out.unshift(piece);
    total += piece.length;
  }
  return out;
}

export function asksScholarshipRule(message) {
  const text = String(message || '').normalize('NFKC').trim();
  if (/志愿|义工|工时/.test(text)) return true;
  if (PERSONAL.test(text)) return false;
  const asksQuestion = /[?？]|吗[。！!]?$|么[。！!]?$|什么|哪些|多少|几|怎么|如何|是否|有无|有没有/.test(text);
  /* 规则词表要覆盖学生的问法而非文件的写法：「评审对象包括大一新生吗」问的是制度范围，
     但条款里写的是「二年级以上」，字面一个字都不重合；「一年多少钱」问的是奖励标准。
     漏了这些词，规则问答会被判成个人陈述，直接掉出规则路径。 */
  return asksQuestion && /要求|条件|门槛|标准|排名|绩点|挂科|不及格|年级|截止|时间|材料|流程|怎么申请|如何申请|兼得|冲突|金额|多少钱|比例|加分|计分|构成|名额|怎么算|如何算|计算方法|评审对象|对象|范围|资格|谁能|哪些人|覆盖/.test(text) &&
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
  async function resolveWithModel({ messages, serviceId = '', userId = '', text, model = '' }) {
    if (!llm || typeof llm.extractAnswerSlots !== 'function') return null;
    const last = String(text || ((messages || []).filter((m) => m && m.role === 'user').at(-1) || {}).content || '').normalize('NFKC').trim();
    if (!last || last.length > 200) return null;                       /* 长句是完整陈述，交给正则链路抽事实 */
    /* 追问状态只在这一段对话里有效：新开对话（历史里没有 assistant）不继承上一个会话的待答项 */
    const hasAssistant = (messages || []).some((m) => m && m.role === 'assistant');
    const pending = hasAssistant ? memory.Session.pendingFor(userId, serviceId) : null;
    const pendingQ = pending && pending.pending_question;
    /* 「是否在回答」用宽松判定，不用 looksLikeAnswer（它对「是 34级 35% 没有 没有」返回 false，是四次正则修复都漏掉的根因）：
       有 pending 一定是回答；无 pending 时，短句 + 含极性词 / 数字 / 年级词 / 选项关键词也算 */
    const SHORT_ANSWER = /(是|对|没有|没|无|不|否|嗯|ok|好)|(大[一二三四五六]|[1-6]\s*级|年级)|\d+(\.\d+)?\s*[%％]?|奖|挂科|困难|认定|证明|外院|航空/;
    const REQUEST = /[？?]|怎么|如何|什么|哪些|能不能|可不可以|可以吗|吗[。!！]?$|我想|我要|我想问|请问|帮我|看看|看一下|查一下|了解一下|申请一下/;
    const isAnswer = (Boolean(pendingQ) && last.length <= 60 && !asksScholarshipRule(last) && !/帮我|看看|请问|我想申请/.test(last)) || (last.length <= 30 && SHORT_ANSWER.test(last) && !REQUEST.test(last));
    const bound = new Set(memory.Rule.serviceIds());
    const ordered = domains.filter((d) => d.serviceIds.some((id) => bound.has(id)));
    const domain = ordered.find((d) => d.serviceIds.includes(serviceId)) || ordered.find((d) => d.serviceIds.includes((pending && (pending.service_id || pending.serviceId)) || '')) || null;
    if (!domain) return null;
    const binding = memory.Rule.get(domain.serviceIds.includes(serviceId) ? serviceId : domain.serviceIds[0]);
    if (!binding || !binding.pack) return null;
    const known = factsFromMessages(messages);
    let missing = [];
    try { missing = ((NW.evaluate(binding.pack, Object.assign({}, known)) || {}).missing_facts || []).map((m) => m.subject); } catch (e) { missing = []; }
    /* 引擎缺项之外，domain 定义的全部问项里凡档案无值的也纳入槽位：
       用户常一口气答完所有问题（「是 大三 35% 没有 没有」），只给缺项会让多余答案无处安放 */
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
    const allSubjects = Object.keys(domain.options || {});
    const pendingSubject = pendingQ && pendingQ.subject;
    const isBoolSlot = (x) => slotType(x, (domain.options || {})[x] || []) === 'bool';
    /* 布尔类槽位（突出表现 / 困难认定 / 转专业…）只在它正是上一轮追问项时才交给模型：
       用户没被问到就不会答，主动列出只会诱使模型把裸极性词硬塞进去（「没有」→ 没有突出表现 → 误判不合格） */
    const unknown = allSubjects.filter((x) => (known[x] === undefined || known[x] === null || known[x] === '') && (!isBoolSlot(x) || x === pendingSubject));
    if (!known.college && binding.pack.scope && binding.pack.scope.college) missing.unshift('college');
    const missingSlots = missing.filter((x) => !isBoolSlot(x) || x === pendingSubject);
    /* 槽位顺序 = 上一轮正在问的排第一，然后引擎缺项，再其余未答问项；极性词按这个顺序分配 */
    /* 用户习惯的回答顺序：学院 → 年级 → 排名 → 挂科 → 奖学金 → 各布尔项；无明确归属的数字 / 极性词由模型按此顺序分配 */
    const PREFERRED = ['college', 'grade_year', 'academic_rank_percentile', 'failed_courses_count', 'other_scholarship', 'has_exceptional_evidence', 'family_financial_hardship', 'is_transfer_student'];
    const rank = (x) => { const i = PREFERRED.indexOf(x); return i < 0 ? 99 : i; };
    const rest = missingSlots.concat(unknown).filter((x, i, a) => x && a.indexOf(x) === i).sort((a, b) => rank(a) - rank(b));
    const order = [pendingQ && pendingQ.subject].concat(rest).filter((x, i, a) => x && a.indexOf(x) === i);
    const mkSlot = (subject) => { const opts = (domain.options && domain.options[subject]) || []; return { subject, question: SUBJECT_LABEL[subject] || subject, type: slotType(subject, opts), options: opts }; };
    const slots = order.map(mkSlot);
    /* 校验用全集：模型若给「档案里已有值」的槽位填了新值（用户改口，如 15% → 35%），也要允许并通过校验 */
    const allSlots = allSubjects.map(mkSlot);
    const recent = (messages || []).filter((m) => m && m.role === 'assistant').slice(-1).map((m) => String(m.content || '').split('\n').filter((l) => /[？?]/.test(l)).slice(-3).join(' / '));
    const t0 = Date.now();
    const r = await llm.extractAnswerSlots({ slots, text: last, recent, model });
    const { facts, unparsed } = validateSlots(r, allSlots, binding.pack, last, pendingQ && pendingQ.subject);
    return { facts, unparsed, via: 'llm', model: r.model, latency_ms: Date.now() - t0 };
  }

  /* 模型输出合法性校验：槽位不存在 / 类型不对 / 超范围的一律丢弃，不让幻觉进 facts */
  /* 片段 → 值 的确定性规范化。极性词按槽位类型映射（与正则兜底 answer.js 共用同一张表，行为一致） */
  const squash = (x) => String(x || '').normalize('NFKC').replace(/[\s，,。.;；、!！?？'"']/g, '');
  const POS = /^(是|对|是的|对的|没错|嗯|有|已|通过|过了|算|好|ok|OK)$/;
  const NEG = /^(没有|没|无|不是|否|不|没得|木有|未|no|No|NO|none)$/;
  const NEG_PREFIX = /^(没有|没|无|不|未|木有)/;
  const YES_PREFIX = /^(是|对|有|已)/;
  const slotValue = (slot, span) => {
    const t = squash(span);
    if (!t) return undefined;
    if (slot.subject === 'college') {
      if (/不是外院|不是其他学院|非外院|就是航空|本院|航空/.test(t)) return 'AERO';
      if (/其他学院|外院|非航空/.test(t)) return '其他学院';
      if (POS.test(t) || YES_PREFIX.test(t)) return 'AERO';
      if (NEG.test(t) || NEG_PREFIX.test(t)) return '其他学院';
      return undefined;
    }
    if (slot.type === 'year') return numberFor('grade_year', t);
    if (slot.type === 'percent') {
      const n = numberFor('academic_rank_percentile', t);
      if (n !== undefined) return n;
      const m = t.match(/(\d+(?:\.\d+)?)\s*[%％]/) || t.match(/(?:前|排名|名次|约|top)?(\d+(?:\.\d+)?)(?!.*\d)/);   /* 「排名35」「前8」「约12.5」 */
      if (m) { const v = Number(m[1]); if (v >= 0 && v <= 100) return v; }
      return undefined;
    }
    if (slot.type === 'number') {
      const n = numberFor(slot.subject, t) ?? (/^\d/.test(t) ? Number(t.match(/^\d{1,2}/)[0]) : undefined);
      if (n !== undefined) return n;
      if (NEG.test(t) || NEG_PREFIX.test(t)) return 0;               /* 「没挂」「没有」→ 0 门 */
      if (POS.test(t)) return 1;                                       /* 「有」→ 至少 1 门 */
      return undefined;
    }
    if (slot.type === 'bool') {
      const map = POLARITY_VALUES[slot.subject];
      if (POS.test(t) || YES_PREFIX.test(t)) return map ? map.yes : true;
      if (NEG.test(t) || NEG_PREFIX.test(t)) return map ? map.no : false;
      return undefined;
    }
    /* 选项类：先按 label / value 命中，再按否定词命中「没有…」类选项 */
    const opts = slot.options || [];
    const hit = opts.find((o) => { const lab = squash(typeof o === 'string' ? o : o && o.label); const val = typeof o === 'object' && o ? o.value : undefined; return (lab && (t === lab || t.includes(lab) || lab.includes(t))) || (val !== undefined && String(val) === t); });
    if (hit) return typeof hit === 'string' ? hit : (hit.value !== undefined ? hit.value : hit.label);
    if (NEG.test(t) || NEG_PREFIX.test(t)) {
      const none = opts.find((o) => /没有|无|都没/.test(squash(typeof o === 'string' ? o : o && o.label)));
      if (none) return typeof none === 'object' && none && none.value !== undefined ? none.value : (none && none.label);
    }
    if (POS.test(t)) {
      const yes = opts.find((o) => /有|已获得|获得过/.test(squash(typeof o === 'string' ? o : o && o.label)) && !/没有/.test(squash(typeof o === 'string' ? o : o && o.label)));
      if (yes) return typeof yes === 'object' && yes && yes.value !== undefined ? yes.value : (yes && yes.label);
    }
    return undefined;
  };

  /* 模型 assignments → 合法 facts。每个片段必须在原话中真实出现，且位置互不重叠（一个「是」只能用一次） */
  function validateSlots(result, slots, pack, text = '', pending = null) {
    const bySlot = new Map(slots.map((s) => [s.subject, s]));
    const assignments = Array.isArray(result && result.assignments) ? result.assignments : [];
    const sq = squash(text);
    const consumed = [];                                           /* 已占用的 [start,end) 区间 */
    const overlaps = (a, b) => consumed.some(([x, y]) => a < y && x < b);
    const out = {}; const used = new Set(); const polarityAssigned = []; const unparsed = Array.isArray(result && result.unparsed) ? result.unparsed.slice() : [];
    for (const a of assignments) {
      if (!a || typeof a.span !== 'string') continue;
      if (!a.slot) { if (a.span.trim()) unparsed.push(a.span); continue; }
      const slot = bySlot.get(a.slot);
      if (!slot || used.has(a.slot)) continue;
      const sp = squash(a.span); if (!sp) continue;
      let pos = sq.indexOf(sp);
      let placed = false;
      while (pos !== -1) { if (!overlaps(pos, pos + sp.length)) { placed = true; break; } pos = sq.indexOf(sp, pos + 1); }
      if (!placed) continue;                                       /* 片段不在原话 / 已被别的槽位占用 */
      const value = slotValue(slot, sp);
      if (value === undefined) { unparsed.push(a.span); continue; }
      consumed.push([pos, pos + sp.length]);
      out[a.slot] = value; used.add(a.slot);
      if (POS.test(sp) || NEG.test(sp)) polarityAssigned.push({ slot: a.slot, span: sp, pos, len: sp.length });   /* 裸极性词归的槽位，供 pending 补漏时转移 */
    }
    /* pending 补漏：上一轮正在问的槽位模型没填 / 填反了，而原话里有独立的裸极性词（按空白切分后整段就是「是」「没有」这类）→ 它就是对这一问的回答。
       只认独立 token，避免「够不够格」「没挂」这种带内容的词被当成裸极性词 */
    if (pending && bySlot.has(pending)) {
      const bare = (w) => POS.test(w) || NEG.test(w);
      const freeTok = String(text).normalize('NFKC').split(/[\s，,。.;；、!！?？'"']+/).map((x) => x.trim()).filter(Boolean)
        .find((w) => bare(w) && (() => { const p = sq.indexOf(squash(w)); let q = p; while (q !== -1 && overlaps(q, q + squash(w).length)) q = sq.indexOf(squash(w), q + 1); return q !== -1; })());
      if (!(pending in out)) {
        const sp = freeTok ? squash(freeTok) : ''; let q = sp ? sq.indexOf(sp) : -1; while (q !== -1 && overlaps(q, q + sp.length)) q = sq.indexOf(sp, q + 1);
        const v = freeTok ? slotValue(bySlot.get(pending), freeTok) : undefined;
        if (q !== -1 && v !== undefined) { out[pending] = v; consumed.push([q, q + sp.length]); }
        else {
          /* 没有免费的裸极性词，但有裸极性词被分给了别的槽位 → Agent 刚问的是 pending，它更可能是在答 pending，转移 */
          const moved = (pending === 'college' ? polarityAssigned.find((x) => x.slot !== pending && POS.test(x.span)) : null) || polarityAssigned.find((x) => x.slot !== pending);
          if (moved) { const v2 = slotValue(bySlot.get(pending), moved.span); if (v2 !== undefined) { delete out[moved.slot]; out[pending] = v2; } }
        }
      } else if (pending === 'college' && out.college === '其他学院') {
        /* 学院被填成「其他学院」，但原话里有裸肯定词被分给了别的槽位 → 用户更可能是在肯定学院，交换 */
        const yes = polarityAssigned.find((x) => x.slot !== 'college' && POS.test(x.span));
        if (yes) { delete out[yes.slot]; out.college = (pack.scope || {}).college || '航空航天学院'; }
      }
    }
    if (out.college === 'AERO') out.college = (pack.scope || {}).college || '航空航天学院';
    return { facts: out, unparsed: [...new Set(unparsed)] };
  }

  const SUBJECT_LABEL = { college: '学院', grade_year: '年级', academic_rank_percentile: '专业排名', failed_courses_count: '不及格科目', family_financial_hardship: '困难认定', other_scholarship: '其他奖学金', has_exceptional_evidence: '突出表现证明' };

  /* messages：判定意图用（用户原话）；factMessages：抽事实用（原话 + 附件正文），缺省同 messages */
  function route({ messages, serviceId = '', userCollege = '', userId = '', factMessages, llmFacts = null }) {
    const userMessages = budgetMessages((messages || []).filter((m) => m && m.role === 'user').map((m) => String(m.content || '')));
    const factTexts = budgetMessages((factMessages || messages).filter((m) => m && m.role === 'user').map((m) => String(m.content || '')));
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
    /* 追问状态只在这一段对话里有效：新开对话（历史里没有 assistant）不继承上一个会话的待答项 */
    const hasAssistant = (messages || []).some((m) => m && m.role === 'assistant');
    const pending = hasAssistant ? memory.Session.pendingFor(userId, serviceId) : null;
    const pendingQ = pending && pending.pending_question;
    const pendingService = (pending && (pending.service_id || pending.serviceId)) || '';
    const isAnswer = Boolean(pendingQ) && text.length <= 60 && !asksScholarshipRule(last);
    if (!isAnswer && asksScholarshipRule(last)) return { ...base, kind: 'legacy', reason: 'rule_question' };
    /* 跨事项通用：问「有哪些 / 要什么材料 / 什么时候截止」是知识问题，直接答，不要反过来索要个人事实 */
    const RULE_ASK = /哪些|什么|怎么|如何|多少|几项|什么时候|何时|截止|材料|清单|流程|标准|要求|条件/;
    if (!isAnswer && RULE_ASK.test(text) && !PERSONAL.test(text)) {
      const d = live.find((x) => x.serviceIds.includes(serviceId)) || live[0];
      return { ...base, kind: 'legacy', service_id: serviceId || (d && d.serviceIds[0]) || '', reason: 'rule_question' };
    }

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
      /* 已经站在某个服务页上，只是这句话没说出具体事实（如「奖学金我能申请哪一项」）：
         仍按该服务走资格预检，把缺的事实逐项问出来，而不是退回旧问答 */
      /* 问「有哪些竞赛 / 要什么材料 / 什么时候截止」这类规则问题，直接答，不该反过来要个人事实 */
      const asksRule = /哪些|什么|怎么|如何|多少|几项|什么时候|何时|截止|材料|清单|流程|标准|要求|条件/.test(text) && !PERSONAL.test(text);
      if (ctxDomain && !asksRule) {
        picked = { domain: ctxDomain, chain: { previous: { serviceId: serviceId, facts: {}, evidence: {} }, evidence: {} }, sid: serviceId, ambiguous: false };
      } else {
        const domain = ordered[0];
        return { ...base, kind: 'legacy', service_id: domain.serviceIds.includes(serviceId) ? serviceId : domain.serviceIds[0], reason: 'no_intent' };
      }
    }
    const { domain, chain } = picked;
    /* 规则型提问（哪些竞赛 / 加多少分 / 什么标准）永远走规则问答。
       原先只有「没匹配到任何意图」时才检查，一旦意图被判成 eligibility，就会被直接拖进资格预检：
       问「保研可以参考哪些竞赛」却收到「待补充信息，请先回答追问」，追问的还是「你是不是航院本科生」。 */
    if (RULE_ASK.test(text) && !PERSONAL.test(text)) {
      const sid = picked.sid || serviceId || (domain.serviceIds && domain.serviceIds[0]) || '';
      return { ...base, kind: 'legacy', service_id: sid, reason: 'rule_question' };
    }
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
      const profileFacts = factsFromMessages(factMessages || messages);
      /* 模型槽位抽取（主路径）：facts 已校验合法，直接写入；本轮原话覆盖档案旧值 */
      if (llmFacts && Object.keys(llmFacts.facts || {}).length) {
        for (const [subject, value] of Object.entries(llmFacts.facts)) {
          r.facts[subject] = value;
          chain.evidence[subject] = String(last).slice(0, 60);
        }
        factsBefore = factsBeforeTurn(messages);
        const added = Object.entries(llmFacts.facts).map(([subject, value]) => ({ subject, value, via: 'llm' }));
        if (added.length) answerNote = describeAnswers(added, domain.options || {}, (pack.scope || {}).college || '航空航天学院');
        if ((llmFacts.unparsed || []).length) answerNote += (answerNote ? ' ' : '') + '没听懂：「' + llmFacts.unparsed.join('」「') + '」，请换个说法或点击选项。';
        answerOptions = domain.options || {};
      } else {
      /* 正则兜底（模型不可用 / 没抽出东西）。合并跳过 null：否则本轮空值会冲掉档案里已确认的事实 */
      const known = Object.assign({}, profileFacts);
      for (const [k, v] of Object.entries(r.facts || {})) if (v !== null && v !== undefined) known[k] = v;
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
      factsBefore = factsBeforeTurn(messages);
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
