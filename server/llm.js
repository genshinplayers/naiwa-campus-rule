/* 可选：用 OpenAI 兼容接口把条款抽成条件；没有配置时返回原包。
 * 模型调用顺序：用户选择的模型优先；否则按 model-catalog 的优先级（GLM-4.7-Flash 最高）。
 * 任一模型失败（401/429/503/超时/空响应）自动尝试下一个，错误里不打印密钥。
 */
import { MODEL_CANDIDATES, modelById, orderedModels, providerConfig, endpointsFor, markEndpointFailed, markEndpointOk } from './model-catalog.js';

const ALLOWED_OPS = new Set(['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in', 'not_in', 'exists', 'between']);

function env(name, fallback) {
  return (process.env[name] || fallback || '').trim();
}

function numberEnv(name, fallback) {
  const n = Number(env(name, String(fallback)));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function stripFence(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  return s;
}

function readContent(data) {
  /* 万擎（StreamLake）报错不走标准 error 字段，而是 ResponseMeta.ErrorCode/ErrorMessage */
  const meta = data && data.ResponseMeta;
  if (meta && meta.ErrorCode) throw new Error(meta.ErrorCode + '：' + String(meta.ErrorMessage || '').slice(0, 160));
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  let content = msg && msg.content;
  if (Array.isArray(content)) content = content.map((x) => (x && (x.text || x.content)) || '').join('');
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('模型返回为空');
  }
  return content;
}

export function llmProviderStatus() {
  const zhipu = providerConfig('zhipu');
  const siliconflow = providerConfig('siliconflow');
  const top = modelById('glm-4.7-flash') || MODEL_CANDIDATES[0];
  const last = modelById('XingChenAGI/Xing4.1-Preview') || MODEL_CANDIDATES[MODEL_CANDIDATES.length - 1];
  return {
    primary: { label: 'GLM', configured: Boolean(zhipu.key), base: zhipu.base, model: top.id },
    fallback: { label: '硅基流动', configured: Boolean(siliconflow.key), base: siliconflow.base, model: last.id },
    models: MODEL_CANDIDATES.map((m) => ({ id: m.id, label: m.label, provider: m.provider, providerLabel: m.providerLabel, badge: m.badge, priority: m.priority }))
  };
}

async function postChat(provider, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(provider.base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + provider.key },
      signal: ctrl.signal,
      body: JSON.stringify(body)
    });
  } finally {
    clearTimeout(timer);
  }
}

/* 一个模型可能挂多个平台（DeepSeek 走硅基流动 + 万擎）：
 * 按 endpointsFor 的随机顺序逐个试，第一个成功就返回。
 * 这样每次调用落在哪个 key 上是随机的，而任一通道不可用时又不会让整条请求失败。 */
async function attemptModel(model, body, { allowJsonMode = true } = {}) {
  const endpoints = endpointsFor(model);
  const trails = [];
  for (const ep of endpoints) {
    const p = providerConfig(ep.provider);
    if (!p.key) { trails.push(ep.provider + '：未配置 key'); continue; }
    try {
      /* DeepSeek V4.1 默认带思考，短回答时 reasoning 会把 max_tokens 吃光、content 返回 null。
         基元律动支持 thinking.type=disabled，关掉后同样长度只花 2 个 token，且更快。 */
      const epBody = Object.assign({}, body, { model: ep.model });
      if (ep.provider === 'tokenrhythm') epBody.thinking = { type: 'disabled' };
      let res = await postChat(p, epBody, p.timeoutMs);
      /* 部分模型不支持 response_format；仅对 400 去掉后重试一次。 */
      if (!res.ok && res.status === 400 && allowJsonMode && body.response_format) {
        const retryBody = Object.assign({}, epBody);
        delete retryBody.response_format;
        res = await postChat(p, retryBody, p.timeoutMs);
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 180);
        throw new Error('HTTP ' + res.status + (detail ? '：' + detail : ''));
      }
      const data = await res.json();
      markEndpointOk(ep);
      return { content: readContent(data).trim(), model: ep.model, provider: ep.provider, label: p.label, endpoint: ep.provider };
    } catch (e) {
      /* 401/403/429/超时都算通道故障，冷置一段时间，下次不再挡在前面 */
      markEndpointFailed(ep);
      trails.push(p.label + '：' + e.message);
    }
  }
  throw new Error(trails.join(' | ') || '没有可用通道');
}

async function callWithFallback({ body, allowJsonMode = true, model = '' } = {}) {
  const candidates = orderedModels(model);
  const attempts = [];

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const out = await attemptModel(candidate, body, { allowJsonMode });
      return Object.assign(out, { fallback: i > 0, attempts });
    } catch (e) {
      attempts.push(`${candidate.label}：${e.message}`);
    }
  }

  throw new Error('所有模型均不可用：' + attempts.join(' | '));
}

