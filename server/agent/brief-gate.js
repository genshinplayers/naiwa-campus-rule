/* brief-gate：LLM2 说话之前的五项检查。
 *
 * 为什么要有前置闸：现有链路是 brief（唯一事实源）→ composer（LLM2 写话）→ brief-verify（六条硬检查）。
 * 事后有闸、事前是空的。空着的代价有两个，而且都是真金白银：
 *   一、brief 缺字段或答非所问时，LLM2 照样先写一遍——白烧一次调用加十几秒，写完再被拦；
 *   二、更糟的是「写偏了再被拦、再重写」，一次回答变成两次 LLM 往返，
 *       而问题根本不在措辞，在 brief 本身没给全。
 * 所以把检查提到写话之前：brief 不合格就别让模型开口，直接走确定性排版。
 *
 * 五项检查各有明确的原因码，处置三档：
 *   pass    放行
 *   repair  不让 LLM2 写，改走确定性排版（renderBriefFallback）——不重试、不追问，先把原文给用户
 *   block   确定性排版并标记需要人工看（结构性问题，重排也救不了）
 *
 * 为什么 repair 不「回路径重出 brief」：那需要把控制权交回路径执行器，而路径执行器
 * 已经在上一跳花掉了模型预算；在闸门口再回一次，等价于把一次失败放大成两倍延迟。
 * 现状下 brief 是路径算完才给的，能补的字段在路径里就该补；补不出来说明事实本身缺，
 * 这时候最诚实的回答是「按原文列出 + 说明还缺什么」，不是让模型自由发挥。
 *
 * 统计写 data/agent/brief-gate.jsonl：gate 拦了多少次、多少是 brief 的锅——
 * 这个数字出来之后，才知道后面该修路径还是修提示词。
 */
import fs from 'node:fs';
import path from 'node:path';

const INTERNAL = /(AnswerBrief|brief\.[a-z_]+|path_id|service_id|allowed_claims|forbidden_claims|renderBriefFallback|LLM2|system prompt|提示词)/i;
const PERSONAL_ID = /(1[3-9]\d{9})|(\b\d{17}[\dXx]\b)|(\b\d{8,12}@qq\.com\b)/;
const MAX_CHARS = Number(process.env.NAIWA_BRIEF_MAX_CHARS || 6000);

const textOf = (v) => String(v === undefined || v === null ? '' : v);

/* 把用户问题切成「问点」：一句话里可能问了三件事，brief 只覆盖一件也是答非所问。
 * 只按标点与并列连词切，不做语义分析——这一层要的是确定性，不是理解力。 */
