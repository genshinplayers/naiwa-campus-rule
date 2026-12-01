/* LLM2：只把 AnswerBrief 写成自然语言。
 * 硬约束写进 system：不改结论、不改数字、不加原文没有的东西、不把信息缺失说成符合。
 * 超时或失败时返回 null，由调用方用 renderBriefFallback 确定性排版。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatCompletion } from '../llm.js';

/* 12 条纪律。每一条都对应一次真实翻车：
 *   「把缺失说成符合」来自 v0.10 的资格误判；「改数字」来自 Verifier 捕获的分值漂移；
 *   「一次问多个」来自追问态把学生问懵；「比较年度版本」来自 2025 包套 2026 问题。
 *
 * 这份文本已外置到 prompts/composer/answer.system.md，本常量只作为兜底：
 * 文件被误删、权限变化、格式坏掉时，回答链路不能因此中断。
 */
const GLOBAL_RULES = [
  '你只负责把给定的 AnswerBrief 写成中文自然语言，不做任何判断。',
  '一、不得改变 conclusion（结论）、任何分值、比例、日期、条款编号和引用原文。',
  '二、不得新增 brief 里没有的规则、金额、名额、材料或期限。',
  '三、不得把「信息缺失」写成「符合」「不符合」或「大概率可以」。',
  '四、brief.conclusion 为空时，只回答用户问的那一项，绝不输出资格判定。',
  '五、brief.next_question 存在时，末尾只问这一项，不要一次问多个。',
  '六、不输出 Markdown 代码块、不输出 JSON、不用表格。',
  '七、分点不超过 5 行，整段不超过 240 字。',
  '八、引用条款必须带编号（如 A-12 或第十七条），没给编号就不要说「依据规定」。',
  '九、不说「一定能评上」「肯定没问题」这类承诺，只陈述条件是否满足。',
  '十、不解释规则为什么这样定，也不评价规则是否合理。',
  '十一、不主动比较不同年度、不同学院的版本差异，除非 brief 明确要求。',
  '十二、不主动扩大适用范围：只谈 brief 指向的奖学金、批次和年级。',
  '十三、官网通知（brief.web_notes）只是线索：要写明「官网有相关通知」并给标题，不得把它当条款依据，也不得据它下结论。'
].join('\n');

/* ---------- 提示词外置与热重载 ----------
 *
 * 为什么要外置：改一条措辞要改代码、跑测试、重启服务，成本高到没人愿意改；
 * 而提示词恰恰是「改一行、效果差很多」的东西，必须能低频试、快速退。
 *
 * 刷新策略按 mtime + 5 秒 TTL：改了文件不必重启，最多 5 秒后生效；
 * 也因为不是每次请求都 stat，不给热路径加系统调用。
 *
 * 文件读空或读失败一律回落到内置常量——提示词文件不该成为单点故障。
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROMPT_FILE = process.env.NAIWA_COMPOSER_PROMPT || path.join(HERE, '../../prompts/composer/answer.system.md');
const PROMPT_TTL_MS = 5000;
let promptCache = { at: 0, text: '', mtimeMs: 0 };

/* 去掉 Markdown 头部的说明区：第一个分隔线之前是给人看的备注，不进提示词 */
function stripDocHeader(text) {
  const i = text.indexOf('\n---\n');
  return (i >= 0 ? text.slice(i + 5) : text).trim();
}

function loadGlobalRules() {
  try {
    const st = fs.statSync(PROMPT_FILE);
    if (promptCache.text && promptCache.mtimeMs === st.mtimeMs && Date.now() - promptCache.at < PROMPT_TTL_MS) {
      return promptCache.text;
    }
    const body = stripDocHeader(fs.readFileSync(PROMPT_FILE, 'utf8'));
    if (!body) return GLOBAL_RULES;
    promptCache = { at: Date.now(), text: body, mtimeMs: st.mtimeMs };
    return body;
  } catch {
    return GLOBAL_RULES;
  }
}

export function promptState() {
  const text = loadGlobalRules();
  return { file: PROMPT_FILE, chars: text.length, external: text !== GLOBAL_RULES, mtime_ms: promptCache.mtimeMs };
}

