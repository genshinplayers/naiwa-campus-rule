/* 路径运行时：LLM1 选路径 → 路径执行器出 AnswerBrief → LLM2 写话 → Verifier 守底线。
 * 只接管「非资格判定」的问题；资格判定仍交回已经上线的五态主链（delegates: 'eligibility'）。
 * 任何一步失败都逐级降级，绝不把「请先回答追问」当成兜底话术抛给用户。
 */
import { createPathRegistry } from './paths/index.js';
import { addMs, measure, note as noteMetric, bump } from './metrics.js';
import { routeWithLLM } from './route-envelope.js';
import { applyOverlays } from './route-overlay.js';
import { compose, composeStream, recompose, stripOpener } from './composer.js';
import { webSearch } from './websearch.js';
import { wantsWeb } from './web-need.js';
import { hitPath } from './stats.js';
import { matchL3 } from './runway.js';
import { verifyBriefReply, normalizeCitations } from './brief-verify.js';
import { renderBriefFallback, makeBrief, renderListReply } from './brief.js';
import { faithfulnessFallback } from './faithfulness.js';
import * as routeCache from './route-cache.js';
import { coveredBy, topFragments } from './library-index.js';
import { expandAliases, topClauses, themeCoverage, collectListing } from './paths/_shared.js';
import { explainCompetition, asksAboutContent, listByTopic } from './paths/competition-catalog.js';
import { replyAsPersona } from './persona-chat.js';
import * as webLookupPath from './paths/web-lookup.js';
import * as unsupportedPath from './paths/unsupported.js';
import { createHash } from 'node:crypto';
// 前端仅发送最近12条消息；保留4条用户消息的指纹，使窗口滑动后仍能连续匹配。
const historyKey = messages => createHash('sha256').update(JSON.stringify(messages.slice(-4))).digest('hex');

/* 首页提问没有服务上下文时，按原话里的奖项名定位服务。
 *
 * 顺序即优先级：越具体的说法越靠前。「优秀学生奖学金」和「优秀学生」是两个服务，
 * 前者归奖学金办法，后者归荣誉称号办法，判错就会拿错条款回答。
 * 这里只放高置信说法——「申诉」「处分」这类一词多义的故意不放，交给下面的跨包兜底，
 * 因为同一个「申诉」可能指评奖异议（荣誉称号办法第十三条），也可能指学籍处理。 */
const SERVICE_HINTS = [
  /* 更具体的写法放前面：find 取第一条命中，「国家助学金」不能被「助学金」那条吃掉 */
  { test: /临时困难补助|困难补助|急助金|爱心急救金|爱心急助金|受灾.{0,6}(?:补助|资助)/, id: 'relief-aid' },
  { test: /国家助学金/, id: 'national-grant' },
  { test: /助学贷款|生源地贷款|校园地贷款|贷款回执|高校确认|贴息|还款救助/, id: 'student-loan' },
  { test: /勤工助学|助学岗位|管理助理|助管|兼职辅导员/, id: 'work-study' },
  { test: /专项奖学金|燕宝|捐赠奖|社会奖助|企业奖学金/, id: 'special-scholarship' },
  { test: /违纪|处分|作弊|代考|开除学籍|留校察看|记过|严重警告/, id: 'discipline' },
  { test: /申诉/, id: 'appeal' },
  { test: /退宿|调宿|换宿舍|入住|宿舍|住宿/, id: 'dormitory' },
  { test: /校级奖学金|校奖|一等奖学金|二等奖学金|三等奖学金/, id: 'school-scholarship' },
  { test: /优秀毕业生|三好学生|优秀学生干部|优秀班干部|十佳|荣誉称号|评优/, id: 'honor-title' },
  { test: /优秀学生奖/, id: 'excellent-student-scholarship' },
  { test: /国家励志|国励|励志奖/, id: 'inspirational-scholarship' },
  { test: /国家奖学金|国奖(?!励)/, id: 'national-scholarship' },
  { test: /保研|推免|推荐免试/, id: 'graduate-recommendation' },
  { test: /综测|综合素质测评|综合测评|志愿|工时|社会实践/, id: 'comprehensive-assessment' },
  { test: /困难认定|困难生|家庭经济困难/, id: 'financial-aid' },
  { test: /转专业/, id: 'transfer-major' },
  { test: /缓考|重修|免修|补考/, id: 'exam-adjustment' },
  { test: /休学|退学|保留学籍|复学|转学|请假|学业年限/, id: 'transfer-major' },
  { test: /学分认定|学分转换|学分互认/, id: 'credit-transfer' }
];

/* 跨包兜底：问的事项没有专门的已发布办法，但条款可能躺在别的办法里。
 *
 * 典型：「志愿服务要多少小时」在综测细则第八条明写「满 20 小时起计」，
 * 但服务识别认不出「志愿」→ 没有服务 → 以前直接回「这项事项未入库」，
 * 而库里明明有原文。这不是资料缺，是路由没找到。
 *
 * 闸门放得很紧：单条条款的主题覆盖率必须 ≥ 0.25（默认），远高于 rule_lookup 的 0.10 提示线，
 * 宁可回「未入库」也不许把不相干的条款塞给学生。
 */
export function crossPackFallback(packs, question, keywords) {
  const q = [question].concat(Array.isArray(keywords) ? keywords : []).filter(Boolean).join(' ');
  const seenRule = new Set();
  const scored = [];
  for (const p of packs || []) {
    if (!p || !Array.isArray(p.clauses) || !p.clauses.length) continue;
    /* 同一份办法会绑多个服务（学籍规定同时供转专业/缓考用），只算一次 */
    const rid = p.rule_id || p.service_id;
    if (seenRule.has(rid)) continue;
    seenRule.add(rid);
    let hits = [];
    try { hits = topClauses(p, q, 3) || []; } catch { hits = []; }
    if (!hits.length) continue;
    let best = null;
    for (const c of hits) {
      const cov = themeCoverage(question, [c]);
      if (!best || cov > best.cov) best = { clause: c, cov };
    }
    if (!best) continue;
    scored.push({ pack: p, cov: best.cov, clause: best.clause, hits });
  }
  scored.sort((a, b) => b.cov - a.cov);
  const minCov = Number(process.env.NAIWA_CROSS_PACK_COVER || 0.25) || 0.25;
  const top = scored[0];
  if (!top || top.cov < minCov) return null;
  return top;
}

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

export function inferService(text, services) {
  const t = String(text || '');
  const hit = SERVICE_HINTS.find((h) => h.test.test(t));
  if (!hit) return '';
  return (services || []).some((s) => s.id === hit.id) ? hit.id : '';
}

const ctxServiceName = (services, id) => ((services || []).find((s) => s.id === id) || {}).name || '';
const ctxServiceIdOf = (envelope, serviceId) => (envelope && envelope.service_id) || serviceId || '';
/* 两类「不该走规则库」的显式请求。
 *
 * 为什么要单独截：这两种问法进规则库只会得到两类坏答案——
 * 要么拿别的条款硬凑（用户以为搜过了），要么回「资料库不覆盖」（用户以为系统坏了）。
 * 而它们的正确回答与条款无关，只与「能力边界」有关。 */
const WEB_ASK = /(?:上网|网上|联网|在线).{0,4}(?:搜|查|找|看)|帮我搜|搜一下|搜索一下|百度一下|谷歌一下|去搜|搜搜看/;
const UNSUPPORTED = /(?:调用|接入|对接|打通|连接|登录|登入|拉取|抓取|导入|同步).{0,10}(?:系统|接口|api|API|平台|后台|数据库|工具|插件|小程序)/;

/* 从「帮我上网搜一下 X」里剥出真正的查询词：
 * 指令词留在查询里，搜索引擎会把它当关键词，返回一堆「怎么搜索」的教程。 */
