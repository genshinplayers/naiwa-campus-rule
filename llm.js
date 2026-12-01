/* 可选：用 OpenAI 兼容接口把条款抽成条件；没有配置时返回原包。 */
const ALLOWED_OPS = new Set(['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in', 'not_in', 'exists', 'between']);

function env(name, fallback) {
  return (process.env[name] || fallback || '').trim();
}

function stripFence(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  return s;
}

function readContent(data) {
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  let content = msg && msg.content;
  if (Array.isArray(content)) content = content.map((x) => (x && (x.text || x.content)) || '').join('');
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('模型返回为空');
  }
  return content;
}

async function postChat(base, key, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    return await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      signal: ctrl.signal,
      body: JSON.stringify(body)
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function enrichPack(pack) {
  const base = env('LLM_BASE_URL', 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
  const key = env('LLM_API_KEY');
  const model = env('LLM_MODEL', 'glm-4-flash');
  if (!key) return { pack, used: false, reason: '未配置 LLM_API_KEY' };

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
  const baseBody = { model, temperature: 0.1, max_tokens: 4096, messages };

  try {
    let res = await postChat(base, key, Object.assign({ response_format: { type: 'json_object' } }, baseBody));
    if (!res.ok && res.status === 400) {
      /* 部分模型不支持 response_format，去掉后重试一次 */
      res = await postChat(base, key, baseBody);
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 180);
      throw new Error('模型请求失败 HTTP ' + res.status + (detail ? '：' + detail : ''));
    }
    const data = await res.json();
    const parsed = JSON.parse(stripFence(readContent(data)));
    if (!parsed || !Array.isArray(parsed.clauses)) throw new Error('模型返回缺少 clauses');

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
    return { pack, used: true };
  } catch (e) {
    pack.extracted_by = 'rules';
    pack.llm_error = e.message;
    return { pack, used: false, reason: e.message };
  }
}

export async function chatCompletion({ messages, temperature = 0.4, max_tokens = 1400 } = {}) {
  const base = env('LLM_BASE_URL', 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
  const key = env('LLM_API_KEY');
  const model = env('LLM_MODEL', 'glm-4-flash');
  if (!key) throw new Error('未配置 LLM_API_KEY');
  const res = await postChat(base, key, { model, temperature, max_tokens, messages });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 180);
    throw new Error('模型请求失败 HTTP ' + res.status + (detail ? '：' + detail : ''));
  }
  const data = await res.json();
  return { content: readContent(data).trim(), model };
}

/* 双路复核：第二路模型只核对「引用原文 + 用户事实」是否支持引擎结论，不生成资格结论。
 * 输出约定 JSON：{ "agree": true|false, "issues": [{ "code": "...", "message": "..." }] }
 */
export async function auditVerdict({ pack_title = '', conclusion = '', citations = [], facts = {}, summary = '', reply = '' } = {}) {
  if (!env('LLM_API_KEY')) throw new Error('未配置 LLM_API_KEY');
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
  const r = await chatCompletion({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0, max_tokens: 400 });
  const parsed = JSON.parse(stripFence(r.content));
  const issues = Array.isArray(parsed.issues) ? parsed.issues.filter((i) => i && i.message).map((i) => ({ code: String(i.code || 'DISAGREE').toUpperCase().slice(0, 32), message: String(i.message).slice(0, 160) })) : [];
  return { agree: parsed.agree === true, issues, model: r.model };
}

/* 模型抽取用户回答 → 槽位事实（替代正则解析短回答）。
 * 给模型：本轮待补的槽位定义（问题 + 选项）+ 用户原话；让它把原话分配到槽位。
 * 输出约定 JSON：{ "facts": { "<subject>": <值> }, "unparsed": ["没听懂的片段"] }
 * 合法性校验在调用方（tools.js）做：范围外的值丢弃，不让模型幻觉进 facts。
 */
export async function extractAnswerSlots({ slots = [], text = '', recent = [] }) {
  if (!env('LLM_API_KEY')) throw new Error('未配置 LLM_API_KEY');
  const system = [
    '你是问答槽位抽取器。给你：一组带名字、问题、可选选项的槽位；用户对这些问题的一行回答。',
    '任务：把用户回答里的信息分配到对应槽位，输出 JSON。',
    '规则：',
    '1. 用户可能是简答、口语、有错别字、顺序颠倒、几个答案连在一起（如「是 34级 35% 没有 没有」= 四五个槽位一起答）。',
    '2. 纯极性词（是 / 对 / 没有 / 无 / 不 / 否）本身没有内容，按「槽位顺序」依次分配给尚无值的槽位。但「有」+ 数字 / 名词（有 2 门、有国励）是具体内容，直接按内容归槽；单独一个「有」字不表示数量。',
    '3. 数字类：年级取 1-6 的整数；百分比取 0-100 的纯数字（去掉 %、「前」）；门数 / 次数 / 年数取非负整数。输出纯数字，不要带单位、不要加引号。',
    '4. 布尔类槽位：是 / 对 / 已通过 → true；否 / 没有 / 无 / 不 / 未通过 → false。输出 JSON 的 true / false，不要输出 "true" 字符串。',
    '5. 选项类槽位：命中哪个选项就填该选项的 value（如 "none"）；选项没有 value 时填 label。没命中又推不出就放 unparsed。',
    '6. 检查用户原话是否真的说到了每个槽位：没说到的槽位不要填，不要编。',
    '7. 完全听不懂的片段放进 unparsed（原样保留），不要硬塞。',
    '8. 用户有错别字 / 乱序 / 口语（「34级」= 大三或大四，取 3；「没挂」= 0 门；「无」= 没有）都算听懂了，按最接近的意思填，不要放 unparsed。',
    '示例：槽位 [college(是/否), grade_year, academic_rank_percentile, failed_courses_count, other_scholarship]，回答「是 34级 35% 没有 没有」→ {"facts":{"college":true,"grade_year":3,"academic_rank_percentile":35,"failed_courses_count":0,"other_scholarship":"none"}}',
  ].join('\n');
  const user = JSON.stringify({ slots: slots.map((s) => ({ subject: s.subject, question: s.question, type: s.type || 'text', options: (s.options || []).map((o) => (typeof o === 'string' ? o : o && o.label)).filter(Boolean) })), recent_assistant_questions: recent, user_answer: text });
  const r = await chatCompletion({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0, max_tokens: 300 });
  const parsed = JSON.parse(stripFence(r.content));
  return { facts: parsed && typeof parsed.facts === 'object' && parsed.facts ? parsed.facts : {}, unparsed: Array.isArray(parsed && parsed.unparsed) ? parsed.unparsed.map((x) => String(x).slice(0, 40)) : [], model: r.model };
}
