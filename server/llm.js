/* 可选：用 OpenAI 兼容接口把条款抽成条件；没有配置时返回原包。
 * 模型调用顺序：用户选择的模型优先；否则按 model-catalog 的优先级（GLM-4.7-Flash 最高）。
 * 任一模型失败（401/429/503/超时/空响应）自动尝试下一个，错误里不打印密钥。
 */
import { MODEL_CANDIDATES, orderedModels, providerConfig, endpointsFor, markEndpointFailed, markEndpointOk } from './model-catalog.js';
import { acquireLane } from './api-pool.js';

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
  /* 只用 DeepSeek：主通道硅基流动，备通道基元律动（同一模型、两把 key 各算额度） */
  const siliconflow = providerConfig('siliconflow');
  const tokenrhythm = providerConfig('tokenrhythm');
  const only = MODEL_CANDIDATES[0];
  return {
    primary: { label: '硅基流动', configured: Boolean(siliconflow.key), base: siliconflow.base, model: only.id },
    fallback: { label: '基元律动', configured: Boolean(tokenrhythm.key), base: tokenrhythm.base, model: only.id },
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
async function attemptModel(model, body, { allowJsonMode = true, owner = 'chat' } = {}) {
  const endpoints = endpointsFor(model);
  const trails = [];
  /* 同一 provider = 同一把 key，排队只为它等一次。
     三个 GLM 模型各等 8 秒就是白等 24 秒，还不如认定这一路忙、直接走下一个平台。 */
  const laneTried = new Set();
  const firstWait = Number(process.env.NAIWA_API_QUEUE_WAIT_MS || 3000);
  for (const ep of endpoints) {
    const p = providerConfig(ep.provider);
    /* 用这条通道自己的 key：同一个平台的两把 key 是两条独立管道，不能混用 */
    const key = ep.key || p.key;
    if (!key) { trails.push(ep.provider + '：未配置 key'); continue; }
    /* 准入按「通道」（平台 + 具体 key）分，不按平台分：
       同一把 key 并发过去就是 429，两把 key 各走各的才叫并行。
       第一次给 3 秒排队；同一条通道第二次起不再等（忙就换通道），避免一条请求被排队拖死。 */
    const laneId = ep.laneId || ep.provider;
    const laneLabel = p.label + (ep.keyIndex ? ' · key' + (ep.keyIndex + 1) : '');
    const waitMs = laneTried.has(laneId) ? 0 : firstWait;
    laneTried.add(laneId);
    let release;
    try {
      release = await acquireLane(laneId, { owner, label: laneLabel, waitMs });
    } catch (e) {
      trails.push(laneLabel + '：' + ((e && e.message) || '排队超时'));
      continue;
    }
    try {
      /* DeepSeek V4.1 默认带思考，短回答时 reasoning 会把 max_tokens 吃光、content 返回 null。
         基元律动支持 thinking.type=disabled，关掉后同样长度只花 2 个 token，且更快。 */
      const epBody = Object.assign({}, body, { model: ep.model });
      if (ep.provider === 'tokenrhythm') epBody.thinking = { type: 'disabled' };
      const chan = { base: p.base, key, timeoutMs: p.timeoutMs };
      let res = await postChat(chan, epBody, p.timeoutMs);
      /* 部分模型不支持 response_format / thinking；仅对 400 去掉后重试一次。
       * thinking 这条是后加的：关思考能把「只做转述」的写话从 3.4 秒压到 0.5 秒，
       * 但万一某个通道不认这个字段，不能因此整条请求失败。 */
      if (!res.ok && res.status === 400 && (allowJsonMode && body.response_format || body.thinking)) {
        const retryBody = Object.assign({}, epBody);
        delete retryBody.response_format;
        delete retryBody.thinking;
        res = await postChat(chan, retryBody, p.timeoutMs);
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 180);
        throw new Error('HTTP ' + res.status + (detail ? '：' + detail : ''));
      }
      const data = await res.json();
      markEndpointOk(ep);
      release({ ok: true });
      return { content: readContent(data).trim(), model: ep.model, provider: ep.provider, label: laneLabel, endpoint: laneId, key_index: ep.keyIndex || 0 };
    } catch (e) {
      /* 401/403/429/超时都算通道故障，冷置一段时间，下次不再挡在前面 */
      markEndpointFailed(ep);
      release({ ok: false, error: (e && e.message) || String(e) });
      trails.push(laneLabel + '：' + e.message);
    } finally {
      /* release 自身幂等；这里再兜一次，防止上面某个分支提前 return 把道占死 */
      if (release) release();
    }
  }
  throw new Error(trails.join(' | ') || '没有可用通道');
}

