/* 会话（对话）存储：每个用户一个文件，按 hashId(userId) 命名，互不可见。
 * 结构  data/agent/conversations/<hash>.json
 *   { "conversations": [ { id, title, service_id, pinned, created_at, updated_at,
 *                          messages: [ { role, content, ts, attachments? } ] } ] }
 * 约束：会话数、消息条数、单条长度都有上限；正文只做截断，不做推断，不存思维链。
 */
import fs from 'node:fs';
import path from 'node:path';
import { hashId } from './trace.js';
import { cleanEvidenceMap } from './evidence-map.js';

const MAX_CONVERSATIONS = 40;
const MAX_MESSAGES = 120;
const MAX_CHARS = 8000;
const TITLE_CHARS = 24;

const clean = (s) => String(s === undefined || s === null ? '' : s).normalize('NFKC').trim();

function normalizeMessage(m) {
  if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
  const content = clean(m.content).slice(0, MAX_CHARS);
  if (!content) return null;
  const out = { role: m.role, content, ts: Number(m.ts) || Date.now() };
  if (Array.isArray(m.attachments) && m.attachments.length) {
    /* 只记文件名与字数，正文留在 attachments 目录，会话文件不复制敏感内容 */
    out.attachments = m.attachments.slice(0, 3).map((a) => ({ id: clean(a && a.id).slice(0, 40), name: clean(a && a.name).slice(0, 60), chars: Number(a && a.chars) || 0 }));
  }
  /* 保留精简 agent 结构（结论 / 步骤 / 追问 / 引用）：历史会话恢复时才有步骤条、执行树与重播动画。
     只收 compactAgent 已裁剪过的展示字段，引用原文截到 400 字 */
  if (m.role === 'assistant' && m.agent && typeof m.agent === 'object') {
    const a = m.agent;
    const agent = { conclusion: clean(a.conclusion).slice(0, 20) || null, exception_applied: Boolean(a.exception_applied), trace_id: clean(a.trace_id).slice(0, 40) };
    if (a.rule && typeof a.rule === 'object') agent.rule = { rule_id: clean(a.rule.rule_id).slice(0, 80), version: clean(a.rule.version).slice(0, 20), title: clean(a.rule.title).slice(0, 80) };
    if (Array.isArray(a.steps)) agent.steps = a.steps.slice(0, 20).map((s) => ({ tool: clean(s && s.tool).slice(0, 40), label: clean(s && s.label).slice(0, 40), stage: clean(s && s.stage).slice(0, 20), status: clean(s && s.status).slice(0, 20), summary: clean(s && s.summary).slice(0, 200), latency_ms: Number(s && s.latency_ms) || 0 }));
    if (Array.isArray(a.citations)) agent.citations = a.citations.slice(0, 12).map((c) => ({ clause_id: clean(c && c.clause_id).slice(0, 20), article: clean(c && c.article).slice(0, 120), heading: clean(c && c.heading).slice(0, 80), quote: clean(c && c.quote).slice(0, 400) }));
    if (Array.isArray(a.missing_facts)) agent.missing_facts = a.missing_facts.slice(0, 12).map((s) => clean(typeof s === 'string' ? s : s && s.subject).slice(0, 40));
    if (a.ask && typeof a.ask === 'object') agent.ask = { subject: clean(a.ask.subject).slice(0, 40), question: clean(a.ask.question).slice(0, 200), options: (Array.isArray(a.ask.options) ? a.ask.options : []).slice(0, 8).map((o) => clean(typeof o === 'string' ? o : o && o.label).slice(0, 60)) };
    if (a.verifier && typeof a.verifier === 'object') agent.verifier = { ok: Boolean(a.verifier.ok), issues: (Array.isArray(a.verifier.issues) ? a.verifier.issues : []).slice(0, 6).map((i) => clean(typeof i === 'string' ? i : i && i.code).slice(0, 40)) };
    out.agent = agent;
    agent.evidence_map=cleanEvidenceMap(a.evidence_map);
    if (Array.isArray(a.citations)) agent.citations=a.citations.slice(0,12).map(c=>({clause_id:clean(c?.clause_id).slice(0,40),article:clean(c?.article).slice(0,120),heading:clean(c?.heading).slice(0,100),quote:clean(c?.quote).slice(0,600),rule_id:clean(c?.rule_id).slice(0,100),version:clean(c?.version).slice(0,40),title:clean(c?.title).slice(0,200),page:Number.isInteger(c?.page)&&c.page>0?c.page:null,url:clean(c?.url).slice(0,1000)}));
  }
  return out;
}

