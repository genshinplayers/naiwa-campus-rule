/* 工具注册表：Schema 校验、超时、最多 1 次重试、统一错误码。
 * 每个工具返回 { ok, data, error, latency_ms }；失败不得伪造成功。
 * 所有工具复用已有资产：五态内核、已发布绑定、verified-answers、黄金案例。
 */
import fs from 'node:fs';
import { measure } from './metrics.js';
import path from 'node:path';
import { TOOL_SPECS, validateArgs, needsConfirmation } from './schemas.js';
import { fromLegacy } from './error-codes.js';
import { factsFromMessages } from './transcript.js';

const READ_ONLY_RETRY = new Set(['search_regulation', 'load_rule_pack']);

function withTimeout(promise, ms) {
  let timer;
  const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('工具超时 ' + ms + 'ms'), { code: 'TIMEOUT' })), ms); });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

function terms(text) {
  const lower = String(text || '').toLowerCase();
  const out = new Set(lower.match(/[a-z0-9%]{2,}/g) || []);
  const cjk = (lower.match(/[\u4e00-\u9fa5]+/g) || []).join('');
  for (let i = 0; i + 2 <= cjk.length; i++) out.add(cjk.slice(i, i + 2));
  return Array.from(out);
}

export function createToolkit({ NW, router, memory, cases, verifiedPolicyAnswer, skillsDir, llm, now = () => new Date() }) {
  const userMessages = (messages) => (messages || []).filter((m) => m && m.role === 'user').map((m) => String(m.content || ''));
  const lastUser = (messages) => userMessages(messages).at(-1) || '';

  const impl = {
    async route_service(args, ctx) {
      const intent = router.route({ messages: ctx.messages, serviceId: args.service_id || ctx.serviceId, userCollege: ctx.userCollege, userId: ctx.userId });
      return {
        kind: intent.kind, service_id: intent.service_id, confidence: intent.confidence, candidates: intent.candidates,
        reason: intent.reason, rule: intent.rule || null
      };
    },

    async search_regulation(args, ctx) {
      const serviceId = args.service_id || ctx.serviceId;
      const binding = memory.Rule.get(serviceId);
      if (!binding) return { error: 'SERVICE_NOT_PUBLISHED', message: '服务 ' + serviceId + ' 没有已发布绑定', clauses: [] };
      const pack = binding.pack;
      const querySet = terms([args.query, pack.title].join(' '));
      const scored = [];
      for (const clause of pack.clauses || []) {
        const hay = [clause.article, clause.heading, clause.text].join(' ').toLowerCase();
        let score = 0;
        for (const t of querySet) if (t.length >= 2 && hay.includes(t)) score++;
        if ((clause.conditions || []).length) score += 1;
        if (score > 0) scored.push({ rule_id: pack.rule_id, version: pack.version, clause_id: clause.clause_id, heading: clause.heading || '', quote: clause.text, score });
      }
      scored.sort((a, b) => b.score - a.score);
      const top = scored.slice(0, Number(args.top_k) || 5);
      return { rule_id: pack.rule_id, version: pack.version, clauses: top, matched: scored.length };
    },

    async load_rule_pack(args, ctx) {
      const serviceId = ctx.intent.service_id || ctx.serviceId;
      const binding = memory.Rule.get(serviceId);
      if (!binding) return { error: 'SERVICE_NOT_PUBLISHED', message: '服务 ' + serviceId + ' 没有已发布绑定' };
      /* 绑定元数据与包内容必须一致，防止发布文件被手工改动后静默生效 */
      if ((binding.rule_id && binding.rule_id !== binding.pack.rule_id) || (binding.version && binding.version !== binding.pack.version)) {
        return { error: 'BINDING_INCONSISTENT', message: '发布绑定与规则包版本不一致，请重新发布' };
      }
      if (binding.pack.rule_id !== args.rule_id || binding.pack.version !== args.version) {
        return { error: 'VERSION_MISMATCH', message: '请求的规则版本不是当前发布版本' };
      }
      ctx.state.pack = binding.pack;
      let skill = '';
      const skillFile = path.join(skillsDir, binding.pack.rule_id, 'SKILL.md');
      if (fs.existsSync(skillFile)) skill = fs.readFileSync(skillFile, 'utf8').slice(0, 1500);
      return { pack: binding.pack, skill, source: binding.source || 'submission_review', published_at: binding.published_at || null };
    },

    /* 读取对话附件：正文在 handle() 入口已按用户加载并截断，这里只回传，不再碰文件系统 */
    async read_attachment(args, ctx) {
      const files = (ctx.state.attachments || []).map((a) => ({ name: a.name, chars: a.chars }));
      if (!files.length) return { error: 'NO_ATTACHMENT', message: '本轮没有附件' };
      return { files, text: (ctx.state.attachment_text || '').slice(0, 12000) };
    },

    async extract_facts(args, ctx) {
      const serviceId = ctx.intent.service_id || ctx.serviceId;
      const chain = ctx.routerChain(args.messages, serviceId, ctx.userCollege);
      const profileFacts = factsFromMessages(args.messages || []);
      /* 以 router 的最终 facts 为准：它已做多轮累积，并含本轮「简短回答」解析出的值（0 也算已知）。
         合并时跳过 null/undefined：否则解析链路的空值会把档案里已确认的事实（尤其 college）冲掉，导致每轮重问 */
      const facts = Object.assign({}, profileFacts);
      for (const src of [chain.previous ? chain.previous.facts : null, ctx.intent.facts]) {
        for (const [k, v] of Object.entries(src || {})) if (v !== null && v !== undefined) facts[k] = v;
      }
      facts.target_award = ctx.intent.facts && ctx.intent.facts.target_award || facts.target_award || null;
      if (ctx.userCollege && !facts.college) facts.college = ctx.userCollege;
      const evidence = Object.assign({}, chain.evidence);
      for (const k of Object.keys(profileFacts)) if (!evidence[k]) evidence[k] = 'profile';
      if (process.env.AGENT_LLM_EXTRACT === '1' && llm && llm.extractFacts) {
        const extra = await llm.extractFacts({ messages: args.messages, subjects: ctx.missingSubjects(facts) });
        for (const [k, v] of Object.entries(extra || {})) if (facts[k] === undefined || facts[k] === null) { facts[k] = v; evidence[k] = 'llm'; }
      }
      ctx.state.facts = facts;
      ctx.state.evidence = evidence;
      return { facts, evidence_spans: evidence, fact_count: Object.values(facts).filter((v) => v !== null && v !== undefined).length };
    },

    async evaluate_conditions(args, ctx) {
      const pack = ctx.state.pack || (memory.Rule.get(ctx.intent.service_id) || {}).pack;
      if (!pack) return { error: 'PACK_NOT_LOADED', message: '规则包未加载' };
      if (pack.rule_id !== args.rule_id || pack.version !== args.version) return { error: 'VERSION_MISMATCH', message: '规则版本与已发布绑定不一致' };
      const verdict = NW.evaluate(pack, args.facts);
      /* 已经明确答出一条硬条件不满足时，不再追问剩下的缺失项。
       * 场景：学生说「我没通过困难认定」，引擎仍按 hasUnknown 判 need_info，
       * 接着追问「你是本科生还是研究生」——学生只会以为再答一句就能过。 */
      if (verdict.conclusion === 'need_info') {
        const hardBad = (verdict.conditions || []).filter(
          (c) => c.items.some((i) => i.state === 'MISMATCH' && i.impact !== 'soft')
        );
        if (hardBad.length) {
          verdict.conclusion = 'ineligible';
          verdict.summary = '你已提供的信息里有一项是硬条件不满足，剩下的项不用再核也不影响结果。';
          verdict.stopped_by = 'hard_mismatch';
          verdict.missing_facts = [];
          verdict.checklist = [];
        }
      }
      ctx.state.verdict = verdict;
      return {
        conclusion: verdict.conclusion, summary: verdict.summary, rule_id: verdict.rule_id, rule_version: verdict.rule_version,
        exception_applied: verdict.exception_applied, scope_state: verdict.scope_state,
        missing_facts: (verdict.missing_facts || []).map((m) => ({ subject: m.subject, label: m.label, impact: m.impact })),
        clause_results: verdict.conditions.map((c) => ({ clause_id: c.clause_id, heading: c.heading, state: c.state }))
      };
    },

    async search_verified_case(args, ctx) {
      const verified = verifiedPolicyAnswer ? verifiedPolicyAnswer(lastUser(ctx.messages), ctx.intent.service_id) : null;
      if (verified) return { case: { kind: 'verified_answer', reply: verified.reply }, match_level: 'verified' };
      const m = cases.match({ serviceId: ctx.intent.service_id, ruleId: args.rule_id, version: args.version, facts: args.facts || ctx.state.facts });
      return { case: m.case, match_level: m.match_level };
    },

    async ask_user(args, ctx) {
      ctx.state.pending_question = { subject: args.subject, question: args.question, options: args.options };
      ctx.needInfo = true;
      return { answer: null, source: 'pending', subject: args.subject };
    },

    async get_checklist(args, ctx) {
      const v = ctx.state.verdict;
      if (!v) return { error: 'VERDICT_MISSING', message: '尚未完成五态判定' };
      return { items: v.checklist, deadline: v.deadline };
    },

    async get_deadline(args, ctx) {
      const v = ctx.state.verdict;
      if (!v || !v.deadline) return { error: 'DEADLINE_MISSING', message: '当前规则包没有申请窗口' };
      return Object.assign({}, v.deadline, { status: NW.applicationWindowLabel(v.deadline, now().getTime()) });
    },

    async audit_verdict(args, ctx) {
      if (process.env.AGENT_DUAL_AUDIT === '0') return { skipped: 'disabled', agree: null, issues: [] };
      if (!llm || typeof llm.auditVerdict !== 'function') return { skipped: 'no_llm', agree: null, issues: [] };
      try {
        const r = await withTimeout(llm.auditVerdict({
          pack_title: (ctx.state.pack || {}).title || '', rule_id: args.conclusion && (ctx.state.pack || {}).rule_id, version: (ctx.state.pack || {}).version,
          conclusion: args.conclusion, citations: args.citations || [], facts: args.facts || {}, summary: args.summary || '', reply: args.reply || '', model: ctx.state.model || ''
        }), TOOL_SPECS.audit_verdict.timeout_ms);
        return { agree: r.agree === true, issues: Array.isArray(r.issues) ? r.issues.map((i) => ({ code: i.code || 'DISAGREE', message: String(i.message || '').slice(0, 160) })) : [], model: r.model || null };
      } catch (e) {
        /* 不返回 error 键：复核故障不是本轮失败，保留引擎结论，由 Trace 记录 */
        return { error_code: e.code === 'TIMEOUT' ? 'TIMEOUT' : 'AUDIT_FAILED', message: e.message, skipped: e.code === 'TIMEOUT' ? 'timeout' : 'error', agree: null, issues: [] };
      }
    },

    async save_trace(args, ctx) {
      const id = ctx.traceStore.finish(ctx.trace, args.trace);
      return { trace_id: id };
    }
  };

  async function callRaw(tool, args, ctx) {
    const spec = TOOL_SPECS[tool];
    const started = Date.now();
    const fail = (error, message) => ({ tool, label: spec ? spec.label : tool, stage: spec ? spec.stage : '', ok: false, status: 'error', error: { code: fromLegacy(error), legacy_code: error, message }, latency_ms: Date.now() - started });
    if (!spec) return fail('UNKNOWN_TOOL', '工具不在白名单：' + tool);
    /* 有副作用的工具没拿到确认就不执行：宁可这一步失败，也不能替用户提交/撤回 */
    if (needsConfirmation(tool) && !(ctx && ctx.confirmed)) return fail('TOOL_NOT_ALLOWED', '这个操作需要先确认：' + spec.label);
    const v = validateArgs(tool, args);
    if (!v.ok) return fail('INVALID_ARGS', JSON.stringify(v.errors));
    const run = async () => {
      const out = await withTimeout(impl[tool](args, ctx), spec.timeout_ms);
      if (out && out.error) throw Object.assign(new Error(out.message || out.error), { code: out.error });
      return out;
    };
    try {
      let data = await run();
      if (READ_ONLY_RETRY.has(tool) && data && Array.isArray(data.clauses) && !data.clauses.length) data = await run();
      return { tool, label: spec.label, stage: spec.stage, ok: true, status: 'ok', data, latency_ms: Date.now() - started };
    } catch (e) {
      if (READ_ONLY_RETRY.has(tool) && e.code !== 'SERVICE_NOT_PUBLISHED' && e.code !== 'VERSION_MISMATCH') {
        try { return { tool, label: spec.label, stage: spec.stage, ok: true, status: 'ok', retried: true, data: await run(), latency_ms: Date.now() - started }; } catch (e2) { return fail(e2.code || 'TOOL_ERROR', e2.message); }
      }
      return fail(e.code || 'TOOL_ERROR', e.message);
    }
  }

  /* 工具耗时统一在这里记：单个工具 1ms 还是 12s，出问题时一眼能看出是谁拖的 */
  const call = (tool, args, ctx) => measure('tool_ms', () => callRaw(tool, args, ctx));
  return { call, impl };
}
