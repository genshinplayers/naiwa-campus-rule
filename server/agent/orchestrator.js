/* Orchestrator：状态机 ROUTE → PLAN → ACT → OBSERVE → VERIFY → ANSWER / ASK / FALLBACK。
 * 核心原则：LLM 负责理解、规划和解释；是否满足条件由 shared/engine-core.js 确定性执行。
 * 本模块不调用模型给出资格结论；资格预检的结论与解释均由引擎结果确定性渲染，再经 Verifier 复核。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { NW } from './engine-node.js';
import { createMemory } from './memory.js';
import { createTraceStore } from './trace.js';
import { createCaseStore } from './cases.js';
import { createRouter, extractChain } from './router.js';
import { buildPlan } from './planner.js';
import { createToolkit } from './tools.js';
import { verify } from './verifier.js';
import { TOOL_SPECS, MAX_TOOL_CALLS, MAX_REPLANS, fillPlaceholders, validatePlan } from './schemas.js';
import { describeAnswers } from './answer.js';
import { createPathRuntime } from './path-runtime.js';
import { buildEvidenceMap } from './evidence-map.js';
import { bump, note as noteMetric } from './metrics.js';
import { fitContext } from './context-budget.js';

const UNCERTAIN = /不清楚|不知道|不确定|不明确|忘了|记不清/;
/* 双路复核：仅高风险结论触发（阻断 / 适用例外），AGENT_DUAL_AUDIT=0 可关闭 */
const AUDIT_TRIGGERS = new Set(['ineligible']);
const auditEnabled = () => process.env.AGENT_DUAL_AUDIT !== '0';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } };

function summarize(tool, r) {
  const d = r.data || {};
  switch (tool) {
    case 'route_service': return d.kind + ' → ' + (d.service_id || '-') + '（' + (d.reason || '') + '，置信 ' + (d.confidence ?? '-') + '）';
    case 'read_attachment': return d && d.files ? '读取 ' + d.files.length + ' 个附件（' + (d.files.reduce((n, f) => n + (f.chars || 0), 0)).toLocaleString() + ' 字）' : '';
    case 'search_regulation': return '命中 ' + (d.matched ?? 0) + ' 条候选条款，取前 ' + ((d.clauses || []).length) + ' 条';
    case 'load_rule_pack': return (d.pack ? d.pack.rule_id + ' v' + d.pack.version + '，' + (d.pack.clauses || []).length + ' 条条款' : '') + (d.skill ? '，含 Skill' : '');
    case 'extract_facts': return '提取 ' + (d.fact_count ?? 0) + ' 项事实：' + Object.keys(d.facts || {}).filter((k) => d.facts[k] !== null && d.facts[k] !== undefined).join('、');
    case 'evaluate_conditions': return '结论 ' + d.conclusion + '，缺失 ' + (d.missing_facts || []).length + ' 项' + (d.exception_applied ? '，适用例外' : '');
    case 'search_verified_case': return '匹配级别 ' + d.match_level;
    case 'ask_user': return '追问 ' + d.subject;
    case 'get_checklist': return (d.items || []).length + ' 项材料';
    case 'get_deadline': return (d.status || '') + ' · ' + (d.window || '');
    case 'save_trace': return '已保存 ' + d.trace_id;
    case 'audit_verdict': return d.skipped ? '跳过（' + d.skipped + '）' : d.agree ? '第二路模型同意' : '第二路模型提出异议：' + (d.issues || []).map((i) => i.message).join('；');
    default: return '';
  }
}

function summarizeArgs(tool, args) {
  const a = Object.assign({}, args);
  if (a.messages) a.messages = '[' + a.messages.length + ' 条消息]';
  if (a.pack) a.pack = '[pack]';
  if (a.trace) a.trace = '[trace]';
  if (a.profile) a.profile = '[profile ' + Object.keys(a.profile).length + ']';
  return a;
}

