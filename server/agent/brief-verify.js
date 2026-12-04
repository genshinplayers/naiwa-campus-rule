/* Verifier：守住 LLM2 的底线。只看「回复是否被 brief 允许」，不重做业务判断。
 * 六条硬检查，任何一条不过就让 LLM2 重写一次；仍不过走确定性排版。
 */
import { numbersIn } from './brief.js';

const FIVE_STATE_HEAD = /^\s*(符合|不符合|信息缺失|适用例外|需人工确认|需人工判断)[。：:，,\s]/;
const ELIGIBILITY_WORDS = /(你符合|你不符合|你满足|你不满足|你具备资格|你不具备资格|可以申请|不能申请)/;

/* ---------- 槽位闭合 ----------
 *
 * 前五条检查全是「形式合规」：数字没编、没越权、引用可查、追问问了、分值一致。
 * 它们全部通过，回答仍可能答非所问——用户问「国奖一年多少钱」，回答「国家奖学金按学年评定，
 * 用于奖励品学兼优的学生」，五项全绿，但一个金额都没有。
 *
 * 这不是假设：线上真实出现过「问金额、答没有规定」，而当时条款其实已在库里。
 *
 * 做法是给出「问什么就必须答什么」的槽位表：识别问句里的诉求类型，
 * 检查回答里是否出现了该类数值。答不出来但明确说了「资料未收录」的，视为已闭合——
 * 诚实说没有，不该被当成违规；含糊带过才该被拦。
 *
 * 只在 brief.conclusion 为空（纯规则问答）时生效：资格预检的主诉是「我符不符合」，
 * 金额是附带信息，这时不追问金额是合理的。
 */
const ASK_SLOTS = [
  { id: 'amount', ask: /多少钱|金额|奖金|多少元|发多少|一年多少|每年多少|额度|给多少/, need: /\d+(?:\.\d+)?\s*(?:元|万元?)/ },
  { id: 'score', ask: /多少分|几分|分值|加分|上限|封顶|满分|顶格/, need: /\d+(?:\.\d+)?\s*分/ },
  { id: 'quota', ask: /名额|多少人|几个名额|比例|百分之/, need: /\d+(?:\.\d+)?\s*(?:名|人|个|%|％)/ },
  { id: 'hours', ask: /工时|多少小时|志愿.{0,6}小时|服务时长|志愿时长/, need: /\d+(?:\.\d+)?\s*(?:小时|学时|工时)/ },
  { id: 'deadline', ask: /什么时候|何时|截止|几月|几号|期限|时限/, need: /\d+\s*(?:月|日|号)|截止|之前/ }
];
const SLOT_LABEL = { amount: '金额', score: '分值', quota: '名额或比例', hours: '志愿时长', deadline: '时间' };

/* 明确说「没有这一项」也算闭合：这是诚实缺失，不是回避 */
const SAYS_MISSING = /没有(?:明确|相关|对应)?的?(?:规定|条款|写|提到|收录|说明)|未(?:作|明确)?规定|未见|原文没有|资料库(?:里|中)?(?:没有|未收录)|不在(?:本|该)规则|没有这一?项|查不到相关/;

/* 引用编号归一：模型写 A-15 的可能性远高于写 [A-15]。
 *
 * 原本 CITATION_UNKNOWN 只认 `[A-12]` 这一种写法，模型写成【A-12】、（A-12）
 * 或者干脆写「依据A-15」，检查一条都命中不到——等于这条护栏空转，
 * 编造条款号照样过关。这里先做确定性重写，把各种包裹符号统一成 [X-NN]、
 * 裸编号补上方括号，再交给校验器。
 *
 * 借 RAGFlow 的原则（internal/agentic_rag/citations.go）：引用是可以机械
 * 归一的东西，不该靠提示词求模型写对；但归一只改格式，不改编号本身，
 * 映射不到的编号原样留着，让校验器报出来，而不是悄悄删掉。
 */
export function normalizeCitations(text) {
  let t = String(text || '');
  if (!t) return t;
  /* 1) 包裹符号统一（全角/半角括号、方头括号、六角括号） */
  t = t.replace(/[【［〔（(]\s*([A-Z]{1,3}-\d{1,3})\s*[】］〕）)]/g, '[$1]');
  /* 2) 已规范的先摘出来占位，避免第 3 步重复加括号 */
  const held = [];
  t = t.replace(/\[[A-Z]{1,3}-\d{1,3}\]/g, (m) => {
    held.push(m);
    return '\u0000' + (held.length - 1) + '\u0000';
  });
  /* 3) 裸编号补方括号；前后不接字母数字或连字符，避免把 5G-1、COVID-19 之类算进来 */
  t = t.replace(/(^|[^A-Za-z0-9_-])([A-Z]{1,3}-\d{1,3})(?![A-Za-z0-9_-])/g, (m, pre, id) => pre + '[' + id + ']');
  /* 4) 还原 */
  t = t.replace(/\u0000(\d+)\u0000/g, (m, i) => held[Number(i)] || '');
  return t;
}