export async function enrichPack(pack) {
  const clauseInput = pack.clauses.map((c) => ({ clause_id: c.clause_id, article: c.article, heading: c.heading, text: c.text }));

  const system = [
    '你是校园规范性文件的结构化助手。只输出 JSON，不要解释，不要 Markdown 代码块。',
    '把每条条款拆成可执行条件；无法确定的条件不要编造，留空或标记 discretion。',
    '输出结构：{"clauses":[{"clause_id":"","article":"","heading":"","text":"","conditions":[{"cond_id":"","subject":"","label":"","op":"eq|neq|lt|lte|gt|gte|in|not_in|exists|between","value":null,"unit":"","source":"user|system|document","applies_to":"both|national|inspirational","discretion":false}],"exceptions":[{"exception_id":"","when":[{"subject":"","op":"eq","value":null}],"then":""}],"checklist":[{"item":"","format":"","channel":"","required":true}],"deadline":{"window":"","place":"","note":""}}]}',
    '保留原文，不得改写条款；没有材料/时限就返回空数组或 null。',
    'conditions 的 subject 必须使用用户可提供的稳定字段名（如 grade_year、academic_rank_percentile、failed_courses_count），label 用中文。'
  ].join('\n');

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: JSON.stringify({ title: pack.title, clauses: clauseInput }) }
  ];
  const baseBody = { temperature: 0.1, max_tokens: 4096, messages };

  try {
    const out = await callWithFallback({
      body: Object.assign({ response_format: { type: 'json_object' } }, baseBody),
      allowJsonMode: true
    });
    const parsed = parseJsonObject(out.content);
    if (!parsed || !Array.isArray(parsed.clauses)) throw new Error('模型返回缺少 clauses（已尝试剥围栏、去尾逗号、截取成对片段四级回退）');

    const byId = new Map(pack.clauses.map((c) => [c.clause_id, c]));
    let enriched = 0;
    parsed.clauses.forEach((c) => {
      const target = byId.get(c.clause_id);
      if (!target) return;
      const conditions = (c.conditions || []).filter((x) => x && typeof x.subject === 'string' && ALLOWED_OPS.has(x.op)).map((x, i) => ({
        cond_id: x.cond_id || (target.clause_id + '-' + String.fromCharCode(97 + i)),
        subject: x.subject,
        label: x.label || x.subject,
        op: x.op,
        value: x.value,
        unit: x.unit || '',
        source: x.source || 'user',
        applies_to: x.applies_to === 'national' || x.applies_to === 'inspirational' ? x.applies_to : 'both',
        discretion: x.discretion === true
      }));
      if (conditions.length) { target.conditions = conditions; enriched++; }
      if (Array.isArray(c.exceptions)) target.exceptions = c.exceptions;
      if (Array.isArray(c.checklist)) target.checklist = c.checklist;
      if (c.deadline) target.deadline = c.deadline;
    });
    pack.extracted_by = 'llm';
    pack.enriched_clauses = enriched;
    return { pack, used: true, model: out.model, provider: out.provider, fallback: out.fallback };
  } catch (e) {
    pack.extracted_by = 'rules';
    pack.llm_error = e.message;
    return { pack, used: false, reason: e.message };
  }
}

export async function chatCompletion({ messages, temperature = 0.4, max_tokens = 1400, model = '' } = {}) {
  return callWithFallback({
    body: { temperature, max_tokens, messages },
    allowJsonMode: false,
    model
  });
}

/* 双路复核：第二路模型只核对「引用原文 + 用户事实」是否支持引擎结论，不生成资格结论。
 * 输出约定 JSON：{ "agree": true|false, "issues": [{ "code": "...", "message": "..." }] }
 */
