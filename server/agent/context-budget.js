/* 上下文预算：别等模型报「超出最大长度」才截。
 *
 * 奶蛙的历史消息、附件正文、网页线索全塞进同一份 prompt，谁都没数它有多长。
 * 平时没事，一旦学生贴一份 8000 字的细则 PDF 再追问三轮，就会同时踩两个坑：
 * 模型侧直接 400（整单退回 legacy，答案质量掉一大截），或者悄悄丢掉最前面的系统约束。
 *
 * 分三级（对齐 Adaptive-rag 的 memory/budget.py + compression.py）：
 *   <50%   不动，压缩本身也有成本；
 *   50–70% 截附件与超长助手消息——附件是「参考」，不是「必须逐字读」；
 *   70–85% 更早的轮次压成一行要点，最近四轮保留全文；
 *   >85%   只留最近四轮 + 一段摘要，宁可少记一点，也不能整单失败。
 *
 * 估算口径：1 token ≈ 1.5 个汉字（中文按字算，英文按 4 字符算的差异在预算内可忽略）。
 * 用估算而不是真分词，是因为只为「该不该压」做决策，误差 20% 不影响结论。
 */

const DEFAULT_BUDGET = Number(process.env.NAIWA_CONTEXT_BUDGET_TOKENS || 6000);
const ATTACH_TRIM_CHARS = 4000;
const LONG_ASSISTANT_CHARS = 600;
const SUMMARY_CHARS = 80;
const RECENT_ATTACH_CHARS = 1200;

export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 1.5);
}

/* 比例 → 档位。阈值写死成常量，方便测试直接断言，不靠读代码猜 */
export function decideLevel(ratio) {
  if (ratio > 0.85) return 'recent-only';
  if (ratio > 0.70) return 'summarize-old';
  if (ratio > 0.50) return 'trim-long';
  return 'none';
}

function totalTokens(messages, attachmentText) {
  let n = estimateTokens(attachmentText);
  for (const m of messages || []) n += estimateTokens(m && m.content);
  return n;
}

/* 一轮 = 一问一答；keepTurns 轮按消息条数折算，末尾那条用户消息永远保留 */
function splitOldRecent(messages, keepTurns) {
  const keep = Math.max(2, keepTurns * 2);
  const cut = Math.max(0, messages.length - keep);
  return { old: messages.slice(0, cut), recent: messages.slice(cut) };
}

function summarize(oldMsgs) {
  if (!oldMsgs.length) return '';
  return '【更早的对话要点】' + oldMsgs.map((m) => {
    const who = m && m.role === 'assistant' ? '答' : '问';
    return who + '：' + String((m && m.content) || '').replace(/\s+/g, ' ').slice(0, SUMMARY_CHARS);
  }).join('；');
}

function trimMessages(msgs) {
  return (msgs || []).map((m) => {
    if (!m || m.role !== 'assistant') return m;
    const s = String(m.content || '');
    if (s.length <= LONG_ASSISTANT_CHARS) return m;
    return Object.assign({}, m, { content: s.slice(0, LONG_ASSISTANT_CHARS) + '…' });
  });
}

/* 主入口：给多少预算就压到多少，返回新数组，不改入参（调用方可能还要用原文） */
export function fitContext({ messages = [], attachmentText = '', budgetTokens = DEFAULT_BUDGET, keepTurns = 4 } = {}) {
  const budget = Math.max(1200, Number(budgetTokens) || DEFAULT_BUDGET);
  const before = totalTokens(messages, attachmentText);
  const ratio = before / budget;
  const level = decideLevel(ratio);

  let msgs = Array.isArray(messages) ? messages.slice() : [];
  let att = String(attachmentText || '');
  let summary = '';

  if (level === 'trim-long') {
    if (att.length > ATTACH_TRIM_CHARS) att = att.slice(0, ATTACH_TRIM_CHARS) + '\n…（附件过长，已截断，只读前 ' + ATTACH_TRIM_CHARS + ' 字）';
    msgs = trimMessages(msgs);
  } else if (level === 'summarize-old') {
    if (att.length > ATTACH_TRIM_CHARS) att = att.slice(0, ATTACH_TRIM_CHARS) + '\n…（附件过长，已截断）';
    const { old, recent } = splitOldRecent(msgs, keepTurns);
    summary = summarize(old);
    msgs = trimMessages(recent);
  } else if (level === 'recent-only') {
    /* 附件只留开头一段：这时候连最近四轮都快放不下了 */
    if (att.length > RECENT_ATTACH_CHARS) att = att.slice(0, RECENT_ATTACH_CHARS) + '\n…（附件过长，仅保留开头）';
    const { old, recent } = splitOldRecent(msgs, Math.min(keepTurns, 2));
    summary = summarize(old);
    msgs = trimMessages(recent).slice(-4);
  }

  /* 摘要作为一条 system 放在最前：它不参与「用户说了什么」的判定，只提供背景 */
  if (summary) msgs = [{ role: 'system', content: summary }].concat(msgs);

  const after = totalTokens(msgs, att);
  return {
    messages: msgs,
    attachmentText: att,
    level,
    before_tokens: before,
    after_tokens: after,
    budget_tokens: budget,
    compressed: level !== 'none',
    summary_chars: summary.length
  };
}

export function contextBudgetTokens() {
  return DEFAULT_BUDGET;
}
