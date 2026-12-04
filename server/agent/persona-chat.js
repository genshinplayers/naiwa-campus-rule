/* 闲聊直连：命中 chitchat 时不进规则链路，直接按人设生成一句话。
 *
 * 以前闲聊走 chitchat 路径 → makeBrief → 一句话把人拽回奖学金，
 * 学生说「你好」，收到的是「可以问国家奖学金的规则」，像客服话术。
 * 现在改成：读 prompts/chat/persona.system.md 当 system，带最近几轮对话直接出话，
 * 不检索、不出结论、不写 AnswerBrief，失败时返回 null 由调用方回退到旧路径。
 *
 * 提示词文件热重载（mtime + 5 秒 TTL），改措辞不用重启服务；
 * 读不到文件就用内置兜底，闲聊链路不该成为单点故障。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatCompletion } from '../llm.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PERSONA_FILE = process.env.NAIWA_PERSONA_PROMPT || path.join(HERE, '../../prompts/chat/persona.system.md');
const TTL_MS = 5000;

/* 文件没了也要能答一句，但绝不因此变成「智能客服」 */
const FALLBACK_PERSONA = [
  '你是「奶蛙」，厦门大学航空航天学院的校园事务助手，只办奖学金、保研、综测、荣誉称号、竞赛认定这几件事。',
  '说话短，一到三句，整段不超过 80 字。像学长学姐，不像客服：不用「很高兴为您服务」，不说「作为 AI」。',
  '闲聊可以接，但别每句都往查规则上拽。被问到正事就说「这个我查原文」，不要凭印象答。',
  '不编规则、不估分值、不预测能不能评上；不评价学校、老师和同学；不接代写、编理由这类请求。',
  '纯文本一段话，不用 Markdown，不加 emoji。'
].join('\n');

let cache = { at: 0, text: '', mtimeMs: 0 };

/* 文件头部 --- 之间是给人看的元信息，不进提示词 */
function stripFrontMatter(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  if (!s.startsWith('---')) return s.trim();
  const end = s.indexOf('\n---', 3);
  if (end < 0) return s.trim();
  const rest = s.slice(end + 4);
  return rest.replace(/^[^\n]*\n/, '').trim() || s.trim();
}

function loadPersona() {
  try {
    const st = fs.statSync(PERSONA_FILE);
    if (cache.text && cache.mtimeMs === st.mtimeMs && Date.now() - cache.at < TTL_MS) return cache.text;
    const body = stripFrontMatter(fs.readFileSync(PERSONA_FILE, 'utf8'));
    if (!body) return FALLBACK_PERSONA;
    cache = { at: Date.now(), text: body, mtimeMs: st.mtimeMs };
    return body;
  } catch {
    return FALLBACK_PERSONA;
  }
}

export function personaState() {
  const text = loadPersona();
  return { file: PERSONA_FILE, chars: text.length, external: text !== FALLBACK_PERSONA, mtime_ms: cache.mtimeMs };
}

/* 出口清理：模型偶尔还是会给「奶蛙：」前缀或 Markdown 包装，一律去掉 */
function cleanReply(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^```[a-z]*\s*/i, '').replace(/```$/g, '').trim();
  s = s.replace(/^(?:奶蛙|蛙蛙|助手)\s*[:：]\s*/,'');
  s = s.replace(/\*\*/g, '').replace(/^#+\s*/gm, '');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > 220) s = s.slice(0, 218).replace(/[，,、]$/, '') + '…';
  return s;
}

/* 返回 { reply, chars, persona_external } | null（调用方回退旧 chitchat 路径） */
export async function replyAsPersona({ text = '', recent = [], serviceName = '', college = '', mode = 'chat', model = '', timeoutMs = 9000 } = {}) {
  const persona = loadPersona();
  const context = [
    serviceName ? '当前页面：' + serviceName : '当前在首页',
    college ? '学生学院：' + college : '',
    '现在是 ' + new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }) + '（北京时间）'
  ].filter(Boolean).join('；');
  const refuseRule = mode === 'refuse'
    ? '\n\n这一句是越界请求（代写作业/论文/报告、编理由请假、查别人成绩、绕过系统之类）。直接说你不干，一句，不训人、不讲大道理、不引用任何条款；如果旁边有正当做法，补一句能帮的方向（例如「结构怎么搭我能帮你看」）。'
    : '';
  const system = persona + '\n\n---\n当前上下文：' + context + refuseRule + '\n只输出你要说的那一句话，不要解释规则，不要输出 JSON。';
  const history = (recent || []).filter((m) => m && m.role && m.content).slice(-6);
  /* recent 是 messages 的尾巴，已经含本轮这句；再拼一次会让模型以为学生连说了两遍 */
  while (history.length && history[history.length - 1].role === 'user'
    && String(history[history.length - 1].content || '').trim() === String(text || '').trim()) history.pop();
  const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: String(text || '').slice(0, 300) }];

  let timer = null;
  try {
    const out = await Promise.race([
      chatCompletion({ messages, temperature: 0.75, max_tokens: 220, model }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('PERSONA_TIMEOUT')), timeoutMs); })
    ]);
    const reply = cleanReply(out && out.content);
    if (!reply) return null;
    return { reply, chars: reply.length, persona_external: persona !== FALLBACK_PERSONA };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