export async function auditVerdict({ pack_title = '', conclusion = '', citations = [], facts = {}, summary = '', reply = '', model = '' } = {}) {
  const system = [
    '你是高校规章合规复核员。给你：规则名称、确定性引擎的结论（engine_conclusion）、引擎引用的条款原文、用户明示事实、引擎给出的说明。',
    'agree 的含义：引用原文 + 用户事实是否「支持引擎给出的这个结论」。结论是 ineligible（不符合）而你核对后确认确实不符合，属于支持，必须输出 agree: true。',
    '只有以下情况才输出 agree: false，并在 issues 写明具体缺口：用户事实缺失却下了定论；事实与原文数值矛盾；把不适用（applies_to 不同 / 已过期版本）的条款套用；把裁量表述当成硬性条件；结论与引用条款对不上。',
    '不要自己下资格结论，不要补充规则里没有的条件，不要评价用户。复述引擎的判定理由不算异议。',
    '示例：engine_conclusion = ineligible，原文要求「专业排名前 50%」，事实 academic_rank_percentile = 60 → {"agree": true, "issues": []}',
    '示例：engine_conclusion = eligible，原文要求「体测良好及以上」，事实中没有体测等级 → {"agree": false, "issues": [{"code": "FACT_MISSING", "message": "缺少体质健康测试等级，不能判符合"}]}',
    '只输出 JSON：{"agree": true|false, "issues": [{"code": "大写英文码", "message": "一句话，不超过 60 字"}]}。'
  ].join('\n');
  const user = JSON.stringify({ rule: pack_title, engine_conclusion: conclusion, citations, facts, summary, reply: String(reply).slice(0, 1500) });
  const r = await chatCompletion({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0, max_tokens: 400, model });
  const parsed = parseJsonObject(r.content);
  const issues = Array.isArray(parsed.issues) ? parsed.issues.filter((i) => i && i.message).map((i) => ({ code: String(i.code || 'DISAGREE').toUpperCase().slice(0, 32), message: String(i.message).slice(0, 160) })) : [];
  return { agree: parsed.agree === true, issues, model: r.model, provider: r.provider, fallback: r.fallback };
}

/* 模型片段归槽（主路径）：模型只负责「原话里哪个片段在回答哪个槽位」，不做值的规范化。
 * 值的规范化（34级→3、35%→35、没有→按槽位类型）由 router.validateSlots 用确定性规则完成。
 * 输出约定 JSON：{ "assignments": [{ "span": "原文片段", "slot": "<subject>" | null }] }
 * 这样模型任务单一、输出短、稳定；校验只需 span 在原话中且位置不重叠。 */
export async function extractAnswerSlots({ slots = [], text = '', recent = [], model = '' }) {
  if (!env('LLM_API_KEY')) throw new Error('未配置 LLM_API_KEY');
  const system = [
    '你是问答片段归槽器。给你：一组槽位（名字 + 问题）；用户对这些问题的一行回答。',
    '任务：把用户回答切成若干片段，标明每个片段在回答哪个槽位。不要改写、不要规范化值，片段必须逐字复制原话。',
    '规则：',
    '1. 用户可能简答、口语、错别字、乱序、几个答案连在一起（如「是 34级 35% 没有 没有」= 学院 / 年级 / 排名 / 挂科 / 奖学金 各一项）。',
    '2. 纯极性词（是 / 对 / 没有 / 无 / 不 / 否 / 没）本身没有内容，按「槽位顺序」依次分配给尚无值的槽位；但带内容的词（34级、35%、0 门、没挂、none）按内容归槽。',
    '3. 一个片段只能分配一个槽位；用户没说到的槽位不要出现在结果里。',
    '4. 无法归入任何槽位的片段 slot 填 null。',
    '5. 如果用户这句话是在提问或提请求（如「我想申请国奖，帮我看看」「能不能申请」），assignments 留空 []，整句作为 slot null 的片段。',
    '示例：槽位 [college, grade_year, academic_rank_percentile, failed_courses_count, other_scholarship]，回答「是 34级 35% 没有 没有」→ {"assignments":[{"span":"是","slot":"college"},{"span":"34级","slot":"grade_year"},{"span":"35%","slot":"academic_rank_percentile"},{"span":"没有","slot":"failed_courses_count"},{"span":"没有","slot":"other_scholarship"}]}',
    '示例：同样槽位，回答「大三 排名35 没挂 没别的奖」→ {"assignments":[{"span":"大三","slot":"grade_year"},{"span":"排名35","slot":"academic_rank_percentile"},{"span":"没挂","slot":"failed_courses_count"},{"span":"没别的奖","slot":"other_scholarship"}]}',
    '只输出 JSON：{"assignments": [{"span": "原文片段", "slot": "槽位名或null"}]}。不要解释。'
  ].join('\n');
  const user = JSON.stringify({ slots: slots.map((s) => ({ slot: s.subject, question: s.question, options: (s.options || []).map((o) => (typeof o === 'string' ? o : o && o.label)).filter(Boolean) })), recent_assistant_questions: recent, user_answer: text });
  const r = await chatCompletion({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0, max_tokens: 300, model });
  const parsed = parseJsonObject(r.content);
  const arr = Array.isArray(parsed && parsed.assignments) ? parsed.assignments : [];
  const assignments = arr.filter((x) => x && typeof x.span === 'string' && x.span.trim()).map((x) => ({ span: String(x.span).slice(0, 40), slot: typeof x.slot === 'string' && x.slot ? x.slot : null }));
  const unparsed = assignments.filter((x) => !x.slot).map((x) => x.span);
  return { assignments, unparsed, model: r.model };
}
