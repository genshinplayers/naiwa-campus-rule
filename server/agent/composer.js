/* LLM2：只把 AnswerBrief 写成自然语言。
 * 硬约束写进 system：不改结论、不改数字、不加原文没有的东西、不把信息缺失说成符合。
 * 超时或失败时返回 null，由调用方用 renderBriefFallback 确定性排版。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatCompletion, chatCompletionStream } from '../llm.js';
import { measure } from './metrics.js';
import { gateBrief, recordGate } from './brief-gate.js';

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

/* 编造「我查过官网」的清理。
 *
 * 实测：问「团队人数超过上限怎么算分」，brief 里没有任何官网线索，
 * 模型却在结尾补了一句「（顺手翻了厦大官网，也没找到这一项的具体数字，不敢替你编）」。
 * 这不是无害的客套——它把一个没有发生的动作说成事实，等于在答案里伪造取证过程，
 * 而学生看到「查过官网还没有」会直接放弃追问。
 * 只删这类括号补充，拒答正文保留：不知道就说不知道是对的，编取证过程不对。 */
const FAKE_WEB = /[（(][^）)]{0,60}(?:顺手|刚才|另外)?[^）)]{0,20}(?:翻|查|看|搜)了?(?:一下|一遍)?(?:厦大|学校|学院)?官网[^）)]{0,80}[）)]/g;
export function stripFakeWeb(reply, brief) {
  const notes = brief && Array.isArray(brief.web_notes) ? brief.web_notes.filter(Boolean) : [];
  if (notes.length) return String(reply || '');
  return String(reply || '').replace(FAKE_WEB, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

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

/* 增量输出的套话剥离：先缓冲 40 字再决定，不能来一块发一块。
 *
 * 真流式下逐块发送，模型先吐出「根据」两个字就已经进了气泡，
 * 等「知识库内容，」到齐，用户已经看见了，撤不回来。
 * 缓冲到 40 字或遇到句号/换行再 flush：剥离效果与整段剥离一致，
 * 代价只是首字最多晚 40 字（约 0.2 秒的生成量），不影响观感。
 *
 * 当前前端收到的仍是整段 reply（SSE 只推进度事件），这个函数先在出口层备用；
 * 一旦接入逐字流，直接换掉 send('delta') 即可，不必再改剥离逻辑。
 */
export function stripOpenerStream() {
  let buf = '';
  let flushed = false;
  return {
    push(chunk) {
      if (flushed) return String(chunk || '');
      buf += String(chunk || '');
      if (buf.length < 40 && !/[。！？\n]/.test(buf)) return '';
      const out = stripOpener(buf);
      buf = '';
      flushed = true;
      return out;
    },
    end() {
      if (flushed) return '';
      const out = stripOpener(buf);
      buf = '';
      flushed = true;
      return out;
    }
  };
}

/* system 与 payload 的构造抽出来：整段写话和流式写话必须用同一份输入，
 * 否则「流式和普通两条路答得不一样」，而这种差异最难查。 */
function buildSystem(brief, pathMeta) {
  return [
    loadGlobalRules(),
    '问规则何时发布、何时施行、是不是最新版时，只能用引用条款里的「收录日期」「原文标注施行日」回答；两者都没有就说资料里没写，不得用「今年」「最近」推算。',
    pathMeta.answerPrompt ? '本条路径的额外要求：' + pathMeta.answerPrompt : '',
    '最近对话只用来理解指代（如「那这个呢」指上一轮哪一项），不得用里面的金额、条件或结论补充当前 brief；与 brief 冲突时一律以 brief 为准。',
    '风格要求：' + (brief.style || '先给结论，再给依据，200 字内') + '。'
  ].filter(Boolean).join('\n');
}

/* 历史只作为「指代上下文」，不是事实来源：
 * 截到 2000 字以内，避免把 brief 挤出预算；role 转成学生/助手，避免模型把两边搞混。 */
function trimHistory(history, maxChars = 2000) {
  const list = (Array.isArray(history) ? history : []).filter((m) => m && String(m.content || '').trim());
  const out = [];
  let total = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const text = String(list[i].content).slice(0, 400);
    if (total + text.length > maxChars && out.length) break;
    out.unshift({ 说话人: list[i].role === 'assistant' ? '奶蛙' : '学生', 内容: text });
    total += text.length;
  }
  return out;
}

function buildPayload(brief, pathMeta, history) {
  return {
    用户问题: brief.user_question,
    路径: brief.path_id,
    最近对话: trimHistory(history),
    结论: brief.conclusion,
    可以说的内容: brief.allowed_claims,
    禁止说的内容: brief.forbidden_claims,
    计算项: brief.calculations,
    引用条款: brief.citations.map((c) => ({ 编号: c.clause_id, 标题: c.heading, 原文: String(c.quote).slice(0, 640), 收录日期: c.published || null, 原文标注施行日: c.effective || null })),
    还缺的事实: brief.missing_facts,
    需要追问: brief.next_question ? brief.next_question.question : null,
    补充说明: brief.notes || '',
    官网最新通知: (brief.web_notes || []).map((n) => ({ 标题: n.title, 站点: n.site, 链接: n.url }))
  };
}

export async function compose({ brief, pathMeta = {}, model = '', timeoutMs = 12000, history = [] }) {
  /* 前置闸：brief 不合格就别让模型开口。
   * 放行之外的两档都返回 null，由调用方走 renderBriefFallback 的确定性排版——
   * 这不是「失败」，而是「这份 brief 不需要润色」，用户拿到的是原文，不是空回复。
   * 判定与统计都在 brief-gate.js，这里只做分流。 */
  const gate = gateBrief(brief);
  if (process.env.NAIWA_GATE_DEBUG === '1' && gate.action !== 'pass') console.log('[gate] ' + gate.action + ' ' + JSON.stringify((gate.reasons || []).map((r) => r.code + ':' + r.message)).slice(0, 300));
  if (gate.action !== 'pass') {
    recordGate(brief, gate, { via: 'compose', path_label: pathMeta && pathMeta.label });
    if (process.env.NAIWA_GATE_LOG !== '0') {
      console.warn('[brief-gate] ' + gate.action + ' · ' + (brief && brief.path_id) + ' · ' + gate.codes.join(','));
    }
    return null;
  }

  const system = buildSystem(brief, pathMeta);
  const payload = buildPayload(brief, pathMeta, history);

  let timer = null;
  try {
    const out = await measure('llm_ms', () => Promise.race([
      chatCompletion({
        messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(payload) }],
        temperature: 0.2,
        /* 清单型回答要 6-8 行，260 会在中途截断；只是转述，多给几百 token 不增加延迟 */
        max_tokens: brief && brief.list_mode ? 700 : 260,
        model,
        /* 只做转述，不需要推理：关掉思考，实测写话从 3.4 秒降到 0.5 秒 */
        thinking: 'disabled'
      }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('COMPOSE_TIMEOUT')), timeoutMs); })
    ])).finally(() => { if (timer) clearTimeout(timer); });
    const reply = stripFakeWeb(stripOpener(String(out.content || '')), brief);
    if (!reply.trim()) return null;
    return { reply, model: out.model, provider: out.provider, fallback: out.fallback };
  } catch (e) {
    return null;
  }
}

