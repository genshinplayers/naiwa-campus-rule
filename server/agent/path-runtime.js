/* 路径运行时：LLM1 选路径 → 路径执行器出 AnswerBrief → LLM2 写话 → Verifier 守底线。
 * 只接管「非资格判定」的问题；资格判定仍交回已经上线的五态主链（delegates: 'eligibility'）。
 * 任何一步失败都逐级降级，绝不把「请先回答追问」当成兜底话术抛给用户。
 */
import { createPathRegistry } from './paths/index.js';
import { routeWithLLM } from './route-envelope.js';
import { compose, recompose } from './composer.js';
import { webSearch } from './websearch.js';
import { wantsWeb } from './web-need.js';
import { hitPath } from './stats.js';
import { matchL3 } from './runway.js';
import { verifyBriefReply } from './brief-verify.js';
import { renderBriefFallback, makeBrief } from './brief.js';
import { expandAliases } from './paths/_shared.js';
import { createHash } from 'node:crypto';
// 前端仅发送最近12条消息；保留4条用户消息的指纹，使窗口滑动后仍能连续匹配。
const historyKey = messages => createHash('sha256').update(JSON.stringify(messages.slice(-4))).digest('hex');

/* 首页提问没有服务上下文时，按原话里的奖项名定位服务 */
const SERVICE_HINTS = [
  { test: /国家励志|国励|励志奖/, id: 'inspirational-scholarship' },
  { test: /国家奖学金|国奖(?!励)/, id: 'national-scholarship' },
  { test: /保研|推免|推荐免试/, id: 'graduate-recommendation' },
  { test: /综测|综合素质测评|综合测评/, id: 'comprehensive-assessment' },
  { test: /优秀学生奖/, id: 'excellent-student-scholarship' },
  { test: /助学金|困难认定/, id: 'financial-aid' },
  { test: /转专业/, id: 'transfer-major' },
  { test: /学分认定/, id: 'credit-transfer' }
];
/* 什么时候值得上网：问的是「最新/截止/公布」这类时效信息，或条款只召回 0–1 条 */
function wantsWebNow(text, brief) {
  if (String(process.env.WEB_SEARCH || '1') === '0') return false;
  const citations = brief && Array.isArray(brief.citations) ? brief.citations.length : undefined;
  return wantsWeb(text, { citations }).need;
}

/* 把抓到的官网线索直接补在回答后面，不指望模型主动转述。
 * 实测：compose 的提示词把 web_notes 定位成「只是线索」，小模型经常整段忽略，
 * 结果联网跑了三秒、回答里一个字的痕迹都没有，用户自然觉得没联网。 */
function withWebNotes(reply, notes) {
  const list = (notes || []).filter((n) => n && n.title).slice(0, 3);
  if (!list.length) return reply;
  const body = String(reply || '').trimEnd();
  /* 模型已经写了标题就不重复 */
  if (body.includes(String(list[0].title).slice(0, 10))) return reply;
  const lines = list.map((n, i) => (i + 1) + '. 《' + String(n.title).slice(0, 42) + '》' + (n.site ? ' — ' + n.site : '')).join('\n');
  return body + '\n\n官网最近的相关文件（线索，非条款依据）：\n' + lines;
}

function inferService(text, services) {
  const t = String(text || '');
  const hit = SERVICE_HINTS.find((h) => h.test.test(t));
  if (!hit) return '';
  return (services || []).some((s) => s.id === hit.id) ? hit.id : '';
}