function stripWebCommand(text) {
  return String(text || '')
    .replace(/(?:帮我|麻烦|请|你)?(?:上网|网上|联网|在线)(?:去|帮我)?(?:搜|查|找|看)(?:一下|下)?/g, '')
    .replace(/^(?:帮我|麻烦|请|你)?(?:搜|查|找)(?:一下|下)?/g, '')
    .replace(/^(?:百度|谷歌|必应)(?:一下|下)?/g, '')
    .replace(/[，,。.！!？?]+$/g, '')
    .trim();
}

async function earlyIntercept({ qText, serviceId, services, model, root, emit }) {
  const uni = UNSUPPORTED.test(qText);
  const web = !uni && WEB_ASK.test(qText);
  if (!uni && !web) return null;

  const started = Date.now();
  let brief;
  let pathMeta;

  if (uni) {
    brief = await unsupportedPath.run({ text: qText, serviceId });
    pathMeta = unsupportedPath.meta;
  } else {
    const q = stripWebCommand(qText) || qText;
    emit({ type: 'step', step: { tool: 'web_search', label: '联网搜索', stage: 'act', status: 'running', why: '用户明确要求上网查', summary: '搜「' + q.slice(0, 24) + '」', latency_ms: 0 } });
    let wr = { items: [] };
    try {
      wr = await Promise.race([
        webSearch(root, q, { k: 4, prefer: 'remote' }),
        new Promise((res) => setTimeout(() => res({ items: [], note: '搜索超时' }), 5000))
      ]);
    } catch (e) {
      wr = { items: [], note: String((e && e.message) || '搜索失败') };
    }
    const n = (wr.items || []).length;
    emit({ type: 'step', step: { tool: 'web_search', label: '联网搜索', stage: 'act', status: n ? 'ok' : 'warn', why: wr.note || '站外搜索', summary: n + ' 条线索', latency_ms: Date.now() - started } });
    brief = await webLookupPath.run({ text: q, serviceId, webResult: wr });
    pathMeta = webLookupPath.meta;
  }

  let reply = '';
  let verified = { ok: true, issues: [] };
  try {
    const c = await compose({ brief, pathMeta, model: model || process.env.LLM2_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash' });
    if (c && c.reply) {
      reply = normalizeCitations(c.reply);
      verified = verifyBriefReply({ reply, brief });
    }
  } catch (e) { reply = ''; }
  if (!reply || !verified.ok) {
    reply = renderBriefFallback(brief);
    verified = { ok: false, issues: verified.issues || [] };
  }

  return {
    handled: true,
    reply,
    agent: {
      mode: 'path', path_id: brief.path_id, path_label: pathMeta.label, service_id: brief.service_id || serviceId,
      conclusion: null, citations: [], calculations: [], missing_facts: [], ask: null,
      route: { via: 'rule', confidence: 0.9, reason: uni ? '要求调用外部系统' : '用户要求上网搜索' },
      timings: { route_ms: 0, exec_ms: Date.now() - started, compose_ms: 0 },
      verifier: verified,
      engine: verified.ok ? 'llm2' : 'brief-template'
    }
  };
}

const PERSONAL = /(?:我|本人).{0,12}(?:能|可|符合|有资格|申请|参评|申报|评上|拿到)|(?:还能|还可以|是否可以|能否|可以|能不能|可不可以).{0,6}(?:申请|申报|参评|评上)|预检|帮我判断|帮我看看|帮我核对|我符合|我有资格|我够不够|够不够格/;
const RULE_ASK = /哪些|什么|怎么|如何|多少|几项|什么时候|何时|截止|材料|清单|流程|标准|要求|条件|区别|哪个/;
const OUT_OF_SCOPE = /报销|发票|经费|差旅|宿舍|住宿|医保|社保|户口|档案|心理|退学|休学|转学|停车|门禁|快递/;
/* 闲聊：不只看「你好」，自我介绍、问能力、玩笑、闲扯都算。
   只认「整句就是寒暄」——「好的，那保研呢」这种带正事的，交给 LLM1 判，不能被闲聊吞掉。 */
const CHITCHAT = /^(?:你好|您好|hi|hello|哈喽|哈啰|在吗|在不在|早|早上好|中午好|下午好|晚上好|谢谢|多谢|谢了|嗯嗯|好的|好嘞|你是谁|你叫什么|你叫啥|你是什么|你是干啥的|你能做什么|你会什么|你能干嘛|你有什么用|讲个笑话|讲个段子|陪我聊|聊会儿|聊天|无聊|哈哈|嘿嘿|呱)(?:[\s!！。,.，、~～呀啊哦哈呢嘛呱]*)$/i;
/* 越界请求：代写、编理由、查别人、绕系统。这类不能进规则库检索，
   否则会像以前那样拿一条体育课成绩的条款去回答「帮我写马原作业」。 */
const REFUSE = /(?:帮我|替我|给我|帮忙|帮个忙).{0,8}(?:写|做|编|代写|生成|润色成).{0,10}(?:作业|论文|报告|检讨|实验报告|课程设计|毕业论文|实习报告|心得体会)|代写|代做|代考|替考|(?:编|找|造|想).{0,6}(?:理由|借口).{0,8}(?:请假|逃课|旷课|翘课)|(?:查|看|调).{0,6}(?:别人|他人|同学|室友|舍友).{0,6}(?:成绩|排名|绩点|分数)|(?:黑|破解|绕过|入侵|爬).{0,8}(?:系统|网站|教务|后台|数据库)/;
const POLARITY_ONLY = /^\s*(是|对|是的|对的|没错|嗯|有|没有|没|无|不是|否|不|ok|OK)[。！!，,\s]*$/;

/* LLM1 不可用时的确定性判路：只用来保证「模型挂了系统还能答」，不用来抢模型的活 */
export function heuristicPath(text, { hasPending = false } = {}) {
  const t = String(text || '').normalize('NFKC').trim();
  if (!t) return 'out_of_scope';
  /* 寒暄先判：否则待答状态下「你好」只有两个字，会被算成在回答上一问 */
  if (CHITCHAT.test(t)) return 'chitchat';
  /* 能力边界类先判：这两类进了规则库只会拿别的条款硬凑 */
  if (UNSUPPORTED.test(t)) return 'unsupported';
  if (WEB_ASK.test(t)) return 'web_lookup';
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

/* ---------- 规则优先判路（借鉴 Adaptive-RAG 的「规则兜底先算、模型只补位」） ----------
 *
 * 奶蛙原来的顺序是反的：每句话都先花一次 LLM1（实测 1.2–5.1 秒），
 * 判完再用一堆正则去修它的结果。但有一类问句根本不需要模型——
 * 「国奖一年多少钱」「申请要什么材料」这种纯制度查询，服务在前端页面已经确定，
 * 路径靠 RULE_ASK / 材料 / 截止 这几条正则就能定，也不需要抽个人事实。
 *
 * 所以这里做前置短路：**只短路「服务已定 + 纯查询 + 没有个人情况」的句子**。
 * 命中就 0 毫秒出路由；不命中仍然原样交模型，能力一点没减。
 * 关掉：NAIWA_ROUTE_FASTPATH=0
 */
const FAST_PATHS = new Set(['rule_lookup', 'material_checklist', 'deadline_window', 'comparison']);
/* 个人情况信号：出现就必须由模型抽 facts（资格预检要用），不能短路 */
const PERSONAL_SIGNAL = /(?:我|本人|自己|家里).{0,16}(?:是|在|读|学|专业|年级|大一|大二|大三|大四|研一|研二|绩点|排名|成绩|挂|补考|重修|拿过|获得|得过|参加过)|够不够|够格|能符合|有资格|能不能(?:申请|参评|报|拿)|可以(?:申请|参评)吗|我这种情况|(?:能|可以|可不可以|能不能)(?:申请|参评|申报|拿|评上)(?:吗|么|嘛)/;
/* 兼得/互斥常横跨两个服务，服务归属要模型看候选，不短路 */
const MULTI_SERVICE = /同时(?:拿|获得|申请|参评|兼得)|能不能同时|可以同时|兼得|互斥|冲突吗/;

export function fastRoute(text, serviceId, services) {
  if (process.env.NAIWA_ROUTE_FASTPATH === '0') return null;
  const t = String(text || '').normalize('NFKC').trim();
  if (!serviceId) return null;                                   /* 首页自动路由：服务本身要判，交模型 */
  if (!(services || []).some((s) => s.id === serviceId)) return null;
  if (t.length < 5) return null;
  if (PERSONAL_SIGNAL.test(t)) return null;
  if (MULTI_SERVICE.test(t)) return null;
  const pid = heuristicPath(t, { hasPending: false });
  if (!FAST_PATHS.has(pid)) return null;
  const other = inferService(t, services);
  if (other && other !== serviceId) return null;                  /* 问句其实在问别的服务：别钉在当前页 */
  return {
    path_id: pid, service_id: serviceId, confidence: 0.9, via: 'rule',
    reason: '纯制度查询，服务已由页面确定', entities: {}, facts: [], keywords: [],
    search_query: t, policy_scope: '', candidates: []
  };
}

export function createPathRuntime({ root = '', services = [], memory, log = console, enabled = true }) {
  let registryPromise = null;
  /* 规则指纹：判类缓存靠它失效。10 秒刷新一次，不必每个请求 stat。 */
  let fpCache = { at: 0, val: '' };
  const rulesFp = () => {
    if (Date.now() - fpCache.at < 10000) return fpCache.val;
    fpCache = { at: Date.now(), val: routeCache.fingerprintOf(root) };
    return fpCache.val;
  };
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
  async function route({ messages = [], serviceId = '', user = {}, model = '', onStep, persist, deep = false, stream = false }) {
    if (!enabled) return { handled: false, reason: 'path_router_off' };
    const reg = await registry();
    if (!reg.paths.length) return { handled: false, reason: 'no_paths_registered' };

    const emit = (ev) => { if (typeof onStep === 'function') { try { onStep(ev); } catch (e) { /* 进度回调失败不影响主流程 */ } } };
    const userMessages = messages.filter((m) => m && m.role === 'user').map((m) => String(m.content || ''));
    const text = (userMessages.at(-1) || '').normalize('NFKC').trim();
    if (!text) return { handled: false, reason: 'empty' };
    /* 多轮上下文：默认带最近 6 轮问答，单条截 600 字。
     * 以前历史只用于「判定这句是不是在答上一问」，写话层一个字都看不到：
     * 于是同一会话里上一轮答过的清单，下一轮既不复用也不引用，
     * 学生看到的就是「同一件事一会儿说有、一会儿说没有」。
     * 只带 Q/A 文本，不带内部字段；条数与字数都可用环境变量调。 */
    const history = (() => {
      const turns = Math.max(0, Number(process.env.NAIWA_CTX_TURNS || 6) || 6);
      if (!turns) return [];
      const list = (messages || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim());
      /* 最后一条是当前问题，不重复塞进历史 */
      const cut = (list.at(-1) && list.at(-1).role === 'user') ? list.slice(0, -1) : list;
      return cut.slice(-turns).map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 600) }));
    })();
    /* 跨轮指代：「那要什么条件？」「还有呢」「这个呢」本身不含主题词，
     * 检索词只剩四五个虚词，覆盖率必然掉到线以下，于是被当成「库里没有」，
     * 还会挂上一串不相干的官网通知（实测挂出「改善基本办学条件专项资金」）。
     * 这里把上一轮用户的话抽出来当补充检索词与覆盖率分母，只补不替。 */
    const REFER_START = /^(?:那|那么|这个|那个|它|这些|还有|另外|然后|以及)/;
    let referContext = '';
    if (userMessages.length >= 2 && text.length <= 16 && REFER_START.test(text)) {
      const prevUser = history.filter((m) => m.role === 'user').at(-1);
      if (prevUser) referContext = String(prevUser.content || '').slice(0, 80);
    }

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
    /* 换话题：上一轮在追问「本科几年级」，这一句却是「推荐航空航天比赛」。
       带主题名词的新问题不能当成对上一问的回答，否则会被拖回资格预检主链，
       竞赛库那条纠偏根本来不及跑（用户看到的就是答非所问）。 */
    const newTopic = /竞赛|比赛|赛事|大赛|保研|推免|综测|综合素质|荣誉|评优/.test(text);
    const changedService=inferService(text,services);
    const sameService=!changedService || changedService===(pending?.service_id || serviceId);
    if (pendingQ && sameService && !newTopic && !/不对|说错|改成|改为|其实是|纠正/.test(text) && !askLike && text.length <= 60 && !RULE_ASK.test(text) && !PERSONAL.test(text.replace(/^我/, '')) && !CHITCHAT.test(text) && !/[？?]$/.test(text)) {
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

    /* 对话引用检测：「那大一呢」「换成前 20% 呢」是在同一套规则上换个值再算一次。
     *
     * 这类问法此前会走完整链路：LLM1 路由 + BM25 + 向量 + 精排，3 到 6 秒才出结果；
     * 更糟的是本轮文本只有四五个字，检索词稀疏，命中的条款常常还不如上一轮，
     * 于是「换个年级再问一遍」得到的答案比第一次还差。
     * 识别出来后直接复用上一轮的路径与问题原文，把两句话拼起来重算，不再重新检索。
     *
     * 只在不换服务时复用：问「那保研呢」会被 inferService 识别成另一个服务，走正常流程。
     */
    const REFER = /^(?:那|那么|如果|要是|换成|改成|假如|假设)?[\s\S]{0,14}(?:呢|的话|又如何|怎么样|怎么算|行不行|能不能)[？?]?$/;
    if (!forcedPath && hasAssistant && REFER.test(text) && text.length >= 3 && text.length <= 22
      && !/^(?:还有呢|然后呢|继续|接着说)$/.test(text)) {
      const recent = memory.Session.recentFor(user.id, serviceId);
      const recentSvc = (recent && (recent.service_id || serviceId)) || '';
      if (recent && recent.path_id && recent.path_context && (!changedService || changedService === recentSvc)) {
        forcedPath = recent.path_id;
        forcedService = recentSvc;
        forcedText = (String(recent.path_context) + ' ' + text).trim().slice(-400);
        emit({ type: 'note', message: '承接上一轮「' + String(recent.path_context).slice(0, 20) + '」继续，不重新检索' });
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
    /* 本轮是否允许用判类缓存（首轮才允许，多轮判类看上下文） */
    let routeCacheOn = false;
    const t0 = Date.now();
    /* 判类要过一次模型（1–5 秒）。这段原来不发任何事件，前端只能干等一个转圈；
       先发一条 running，执行树立刻出现「识别事项」并在旁边走秒表。 */
    if (!(typeof forcedPath !== 'undefined' && forcedPath)) {
      emit({ type: 'step', step: { tool: 'path_route', label: '识别问题类型', stage: 'route', status: 'running', why: '先判断这句该走哪条链路、是哪个服务', summary: '', latency_ms: 0 } });
    }
    const qText = typeof forcedText !== 'undefined' ? forcedText : text;
    /* 「不是数学建模，只是数学相关的竞赛」：前半句是排除项，不是提问内容。
       不剥掉的话，方向词会同时命中「数学建模」，列出学生刚说不要的那一类。 */
    const negM = qText.match(/不是([^，,。；]{1,14})[，,；]?\s*(?:只是|而是)/);
    const cleanText = negM ? (qText.replace(negM[0], '').replace(/^[，,、\s]+/, '').trim() || qText) : qText;
    const excludeWord = negM ? negM[1].replace(/相关|类|的/g, '').trim() : '';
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
        /* 只用页面上下文里真实传进来的 serviceId。不能用 changedService：
           那是 inferService 从这句话里猜的服务，240 条实测只有 38% 猜对，
           拿它当短路依据，等于把一个不可靠的猜测固化下来。 */
        /* 只缓存首轮：多轮时判类要看前文，缓存会串答案 */
        routeCacheOn = !hasAssistant && String(qText).length >= 4;
        let cachedEnvelope = null;
        const fast = measure('intent_ms', () => fastRoute(qText, serviceId, services));
        if (fast) { envelope = fast; bump('route_fastpath'); noteMetric('route', 'rule'); }
        else if (routeCacheOn && (cachedEnvelope = routeCache.get({ text: qText, serviceId: serviceId || '', fp: rulesFp() }))) {
          /* 命中：这一步从 2 秒变成 0 毫秒。via 记成 cache，前端显示「缓存」，不冒充模型变快 */
          envelope = Object.assign({}, cachedEnvelope);
          bump('route_cache_hit');
          noteMetric('route_cache', 'hit');
          addMs('routing_ms', 0);
        } else try {
          bump('route_llm');
          /* 判类关思考：10 条覆盖各路径的问句实测，路径判定 10/10 一致、对期望路径 10/10 全对，
             平均耗时 3570ms → 2189ms。样本小，留 NAIWA_ROUTE_NOTHK=0 一键回退。 */
          envelope = await measure('routing_ms', () => routeWithLLM({ text: qText, recent, registry: reg, services, serviceId, serviceName, thinking: process.env.NAIWA_ROUTE_NOTHK === '0' ? '' : 'disabled', model: model || process.env.LLM1_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash' }));
        } catch (e) {
          envelope = { path_id: heuristicPath(qText, { hasPending: Boolean(pendingQ) }), confidence: 0.5, via: 'heuristic', reason: String(e.message || '').slice(0, 60), entities: {}, facts: [], keywords: [], search_query: qText, service_id: serviceId };
        }
      }
    }
    /* 覆盖层：模型判完之后统一纠偏（表在 route-overlay.js）。
       原来这里是七八段散落的 if，改一条要通读全段，还不知道哪条还活着；
       现在每条都有 id 与命中计数，via 记成 overlay:<id>，事后能查是哪条规则改的。 */
    const decidedByModel = envelope.via === 'llm';
    const ov = applyOverlays({
      envelope, qText, cleanText, excludeWord, negM, reg, serviceId,
      askContent: asksAboutContent, explain: explainCompetition, listByTopic
    });
    envelope = ov.envelope;
    /* 路由召回兜底：判类说「不归我管」时，先问一句库里到底有没有料。
       最危险的路由错误不是判错路径，而是把该答的问题判成超范围——学生直接被拒。
       只在「模型自己判的超范围」上做，L3 封闭清单（报销/宿舍/医保…）命中时不动，
       避免拿某条款里恰好出现的同一个词当依据。 */
    if ((envelope.path_id === 'out_of_scope' || envelope.path_id === 'unsupported') && !matchL3(qText)) {
      const probe = coveredBy((envelope.keywords && envelope.keywords.length ? envelope.keywords : topFragments(qText)));
      if (probe.covered) {
        envelope = Object.assign({}, envelope, {
          path_id: 'rule_lookup',
          service_id: envelope.service_id || probe.services[0] || serviceId || '',
          via: 'route-recall',
          reason: '关键词在库（' + probe.tokens.slice(0, 3).join('、') + '），撤销超范围判定'
        });
        noteMetric('route_recall_saved', 1);
      } else {
        noteMetric('route_recall_miss', 1);
      }
    }
    /* 缓存的是「模型判完 + 覆盖层纠偏」的最终结论：命中后不必再跑一遍覆盖层 */
    if (decidedByModel && routeCacheOn) {
      routeCache.put({ text: qText, serviceId: serviceId || '', fp: rulesFp() }, envelope);
    }
    if (heuristicPath(qText) === 'recommendation_score' && reg.get('recommendation_score') && envelope.path_id !== 'recommendation_score') {
      envelope = Object.assign({}, envelope, { path_id: 'recommendation_score', service_id: 'graduate-recommendation', reason: '明确询问推免加权总成绩，转确定性公式路径' });
    }
    const routeMs = Date.now() - t0;
    addMs('route_ms', routeMs);
    /* 独立的节点事件：前端只有 step 时，只能看到「识别事项」这一步在转，
       看不出它最后判成了哪条链路、是模型判的还是规则短路的。
       五段事件（started/node/token/answer/done）里的 node 就是这一条。 */
    emit({ type: 'node', node: 'route', intent: envelope.path_id, strategy: envelope.via, service_id: envelope.service_id || serviceId, confidence: envelope.confidence, latency_ms: routeMs });
    emit({ type: 'step', step: { tool: 'path_route', label: '识别问题类型', stage: 'route', status: 'ok', why: envelope.via === 'llm' ? '模型判定' : '关键词兜底', summary: (reg.get(envelope.path_id) || {}).label + '｜置信 ' + envelope.confidence + '｜' + (envelope.reason || ''), latency_ms: routeMs } });

    /* 闲聊直连人设 / 越界请求直接拒：不查规则、不出 brief、不写引用。
       放在包解析之前——闲聊不该碰规则库，更不该因为「库里没有」被回一句冷冰冰的未入库。 */
    const refuseHit = REFUSE.test(qText);
    if ((envelope.path_id === 'chitchat' || refuseHit) && process.env.NAIWA_CHAT_DIRECT !== '0') {
      const tChat = Date.now();
      const said = await replyAsPersona({
        text: qText,
        recent,
        serviceName,
        college: (user && user.college) || '',
        mode: refuseHit ? 'refuse' : 'chat',
        model: model || process.env.LLM2_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash'
      });
      if (said) {
        const chatMs = Date.now() - tChat;
        emit({ type: 'step', step: { tool: 'persona_chat', label: refuseHit ? '越界请求回绝' : '闲聊直答', stage: 'answer', status: 'ok', why: refuseHit ? '代写/编理由/查他人/绕系统，不入规则链路' : '寒暄不入规则链路，按奶蛙人设直接回', summary: '人设直连｜' + said.chars + ' 字', latency_ms: chatMs } });
        return {
          handled: true, reply: said.reply,
          agent: {
            mode: 'path', path_id: 'chitchat', path_label: refuseHit ? '范围外' : '闲聊', service_id: serviceId,
            conclusion: null, citations: [], calculations: [], missing_facts: [], ask: null,
            route: { via: envelope.via === 'llm' ? 'llm' : 'rule', confidence: envelope.confidence, reason: refuseHit ? '越界请求，直接回绝' : '闲聊，直接按人设回答' },
            timings: { route_ms: routeMs, exec_ms: 0, compose_ms: chatMs },
            verifier: { ok: true, fallback_used: false, issues: [] },
            engine: 'persona-direct'
          }
        };
      }
      /* 模型没回来：继续走原来的路径，至少给一句话，不能空着 */
      emit({ type: 'note', message: 'persona_unavailable: 人设直连失败，回落规则路径' });
    }

    /* 显式要求上网 / 调用外部系统：先按能力边界答，不查规则库 */
    const early = await earlyIntercept({ qText, serviceId, services, model, root, emit });
    if (early) return early;

    /* 包先解析、路径后决定：顺序反过来就修不了「模型把有原文的事判成 out_of_scope」 */
    const packs = publishedPacks();
    /* 首页提问没有 serviceId，全靠原话判断问的是哪一项，否则一律判成「未入库」 */
    const inferred = changedService || forcedService || serviceId || inferService(qText, services) || envelope.service_id || '';
    if (changedService || forcedPath) envelope = {...envelope,service_id:inferred};
    /* 只认当前服务自己的包。以前这里会退回 packs[0]，结果「问保研的竞赛」被拿国奖条款回答 */
    let pack = packs.find((p) => p.service_id === (envelope.service_id || inferred))
      || packs.find((p) => p.service_id === inferred)
      || null;
    /* 服务没认出来 / 这项没有专门办法：先在全部已发布包里找一次，找到高覆盖条款就照常作答 */
    let crossPack = null;
    if (!pack && packs.length) {
      crossPack = crossPackFallback(packs, qText, envelope.keywords);
      if (crossPack) {
        pack = crossPack.pack;
        emit({ type: 'step', step: { tool: 'cross_pack', label: '跨办法查找', stage: 'route', status: 'ok', why: '这项没有专门办法，但别的办法里有直接相关条款', summary: '命中《' + String(pack.title || '').slice(0, 16) + '》' + (crossPack.clause.clause_id || '') + '，覆盖率 ' + crossPack.cov.toFixed(2), latency_ms: 0 } });
      }
    }

    /* 清单型提问：问「有哪些、分别多少钱」要的是一张跨办法的表。
     * 单包检索只会给「兼得/公示」这类通用条款，一个金额都没有，模型只能回「库里没有」。
     * 命中 ≥2 份办法才走这条出口：只有一项奖的时候，清单没有意义。 */
    const LIST_ASK = /有哪些|都有哪些|哪几项|都有什么|分别.{0,6}(?:多少|几|钱)|一览|清单|汇总|几种/;
    let listHits = null;
    if (!forcedPath && LIST_ASK.test(qText)) {
      try { listHits = collectListing(packs, qText, 8); } catch (e) { listHits = null; }
      if (listHits && listHits.length >= 2) {
        envelope = Object.assign({}, envelope, {
          path_id: 'rule_lookup', via: String(envelope.via || 'rule') + '+list',
          confidence: Math.max(Number(envelope.confidence) || 0, 0.8),
          reason: '清单型提问，跨 ' + listHits.length + ' 份办法汇总金额'
        });
        if (!pack) pack = listHits[0].pack;
        emit({ type: 'step', step: { tool: 'list_collect', label: '跨办法汇总', stage: 'act', status: 'ok', why: '问的是「有哪些」，单份办法只覆盖自己那一项', summary: '在 ' + listHits.length + ' 份办法里找到金额条款', latency_ms: 0 } });
      } else {
        listHits = null;
      }
    }

    /* 路径纠偏：模型把「休学怎么办」这种有原文的事项判成 out_of_scope 时，
       只要服务认出来了、包里也有高覆盖条款，就按规则查询重走一遍。
       判据用跨包兜底同一套（单条条款主题覆盖率 ≥ 0.25），不另开一个松口径。 */
    let rescued = false;
    if ((envelope.path_id === 'out_of_scope' || envelope.path_id === 'chitchat') && pack) {
      const probe = crossPackFallback([pack], qText, envelope.keywords);
      const minCov = Number(process.env.NAIWA_PATH_RESCUE_COVER || 0.25) || 0.25;
      if (probe && probe.cov >= minCov) {
        rescued = true;
        envelope = Object.assign({}, envelope, {
          path_id: 'rule_lookup', via: 'rescue',
          confidence: Math.max(Number(envelope.confidence) || 0, 0.7),
          reason: '服务已识别且包内有直接相关条款（' + (probe.clause.clause_id || probe.clause.article || '') + '，覆盖率 ' + probe.cov.toFixed(2) + '）'
        });
        emit({ type: 'step', step: { tool: 'path_rescue', label: '纠正问题类型', stage: 'route', status: 'ok', why: '原判「够不着规则库」，但包里有直接相关条款', summary: '改为规则查询 · ' + (probe.clause.clause_id || ''), latency_ms: 0 } });
      }
    }

    const path = reg.get(envelope.path_id) || reg.get('rule_lookup');
    if (!path) return { handled: false, reason: 'path_missing' };

    /* 资格类路径交回主链：它需要跑规则包 + 五态引擎 + 追问状态机，这些已在 orchestrator 里验证过 */
    if (path.delegates === 'eligibility') return { delegate: true, envelope, path_id: path.id };

    const ctx = {
      /* SSE 请求才走真流式；普通 /api/chat 没有接收方，走流式只会白花一次长连接 */
      stream: Boolean(stream),
      text: cleanText,
      /* 纠正句（不是 X，只是 Y）：强制列清单，并从结果里剔掉 X 那一类 */
      forceList: Boolean(negM) && /竞赛|比赛|赛事|大赛/.test(qText),
      exclude: excludeWord,
      /* LLM1 解析出来的检索用词，路径里要真的用它去检索，否则等于白解析 */
      keywords: (envelope && Array.isArray(envelope.keywords)) ? envelope.keywords.slice(0, 12) : [],
      searchQuery: (envelope && envelope.search_query) || '',
      serviceId: (crossPack ? (pack.service_id || '') : (envelope.service_id || inferred || (pack && pack.service_id) || '')),
      userQuestion: qText,
      pack,
      crossPack,
      packs,
      /* 清单型问题由运行期抽好的多包命中，路径只负责排版 */
      listHits,
      /* 多轮上下文：最近几轮问答原样带给写话层，用于理解「那这个呢」这类指代 */
      history,
      services,
      memory,
      user,
      /* 指代问句：把上一轮原话并进检索词，否则「那要什么条件」这种句子检索不出东西 */
      referContext,
      expansions: expandAliases(text).concat(envelope.keywords || []).concat(referContext ? [referContext] : []),
      envelope,
      root,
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
            new Promise((res) => setTimeout(() => res({ items: [] }), 1800))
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
      /* 引用编号先归一，再交校验：不然模型写成【A-15】就绕过了 CITATION_UNKNOWN */
      if (composedM) composedM.reply = normalizeCitations(composedM.reply);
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

    /* 半公开条款的检索前过滤：院级细则不跨院召回。
     *
     * 规则库里有 5 个包带 scope.college（国奖、国励、保研、综测、社会奖学金），
     * 都是航空航天学院的细则。此前不做任何隔离：外院学生问「国奖排名要求」，
     * 拿到的仍是航院细则，条件、名额、志愿工时都按航院算，结论看着有理却是错的。
     *
     * 只在双方都有学院信息时才判定；用户没填学院就不猜——宁可给出通用口径，
     * 也不能把本校学生挡在门外。校级文件 scope 里没有 college，不受影响。
     */
    const packCollege = String((pack.scope || {}).college || '').trim();
    const userCollege = String((user && user.college) || '').trim();
    const crossCollege = !!(packCollege && userCollege
      && !userCollege.includes(packCollege) && !packCollege.includes(userCollege));
    if (crossCollege) {
      const briefScope = makeBrief({
        path_id: path.id, service_id: inferred, user_question: text,
        conclusion: null, citations: [], calculations: [],
        notes: '《' + (pack.title || '该细则') + '》只适用于' + packCollege + '。你在' + userCollege + '，这份细则不适用于你。',
        allowed_claims: ['说明该细则仅适用于' + packCollege, '建议向所在学院教务或团委确认本院细则'],
        forbidden_claims: ['不得用外院细则判断个人资格', '不得给出分值、比例、名额或截止日期'],
        style: '两句话：先说明适用范围不符，再指路所在学院；不超过 80 字'
      });
      emit({ type: 'step', step: { tool: 'path_exec', label: '检查适用范围', stage: 'act', status: 'warn', why: '细则所属学院与用户学院不一致', summary: '跨院，不出结论', latency_ms: 0 } });
      const composedS = await compose({ brief: briefScope, pathMeta: path, model: model || process.env.LLM2_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash' });
      if (composedS) composedS.reply = normalizeCitations(composedS.reply);
      const verifyS = composedS ? verifyBriefReply({ reply: composedS.reply, brief: briefScope }) : { ok: false, issues: [{ code: 'COMPOSE_FAILED', message: '模型未返回' }] };
      const replyS = composedS && verifyS.ok ? composedS.reply : renderBriefFallback(briefScope);
      return {
        handled: true, reply: replyS,
        agent: {
          mode: 'path', path_id: path.id, path_label: path.label, service_id: briefScope.service_id,
          conclusion: null, citations: [], calculations: [], missing_facts: [], ask: null,
          route: { via: envelope.via, confidence: envelope.confidence, reason: envelope.reason || '' },
          timings: { route_ms: routeMs, exec_ms: 0, compose_ms: 0 },
          verifier: { ok: composedS ? verifyS.ok : true, fallback_used: !composedS, issues: verifyS.issues.map((i) => i.code) },
          engine: composedS && verifyS.ok ? 'llm2' : 'brief-template',
          scope_guard: { pack_college: packCollege, user_college: userCollege }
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
    addMs('exec_ms', execMs);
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
       只当线索，不当条款依据；查不到不影响作答。
       2026-12-02 起加「缺口」判据：条款一条没命中、或路径自己写了「资料里没写这类金额/名额」，
       这类问题以前因为「引用条数够 5 条」被判成依据充分，官网一眼都没看就回「没查到」。 */
    const __t0 = Date.now();
    const __mark = (n) => { if (process.env.NAIWA_FIG_DEBUG === '1') console.log('[t] ' + n + ' +' + (Date.now() - __t0) + 'ms'); };
    __mark('enter');
    let webNotes = [];
    let webTried = false;
    const askText = [String(text || ctx.userQuestion || ctx.text || ''), ctx.referContext || ''].filter(Boolean).join(' ');
    /* 竞赛库回答自带依据（条数=列出项数），再补官网线索只会把不相关通知塞进来：
       实测问「有什么英语类竞赛」会附一条挑战杯公示，学生看着莫名其妙。 */
    const libraryAnswer = brief && /^catalog_lookup$/.test(String(brief.path_id || '')) && (brief.citations || []).length >= 2;
    /* 问的是金额/名额/比例，但命中的条款里一个这类单位都没有 →
       说明「有依据、但没答到点上」，这正是「文庆本栋亚南之外的校级奖学金是多少」那种情况：
       引用 5 条全是兼得、年限、志愿时长，金额一个字没有，旧判据却认为依据充分。
       注意只认金额/名额/百分比三类单位：「20 个小时」「前三个学期」不算答到了金额。 */
    const wantsFigure = /多少|几[个项人名]|金额|多少钱|名额|比例|百分之|几分|标准是/.test(askText);
    /* 引文是按问句裁的窗口，金额那一句可能正好被裁掉；calculations/facts 里有金额也算答到了 */
    /* 结论自己已经写了金额，就不算「有依据没答到点上」。
     * 「燕宝奖学金每人奖励多少钱」命中 YB-C-01，引用窗口只截了名额那句、
     * 10000 在结论里，旧判据仍判金额缺口 → 白等 3 秒官网检索，再挂一堆不相干通知。 */
    const figureText = (brief ? (brief.citations || []) : []).map((c) => String((c && (c.quote || c.text || c.heading)) || '')).join(' ')
      + String((brief && brief.conclusion) || '')
      + JSON.stringify((brief && brief.calculations) || [])
      + JSON.stringify((brief && brief.facts) || {});
    const hasFigure = /元|万元|％|%|名额/.test(figureText);
    const figureGap = wantsFigure && !hasFigure;
    /* 问的是库里根本没有的专有奖项（「嘉庚奖学金是什么」），引文里连这个名字都没出现过，
       说明答的是别的条款。这种不算「依据充分」，必须去官网看一眼，并让回答明说库里没有。
       通用词开头的不算（国家/校级/省级…），否则「国家奖学金」这类会被误判成库外实体。 */
    /* 提取实体名之前先剥掉动词与完成态。
       实测「已经拿了文庆奖学金，还能评其他校级吗」：正则从左往右取 2–6 个汉字，
       直接把「已经拿了文庆」当成奖项名，于是 citesAll 里当然找不到它，
       被判定成「库里没有这个奖学金的专门条款」——而《校级奖学金评审办法》第十二条
       原文写的就是「已获得文庆、本栋、亚南奖学金其中一项的…原则上不再参评」。
       这类前缀在实际问句里非常常见（拿了/获得了/评上了/申请了），必须先剥。 */
    const askClean = askText.replace(/(?:已经|已|刚刚|刚|之前)?(?:拿了|拿到|获得|得了|评上|评了|申请|参评|拥有|有|是)/g, ' ');
    const entM = askClean.match(/([\u4e00-\u9fa5]{2,6})(?:奖学金|助学金|荣誉称号|奖项|助研金|补助)/);
    /* 疑问词/泛指词不是奖项名。
       实测「我校有哪些奖学金，分别有多少钱」被抽成「哪些奖学金」，判成库外奖项，
       写死回「库里没有…不敢替你编」；而库里明明有 8000/5000 和七类校级奖，
       学生下一句随便说句话再问，反而全列出来了——两次答案互相打脸就是这么来的。 */
    const GENERIC_ENT = /^(?:哪些|什么|哪个|哪几|哪一|多少|几个|几种|几类|所有|全部|各类|各种|都有|分别|我校|学校|学院|这个|那个|这些|那些|其他|其余|任何|每个|一种|一项|其中之一)$/;
    let entCore = entM ? entM[1] : '';
    let entFull = entM ? entM[0] : '';
    if (GENERIC_ENT.test(entCore) || /^(?:哪些|什么|哪|多少|几)/.test(entCore)) { entCore = ''; entFull = ''; }
    const citesAll = (brief ? (brief.citations || []) : []).map((c) => String((c && (c.heading || '')) || '') + String((c && (c.quote || '')) || '')).join(' ');
    /* 判定「库里没有这个奖项」之前，先看规则原文里到底有没有这个名字。
       实测：问「已经拿了文庆奖学金，还能评其他校级吗」，检索没把 C-12 召回到 citations，
       于是被判成库外实体，回复写死成「库里没有文庆奖学金的专门条款」——
       而《校级奖学金评审办法》第十二条原文就写着「已获得文庆、本栋、亚南奖学金其中一项的
       本科生，原则上不再参评这三项」。库里有没有，要问原文，不能只问引用列表。 */
    const packAll = String((pack && (pack.clauses || []).map((c) => [c.heading, c.text].filter(Boolean).join(' ')).join(' ')) || '');
    const inPackText = Boolean(entCore) && packAll.includes(entCore);
    const unknownEntity = Boolean(entCore) && !citesAll.includes(entCore) && !inPackText
      && !/校级|国家|省级|市级|学院|学校|各类|其他|社会|企业|单项|优秀|专项|校长|新生|励志/.test(entCore);
    if (unknownEntity && brief) {
      brief.notes = [brief.notes, '库里没有「' + entFull + '」这个奖项的专门条款，只能给校级奖学金的一般规定'].filter(Boolean).join('；');
    }
    const thinEvidence = !!(brief && (
      !(brief.citations || []).length
      || figureGap
      || unknownEntity
      || /没有|未收录|没写|查不到|暂无|无对应|未规定/.test(String(brief.notes || '') + String(brief.conclusion || ''))
    ));
    /* 清单型回答已经是「逐条带出处」的完整表，再去官网补线索只会挂上不相干的通知
     * （实测「我校有哪些奖学金」被挂了一条爱尔兰互换奖学金选拔通知）。 */
    /* 单点数字问题（多少钱 / 几名 / 多久）不需要模型复述一遍：
       条款原文就是答案，让模型转述只是把 2-3 秒的模型首字延迟摊在用户头上。
       只在「一个问点 + 原文能直接截出带单位的话」时启用，抽不到就老老实实走 LLM。 */
    const figureDirect = (function () {
      const q = String(askText || '').trim();
      if (!q || q.length > 32) return null;
      if (/能不能|可以吗|符不符合|符合吗|需要什么|怎么办|怎么申请|条件|材料|流程/.test(q)) return null;
      /* 问了两件事（「国奖和国励能同时拿吗，各多少钱」）时模板只会答其中一件，
         这种必须交给模型按条款逐项说清，不能图快。 */
      if (/和|与|及|各|分别|同时|兼得|冲突/.test(q)) return null;
      let unit = '';
      if (/多少钱|多少元|奖励标准|金额|多少钱一年|给多少/.test(q)) unit = 'money';
      else if (/几名|多少人|几个名额|名额/.test(q)) unit = 'quota';
      else if (/多久|多长时间|期限|几月|截止|什么时候/.test(q)) unit = 'time';
      if (!unit) return null;
      const RE = {
        money: /\d[\d,]*(?:\.\d+)?\s*(?:万元|元)(?:人民币)?/,
        quota: /\d[\d,]*\s*(?:名|人)/,
        time: /\d[\d,]*\s*(?:个工作日|天|日|个月|月)/
      }[unit];
      /* 同一条款里常并排写两个奖项（国奖 8000 / 国励 5000 就在 C-10 同一句）。
         不按问句里的主体过滤，抽到的永远是排在前面的那个数。 */
      const wantInspir = /励志/.test(q);
      const wantNational = !wantInspir && /国家奖学金|国奖/.test(q);
      const out = [];
      const seen = Object.create(null);
      for (const c of (brief && brief.citations) || []) {
        const sents = String(c.quote || c.text || '').split(/[。；\n]/);
        for (const s of sents) {
          const t = s.trim();
          if (!t || t.length > 90 || !RE.test(t) || seen[t]) continue;
          if (wantInspir && !/励志/.test(t)) continue;
          if (wantNational && /励志/.test(t)) continue;
          seen[t] = 1;
          out.push({ text: t, id: c.clause_id });
          break;
        }
        if (out.length >= 2) break;
      }
      if (!out.length) return null;
      return out;
    })();
    if (root && !libraryAnswer && !listHits && (wantsWebNow(askText, brief) || thinEvidence) && !(figureDirect && figureDirect.length)) {
      const tw = Date.now();
      webTried = true;
      try {
        const wr = await Promise.race([
          webSearch(root, askText, { k: 3 }),
          new Promise((res) => setTimeout(() => res({ items: [] }), 1500))
        ]);
        webNotes = (wr && wr.items) || [];
        if (webNotes.length) {
          emit({ type: 'step', step: { tool: 'web_search', label: '查官网', stage: 'act', status: 'ok', why: thinEvidence ? '规则里没有这条，去官网补一次线索' : '规则依据不足或涉及时效', summary: '厦大官网索引命中 ' + webNotes.length + ' 条', latency_ms: Date.now() - tw } });
        } else {
          /* 查了没结果也要说一声：不然用户以为我们根本没试过 */
          emit({ type: 'step', step: { tool: 'web_search', label: '查官网', stage: 'act', status: 'warn', why: thinEvidence ? '规则里没有这条，去官网补一次线索' : '规则依据不足或涉及时效', summary: '官网索引没有命中', latency_ms: Date.now() - tw } });
        }
      } catch (e) {
        log.warn('[web] 联网补线索失败：' + (e && e.message));
      }
    }
    __mark('web_done');
    if (brief) brief.web_notes = webNotes;

    /* LLM2 写话 */
    const t2 = Date.now();
    /* 渲染统一用 DeepSeek：全站只留这一个模型，这段只做转述，预算卡在 18 秒 */
    const composeModel = model || process.env.LLM2_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash';
    /* 流式优先：SSE 请求才走，普通 /api/chat 仍整段返回。
       流式拿到的是「未归一化」的原文（前端先看见），最终 reply 会归一化后由 done 覆盖，
       所以引用编号在预览里可能少个方括号，属于可接受差异。 */
    const streamOn = Boolean(ctx && ctx.stream);
    let streamedText = '';
    let composed = null;
    /* 清单型回答直接确定性排版，不经模型：
     * 模型列 8 行会漏行、会凑别份文件的数字，再被校验按「新数字」拦下重写到摘原文，
     * 学生最后看到的是三条带编号的碎片。清单要的是一条不漏、一个字不编。 */
    if (brief && brief.list_mode) {
      const listText = renderListReply(brief);
      if (process.env.NAIWA_LIST_DEBUG === '1') console.log('[list] cites=' + JSON.stringify((brief.citations||[]).slice(0,2)) + ' len=' + listText.length);
      if (listText) {
        composed = { reply: listText, model: 'list-template', provider: 'local', list_template: true };
        emit({ type: 'step', step: { tool: 'compose_answer', label: '生成回答', stage: 'answer', status: 'ok', why: '清单按原文逐行排版，不经模型改写', summary: String((brief.citations || []).length) + ' 条金额依据', latency_ms: 0 } });
      }
    }
    if (process.env.NAIWA_FIG_DEBUG === '1') console.log('[fig] hits=' + (figureDirect ? figureDirect.length : 0) + ' cites=' + ((brief && brief.citations || []).length) + ' q=' + JSON.stringify(String(askText).slice(0, 30)));
    if (!composed && figureDirect && figureDirect.length) {
      const tpl = figureDirect.map((o) => o.text + '[' + o.id + ']').join('；') + '。';
      composed = { reply: tpl, model: 'figure-template', provider: 'local', figure_template: true };
      emit({ type: 'step', step: { tool: 'compose_answer', label: '生成回答', stage: 'answer', status: 'ok', why: '单点数字问题，条款原文就是答案', summary: '未调用模型', latency_ms: 0 } });
    }
    if (streamOn && !(composed && composed.list_template)) {
      emit({ type: 'token_reset' });
      try {
        const sc = await composeStream({
          brief, pathMeta: path, model: composeModel, history,
          onDelta: (d) => { streamedText += d; emit({ type: 'token', delta: d }); }
        });
        if (sc && sc.ttft_ms) addMs('ttft_ms', sc.ttft_ms);
        if (sc) composed = { reply: sc.reply, model: sc.model, provider: sc.provider, partial: Boolean(sc.partial) };
      } catch (e) {
        composed = null;
      }
    }
    if (!composed) composed = await compose({ brief, pathMeta: path, model: composeModel, history });
    if (composed) composed.reply = normalizeCitations(composed.reply);
    let verify = composed
      ? ((composed.list_template || composed.figure_template) ? { ok: true, issues: [], repaired: false } : verifyBriefReply({ reply: composed.reply, brief }))
      : { ok: false, issues: [{ code: 'COMPOSE_FAILED', message: '模型未返回' }] };
    let repaired = false;
    if (composed && !verify.ok) {
      repaired = true;
      const again = await recompose({ brief, pathMeta: path, model: composeModel, issues: verify.issues, history });
      if (again) again.reply = normalizeCitations(again.reply);
      if (again) {
        const v2 = verifyBriefReply({ reply: again.reply, brief });
        /* 流式时学生已经看见了第一版，重写通过就得当场替换，不能只在 done 里悄悄换掉 */
        if (v2.ok) { composed = again; verify = v2; if (streamedText) emit({ type: 'answer_replace', reply: again.reply }); }
      }
    }
    __mark('compose_done');
    const composeMs = Date.now() - t2;
    addMs('compose_ms', composeMs);
    /* 模型没写成话、退回本地条文排版：这也是一次降级，跟「整单退回 legacy」分开计数，
       否则 model 侧的降级会藏在正常的 200 响应里，没人知道每天有多少单其实是模板答的。 */
    if (!composed) { bump('fallback_total'); bump('fallback_compose'); noteMetric('fallback', 'compose'); noteMetric('error_code', 'LLM_OUTPUT_INVALID'); }

    let reply;
    let engine = 'llm2';
    if (composed && verify.ok) { reply = composed.reply; if (composed.list_template) engine = 'list-template'; else if (composed.figure_template) engine = 'figure-template'; }
    else {
      /* 重写一次仍不过：先摘原文，摘不出来才说不收录。
         顺序不能反——先拒答会把「其实条款就在库里、只是模型没说好」的问句也拒掉。 */
      const fb = faithfulnessFallback({ brief });
      if (fb) { reply = fb.reply; engine = fb.engine; }
      else { reply = renderBriefFallback(brief); engine = 'brief-template'; }
    }
    /* 库里压根没有这个奖项：compose 容易拿别的条款硬凑，模板回退更糟（整段贴评审程序）。
       这类问句答案只有一句真话，直接写死，再挂官网线索。 */
    if (unknownEntity) {
      reply = '库里没有「' + entFull + '」的专门条款，金额、名额和评选条件都没法确认，不敢替你编。'
        + '能给的只是校级奖学金的一般规定：由学校奖学金评奖委员会组织评审，个人提交材料后学院审核并公示，'
        + '最终以学院当年发布的评奖通知为准。';
      engine = 'entity-guard';
    }
    reply = stripOpener(withWebNotes(reply, webNotes));
    /* 规则没有、官网也没翻到：明说一声。什么都不说，用户只会觉得系统在敷衍。 */
    /* 答案里已经给出金额/名额了，就不能再说「也没找到这一项的具体数字」；
       但「库里根本没有这个奖项」是另一回事——引用里随手带个「名额」「2%」也不能当作答上了 */
    /* 判「答案里到底有没有给出数字」时不能只看金额和名额。
     * 实测「院学生会主席团成员加几分」答的是「4 分」，却因为回复里没有「元/名额」
     * 被判成没给数字，于是在完整答案后面又挂一句「也没找到这一项的具体数字」——
     * 前后自相矛盾，比不给结论更伤信任。分值、人数、比例、日期都算给出了数字。 */
    const numberShown = /\d+\s*(元|万元|%|％|分|人|名额|天|日|月|年|小时|学时|周)/.test(reply);
    if (thinEvidence && webTried && !webNotes.length && (unknownEntity || !numberShown)) {
      /* 问的是「是什么」就别说「没找到具体数字」，措辞要跟问题对得上 */
      const tail = unknownEntity
        ? '（官网检索也没有找到这项奖学金的正式说明，具体口径以学院当年评奖通知为准。）'
        : '（官网检索也没有找到这一项的具体数字，不敢替你编。）';
      reply = reply.trimEnd() + '\n\n' + tail;
    }

    emit({ type: 'step', step: { tool: 'compose_answer', label: '生成回答', stage: 'answer', status: verify.ok ? 'ok' : 'warn', why: verify.ok ? '复核通过' : '复核未过，改用条文排版', summary: (composed && composed.model ? composed.model : '本地排版') + (repaired ? '｜已重写一次' : ''), latency_ms: composeMs } });

    /* 深度搜索：答完再复查一遍，不过就换词重查。
       重查只做「纯检索」预判（本地毫秒级），捞到原回答没引的条款才值得重写一次；
       捞不到就直接认原回答，不为「换而换」多花十几秒。默认关闭，只有前端打开才走。 */
    let deepInfo = null;
    if (deep) {
      const tD = Date.now();
      try {
        const { reviewAndRewrite } = await import('./deep-search.js');
        const svcName = (services.find((x) => x.id === (brief.service_id || ctx.serviceId)) || {}).name || '';
        /* 先发一个「进行中」：复查要等模型 10 秒左右，中间不能一句话都不推，
           否则公网网关会把这段静默当断连 */
        emit({ type: 'step', step: { tool: 'deep_check', label: '复查回答', stage: 'verify', status: 'running', why: '拿回答和它引用的条款原文对账', summary: '正在核对数字与条款', latency_ms: 0 } });
        const rev = await reviewAndRewrite({ question: text, reply, citations: brief.citations || [], serviceName: svcName, model: composeModel });
        emit({ type: 'step', step: { tool: 'deep_check', label: '复查回答', stage: 'verify', status: rev.ok ? 'ok' : (rev.timed_out ? 'warn' : 'warn'), why: '拿回答和它引用的条款原文对账', summary: (rev.ok ? '通过' : rev.timed_out ? '超时，按原回答返回' : ('未过' + (rev.issues[0] ? '｜' + rev.issues[0] : ''))) + (rev.note ? '' : ''), latency_ms: Date.now() - tD } });
        const checks = [{ round: 1, ok: rev.ok, score: rev.score, issues: rev.issues, note: rev.note, ms: Date.now() - tD }];
        deepInfo = { checks, rounds: 0, improved: false, picked: '原回答' };
        if (!rev.ok && !rev.timed_out) {
          const have = new Set((brief.citations || []).map((c) => c.clause_id));
          /* 复查只说了「不合格」时，missing_aspect 就是唯一的方向：缺加分上限就去查上限 */
          const queries = rev.queries.length ? rev.queries : (rev.missing_aspect ? [rev.missing_aspect] : []);
          const extra = [];
          for (const q of queries) {
            for (const c of topClauses(pack, q, 5)) {
              if (c && c.clause_id && !have.has(c.clause_id)) { extra.push(c); have.add(c.clause_id); }
            }
          }
          /* 闸门：补到的条款必须命中问句里的「具体词」（国家/英语/缓考/志愿这类），
             只命中「竞赛/加分」这种通用词不算——否则会把「英语竞赛」重写成一份讲挑战杯的答案。 */
          const stop = /竞赛|比赛|加分|计分|分值|多少|可以|什么|如何|怎么|哪些|有没有|相关|学校|认定|申请|办理|规定|要求/g;
          const concrete = Array.from(new Set((String(text).match(/[\u4e00-\u9fa5]{2,4}/g) || []).map((t) => t.replace(stop, '')).filter((t) => t.length >= 2))).slice(0, 4);
          const gateOk = !concrete.length || extra.some((c) => concrete.some((t) => String((c.heading || '') + (c.text || '')).includes(t)));
          if (extra.length && gateOk) {
            const brief2 = Object.assign({}, brief, { citations: (brief.citations || []).concat(extra).slice(0, 6) });
            const again = await recompose({ brief: brief2, pathMeta: path, model: composeModel, issues: rev.issues });
            if (again) again.reply = normalizeCitations(again.reply);
            const v2 = again ? verifyBriefReply({ reply: again.reply, brief: brief2 }) : { ok: false, issues: [] };
            if (again && v2.ok) {
              reply = stripOpener(withWebNotes(again.reply, webNotes));
              brief = brief2; verify = v2; deepInfo.improved = true;
              deepInfo.picked = '「' + (queries[0] || '').slice(0, 24) + '」';
            } else {
              /* 补到的条款也写不成话：直接把新证据的原文给出去，比守着一份没答上的旧稿强 */
              const fb2 = faithfulnessFallback({ brief: brief2 });
              if (fb2) { reply = stripOpener(withWebNotes(fb2.reply, webNotes)); brief = brief2; deepInfo.picked = '原文摘句'; }
            }
          }
          emit({ type: 'step', step: { tool: 'deep_rewrite', label: '换词重查', stage: 'act', status: deepInfo.improved ? 'ok' : 'warn', why: '复查不过，换说法再查一遍', summary: '改写 ' + queries.length + ' 条 · 补到 ' + extra.length + ' 条新条款' + (deepInfo.improved ? '，已重写' : (extra.length && !gateOk ? '，但都不含问句里的关键限定词，维持原回答' : '，维持原回答')), latency_ms: Date.now() - tD } });
        }
        deepInfo.rounds = deepInfo.improved ? 2 : 0;
        if (!rev.ok && rev.timed_out) deepInfo.error = '复查超时，按原回答返回';
      } catch (e) {
        deepInfo = { checks: [], rounds: 0, improved: false, picked: '原回答', error: String((e && e.message) || e).slice(0, 80) };
      }
    }

    /* 追问项落进会话状态，下一轮才能被当成「回答」而不是新问题 */
    if (persist) {
      const completedScore=path.id==='recommendation_score' && Number.isFinite(brief.facts.academic_score) && Number.isFinite(brief.facts.assessment_score);
      const savedContext=completedScore?'推免总成绩怎么算？学业成绩'+brief.facts.academic_score+'分，考核总分'+brief.facts.assessment_score+'分':qText;
      try { persist(brief.service_id || ctx.serviceId, brief.next_question || null, path.id, savedContext, historyKey(userMessages)); } catch (e) { /* 落状态失败不阻塞回答 */ }
    }

    /* 最终答案与流出去的不一致（模板兜底、摘句、未知奖项覆盖、追加官网线索），
       统一在这里替换一次：学生看到的永远是最终那版，不是中途那版。 */
    if (streamedText.trim() && String(reply).trim() !== streamedText.trim()) {
      emit({ type: 'answer_replace', reply });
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
        engine,
        deep: deepInfo
      }
    };
  }

  return { route, registry, publishedPacks };
}
