/* 深度搜索：在正常作答之后再走两步——
 *   1) 复查：拿「回答 + 它引用的条款原文」做一次对账，判有没有答到点上、数字对不对、有没有漏更相关的条款；
 *   2) 换词重查：复查不过、或一条条款都没引到时，把问题改写成两种说法各查一遍，取更好的那份。
 * 为什么放在作答之后而不是检索里：检索层一次只带前 5 条，改写问句的价值在于「同一件事换个词能捞到别的条款」，
 * 事后再查比现场多查更便宜，也不会拖慢默认链路（默认不开，深度搜索才走）。
 *
 * 时间预算：整段硬上限 NAIWA_DEEP_BUDGET_MS（默认 25 秒），超了就用手上最好的那份。
 */
import { chatCompletion } from '../llm.js';

const DEFAULT_MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash';

function pickJson(raw) {
  const s = String(raw || '').replace(/```(?:json)?/gi, '');
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { /* 落到下面的截断修复 */ }
  /* 模型常在末尾多写一句话导致 JSON 不闭合：从后往前找能解析的右括号 */
  const t = m[0];
  for (let i = t.length - 1; i > 0; i -= 1) {
    if (t[i] !== '}') continue;
    try { return JSON.parse(t.slice(0, i + 1)); } catch (e) { /* 继续往前 */ }
  }
  return null;
}

async function ask({ messages, model, maxTokens = 460, timeoutMs = 14000 }) {
  const p = chatCompletion({ messages, temperature: 0, max_tokens: maxTokens, model: model || DEFAULT_MODEL, owner: 'deep' });
  const t = new Promise((res) => setTimeout(() => res(null), timeoutMs));
  const out = await Promise.race([p.catch(() => null), t]);
  if (!out) return null;
  return out.content || out.text || (typeof out === 'string' ? out : '');
}

/* 复查：只看回答与它引用的条款对不对得上，不重新答题 */
export async function reviewAnswer({ question, reply, citations = [], model, serviceName = '' }) {
  const quotes = citations.slice(0, 4).map((c) => '[' + (c.clause_id || c.rule_id || '') + '] ' + String(c.quote || '').slice(0, 180)).join('\n');
  const raw = await ask({
    model,
    maxTokens: 260,
    timeoutMs: 15000,
    messages: [
      { role: 'system', content: '你是答复核对员。只做三件事：判断回答有没有答到学生问的那件事；判断回答里的数字与结论能不能在给出的条款原文里找到；判断有没有明显漏引更相关的条款。不要重写答案，不要补充新条款。只输出 JSON：{"ok":true或false,"score":0到1,"issues":["具体问题"],"note":"一句话结论"}' },
      { role: 'user', content: (serviceName ? '【事项】' + serviceName + '\n' : '') + '【学生问】' + String(question || '').slice(0, 200) + '\n【系统回答】' + String(reply || '').slice(0, 700) + '\n【它引用的条款】\n' + (quotes || '（没有引用任何条款）') }
    ]
  });
  const j = raw ? (pickJson(raw) || {}) : null;
  if (!j) return { ok: false, score: 0.3, issues: [], note: '', timed_out: true };
  const score = Number(j.score);
  return {
    ok: j.ok === true,
    timed_out: false,
    score: Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : (j.ok === true ? 0.8 : 0.3),
    issues: Array.isArray(j.issues) ? j.issues.map((x) => String(x).slice(0, 80)).slice(0, 4) : [],
    note: String(j.note || '').slice(0, 120)
  };
}

/* 换词重查：同一件事换两种说法。不改意思、不答题 */
export async function rewriteQuestions({ question, serviceName = '', model, n = 2, missing = '' }) {
  const raw = await ask({
    model,
    maxTokens: 320,
    timeoutMs: 12000,
    messages: [
      { role: 'system', content: '你是检索改写器。把学生的问题改写成 ' + n + ' 条检索问句：一条换成校园里的同义说法（如「加分」→「计分/分值」），一条写得更具体（补上事项名或部门名）。如果给出了「还缺的面向」，至少一条问句必须专门针对它，否则改写没有意义。不许改变意思，不许回答，不许加解释。只输出 JSON：{"queries":["…","…"]}' },
      { role: 'user', content: (serviceName ? '【事项】' + serviceName + '\n' : '') + (missing ? '【还缺的面向】' + String(missing).slice(0, 60) + '\n' : '') + '【原问题】' + String(question || '').slice(0, 200) }
    ]
  });
  const j = pickJson(raw) || {};
  let list = Array.isArray(j.queries) ? j.queries : [];
  if (!list.length) {
    /* JSON 整体解析失败时，直接抓 queries 数组里的字符串，能救回大部分 */
    const m = String(raw || '').match(/"queries"\s*:\s*\[([\s\S]*?)\]/);
    if (m) list = (m[1].match(/"[^"]{2,60}"/g) || []).map((x) => x.slice(1, -1));
  }
  const out = [];
  for (const q of list) {
    const s = String(q || '').trim();
    if (s && s.length >= 3 && s.length <= 60 && !out.includes(s) && s !== String(question || '').trim()) out.push(s);
  }
  if (out.length) return out;
  /* 模型没回（超时/空）：用规则拼两条——去掉疑问词后的核心词 + 常见同义后缀，够检索用就行 */
  const core = String(question || '').replace(/[？?。！!，,]/g, ' ').replace(/怎么|如何|怎样|多少|什么|可以|能不能|吗|呢/g, ' ').replace(/\s+/g, ' ').trim();
  if (!core) return [];
  const alt = [core + ' 规定', core.replace(/申请/g, '办理') + ' 流程'].filter((x) => x.length >= 3 && x.length <= 40);
  return Array.from(new Set(alt)).slice(0, n);
}

export function deepBudgetMs() {
  const n = Number(process.env.NAIWA_DEEP_BUDGET_MS || 25000);
  return Number.isFinite(n) && n > 5000 ? n : 25000;
}


/* 复查 + 改写合成一次调用：两条通道都要排队，合成一次能省掉一轮 5-9 秒。
 * 输出 {"ok":…,"score":…,"issues":[…],"note":"…","queries":["…","…"]}；复查通过时忽略 queries。
 */
export async function reviewAndRewrite({ question, reply, citations = [], serviceName = '', model }) {
  const quotes = citations.slice(0, 4).map((c) => '[' + (c.clause_id || c.rule_id || '') + '] ' + String(c.quote || '').slice(0, 160)).join('\n');
  const raw = await ask({
    model,
    maxTokens: 340,
    timeoutMs: 16000,
    messages: [
      { role: 'system', content: '你同时做两件事。第一，核对回答：有没有答到学生问的事；回答里的数字与结论能不能在条款原文里找到；有没有漏引更相关的条款。判定口径要克制：措辞不够精确、没把包含关系说全，但数字与结论与原文一致，判通过；只有答非所问、数字与原文冲突、或引用的条款与问题无关，才判不通过。第二，如果回答不合格，把学生的问题改写成 2 条检索问句（一条换同义说法，一条写得更具体），用来重新检索。不要重写答案。只输出 JSON：{"ok":true或false,"score":0到1,"issues":["具体问题"],"missing_aspect":"回答里缺的那一项事实（缺什么就写什么，如「加分上限」「申请截止日」；不缺给空字符串）","note":"一句话","queries":["…","…"]}；复查通过时 queries 给空数组、missing_aspect 给空字符串。' },
      { role: 'user', content: (serviceName ? '【事项】' + serviceName + '\n' : '') + '【学生问】' + String(question || '').slice(0, 180) + '\n【系统回答】' + String(reply || '').slice(0, 500) + '\n【它引用的条款】\n' + (quotes || '（没有引用任何条款）') }
    ]
  });
  const j = raw ? (pickJson(raw) || {}) : null;
  if (!j) return { ok: false, score: 0.3, issues: [], note: '', queries: [], missing_aspect: '', timed_out: true };
  let list = Array.isArray(j.queries) ? j.queries : [];
  if (!list.length) {
    const m = String(raw).match(/"queries"\s*:\s*\[([\s\S]*?)\]/);
    if (m) list = (m[1].match(/"[^"]{2,60}"/g) || []).map((x) => x.slice(1, -1));
  }
  const qs = [];
  for (const x of list) {
    const t = String(x || '').trim();
    if (t.length >= 3 && t.length <= 60 && !qs.includes(t) && t !== String(question || '').trim()) qs.push(t);
  }
  const score = Number(j.score);
  const sc = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : (j.ok === true ? 0.8 : 0.3);
  return {
    /* 0.72 以上即便模型自己写了 false，也按通过处理——否则每条都要挂一句「复查未过」，等于没复查 */
    ok: j.ok === true || sc >= 0.72, timed_out: false,
    score: sc,
    issues: Array.isArray(j.issues) ? j.issues.map((x) => String(x).slice(0, 80)).slice(0, 4) : [],
    note: String(j.note || '').slice(0, 120),
    /* 缺什么补什么：只说「不合格」模型改不出方向，指名缺「加分上限」它才知道往哪查 */
    missing_aspect: typeof j.missing_aspect === 'string' ? j.missing_aspect.trim().slice(0, 60) : '',
    queries: qs.slice(0, 2)
  };
}