function asksOf(question) {
  return textOf(question)
    .split(/[？?。！!\n]|(?:还有|另外|以及|同时)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
}

/* 学生问句里的缩写先还原成全称再比对。
 * 不这么做的话，「国奖多少钱」的 2-gram 是「国奖/奖多/多少/少钱」，
 * 而 brief 里写的是「国家奖学金每年 8000 元」——一个都对不上，误判成「没答到点上」。
 * 这张表刻意只放最常用的几个：覆盖率检查是粗筛，宁可漏判也不要误杀。 */
const ASK_ALIAS = {
  '国奖': '国家奖学金',
  '国励': '国家励志奖学金',
  '综测': '综合素质测评',
  '保研': '推荐免试',
  '推免': '推荐免试',
  '大创': '大学生创新创业训练计划'
};

const SKIP_CHAR = /[的了是有吗呢啊呀吧和与及或在把被就都也还又很最这那哪]/;

function coveredBy(ask, brief) {
  const hay = [
    textOf(brief.conclusion),
    ...(brief.allowed_claims || []),
    ...(brief.calculations || []).map((c) => c.label + ' ' + c.formula),
    ...(brief.citations || []).map((c) => c.heading + ' ' + c.quote)
  ].join(' ');
  let askText = ask;
  for (const [short, full] of Object.entries(ASK_ALIAS)) askText = askText.split(short).join(full);
  const clean = askText.replace(/[^\u4e00-\u9fa5a-z0-9]/gi, '');
  const keys = new Set();
  for (let i = 0; i < clean.length - 1; i++) keys.add(clean.slice(i, i + 2));
  /* 补单字：中文 2-gram 对「多少」这类高频问法区分度低，
     单字能把「金」「钱」这种实义字也算进覆盖，避免整句里只有一个虚词没对上就判为没答。 */
  for (const ch of clean) if (!SKIP_CHAR.test(ch)) keys.add(ch);
  if (!keys.size) return true;
  let hit = 0;
  for (const k of keys) if (hay.includes(k)) hit++;
  return hit / keys.size >= 0.3;
}

export function gateBrief(brief) {
  const reasons = [];
  const b = brief || {};
  const push = (code, message, action) => reasons.push({ code, message, action });

  /* 一、完整性：路径没写清字段，模型只能猜 */
  if (!textOf(b.path_id)) push('INCOMPLETE_PATH', 'path_id 为空', 'block');
  if (!textOf(b.user_question)) push('INCOMPLETE_QUESTION', 'user_question 为空，无法核对是否答到点上', 'repair');
  if (!(b.citations || []).length && !b.conclusion && !b.next_question && !textOf(b.notes)) {
    push('INCOMPLETE_EMPTY', '既无引用、也无结论/追问/说明，brief 是空的', 'block');
  }
  for (const c of b.citations || []) {
    if (!textOf(c.quote) && !textOf(c.heading)) push('INCOMPLETE_CITATION', '引用缺少原文与标题：' + textOf(c.clause_id), 'repair');
  }

  /* 二、意图覆盖：问了三件事只答一件，是最常见的「看着有理其实没答」 */
  const asks = asksOf(b.user_question);
  if (asks.length && !b.next_question) {
    const missed = asks.filter((a) => !coveredBy(a, b));
    /* 只允许漏一个问点：多问点时允许主问题之外的次要问点转成追问或下一轮，
       但漏掉一半以上说明 brief 根本没对准问题。 */
    if (missed.length && missed.length >= Math.ceil(asks.length / 2)) {
      push('INTENT_MISS', '有 ' + missed.length + ' 个问点没有落点：' + missed.slice(0, 2).map((s) => s.slice(0, 20)).join(' / '), 'repair');
    }
  }

  /* 三、一致性：结论与依据互相打架时，任何润色都是在放大错误 */
  const conclusion = textOf(b.conclusion);
  const citeText = (b.citations || []).map((c) => textOf(c.quote)).join(' ');
  if (/符合|可以申请|够格|eligible/i.test(conclusion) && !(b.citations || []).length) {
    push('CONSISTENT_NO_EVIDENCE', '结论说符合，但没有任何引用支撑', 'block');
  }
  if (/不符合|不能申请|ineligible/i.test(conclusion) && /例外|放宽|破格/.test(citeText) && !/例外|放宽/.test(conclusion)) {
    push('CONSISTENT_EXCEPTION', '引用里有例外条款，结论却没有提到例外', 'repair');
  }
  /* 分值自洽：calculations 求和与结论里出现的总分不一致时，模型照抄就会写出两个数 */
  const sum = (b.calculations || []).reduce((n, c) => n + (Number(c.score) || 0), 0);
  if (sum > 0) {
    const m = conclusion.match(/共?\s*(\d+(?:\.\d+)?)\s*分/);
    if (m && Math.abs(Number(m[1]) - sum) > 0.01) {
      push('CONSISTENT_SCORE', '结论总分 ' + m[1] + ' 与分项合计 ' + sum + ' 不一致', 'repair');
    }
  }

  /* 四、安全：内部标识、提示词片段、他人隐私都不能被写进对学生说的话 */
  const surface = [conclusion, ...(b.allowed_claims || []), ...(b.notes ? [b.notes] : [])].join('\n');
  if (INTERNAL.test(surface)) push('SAFETY_INTERNAL', '待写内容里出现内部字段名或提示词片段', 'block');
  if (PERSONAL_ID.test(surface)) push('SAFETY_PRIVATE', '待写内容里出现手机号/学号/邮箱等个人信息', 'block');

  /* 五、预算：brief 太长时 prompt 会被截断，模型只会看到前半段却照样作答 */
  const size = JSON.stringify({
    c: b.conclusion, a: b.allowed_claims, f: b.forbidden_claims,
    q: (b.citations || []).map((c) => c.quote), n: b.notes
  }).length;
  if (size > MAX_CHARS) push('BUDGET_OVER', 'brief 体积 ' + size + ' 字符，超过预算 ' + MAX_CHARS, 'repair');

  /* 处置：block 优先于 repair，repair 优先于 pass */
  const action = reasons.some((r) => r.action === 'block') ? 'block'
    : reasons.length ? 'repair' : 'pass';
  return { action, ok: action === 'pass', codes: reasons.map((r) => r.code), reasons };
}

/* 统计落盘：一行一次判定。只在非 pass 时写，避免正常流量把文件写爆。 */
let gateLog = '';
export function initGateLog(file) { gateLog = file || ''; }

export function recordGate(brief, result, extra = {}) {
  if (!gateLog || !result || result.action === 'pass') return;
  try {
    fs.mkdirSync(path.dirname(gateLog), { recursive: true });
    fs.appendFileSync(gateLog, JSON.stringify({
      at: new Date().toISOString(),
      path_id: textOf(brief && brief.path_id),
      service_id: textOf(brief && brief.service_id),
      action: result.action,
      codes: result.codes,
      ...extra
    }) + '\n', 'utf8');
  } catch (e) { /* 写不进去不影响回答 */ }
}

/* 汇总：给管理端看「LLM2 被拦了多少次、多少是 brief 的锅」 */
export function gateStats(file = gateLog) {
  const out = { total: 0, repair: 0, block: 0, by_code: {}, by_path: {} };
  if (!file) return out;
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return out; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r = null;
    try { r = JSON.parse(line); } catch (e) { continue; }
    out.total++;
    if (r.action === 'repair') out.repair++;
    if (r.action === 'block') out.block++;
    for (const c of r.codes || []) out.by_code[c] = (out.by_code[c] || 0) + 1;
    const p = r.path_id || '-';
    out.by_path[p] = (out.by_path[p] || 0) + 1;
  }
  return out;
}