export function verifyBriefReply({ reply, brief }) {
  const issues = [];
  const text = String(reply || '');
  if (!text.trim()) return { ok: false, issues: [{ code: 'EMPTY_REPLY', message: '回复为空' }] };

  /* 1) 数字必须在 brief 的数字集合内（brief 自己的数字 + 用户原话里的数字） */
  const allowed = new Set([
    ...numbersIn(JSON.stringify(brief.calculations)),
    ...numbersIn(brief.allowed_claims.join(' ')),
    ...numbersIn(brief.citations.map((c) => c.quote).join(' ')),
    /* 条款编号里的数字（R-09、C-03）不算编造 */
    ...numbersIn(brief.citations.map((c) => c.clause_id).join(' ')),
    ...numbersIn(brief.notes),
    ...numbersIn(brief.user_question)
  ]);
  /* 小的结构数字（第1条、1-2 条）不算编造 */
  const tolerate = new Set(['0', '1', '2', '3']);
  const bad = [...numbersIn(text)].filter((n) => !allowed.has(n) && !tolerate.has(n));
  if (bad.length) issues.push({ code: 'NUMBER_NOT_IN_BRIEF', message: '回复里出现了 brief 没有的数字：' + bad.slice(0, 4).join('、') + '，请删掉或改用 brief 中的数值' });

  /* 2) brief 没有结论时，不许下资格结论 */
  if (!brief.conclusion) {
    if (FIVE_STATE_HEAD.test(text)) issues.push({ code: 'FIVE_STATE_LEAK', message: '这条路径不输出五态结论，请删掉开头的「符合/不符合」' });
    if (ELIGIBILITY_WORDS.test(text) && !/不能确认|无法确认|未收录|没有收录/.test(text)) issues.push({ code: 'ELIGIBILITY_CLAIM', message: '不要替用户判断资格，只回答规则本身' });
  }

  /* 3) 引用的条款编号必须在 brief 里 */
  const citeIds = new Set(brief.citations.map((c) => c.clause_id).filter(Boolean));
  if (citeIds.size) {
    for (const m of text.matchAll(/\[([A-Z]{1,3}-\d{1,3})\]/g)) {
      if (!citeIds.has(m[1])) issues.push({ code: 'CITATION_UNKNOWN', message: '引用了 brief 里没有的条款 ' + m[1] });
    }
  }

  /* 4) 有追问项时必须真的问出来 */
  if (brief.next_question && brief.next_question.question) {
    const key = String(brief.next_question.question).replace(/[？?。\s]/g, '').slice(0, 8);
    if (key && !text.replace(/[？?。\s]/g, '').includes(key)) issues.push({ code: 'NEXT_QUESTION_MISSING', message: '必须把这一项问出来：' + brief.next_question.question });
  }

  /* 5) 分值路径：给出的分值必须与 brief 一致 */
  if (brief.calculations.length) {
    const scores = brief.calculations.map((c) => String(c.score)).filter((x) => x !== 'null');
    const mentioned = scores.some((s) => text.includes(s));
    if (!mentioned && scores.length) issues.push({ code: 'SCORE_MISSING', message: '回复里没有出现 brief 给定的分值' });
    const allowedScores=new Set(scores.map(Number));
    for(const m of text.matchAll(/(\d+(?:\.\d+)?)\s*分(?!钟|配)/g)) {
      if(!allowedScores.has(Number(m[1])) && !brief.allowed_claims.some(claim=>claim.includes(m[0]))) {
        issues.push({code:'SCORE_CHANGED',message:'分值'+m[1]+'不是本次计算结果，即使其他奖级原文出现过也不能替代。'});
      }
    }
  }

  /* 6) 槽位闭合：问的是金额就必须给出金额，给不出要明说资料未收录 */
  if (!brief.conclusion) {
    const q = String(brief.user_question || '');
    const slot = ASK_SLOTS.find((s) => s.ask.test(q));
    if (slot && !slot.need.test(text) && !SAYS_MISSING.test(text)) {
      issues.push({
        code: 'SLOT_UNCLOSED',
        message: '用户在问' + (SLOT_LABEL[slot.id] || slot.id) + '，但回复里既没有给出对应的数值，也没有说明资料里没有这一项。请直接给出数值，或明确说当前资料未收录。'
      });
    }
  }

  return { ok: issues.length === 0, issues };
}
