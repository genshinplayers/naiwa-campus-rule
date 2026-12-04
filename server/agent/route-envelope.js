/* LLM1：把用户这句话变成 RouteEnvelope（走哪条路径 + 实体 + 关键词 + 适用范围）。
 * 它只判断「属于哪条路径」，不下资格结论。
 * 输出必须经校验：path_id 在注册表内、service_id 在白名单、span 必须真出现在原话里。
 */
import { chatCompletion } from '../llm.js';

const clamp = (s, n) => String(s === undefined || s === null ? '' : s).slice(0, n);

/* 只保留在原话里真实出现的片段，防止模型补造实体 */
function spanInText(span, text) {
  const t = String(text || '').normalize('NFKC');
  const s = String(span || '').normalize('NFKC').trim();
  if (!s) return false;
  return t.includes(s);
}

export function buildRouterPrompt({ registry, services, serviceId, serviceName, recent }) {
  const system = [
    '你是校园规则助手的路由器。任务只有一个：判断用户这句话该走哪条判定路径，并把它执行需要的实体和检索词一并带出来。',
    '你不下资格结论，不回答问题本身，不寒暄。',
    '',
    '可选路径：',
    registry.promptBlock,
    '',
    '判断要点：',
    '1. 用户问制度本身（要求、标准、材料、时间、怎么算）→ 走查询类路径，不要走资格预检。',
    '2. 用户带着自己的情况问能不能申请/够不够格 → eligibility_precheck。',
    '2b. 但问「两项奖学金/两个奖项能不能同时拿、兼得、冲突吗」属于制度里的兼得规则，不是个人资格判断，走 rule_lookup。',
    '3. 用户说明自己拿了什么奖、要一个分值 → score_calculation。',
    '4. 用户在回答上一轮追问（很短的是/没有/大三/35%）→ followup_answer。',
    '5. 用户说前面讲错了要改 → correction。',
    '6. 打招呼、寒暄、自我介绍、问你是谁/能做什么、开玩笑、闲聊、抒发情绪 → chitchat；只有明确不归学校管的具体事务（报销、宿舍、快递、医保…）才走 out_of_scope。',
    '7. 拿不准就走 rule_lookup，不要勉强判成资格预检。',
    '7b. 用户问的是「我这种情况能申请什么」这类宽问题（没有指定具体奖项）时，service_id 可以留空，并在 candidates 里按可能性给 2–3 个服务 id；不要硬选一个。',
    '',
    '输出 JSON：{"path_id":"...","service_id":"...","confidence":0.0-1.0,"entities":{},"facts":[{"subject":"...","value":"...","span":"原文片段"}],"keywords":[],"search_query":"...","policy_scope":"...","reason":"一句话"}',
    'entities/facts 里的 span 必须逐字来自用户原话，不能改写；没提到就留空对象。',
    'keywords 要包含实体、缩写和它的中文全称（例如 CMC → 中国大学生数学竞赛）。',
    '只输出 JSON，不要解释。'
  ].join('\n');
  const user = JSON.stringify({
    当前服务: serviceId || '(首页)',
    服务名: serviceName || '',
    /* B6：带摘要而不是只带名字。
     * 只给 id + name 时，模型判断「我这种情况能申请什么」只能靠名字近似，
     * 而「奖学金」「社会奖学金」「校级奖学金」三个名字在字面上几乎无法区分。
     * 摘要里写的是「面向谁、要核什么」，它才是路由真正的判据。 */
    已发布服务: (services || []).map((s) => ({ id: s.id, name: s.name, summary: String(s.summary || '').slice(0, 80), audience: String(s.audience || '').slice(0, 40) })),
    最近对话: (recent || []).slice(-4),
    用户这句话: '{{TEXT}}'
  });
  return { system, user };
}

/* 调模型拿 envelope；失败抛错，交给 runtime 走启发式 */
export async function routeWithLLM({ text, recent = [], registry, services = [], serviceId = '', serviceName = '', model = '', timeoutMs = 7000, thinking = '' }) {
  const { system, user } = buildRouterPrompt({ registry, services, serviceId, serviceName, recent });
  let timer = null;
  const call = chatCompletion({
    messages: [{ role: 'system', content: system }, { role: 'user', content: user.replace('{{TEXT}}', String(text || '').slice(0, 500)) }],
    temperature: 0,
    max_tokens: 320,
    model,
    thinking
  });
  const out = await Promise.race([call, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('ROUTE_TIMEOUT')), timeoutMs); })])
    .finally(() => { if (timer) clearTimeout(timer); });

  const raw = String(out.content || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { throw new Error('ROUTE_JSON_INVALID: ' + raw.slice(0, 120)); }

  const ids = registry.ids();
  let pathId = String(parsed.path_id || '');
  if (!ids.includes(pathId)) throw new Error('ROUTE_PATH_UNKNOWN: ' + pathId);

  const allowedServices = new Set((services || []).map((s) => s.id));
  let sid = String(parsed.service_id || '');
  if (sid && !allowedServices.has(sid)) sid = '';
  /* 宽问题的候选服务：只保留白名单内的，最多 3 个，并且不能包含已经选定的那个 */
  const candidates = (Array.isArray(parsed.candidates) ? parsed.candidates : [])
    .map((x) => String(x || '').trim())
    .filter((x) => x && x !== sid && allowedServices.has(x))
    .slice(0, 3);

  const confidence = Number(parsed.confidence);
  const facts = (Array.isArray(parsed.facts) ? parsed.facts : [])
    .filter((f) => f && f.subject && spanInText(f.span, text))
    .slice(0, 8)
    .map((f) => ({ subject: clamp(f.subject, 40), value: f.value === undefined ? null : f.value, span: clamp(f.span, 40), confidence: Number(f.confidence) || 0.7 }));

  const keywords = (Array.isArray(parsed.keywords) ? parsed.keywords : []).filter((k) => typeof k === 'string' && k.trim()).slice(0, 10).map((k) => clamp(k, 40));

  return {
    path_id: pathId,
    service_id: sid,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.6,
    entities: parsed.entities && typeof parsed.entities === 'object' ? parsed.entities : {},
    facts,
    keywords,
    candidates,
    search_query: clamp(parsed.search_query, 200),
    policy_scope: clamp(parsed.policy_scope, 80),
    reason: clamp(parsed.reason, 80),
    via: 'llm',
    model: out.model
  };
}