const ctxServiceName = (services, id) => ((services || []).find((s) => s.id === id) || {}).name || '';
const ctxServiceIdOf = (envelope, serviceId) => (envelope && envelope.service_id) || serviceId || '';
const PERSONAL = /(?:我|本人).{0,12}(?:能|可|符合|有资格|申请|参评|申报|评上|拿到)|(?:还能|还可以|是否可以|能否|可以|能不能|可不可以).{0,6}(?:申请|申报|参评|评上)|预检|帮我判断|帮我看看|帮我核对|我符合|我有资格|我够不够|够不够格/;
const RULE_ASK = /哪些|什么|怎么|如何|多少|几项|什么时候|何时|截止|材料|清单|流程|标准|要求|条件|区别|哪个/;
const OUT_OF_SCOPE = /报销|发票|经费|差旅|宿舍|住宿|医保|社保|户口|档案|心理|退学|休学|转学|停车|门禁|快递/;
const CHITCHAT = /^(你好|您好|hi|hello|哈喽|在吗|早|晚上好|谢谢|多谢|嗯嗯|好的)/i;
const POLARITY_ONLY = /^\s*(是|对|是的|对的|没错|嗯|有|没有|没|无|不是|否|不|ok|OK)[。！!，,\s]*$/;

/* LLM1 不可用时的确定性判路：只用来保证「模型挂了系统还能答」，不用来抢模型的活 */
export function heuristicPath(text, { hasPending = false } = {}) {
  const t = String(text || '').normalize('NFKC').trim();
  if (!t) return 'out_of_scope';
  /* 寒暄先判：否则待答状态下「你好」只有两个字，会被算成在回答上一问 */
  if (CHITCHAT.test(t)) return 'chitchat';
  if (/推免|保研/.test(t) && /综合.*(?:成绩|排名)|总成绩|82\s*[%％]|学业成绩/.test(t) && /算|多少|几分|82\s*[%％]/.test(t)) return 'recommendation_score';
  /* 明确不属于本资料库的事项，直接判范围外，别让检索去别的文件里硬凑依据 */
  /* 跑道 L3：清单维护在 runway.js，改清单不用改这里 */
  if (matchL3(t)) return 'out_of_scope';
  /* 待答状态下，只有「纯极性词」或「短且不像新问题」才算回答；
     「国家奖学金什么时候截止」只有 11 个字，但它含疑问词，是新问题，不能被当成答上一问 */
  if (/不对|说错|改成|其实是|不是这样|纠正/.test(t)) return 'correction';
  if (hasPending && (POLARITY_ONLY.test(t) || (t.length <= 12 && !RULE_ASK.test(t) && !PERSONAL.test(t) && !CHITCHAT.test(t)))) return 'followup_answer';
  if (/^(你好|您好|hi|hello|在吗|哈喽)/i.test(t) || t.length <= 4 && /^(嗯|哦|好的)$/.test(t)) return 'chitchat';
  if (/(?:能申|能否申|可以申|能不能申).{0,12}(?:国奖|国励|奖学金|保研|推免)/.test(t)) return 'eligibility_precheck';
  if (PERSONAL.test(t) && !/要交什么|什么材料|哪些材料|什么时候|截止/.test(t)) return 'eligibility_precheck';
  if (/加多少分|几分|算几分|多少分|加分多少|计入多少/.test(t)) return 'score_calculation';
  if (/材料|要交什么|准备什么|表格|证明/.test(t)) return 'material_checklist';
  if (/截止|什么时候交|几号|时间|期限|开放/.test(t)) return 'deadline_window';
  if (/区别|哪个好|哪个更|对比|有什么不同/.test(t)) return 'comparison';
  if (PERSONAL.test(t)) return 'eligibility_precheck';
  if (RULE_ASK.test(t)) return 'rule_lookup';
  return 'rule_lookup';
}