/* 校验不通过时的重写：把问题点原样告诉模型，只给一次机会 */
export async function recompose({ brief, pathMeta = {}, model = '', issues = [], timeoutMs = 8000, history = [] }) {
  const system = [
    loadGlobalRules(),
    '你上一次的回复违反了这些约束，必须改正：',
    issues.map((i, n) => (n + 1) + '. ' + i.message).join('\n')
  ].join('\n');
  const user = JSON.stringify({
    用户问题: brief.user_question,
    最近对话: trimHistory(history),
    结论: brief.conclusion,
    可以说的内容: brief.allowed_claims,
    禁止说的内容: brief.forbidden_claims,
    计算项: brief.calculations,
    引用条款: brief.citations.map((c) => ({ 编号: c.clause_id, 标题: c.heading, 原文: String(c.quote).slice(0, 640), 收录日期: c.published || null, 原文标注施行日: c.effective || null })),
    官网最新通知: (brief.web_notes || []).map((n) => ({ 标题: n.title, 站点: n.site, 链接: n.url })),
    需要追问: brief.next_question ? brief.next_question.question : null
  });
  let timer = null;
  try {
    const out = await measure('llm_ms', () => Promise.race([
      chatCompletion({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.1, max_tokens: 240, model }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('COMPOSE_TIMEOUT')), timeoutMs); })
    ])).finally(() => { if (timer) clearTimeout(timer); });
    const reply = stripFakeWeb(stripOpener(String(out.content || '')), brief);
    return reply.trim() ? { reply, model: out.model, provider: out.provider } : null;
  } catch (e) {
    return null;
  }
}