async function callWithFallback({ body, allowJsonMode = true, model = '', owner = 'chat' } = {}) {
  const candidates = orderedModels(model);
  const attempts = [];

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const out = await attemptModel(candidate, body, { allowJsonMode, owner });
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

/* owner：这一路 API 被谁用着。后台面板会原样显示，方便回答「为什么我的诊断在排队」 */
export async function chatCompletion({ messages, temperature = 0.4, max_tokens = 1400, model = '', owner = 'chat', thinking = '' } = {}) {
  const body = { temperature, max_tokens, messages };
  /* thinking:'disabled' 只给「照稿转述」这类不需要推理的调用用（写话）。
     判类、复核、结构化抽取都要推理，关掉会降质量，别图快。 */
  if (thinking === 'disabled') body.thinking = { type: 'disabled' };
  return callWithFallback({
    body,
    allowJsonMode: false,
    model,
    owner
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

/* ---------- 真流式 ----------
 *
 * 为什么不给 chatCompletion 加个 stream 参数：两者的失败语义完全不同。
 * 非流式失败了可以整段重试，一个字都没出去；流式已经吐出去的字收不回来，
 * 重试只会让同一句话出现两遍。混在一个函数里，调用方很容易以为它们可以互换。
 *
 * 所以这里是独立入口，并且明确一件事：一旦收到过 delta，就不再换通道重试，
 * 直接抛带 partial 标记的错误，由上层决定「清空重来」还是「就到这里」。
 *
 * 只取 delta.content：DeepSeek 开思考时先出 reasoning_content，
 * 那段是内部推理，不能当回答发给学生。
 */
export async function chatCompletionStream({
  messages, temperature = 0.2, max_tokens = 260, model = '',
  owner = 'compose', onDelta = () => {}, timeoutMs = 25000, thinking = ''
} = {}) {
  const candidates = orderedModels(model);
  const trails = [];
  for (const candidate of candidates) {
    for (const ep of endpointsFor(candidate)) {
      const p = providerConfig(ep.provider);
      const key = ep.key || p.key;
      if (!key) { trails.push(ep.provider + '：未配置 key'); continue; }
      const laneId = ep.laneId || ep.provider;
      const laneLabel = p.label + (ep.keyIndex ? ' · key' + (ep.keyIndex + 1) : '');
      let release = null;
      try {
        release = await acquireLane(laneId, { owner, label: laneLabel, waitMs: Number(process.env.NAIWA_API_QUEUE_WAIT_MS || 3000) });
      } catch (e) {
        trails.push(laneLabel + '：' + ((e && e.message) || '排队超时'));
        continue;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let full = '';
      let got = 0;
      const t0 = Date.now();
      let ttft = 0;
      try {
        const base = Object.assign({}, { temperature, max_tokens, messages }, { model: ep.model, stream: true });
        /* 与 attemptModel 保持一致：基元律动关思考，否则短回答会被 reasoning 吃满 */
        if (ep.provider === 'tokenrhythm') base.thinking = { type: 'disabled' };
        if (thinking === 'disabled') base.thinking = { type: 'disabled' };
        const post = (b) => fetch(p.base + '/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          signal: ctrl.signal,
          body: JSON.stringify(b)
        });
        let res = await post(base);
        /* 通道不认 thinking 时会 400；去掉再试一次，别让一个可选参数把整条流打断 */
        if (res.status === 400 && base.thinking) {
          const retry = Object.assign({}, base);
          delete retry.thinking;
          res = await post(retry);
        }
        if (!res.ok || !res.body) {
          const detail = await res.text().catch(() => '');
          throw new Error('HTTP ' + res.status + (detail ? '：' + detail.slice(0, 160) : ''));
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        let closed = false;
        while (!closed) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buf += dec.decode(chunk.value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const raw = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            for (const line of raw.split('\n')) {
              if (line.indexOf('data:') !== 0) continue;
              const data = line.slice(5).trim();
              if (!data || data === '[DONE]') { if (data === '[DONE]') closed = true; continue; }
              let j = null;
              try { j = JSON.parse(data); } catch (e) { continue; }
              const delta = j.choices && j.choices[0] && j.choices[0].delta;
              const piece = delta && typeof delta.content === 'string' ? delta.content : '';
              if (!piece) continue;   /* reasoning_content 与空 role 帧都跳过 */
              if (!got) ttft = Date.now() - t0;
              got += 1;
              full += piece;
              try { onDelta(piece, full); } catch (e) { /* 回调失败不影响继续收 */ }
            }
          }
        }
        if (!full.trim()) throw new Error('流式返回为空');
        markEndpointOk(ep);
        return { content: full, model: ep.model, provider: ep.provider, label: laneLabel, endpoint: laneId, ttft_ms: ttft, streamed: true, chunks: got };
      } catch (e) {
        markEndpointFailed(ep);
        if (got > 0) {
          /* 已经吐字了：不能换通道重来，标清楚让上层处理 */
          const err = new Error((e && e.message) || String(e));
          err.partial = full;
          err.ttft_ms = ttft;
          throw err;
        }
        trails.push(laneLabel + '：' + ((e && e.message) || String(e)));
      } finally {
        clearTimeout(timer);
        if (release) release({ ok: got > 0 });
      }
    }
  }
  throw new Error('所有模型均不可用（流式）：' + trails.join(' | '));
}