export function createPathRuntime({ root = '', services = [], memory, log = console, enabled = true }) {
  let registryPromise = null;
  const registry = async () => {
    if (!registryPromise) registryPromise = createPathRegistry({ log });
    return registryPromise;
  };

  const publishedPacks = () => {
    const out = [];
    for (const id of memory.Rule.serviceIds()) {
      const b = memory.Rule.get(id);
      /* 绑定服务才是权威：pack 自带的 service_id 是建包时的归属（可能指向别的服务），
         直接 assign 会被它覆盖，导致「已发布却仍报未入库」 */
      if (b && b.pack) out.push(Object.assign({}, b.pack, { service_id: id }));
    }
    return out;
  };

  /* 返回 { handled:true, reply, agent } | { delegate:true, envelope } | { handled:false, reason } */
  async function route({ messages = [], serviceId = '', user = {}, model = '', onStep, persist }) {
    if (!enabled) return { handled: false, reason: 'path_router_off' };
    const reg = await registry();
    if (!reg.paths.length) return { handled: false, reason: 'no_paths_registered' };

    const emit = (ev) => { if (typeof onStep === 'function') { try { onStep(ev); } catch (e) { /* 进度回调失败不影响主流程 */ } } };
    const userMessages = messages.filter((m) => m && m.role === 'user').map((m) => String(m.content || ''));
    const text = (userMessages.at(-1) || '').normalize('NFKC').trim();
    if (!text) return { handled: false, reason: 'empty' };

    /* 上一轮在追问 → 这是回答。关键：回到「提问的那条路径」，而不是一律交回资格预检。 */
    const hasAssistant=messages.some(m=>m?.role==='assistant');
    const candidate = hasAssistant ? memory.Session.pendingFor(user.id, serviceId) : null;
    const priorKey=historyKey(userMessages.slice(0,-1));
    const pending = candidate?.path_history && candidate.path_history !== priorKey ? null : candidate;
    const pendingQ = pending && pending.pending_question;
    const pendingPath = (pending && pending.path_id) || '';
    /* 待答状态很容易误吞下一句新话：「你好」只有两个字，会被当成在答上一问，然后被拖进资格预检。 */
        /* 只有「回答型」短句才接到上一轮追问上；「ACM 能加多少分」这种带疑问词的新问题是新一轮提问 */
    const askLike = /多少|怎么|如何|什么|哪|几级|几分|吗|呢/.test(text);
    const changedService=inferService(text,services);
    const sameService=!changedService || changedService===(pending?.service_id || serviceId);
    if (pendingQ && sameService && !/不对|说错|改成|改为|其实是|纠正/.test(text) && !askLike && text.length <= 60 && !RULE_ASK.test(text) && !PERSONAL.test(text.replace(/^我/, '')) && !CHITCHAT.test(text) && !/[？?]$/.test(text)) {
      /* 非资格类路径追问的（如分值计算问「哪一级」），把上一轮问题与本轮回答拼起来，仍走原路径 */
      if (pendingPath && !/^(eligibility_precheck|followup_answer|correction)$/.test(pendingPath)) {
        const prevUser = (pending.path_context || userMessages.slice(0, -1).at(-1) || '').trim();
        const scoreLabel = pendingPath === 'recommendation_score' && /^\d+(?:\.\d+)?\s*分?$/.test(text)
          ? ({academic_score:'学业成绩',assessment_score:'考核总分'}[pendingQ.subject] || '') : '';
        const answer = scoreLabel ? scoreLabel + text.replace(/分?$/, '分') : text;
        const merged = (prevUser + ' ' + answer).trim().slice(-400);
        const forced = Object.assign({}, pending, { _merged: merged });
        if (forced.pending_question) forced.pending_question = pendingQ;
        /* 落到下面的正常流程，但文本和路径都锁死 */
        var forcedPath = pendingPath;
        var forcedText = merged;
        var forcedService = pending.service_id || serviceId;
      } else {
        return { delegate: true, envelope: { path_id: 'followup_answer', via: 'pending', confidence: 1 } };
      }
    }

    // 纠正只续接当前对话实际出现过的计算，不从账号的其他会话借用数值。
    if (!forcedPath && hasAssistant && /不对|说错|改成|改为|其实是|纠正/.test(text)
      && /学业成绩|考核总分|考核成绩/.test(text) && (!changedService || changedService === 'graduate-recommendation')) {
      const relevant = userMessages.slice(0,-1);
      const start = relevant.findLastIndex(t => /推免|保研/.test(t));
      const previous = memory.Session.get(user.id,'graduate-recommendation');
      const continuous = previous?.path_id === 'recommendation_score' && previous.path_history === priorKey;
      if ((continuous || start >= 0 && heuristicPath(relevant[start]) === 'recommendation_score')
        && !relevant.slice(start+1).some(t => inferService(t,services) && inferService(t,services) !== 'graduate-recommendation')) {
        forcedPath = 'recommendation_score';
        forcedService = 'graduate-recommendation';
        forcedText = ((continuous ? previous.path_context : relevant.slice(start).join(' ')) + ' ' + text).slice(-400);
      }
    }
    if (!forcedPath && hasAssistant && /不对|说错|改成|改为|其实是|纠正/.test(text) && /\d+\s*(?:小时|工时)/.test(text)) {
      const previous=memory.Session.get(user.id,'comprehensive-assessment');
      if (previous?.path_id==='score_calculation' && previous.path_history===priorKey && /志愿/.test(previous.path_context)
        && (!changedService || changedService==='comprehensive-assessment')) {
        forcedPath='score_calculation';
        forcedService='comprehensive-assessment';
        forcedText=previous.path_context.replace(/\d+(?:\.\d+)?\s*(?:小时|工时)/g,'')+' '+text;
        serviceId='comprehensive-assessment';
      }
    }
    const serviceName = (services.find((s) => s.id === serviceId) || {}).name || '';
    const recent = messages.slice(-6).map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 200) }));

    let envelope;
    const t0 = Date.now();
    const qText = typeof forcedText !== 'undefined' ? forcedText : text;
    /* 已锁定路径（上一轮就是这条路径在追问）：不再花一次 LLM1，直接续跑 */
    if (typeof forcedPath !== 'undefined' && forcedPath) {
      envelope = { path_id: forcedPath, confidence: 1, via: 'pending', reason: '接着上一轮的追问', entities: {}, facts: [], keywords: [], search_query: qText, service_id: serviceId };
    } else {
      if (CHITCHAT.test(qText) || OUT_OF_SCOPE.test(qText)) {
        envelope = { path_id: heuristicPath(qText, { hasPending: Boolean(pendingQ) }), confidence: 0.85, via: 'rule', reason: '寒暄或超出范围', entities: {}, facts: [], keywords: [], search_query: qText, service_id: serviceId };
      } else {
        /* 先让 LLM1 判，别拿关键词代替判断。
           「保研竞赛加分的上限是多少分」和「我拿了 X 一等奖能加多少分」都带「加多少分」，
           但一个问规则、一个问个案，关键词分不开，模型分得开。 */
        try {
          envelope = await routeWithLLM({ text: qText, recent, registry: reg, services, serviceId, serviceName, model: model || process.env.LLM1_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash' });
        } catch (e) {
          envelope = { path_id: heuristicPath(qText, { hasPending: Boolean(pendingQ) }), confidence: 0.5, via: 'heuristic', reason: String(e.message || '').slice(0, 60), entities: {}, facts: [], keywords: [], search_query: qText, service_id: serviceId };
        }
        /* 后置兜底（不是前置拦截）：只有模型把「已拿到的具体奖项 + 问加分」判成资格预检时才纠正 */
        if (envelope.path_id === 'eligibility_precheck'
          && /加.{0,2}分|几分|计几分/.test(qText)
          && /一等奖|二等奖|三等奖|一等|二等|三等|获奖|拿了|获得|拿到/.test(qText)
          && !/能不能|是否有资格|够不够|什么条件|符合什么/.test(qText)) {
          envelope = Object.assign({}, envelope, { path_id: 'score_calculation', via: 'llm+fix', confidence: Math.max(envelope.confidence || 0, 0.8), reason: '已说明具体奖项在问加分' });
        }
        /* 同理：问「两个奖学金能不能同时拿」是兼得规则，不是个人资格预检 */
        if (envelope.path_id === 'eligibility_precheck'
          && /同时(拿|获得|申请|参评|兼得)|能不能同时|可以同时|兼得|冲突|互斥/.test(qText)
          && /国家奖学金|国奖|国家励志|国励|校级奖学金|校奖|优秀学生奖学金|院级奖学金/.test(qText)) {
          envelope = Object.assign({}, envelope, { path_id: 'rule_lookup', via: 'llm+fix', confidence: Math.max(envelope.confidence || 0, 0.8), reason: '问的是两项奖学金的兼得规则' });
        }
      }
    }
    if (heuristicPath(qText) === 'recommendation_score' && reg.get('recommendation_score')) {
      envelope = {...envelope,path_id:'recommendation_score',service_id:'graduate-recommendation',reason:'明确询问推免加权总成绩，转确定性公式路径'};
    }
    if (/志愿/.test(qText) && /\d+(?:\.\d+)?\s*(?:小时|工时)/.test(qText) && /多少分|几分|算分|加分|计分|基础分|分.{0,3}多少/.test(qText)
      && !/专项|表彰|十佳|救灾|见义勇为/.test(qText) && (changedService || forcedService || serviceId)==='comprehensive-assessment') {
      envelope={...envelope,path_id:'score_calculation',service_id:'comprehensive-assessment',reason:'明确累计工时基础分计算，使用已发布分值路径'};
    }
    const routeMs = Date.now() - t0;
    emit({ type: 'step', step: { tool: 'path_route', label: '识别问题类型', stage: 'route', status: 'ok', why: envelope.via === 'llm' ? '模型判定' : '关键词兜底', summary: (reg.get(envelope.path_id) || {}).label + '｜置信 ' + envelope.confidence + '｜' + (envelope.reason || ''), latency_ms: routeMs } });

    const path = reg.get(envelope.path_id) || reg.get('rule_lookup');
    if (!path) return { handled: false, reason: 'path_missing' };

    /* 资格类路径交回主链：它需要跑规则包 + 五态引擎 + 追问状态机，这些已在 orchestrator 里验证过 */
    if (path.delegates === 'eligibility') return { delegate: true, envelope, path_id: path.id };

    const packs = publishedPacks();
    /* 首页提问没有 serviceId，全靠原话判断问的是哪一项，否则一律判成「未入库」 */
    const inferred = changedService || forcedService || serviceId || inferService(qText, services) || envelope.service_id || '';
    if (changedService || forcedPath) envelope = {...envelope,service_id:inferred};
    /* 只认当前服务自己的包。以前这里会退回 packs[0]，结果「问保研的竞赛」被拿国奖条款回答 */
    const pack = packs.find((p) => p.service_id === (envelope.service_id || inferred))
      || packs.find((p) => p.service_id === inferred)
      || null;

    const ctx = {
      text: qText,
      /* LLM1 解析出来的检索用词，路径里要真的用它去检索，否则等于白解析 */
      keywords: (envelope && Array.isArray(envelope.keywords)) ? envelope.keywords.slice(0, 12) : [],
      searchQuery: (envelope && envelope.search_query) || '',
      serviceId: (envelope.service_id || inferred || (pack && pack.service_id) || ''),
      userQuestion: qText,
      pack,
      packs,
      services,
      memory,
      user,
      expansions: expandAliases(text).concat(envelope.keywords || []),
      envelope,
      now: new Date()
    };

    /* 该服务没有已发布规则包：直接说没入库，不允许拿别的服务条款凑答案 */
    if (!pack) {
      const nm = serviceName || ctxServiceName(services, inferred) || '这项事项';
      const briefMissing = makeBrief({
        path_id: path.id, service_id: inferred, user_question: text,
        conclusion: null, citations: [], calculations: [],
        notes: '「' + nm + '」还没有发布规则包，资料库里没有可以核查的原文。',
        allowed_claims: ['说明「' + nm + '」尚未入库', '建议先问已经入库的国家奖学金、国家励志奖学金'],
        forbidden_claims: ['不得用其他奖项的条款回答本问题', '不得估算分值或条件'],
        style: '两句话：先说尚未入库，再说可以问哪些；不超过 70 字'
      });
      emit({ type: 'step', step: { tool: 'path_exec', label: '整理结论', stage: 'act', status: 'warn', why: '该服务没有已发布规则包', summary: '未入库，不出结论', latency_ms: 0 } });
      /* 没入库时更该看一眼官网：这是唯一可能帮到学生的线索 */
      if (root) {
        try {
          const wr = await Promise.race([
            webSearch(root, text, { k: 3 }),
            new Promise((res) => setTimeout(() => res({ items: [] }), 3000))
          ]);
          if (wr && wr.items && wr.items.length) {
            briefMissing.web_notes = wr.items;
            emit({ type: 'step', step: { tool: 'web_search', label: '查官网', stage: 'act', status: 'ok', why: '该事项未入库，查官网是否有相关通知', summary: '厦大官网索引命中 ' + wr.items.length + ' 条', latency_ms: 0 } });
          }
        } catch (e) {
          log.warn('[web] 未入库分支联网失败：' + (e && e.message));
        }
      }
      const composedM = await compose({ brief: briefMissing, pathMeta: path, model: model || process.env.LLM2_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash' });
      const verifyM = composedM ? verifyBriefReply({ reply: composedM.reply, brief: briefMissing }) : { ok: false, issues: [{ code: 'COMPOSE_FAILED', message: '模型未返回' }] };
      const replyM = withWebNotes(composedM && verifyM.ok ? composedM.reply : renderBriefFallback(briefMissing), briefMissing.web_notes);
      return {
        handled: true, reply: replyM,
        agent: {
          mode: 'path', path_id: path.id, path_label: path.label, service_id: briefMissing.service_id,
          conclusion: null, citations: [], calculations: [], missing_facts: [], ask: null,
          route: { via: envelope.via, confidence: envelope.confidence, reason: envelope.reason || '' },
          timings: { route_ms: routeMs, exec_ms: 0, compose_ms: 0 },
          verifier: { ok: composedM ? verifyM.ok : true, fallback_used: !composedM, issues: verifyM.issues.map((i) => i.code) }, engine: composedM && verifyM.ok ? 'llm2' : 'brief-template'
        }
      };
    }

    const t1 = Date.now();
    let brief = null;
    let briefErrors = [];
    try {
      const r = await reg.run(path.id, ctx);
      brief = r.brief; briefErrors = r.errors || [];
      if (!r.ok) log.warn('[paths] ' + path.id + ' brief 自检未过：' + briefErrors.join('；'));
    } catch (e) {
      log.error('[paths] ' + path.id + ' 执行异常：' + e.message);
    }
    const execMs = Date.now() - t1;
    emit({ type: 'step', step: { tool: 'path_exec', label: '整理结论', stage: 'act', status: 'ok', why: path.label + ' 路径执行', summary: '命中 ' + (brief ? brief.citations.length : 0) + ' 条条款' + (brief && brief.calculations.length ? '，计算 ' + brief.calculations.length + ' 项' : ''), latency_ms: execMs } });

    if (!brief) {
      /* 路径执行失败：退到 fallbackPath，再不行就交给旧规则问答链路 */
      const fb = path.fallbackPath && reg.get(path.fallbackPath);
      if (fb && !fb.delegates && fb.id !== path.id) {
        try { const r2 = await reg.run(fb.id, ctx); brief = r2.brief; } catch (e) { brief = null; }
      }
      if (!brief) return { handled: false, reason: 'path_failed:' + path.id };
    }

    /* 规则依据不够，或问题带时效（最新/截止/公布）：去厦大官网索引补一次线索。
       只当线索，不当条款依据；查不到不影响作答。 */
    let webNotes = [];
    const askText = String(text || ctx.userQuestion || ctx.text || '');
    if (root && wantsWebNow(askText, brief)) {
      const tw = Date.now();
      try {
        const wr = await Promise.race([
          webSearch(root, askText, { k: 3 }),
          new Promise((res) => setTimeout(() => res({ items: [] }), 3000))
        ]);
        webNotes = (wr && wr.items) || [];
        if (webNotes.length) {
          emit({ type: 'step', step: { tool: 'web_search', label: '查官网', stage: 'act', status: 'ok', why: '规则依据不足或涉及时效', summary: '厦大官网索引命中 ' + webNotes.length + ' 条', latency_ms: Date.now() - tw } });
        }
      } catch (e) {
        log.warn('[web] 联网补线索失败：' + (e && e.message));
      }
    }
    if (brief) brief.web_notes = webNotes;

    /* LLM2 写话 */
    const t2 = Date.now();
    /* 渲染默认用最便宜的 GLM-4-Flash：这段只做转述，强模型在这里只会拖到超时 */
    const composeModel = model || process.env.LLM2_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash';
    let composed = await compose({ brief, pathMeta: path, model: composeModel });
    let verify = composed ? verifyBriefReply({ reply: composed.reply, brief }) : { ok: false, issues: [{ code: 'COMPOSE_FAILED', message: '模型未返回' }] };
    let repaired = false;
    if (composed && !verify.ok) {
      repaired = true;
      const again = await recompose({ brief, pathMeta: path, model: composeModel, issues: verify.issues });
      if (again) {
        const v2 = verifyBriefReply({ reply: again.reply, brief });
        if (v2.ok) { composed = again; verify = v2; }
      }
    }
    const composeMs = Date.now() - t2;

    let reply;
    let engine = 'llm2';
    if (composed && verify.ok) reply = composed.reply;
    else { reply = renderBriefFallback(brief); engine = 'brief-template'; }
    reply = withWebNotes(reply, webNotes);

    emit({ type: 'step', step: { tool: 'compose_answer', label: '生成回答', stage: 'answer', status: verify.ok ? 'ok' : 'warn', why: verify.ok ? '复核通过' : '复核未过，改用条文排版', summary: (composed && composed.model ? composed.model : '本地排版') + (repaired ? '｜已重写一次' : ''), latency_ms: composeMs } });

    /* 追问项落进会话状态，下一轮才能被当成「回答」而不是新问题 */
    if (persist) {
      const completedScore=path.id==='recommendation_score' && Number.isFinite(brief.facts.academic_score) && Number.isFinite(brief.facts.assessment_score);
      const savedContext=completedScore?'推免总成绩怎么算？学业成绩'+brief.facts.academic_score+'分，考核总分'+brief.facts.assessment_score+'分':qText;
      try { persist(brief.service_id || ctx.serviceId, brief.next_question || null, path.id, savedContext, historyKey(userMessages)); } catch (e) { /* 落状态失败不阻塞回答 */ }
    }

    hitPath(path.id);
    return {
      handled: true,
      reply,
      agent: {
        mode: 'path',
        policy_notes:brief.notes,
        path_id: path.id,
        path_label: path.label,
        service_id: brief.service_id || ctx.serviceId,
        conclusion: brief.conclusion,
        citations: brief.citations,
        calculations: brief.calculations,
        missing_facts: brief.missing_facts,
        ask: brief.next_question,
        route: { via: envelope.via, confidence: envelope.confidence, reason: envelope.reason || '' },
        timings: { route_ms: routeMs, exec_ms: execMs, compose_ms: composeMs },
        verifier: { ok: composed ? verify.ok : true, repaired, fallback_used: !composed, issues: verify.issues.map((i) => i.code) },
        engine
      }
    };
  }

  return { route, registry, publishedPacks };
}