/* 开头套话的剥离。
 *
 * 模型极爱用「根据知识库内容，」「依据上述条款，」开头。这类句子对用户零价值，
 * 而且暗示「我在查资料」而不是「我在回答你」；学生问一句多少钱，第一眼看到的是
 * 「根据您提供的资料」六个字，体验很差。
 *
 * 只剥离开头、最多两层，且剥离后剩余内容不能太短——避免把整句都是套话的回答剥成空。
 * 不剥离正文中段的「依据[C-10]」，那是引用标识，必须保留。
 */
const BAD_OPENER = /^(?:好的[，,]?\s*)?(?:根据|依据|按照|参照|基于)(?:您|你)?(?:提供的|给出的|上述|以上|前面|以下的?)?(?:知识库|资料库?|规则库?|条款|原文|检索结果|参考资料|内容)[^，。；\n]{0,24}[，,：:]\s*/;
const POLITE_OPENER = /^(?:(?:好的|好|嗯|了解|收到)[，,]?\s*|当然可以[，,]?\s*|没问题[，,]?\s*|我来(?:为你|帮你|给您|替你)(?:解答|回答|说明|梳理)(?:一下)?[，,：:]?\s*)/;

export function stripOpener(reply) {
  let s = String(reply || '');
  for (let i = 0; i < 3; i++) {
    const m = s.match(BAD_OPENER) || s.match(POLITE_OPENER);
    if (!m) break;
    const rest = s.slice(m[0].length);
    /* 剥完不足 8 个字说明整句都在客套，停下来比剥成空好 */
    if (rest.trim().length < 8) break;
    s = rest;
  }
  return s.trim();
}

export async function compose({ brief, pathMeta = {}, model = '', timeoutMs = 12000 }) {
  const system = [
    loadGlobalRules(),
    pathMeta.answerPrompt ? '本条路径的额外要求：' + pathMeta.answerPrompt : '',
    '风格要求：' + (brief.style || '先给结论，再给依据，200 字内') + '。'
  ].filter(Boolean).join('\n');

  const payload = {
    用户问题: brief.user_question,
    路径: brief.path_id,
    结论: brief.conclusion,
    可以说的内容: brief.allowed_claims,
    禁止说的内容: brief.forbidden_claims,
    计算项: brief.calculations,
    引用条款: brief.citations.map((c) => ({ 编号: c.clause_id, 标题: c.heading, 原文: String(c.quote).slice(0, 640) })),
    还缺的事实: brief.missing_facts,
    需要追问: brief.next_question ? brief.next_question.question : null,
    补充说明: brief.notes || '',
    官网最新通知: (brief.web_notes || []).map((n) => ({ 标题: n.title, 站点: n.site, 链接: n.url }))
  };

  let timer = null;
  try {
    const out = await Promise.race([
      chatCompletion({
        messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(payload) }],
        temperature: 0.2,
        max_tokens: 260,
        model
      }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('COMPOSE_TIMEOUT')), timeoutMs); })
    ]).finally(() => { if (timer) clearTimeout(timer); });
    const reply = stripOpener(String(out.content || ''));
    if (!reply.trim()) return null;
    return { reply, model: out.model, provider: out.provider, fallback: out.fallback };
  } catch (e) {
    return null;
  }
}

/* 校验不通过时的重写：把问题点原样告诉模型，只给一次机会 */
export async function recompose({ brief, pathMeta = {}, model = '', issues = [], timeoutMs = 8000 }) {
  const system = [
    loadGlobalRules(),
    '你上一次的回复违反了这些约束，必须改正：',
    issues.map((i, n) => (n + 1) + '. ' + i.message).join('\n')
  ].join('\n');
  const user = JSON.stringify({
    用户问题: brief.user_question,
    结论: brief.conclusion,
    可以说的内容: brief.allowed_claims,
    禁止说的内容: brief.forbidden_claims,
    计算项: brief.calculations,
    引用条款: brief.citations.map((c) => ({ 编号: c.clause_id, 标题: c.heading, 原文: String(c.quote).slice(0, 640) })),
    官网最新通知: (brief.web_notes || []).map((n) => ({ 标题: n.title, 站点: n.site, 链接: n.url })),
    需要追问: brief.next_question ? brief.next_question.question : null
  });
  let timer = null;
  try {
    const out = await Promise.race([
      chatCompletion({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.1, max_tokens: 240, model }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('COMPOSE_TIMEOUT')), timeoutMs); })
    ]).finally(() => { if (timer) clearTimeout(timer); });
    const reply = stripOpener(String(out.content || ''));
    return reply.trim() ? { reply, model: out.model, provider: out.provider } : null;
  } catch (e) {
    return null;
  }
}