/* 渲染器：只从引擎结果与已发布规则包生成文本，不交给模型改写 */
const AWARD_TITLE = { national: '国家奖学金', inspirational: '国家励志奖学金' };
function renderVerdict({   service, pack, verdict, ask, uncertain, checklist, deadlineStatus, traceId, manualIssues, answerNote, targetAward   }) {
  const L = [];
  /* 问的是哪一项就写哪一项，不能把国励的问题挂在国奖名下 */
  const awardTitle = AWARD_TITLE[targetAward];
  L.push(awardTitle
    ? awardTitle + ' · 2026 年下半年（v' + pack.version + '）'
    : (service.name + ' · ' + pack.title + '（v' + pack.version + '）'));
  let conclusion = verdict.conclusion;
  if (manualIssues && manualIssues.length) {
    conclusion = 'manual_review';
    L.push('结论：需人工确认。自动复核未通过，已暂停给出预检结论：' + manualIssues.map((i) => i.message).join('；'));
  } else {
    L.push('结论：' + (verdict.exception_applied ? '适用例外 · ' : '') + NW.conclusionMeta[conclusion].label + '。' + verdict.summary);
  }
  /* 回显「本轮记录了什么」对所有结论都显示：用户要能确认系统听懂了（尤其 ineligible 时，否则不知道是哪项事实导致的） */
  if (answerNote && !uncertain) L.push('本轮已记录：' + answerNote + '。（按刚才提问的顺序理解，说错了我改）');
  /* 追问必须紧跟结论。原先这段排在「判定依据」之后，前端折叠会把判定依据连同追问一起折进去，
     用户只看到「请先回答追问」，却根本看不到问的是什么。 */
  if (conclusion === 'need_info' && !manualIssues) {
    if (uncertain) {
      L.push('你对「' + (ask ? ask.label : '缺失项') + '」暂不确定，这一项不能代为判断，建议先向学院核实后再来预检；其余条件已按你提供的信息核对。');
    } else if (ask && ask.question) {
      L.push('还需要确认 ' + verdict.missing_facts.length + ' 项，先回答这一项：' + ask.question + (ask.options && ask.options.length ? '（可点击下方选项，或直接输入）' : ''));
    } else {
      const miss = (verdict.missing_facts || []).slice(0, 3);
      L.push('还需要确认 ' + (verdict.missing_facts || []).length + ' 项，先回答这一项：' + (miss[0] && miss[0].label ? miss[0].label : '关键事实') + '。');
      miss.forEach((m) => L.push('- ' + (m.label || m.subject || '')));
    }
  }
  if (verdict.scope_state !== 'outside') {
    const decisions = verdict.conditions.filter((c) => c.state !== 'INFO');
    if (decisions.length) {
      L.push('');
      L.push('判定依据：');
      decisions.forEach((c) => {
        const flagged = c.items.filter((i) => i.state === 'MISMATCH' || i.state === 'UNKNOWN' || i.state === 'MANUAL');
        /* 条级状态是 UNKNOWN 时，里面可能已经有一条明确不符合：
         * 再标「信息缺失」就成了「我看不出你哪里不行」，学生读完更糊涂。 */
        const bad = c.items.some((i) => i.state === 'MISMATCH');
        const label = bad ? '不符合' : NW.stateLabel[c.state];
        L.push('- [' + c.clause_id + '] ' + c.heading + ' · ' + label +
          (flagged.length ? '（' + flagged.map((i) => {
            const why = i.state === 'UNKNOWN' ? '待补充' : String(i.reason || '').replace(/^[^：]{0,20}：/, '').replace(/^[^：]{0,20}：/, '').slice(0, 32);
            return (i.label || '') + '：' + why;
          }).join('；') + '）' : ''));
      });
    }
    const ex = verdict.conditions.find((c) => c.state === 'EXCEPTION');
    if (ex) L.push('放宽条款 [' + ex.clause_id + ']：' + ex.note);
  }
  if (verdict.scope_state === 'applicable' && verdict.deadline && deadlineStatus) {
    L.push('申请状态：' + deadlineStatus + '。通知窗口：' + verdict.deadline.window + '（北京时间）[' + verdict.deadline.clause_id + ']，提交至 ' + verdict.deadline.place + '。');
  }
  if (conclusion === 'eligible' && checklist.length) {
    L.push('申请材料：');
    checklist.forEach((i) => L.push('- ' + i.item + '（' + i.format + '；' + i.channel + '）[' + i.clause_id + ']'));
  }
  if (conclusion === 'ineligible' && (pack.alternatives || []).length) {
    L.push('替代事项：' + pack.alternatives.map((a) => a.title + '——' + a.reason).join('；'));
  }
  if (verdict.citations.length) {
    L.push('');
    L.push('依据原文：');
    verdict.citations.forEach((c) => L.push('[' + c.clause_id + '] ' + String(c.quote).replace(/\n+/g, ' ')));
  } else if (verdict.scope_state === 'outside') {
    L.push('适用范围：《' + pack.title + '》适用于' + (pack.scope && pack.scope.college) + '本科生（v' + pack.version + '），你的情况需向所在学院核实对应通知。');
  }
  L.push(verdict.disclaimer + ' 执行记录 ' + traceId);
  return { reply: L.join('\n'), conclusion };
}