/* ---------- 流式写话 ----------
 *
 * 目标只有一个：让第一个字尽早出现。所以不能等 40 字缓冲（那是老 stripOpenerStream 的策略，
 * 它假设「反正整段都要等」，与流式的目标正好相反）。
 *
 * 这里的策略是「看开头决定」：
 *   开头不像套话 → 立刻放行，一个字都不多等；
 *   开头像套话（根据/依据/好的/我来…）→ 等一个标点或 24 字，剥掉再放行。
 * 最坏情况是首字晚一个短句（10 字量级），而不是晚 40 字。
 */
const OPENER_LOOKING = /^(?:好的?[，,]?\s*)?(?:根据|依据|按照|参照|基于|当然|没问题|我来|嗯)/;

function openerFilter(onDelta) {
  let buf = '';
  let opened = false;
  const flush = (text) => { if (text) onDelta(text); };
  return {
    push(piece) {
      if (opened) return flush(piece);
      buf += String(piece || '');
      if (!OPENER_LOOKING.test(buf)) { opened = true; const t = buf; buf = ''; return flush(t); }
      if (/[，,。；：\n]/.test(buf) || buf.length >= 24) {
        opened = true;
        const t = stripOpener(buf);
        buf = '';
        return flush(t);
      }
    },
    end() {
      if (opened) return;
      opened = true;
      const t = stripOpener(buf);
      buf = '';
      flush(t);
    }
  };
}

/* 返回 null 表示「这条 brief 不该润色」（brief-gate 拦下）或整段失败，由调用方走非流式或模板。
 * partial:true 表示流到一半断了——已经推出去的字收不回来，上层要用最终答案覆盖。 */
export async function composeStream({ brief, pathMeta = {}, model = '', timeoutMs = 20000, onDelta = () => {}, history = [] } = {}) {
  const gate = gateBrief(brief);
  if (gate.action !== 'pass') {
    recordGate(brief, gate, { via: 'compose_stream', path_label: pathMeta && pathMeta.label });
    return null;
  }
  const system = buildSystem(brief, pathMeta);
  const payload = buildPayload(brief, pathMeta, history);
  const filter = openerFilter((text) => { pushed += text; onDelta(text); });
  let pushed = '';
  try {
    const out = await chatCompletionStream({
      messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(payload) }],
      temperature: 0.2,
      max_tokens: brief && brief.list_mode ? 700 : 260,
      model,
      owner: 'compose_stream',
      timeoutMs,
      thinking: 'disabled',
      onDelta: (piece) => filter.push(piece)
    });
    filter.end();
    const reply = String(pushed).trim();
    if (!reply) return null;
    return { reply, model: out.model, provider: out.provider, ttft_ms: out.ttft_ms, streamed: true };
  } catch (e) {
    filter.end();
    const reply = String(pushed || (e && e.partial) || '').trim();
    if (e && e.partial) return { reply, model, provider: '', partial: true, error: String(e.message || '').slice(0, 120) };
    return null;
  }
}