function autoTitle(messages, serviceLabel) {
  const first = (messages || []).find((m) => m && m.role === 'user');
  const text = clean(first && first.content).replace(/\s+/g, ' ');
  if (!text) return serviceLabel || '新对话';
  return text.length > TITLE_CHARS ? text.slice(0, TITLE_CHARS) + '…' : text;
}

export function createConversations({ dataDir, readJson, now = () => Date.now() }) {
  const dir = path.join(dataDir, 'agent', 'conversations');
  fs.mkdirSync(dir, { recursive: true });
  const file = (userId) => path.join(dir, hashId(String(userId)) + '.json');

  function read(userId) {
    const obj = readJson(file(userId), { conversations: [] });
    return obj && Array.isArray(obj.conversations) ? obj : { conversations: [] };
  }
  function write(userId, db) {
    const target = file(userId);
    const tmp = target + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db), 'utf8');
    fs.renameSync(tmp, target);
  }
  const brief = (c) => ({
    id: c.id, title: c.title, service_id: c.service_id || '', pinned: !!c.pinned,
    created_at: c.created_at, updated_at: c.updated_at, message_count: (c.messages || []).length,
    preview: clean(((c.messages || []).slice(-1)[0] || {}).content).slice(0, 46)
  });

  const api = {
    list(userId) {
      return read(userId).conversations.map(brief)
        .sort((a, b) => (b.pinned - a.pinned) || (b.updated_at - a.updated_at));
    },
    create(userId, { title = '', service_id = '' } = {}) {
      const db = read(userId);
      const conv = {
        id: 'cv_' + hashId(String(userId) + ':' + now() + ':' + Math.random()).slice(0, 16),
        title: clean(title).slice(0, 60), service_id: clean(service_id).slice(0, 40),
        pinned: false, created_at: now(), updated_at: now(), messages: []
      };
      db.conversations.unshift(conv);
      if (db.conversations.length > MAX_CONVERSATIONS) db.conversations = db.conversations.slice(0, MAX_CONVERSATIONS);
      write(userId, db);
      return conv;
    },
    get(userId, id) {
      return read(userId).conversations.find((c) => c.id === clean(id)) || null;
    },
    save(userId, id, { messages, service_id = '', title = '' } = {}) {
      const db = read(userId);
      const conv = db.conversations.find((c) => c.id === clean(id));
      if (!conv) return null;
      const list = (Array.isArray(messages) ? messages : []).map(normalizeMessage).filter(Boolean).slice(-MAX_MESSAGES);
      conv.messages = list;
      const sid = clean(service_id) || conv.service_id || '';
      if (sid) conv.service_id = sid.slice(0, 40);
      const t = clean(title);
      /* 标题为空时按首条用户提问自动生成，之后不再覆盖（用户可改名） */
      if (!conv.title && list.length) conv.title = autoTitle(list, conv.service_id);
      if (t) conv.title = t.slice(0, 60);
      conv.updated_at = now();
      write(userId, db);
      return conv;
    },
    patch(userId, id, { title, pinned, service_id } = {}) {
      const db = read(userId);
      const conv = db.conversations.find((c) => c.id === clean(id));
      if (!conv) return null;
      if (title !== undefined) conv.title = clean(title).slice(0, 60) || conv.title;
      if (pinned !== undefined) conv.pinned = !!pinned;
      if (service_id !== undefined) conv.service_id = clean(service_id).slice(0, 40);
      conv.updated_at = now();
      write(userId, db);
      return conv;
    },
    remove(userId, id) {
      const db = read(userId);
      const before = db.conversations.length;
      db.conversations = db.conversations.filter((c) => c.id !== clean(id));
      if (db.conversations.length === before) return false;
      write(userId, db);
      return true;
    },
    clear(userId) { write(userId, { conversations: [] }); }
  };
  api.autoTitle = autoTitle;
  return api;
}