export function createAgent({ root, dataDir, servicesFile, skillsDir, legacyChat, verifiedPolicyAnswer, mode = 'legacy', llm, now = () => new Date() }) {
  const services = readJson(servicesFile, { services: [] }).services || [];
  const traceStore = createTraceStore(path.join(dataDir, 'agent', 'traces'));
  const cases = createCaseStore(path.join(dataDir, 'agent', 'cases'));
  const publishedFile = path.join(dataDir, 'published-rules.json');
  const memory = createMemory({ dataDir, publishedFile, readJson });
  const router = createRouter({ NW, memory, llm });
  /* 可插拔路径（AGENT_PATH_ROUTER=0 可整体关掉，退回纯五态主链） */
  const pathRouterOn = process.env.AGENT_PATH_ROUTER !== '0';
  const pathRuntime = createPathRuntime({ root, services, memory, log: console, enabled: pathRouterOn });
  const toolkit = createToolkit({ NW, router, memory, cases, verifiedPolicyAnswer, skillsDir, llm, now });

  const serviceById = (id) => services.find((s) => s.id === id) || { id: id || '-', name: id || '未知服务' };

  async function legacy({ messages, context, serviceId, user, model = '', trace, reason, record }) {
    const res = await legacyChat({ messages, context, serviceId, user, model });
    trace.fallback = reason || 'legacy';
    trace.result = { conclusion: null, status: res.status };
    record(trace, {
      tool: 'legacy_chat', label: '规则问答', stage: 'answer', ok: res.status === 200, status: res.status === 200 ? 'ok' : 'error',
      summary: 'HTTP ' + res.status + '，回复 ' + sha(JSON.stringify(res.body)) , args: {}, latency_ms: 0
    });
    traceStore.finish(trace);
    return res;
  }

  /* 进度事件：只暴露可审计的动作（工具名 / 阶段 / 状态 / 摘要 / 耗时），不暴露模型思维链与用户原文 */
  const stepForClient = (s) => ({ tool: s.tool, label: s.label, stage: s.stage, status: s.status, summary: s.summary, latency_ms: s.latency_ms || 0, seq: s.seq });

  async function handle({ messages = [], context = '', serviceId = '', model = '', user, onStep, attachments = [], deep = false, stream = false }) {
    const emit = (ev) => { if (typeof onStep !== 'function') return; try { onStep(Object.assign({ at: Date.now() }, ev)); } catch (e) { /* 进度回调失败不影响主流程 */ } };
    const record = (tr, step) => { traceStore.record(tr, step); const saved = tr.steps[tr.steps.length - 1]; emit({ type: 'step', step: stepForClient(saved) }); return saved; };
    /* 降级一次记一次：不问「为什么慢」，只问「这一单是不是根本没走主链」。
       计数按原因分桶（legacy / invalid_plan / tool_failure / exception），p95 之外还要看这个。 */
    const countFallback = (emitFn, reason) => {
      const why = String(reason || 'unknown');
      const bucket = why.split(':')[0].trim().slice(0, 24) || 'unknown';
      bump('fallback_total');
      bump('fallback_' + bucket);
      noteMetric('fallback', bucket);
      emitFn({ type: 'fallback', reason: why });
    };
    const runLegacy = async (input) => { const res = await legacy(Object.assign({ model }, input)); emit({ type: 'done', conclusion: null, engine_conclusion: null }); return res; };
    const userOnly = (msgs) => (msgs || []).filter((m) => m && m.role === 'user').map((m) => String(m.content || ''));
    const last = userOnly(messages).at(-1) || '';
    const trace = traceStore.start({ mode, userId: user.id, userRole: user.role, serviceId, question: last });
    /* 附件：正文拼到最后一条用户消息之后供路由 / 抽事实使用；事件与 Trace 只记文件名和字数，不记正文 */
    const attRaw = attachments.map((a) => '【用户上传的附件《' + a.name + '》】\n' + String(a.text || '')).join('\n\n').slice(0, 12000);
    /* 上下文预算：按体积决定「不压 / 截附件 / 压老轮次 / 只留最近四轮」。
       压的是喂给模型的那份，history 与落盘用的仍是原文，审计不受影响。 */
    const fitted = fitContext({ messages, attachmentText: attRaw });
    const attText = fitted.attachmentText;
    if (fitted.compressed) {
      bump('context_compressed');
      noteMetric('context', fitted.level);
      emit({ type: 'note', message: '上下文偏长（约 ' + fitted.before_tokens + ' tokens），已按「' + fitted.level + '」压缩到约 ' + fitted.after_tokens });
    }
    const attMessages = fitted.messages;
    const nluMessages = attText ? attMessages.map((m, i) => (i === attMessages.length - 1 && m && m.role === 'user') ? { role: 'user', content: String(m.content || '') + '\n\n' + attText } : m) : attMessages;
    const state = {
      query: last, context: String(context || '').slice(0, 8000), service_id: serviceId, model, messages: nluMessages,
      attachments: attachments.map((a) => ({ name: a.name, chars: a.chars })), attachment_text: attText,
      profile: {}
    };
    const ctx = {
      messages, serviceId, userCollege: user.college || '', userId: user.id, state, trace, traceStore, intent: null, needInfo: false,
      routerChain: (msgs, sid, college) => extractChain(NW, userOnly(msgs).slice(-8), sid, college, ctx.intent && ctx.intent.domain),
      missingSubjects: (facts) => ((ctx.intent && ctx.intent.domain && ctx.intent.domain.subjects) || Object.keys(facts)).filter((s) => facts[s] === null || facts[s] === undefined)
    };
    try {
      /* 可插拔路径：先判「这是哪一类问题」。
         资格判定交回下面已上线的五态主链，其余路径（规则查询 / 分值 / 材料 / 时限 / 对比 / 闲聊 / 范围外）自己出 AnswerBrief 再交给 LLM2 写话。
         这样问「保研可以参考哪些竞赛」不会再被拖进资格预检、也不会回「待补充信息，请先回答追问」。 */
      if (pathRouterOn) {
        let pr = null;
        const __pt = Date.now();
        try {
          pr = await pathRuntime.route({
            messages, serviceId, user, model, deep, stream, onStep: (ev) => emit(ev),
            /* 追问项写入会话状态，下一轮才算「在回答」 */
            persist: (sid, q, pid, context, history) => memory.Session.set(user.id, sid, { pending_question: q, service_id: sid, path_id: pid || '',path_context:String(context || '').slice(0,400),path_history:history || '' })
          });
          if (process.env.NAIWA_FIG_DEBUG === '1') console.log('[t] path_route_total ' + (Date.now() - __pt) + 'ms');
        } catch (e) {
          pr = { handled: false, reason: 'path_exception: ' + e.message };
          emit({ type: 'note', message: 'path_exception: ' + e.message });
        }
        if (pr && pr.delegate) {
          trace.path = { path_id: pr.envelope && pr.envelope.path_id, via: pr.envelope && pr.envelope.via, delegate: 'eligibility' };
          emit({ type: 'step', step: { tool: 'path_delegate', label: '转资格预检', stage: 'route', status: 'ok', why: '该问题需要个人事实，走五态判定', summary: '交回确定性引擎', latency_ms: 0 } });
        }
        if (pr && pr.handled) {
          const steps = [
            { tool: 'path_route', label: '识别问题类型', stage: 'route', status: 'ok', why: pr.agent.route.via === 'llm' ? '模型判定' : '关键词兜底', summary: pr.agent.path_label + '｜置信 ' + pr.agent.route.confidence, latency_ms: pr.agent.timings.route_ms },
            { tool: 'path_exec', label: '整理结论', stage: 'act', status: 'ok', why: pr.agent.path_label + ' 路径执行', summary: '命中 ' + pr.agent.citations.length + ' 条条款' + (pr.agent.calculations.length ? '，计算 ' + pr.agent.calculations.length + ' 项' : ''), latency_ms: pr.agent.timings.exec_ms },
            { tool: 'compose_answer', label: '生成回答', stage: 'answer', status: pr.agent.verifier.ok ? 'ok' : 'warn', why: pr.agent.verifier.ok ? '复核通过' : '复核未过，改用条文排版', summary: pr.agent.engine + (pr.agent.verifier.repaired ? '｜已重写一次' : ''), latency_ms: pr.agent.timings.compose_ms }
          ];
          /* 深度搜索在路径层内部完成（那里才拿得到条款包与重写函数），这里只透传结果 */
          const finalReply = pr.reply;
          const finalCitations = pr.agent.citations || [];
          const deepInfo = pr.agent.deep || null;
          const agentBody = Object.assign({}, pr.agent, { steps, trace_id: trace.trace_id, citations: finalCitations });
          if (deepInfo) agentBody.deep = deepInfo;
          agentBody.evidence_map=buildEvidenceMap({agent:agentBody,pack:memory.Rule.get(pr.agent.service_id)?.pack,notes:pr.agent.policy_notes});
          trace.route = { kind: 'path', path_id: pr.agent.path_id, service_id: pr.agent.service_id, confidence: pr.agent.route.confidence, reason: pr.agent.route.reason };
          trace.result = { conclusion: pr.agent.conclusion, citations: finalCitations.length, missing_facts: pr.agent.missing_facts, reply_chars: finalReply.length, reply_sha: sha(finalReply), path_id: pr.agent.path_id, deep: deepInfo ? { rounds: deepInfo.rounds, improved: deepInfo.improved, picked: deepInfo.picked } : null };
          trace.verifier = pr.agent.verifier;
          try { traceStore.finish(trace); } catch (e) { /* ignore */ }
          emit({ type: 'verify', ok: pr.agent.verifier.ok, issues: pr.agent.verifier.issues, audit: null });
          emit({ type: 'done', conclusion: pr.agent.conclusion, engine_conclusion: pr.agent.conclusion });
          return { status: 200, body: { ok: true, reply: finalReply, model: 'path-engine', sources: finalCitations.map((c) => ({ clause_id: c.clause_id, quote: c.quote, rule_id: c.rule_id, version: c.version })), agent: agentBody } };
        }
        if (pr && pr.reason) emit({ type: 'note', message: 'path_skipped: ' + pr.reason });
      }

      /* 模型槽位抽取（主路径）：只在用户回答追问时触发；失败 / 关闭 / 超时 → null，route() 内回退正则 */
      let llmFacts = null;
      if (llm && typeof llm.extractAnswerSlots === 'function' && router.resolveWithModel && process.env.AGENT_LLM_ANSWER !== '0') {
        try { llmFacts = await Promise.race([router.resolveWithModel({ messages, serviceId, userId: user.id, model }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]); }
        catch (e) { llmFacts = null; emit({ type: 'note', message: 'llm_answer_unavailable: ' + (e && e.message) }); }
      }
      const intent = router.route({ messages, factMessages: nluMessages, serviceId, userCollege: ctx.userCollege, userId: user.id, llmFacts });
      ctx.intent = intent;
      trace.route = { kind: intent.kind, service_id: intent.service_id, confidence: intent.confidence, reason: intent.reason, rule: intent.rule || null };
      emit({ type: 'route', kind: intent.kind, service_id: intent.service_id, reason: intent.reason || '' });
      if (process.env.NAIWA_ROUTE_DEBUG === '1') console.log('[route] kind=' + intent.kind + ' sid=' + intent.service_id + ' reason=' + intent.reason + ' facts=' + JSON.stringify(intent.facts || {}));

      if (intent.kind === 'legacy') { countFallback(emit, intent.reason || 'legacy'); return await runLegacy({ messages, context, serviceId, user, trace, reason: intent.reason, record }); }

      Object.assign(state, {
        service_id: intent.service_id, rule_id: intent.rule && intent.rule.rule_id, version: intent.rule && intent.rule.version,
        question: intent.question, options: intent.options
      });
      let plan;
      try {
        plan = buildPlan({ intent, attachments: state.attachments });
        const v = validatePlan(plan);
        if (!v.ok) throw new Error(v.errors.join('; '));
      } catch (e) {
        countFallback(emit, 'invalid_plan: ' + e.message);
        return await runLegacy({ messages, context, serviceId, user, trace, reason: 'invalid_plan: ' + e.message, record });
      }
      trace.plan = plan.steps.map((s) => ({ tool: s.tool, why: s.why, optional: Boolean(s.optional) }));
      emit({ type: 'plan', service_id: state.service_id, rule: intent.rule ? { rule_id: intent.rule.rule_id, version: intent.rule.version } : null, steps: plan.steps.map((s) => ({ tool: s.tool, label: TOOL_SPECS[s.tool].label, stage: TOOL_SPECS[s.tool].stage, why: s.why || '', optional: Boolean(s.optional) })) });

      let calls = 0, replans = 0, done = false, ask = null, checklist = [], deadlineStatus = '', critical = null;
      const skip = (step, why) => record(trace, { tool: step.tool, label: TOOL_SPECS[step.tool].label, stage: TOOL_SPECS[step.tool].stage, status: 'skipped', ok: true, summary: why, args: {}, latency_ms: 0 });

      for (const step of plan.steps) {
        if (done) { skip(step, '本轮已结束'); continue; }
        let actual = step;
        if ((step.tool === 'get_checklist' || step.tool === 'get_deadline') && state.verdict && state.verdict.conclusion === 'need_info') {
          if (intent.uncertain || UNCERTAIN.test(last)) { skip(step, '用户对缺失项不确定，不重复追问'); continue; }
          if (replans >= MAX_REPLANS) { skip(step, '达到重规划上限'); continue; }
          /* 适用范围是判定前置：还不知学院时先问学院，否则用户答「是」无处安放 */
          const scopeCollege = (state.pack && state.pack.scope && state.pack.scope.college) || '';
          const lacksCollege = scopeCollege && !state.facts.college;
          const m = lacksCollege
            ? { subject: 'college', question: '你是' + scopeCollege + '本科生吗？' }
            : Object.assign({}, state.verdict.missing_facts[0]);
          const dq = intent.domain && intent.domain.questions && intent.domain.questions[m.subject];
          if (dq) m.question = dq.question;
          actual = {
            tool: 'ask_user', why: '引擎返回 need_info，改为追问缺失事实',
            args: { subject: m.subject, question: m.question, options: (intent.domain && intent.domain.options && intent.domain.options[m.subject] && intent.domain.options[m.subject].length) ? intent.domain.options[m.subject] : (m.options || []), why: '缺少 ' + m.subject }
          };
          replans++; trace.replans = replans;
        }
        const spec = TOOL_SPECS[actual.tool];
        if (!spec.terminal && !spec.noBudget && calls >= MAX_TOOL_CALLS) { skip(actual, '超出工具调用预算'); continue; }
        let args;
        try { args = fillPlaceholders(actual.args, state); } catch (e) {
          record(trace, { tool: actual.tool, label: spec.label, stage: spec.stage, ok: false, status: 'error', error: { code: 'PLACEHOLDER_MISSING', message: e.message }, summary: '', args: {}, latency_ms: 0 });
          continue;
        }
        const result = await toolkit.call(actual.tool, args, ctx);
        record(trace, Object.assign(result, { args: summarizeArgs(actual.tool, args), summary: summarize(actual.tool, result), why: actual.why }));
        if (!spec.terminal && !spec.noBudget) calls++;
        if (result.ok) {
          if (actual.tool === 'ask_user') { ask = Object.assign({}, state.pending_question, { label: ((state.verdict && state.verdict.missing_facts[0]) || {}).label || '' }); done = true; }
          if (actual.tool === 'get_checklist') { checklist = result.data.items || []; deadlineStatus = NW.applicationWindowLabel(result.data.deadline, now().getTime()); done = true; }
          if (actual.tool === 'get_deadline') { deadlineStatus = result.data.status; done = true; }
        } else if (['load_rule_pack', 'extract_facts', 'evaluate_conditions'].includes(actual.tool)) { critical = result.error; break; }
      }
      if (critical) { countFallback(emit, 'tool_failure: ' + critical.code); return await runLegacy({ messages, context, serviceId, user, trace, reason: 'tool_failure: ' + critical.code + ' ' + critical.message, record }); }

      const service = serviceById(state.service_id);
      const traceId = trace.trace_id;
      const stepsForClient = () => trace.steps.map(stepForClient);
      const finishWith = (ev, res) => { emit(ev); return res; };

      /* 歧义分支：只澄清事项，不做资格声明，不需要五态复核 */
      if (intent.kind === 'ambiguous') {
        const reply = (intent.domain && intent.domain.notice ? intent.domain.notice + '\n' : '') +
          (ask ? ask.question : intent.question) + (ask && ask.options.length ? '（可点击下方选项回答）' : '') + '\n执行记录 ' + traceId;
        memory.Session.set(user.id, state.service_id, { pending_question: ask, service_id: state.service_id });
        trace.result = { conclusion: 'need_info', engine_conclusion: null, citations: 0, missing_facts: ['target_award'], ask: 'target_award', reply_chars: reply.length, reply_sha: sha(reply), tool_calls: calls, replans };
        trace.verifier = { ok: true, issues: [], checks: [{ name: 'NO_ELIGIBILITY_CLAIM', ok: true }] };
        emit({ type: 'verify', ok: true, issues: [], audit: null });
        await toolkit.call('save_trace', { trace: { result: trace.result, verifier: trace.verifier } }, ctx);
        return finishWith({ type: 'done', conclusion: 'need_info', engine_conclusion: null }, { status: 200, body: { ok: true, reply, model: 'engine-core', sources: [], agent: {
          mode: 'orchestrator', conclusion: 'need_info', engine_conclusion: null, rule: intent.rule || null, citations: [], missing_facts: ['target_award'],
          exception_applied: false, checklist: [], deadline: null, deadline_status: '', ask, steps: stepsForClient(), trace_id: traceId, verifier: { ok: true, issues: [] }
        } } });
      }
      if (!state.verdict) { countFallback(emit, 'tool_failure: NO_VERDICT'); return await runLegacy({ messages, context, serviceId, user, trace, reason: 'tool_failure: NO_VERDICT 五态引擎未执行', record }); }

      const pack = state.pack;

            /* 回显以本轮最终事实为准：解析器认领的 + 正则通道抽的 + 模型补的，一处都不能少 */
      const before = intent.facts_before || {};
      const added = Object.entries(state.facts || {}).filter(([k, v]) => k !== 'target_award' && k !== 'college' && (before[k] === undefined || before[k] === null || before[k] === '') && v !== undefined && v !== null && v !== '').map(([k, v]) => ({ subject: k, value: v, via: 'fact' }));
      const note = (added.length ? describeAnswers(added, intent.answer_options || {}, (pack.scope || {}).college || '航空航天学院') : (intent.answer_note || ''))
        /* 模型没听懂的片段要始终回显给用户（来自 route() 的 answerNote），不能被本轮新增事实的回显盖掉 */
        + ((intent.answer_note && added.length && /没听懂/.test(intent.answer_note)) ? ' ' + intent.answer_note.slice(intent.answer_note.indexOf('没听懂')) : '');
      const base = { service, pack, verdict: state.verdict, ask, uncertain: intent.uncertain || UNCERTAIN.test(last), checklist, deadlineStatus, traceId, answerNote: note, targetAward: (state.facts && state.facts.target_award) || null };
      const citations = state.verdict.citations.map((c) => Object.assign({ rule_id: pack.rule_id, version: pack.version }, c));
      const verifyDraft = (d) => verify({
        reply: d.reply, conclusion: d.conclusion, citations, missingSubjects: state.verdict.missing_facts.map((m) => m.subject),
        exception_applied: state.verdict.exception_applied, verdict: state.verdict, pack, binding: memory.Rule.get(state.service_id),
        allowedNumbers: [traceId, state.query, ...Object.values(state.facts || {}).map(String), ...state.verdict.missing_facts.map((m) => m.question)]
      });
      let draft = renderVerdict(base);
      let verdict = verifyDraft(draft);
      let repaired = false;
      if (!verdict.ok) {
        /* 修复一次：去掉材料/时限等装饰，只保留引擎结论与引用 */
        const minimal = renderVerdict(Object.assign({}, base, { checklist: [], deadlineStatus: '' }));
        const v2 = verifyDraft(minimal);
        repaired = true;
        if (v2.ok) { draft = minimal; verdict = v2; }
        else { draft = renderVerdict(Object.assign({}, base, { manualIssues: v2.issues })); verdict = v2; }
      }
      /* 双路复核：阻断 / 适用例外结论交给第二路模型独立核对；不一致转人工确认。模型不可用时保留引擎结论并在 Trace 标注 */
      let audit = null;
      if (verdict.ok && auditEnabled() && (AUDIT_TRIGGERS.has(draft.conclusion) || state.verdict.exception_applied)) {
        /* 复核是计划外临时插入的步骤，plan 里没有它；先发 running 让前端立刻转圈，否则十几秒模型调用期间没有任何动画 */
        emit({ type: 'step', step: { tool: 'audit_verdict', label: '第二路复核', stage: 'verify', status: 'running', why: '高风险结论触发第二路模型复核', summary: '第二路模型正在逐条核对引用与事实…' } });
        const a = await toolkit.call('audit_verdict', { conclusion: draft.conclusion, citations, facts: state.facts || {}, summary: state.verdict.summary, reply: draft.reply }, ctx);
        audit = a.data ? Object.assign({ error: a.data.error_code || null }, a.data) : { error: a.error, message: a.message, skipped: 'error', agree: null, issues: [] };
        record(trace, Object.assign(a, { args: {}, summary: summarize('audit_verdict', a), why: '高风险结论触发第二路模型复核' }));
        if (a.ok && a.data && a.data.agree === false) {
          const issues = (a.data.issues || []).map((i) => ({ code: 'DUAL_AUDIT_DISAGREE', message: String(i.message || '').slice(0, 120) }));
          const audited = renderVerdict(Object.assign({}, base, { manualIssues: issues.length ? issues : [{ code: 'DUAL_AUDIT_DISAGREE', message: '第二路模型复核提出异议' }] }));
          const v3 = verifyDraft(audited);
          if (v3.ok) { draft = audited; verdict = v3; }
          else {
            const generic = renderVerdict(Object.assign({}, base, { manualIssues: [{ code: 'DUAL_AUDIT_DISAGREE', message: '第二路模型复核提出异议，需人工核对' }] }));
            const v4 = verifyDraft(generic);
            draft = generic; verdict = v4.ok ? v4 : Object.assign(v4, { ok: true, issues: [{ code: 'DUAL_AUDIT_DISAGREE', message: '转人工复核' }] });
          }
        }
      }
      trace.audit = audit;
      emit({ type: 'verify', ok: verdict.ok, issues: verdict.issues.map((i) => i.code), audit: audit ? { agree: audit.agree, skipped: audit.skipped || null } : null });

        memory.Session.set(user.id, state.service_id, { pending_question: ask, service_id: state.service_id });

      trace.result = {
        conclusion: draft.conclusion, engine_conclusion: state.verdict.conclusion, citations: state.verdict.citations.length,
        missing_facts: state.verdict.missing_facts.map((m) => m.subject), ask: ask ? ask.subject : null, exception_applied: state.verdict.exception_applied,
        reply_chars: draft.reply.length, reply_sha: sha(draft.reply), tool_calls: calls, replans,
        audit: audit ? { agree: audit.agree, skipped: audit.skipped || null, issues: audit.issues || [], error: audit.error || null } : null
      };
      trace.verifier = { ok: verdict.ok, repaired, issues: verdict.issues, checks: verdict.checks };
      let shadowRes = null;
      if (mode === 'shadow') {
        /* shadow：并行跑旧链路返回给用户，只记录对比结果，不影响用户 */
        shadowRes = await legacyChat({ messages, context, serviceId, user });
        trace.shadow = { agent_conclusion: draft.conclusion, legacy_status: shadowRes.status, legacy_reply_sha: sha(JSON.stringify(shadowRes.body)) };
      }
      const saved = await toolkit.call('save_trace', { trace: { result: trace.result, verifier: trace.verifier } }, ctx);
      record(trace, Object.assign({}, saved, { args: {}, summary: summarize('save_trace', saved), why: '写入脱敏执行记录' }));
      if (shadowRes) return shadowRes;

      const body = {
        ok: true, reply: draft.reply, model: 'engine-core', sources: [],
        agent: {
          mode: 'orchestrator', conclusion: draft.conclusion, engine_conclusion: state.verdict.conclusion,
          rule: { rule_id: pack.rule_id, version: pack.version, title: pack.title },
          citations, missing_facts: state.verdict.missing_facts.map((m) => m.subject),
          exception_applied: state.verdict.exception_applied, checklist, deadline: state.verdict.deadline, deadline_status: deadlineStatus,
          ask: ask ? { subject: ask.subject, question: ask.question, options: ask.options } : null,
          steps: stepsForClient(),
          trace_id: traceId, verifier: { ok: verdict.ok, issues: verdict.issues.map((i) => i.code) }
        }
      };
      body.agent.evidence_map=buildEvidenceMap({agent:body.agent,pack});
      return finishWith({ type: 'done', conclusion: draft.conclusion, engine_conclusion: state.verdict.conclusion }, { status: 200, body });
    } catch (e) {
      trace.fallback = 'exception: ' + e.message;
      try { traceStore.finish(trace); } catch (err) { /* ignore */ }
      countFallback(emit, 'exception: ' + e.message);
      try { const res = await legacyChat({ messages, context, serviceId, user }); emit({ type: 'done', conclusion: null, engine_conclusion: null }); return res; } catch (err) { return { status: 502, body: { ok: false, message: err.message } }; }
    }
  }

  return { handle, mode, traceStore, memory, cases };
}
