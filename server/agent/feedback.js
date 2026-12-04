/* 回答反馈工单库：学生点「点踩回答」就把这一轮问答原样存下来。
 *
 * 为什么用 JSONL 追加而不是数据库：
 * 这是低频写入（一天几十条），追加不会坏已有数据，读的时候整文件扫一遍就够；
 * 换成 SQLite 反而多一个依赖和一个备份负担。
 *
 * 存的是「提问 + 回答 + 执行轨迹摘要」，不存用户身份之外的东西，也不存附件原文。
 */
import fs from 'node:fs';
import path from 'node:path';

let dir = '';

export function initFeedback(root) {
  dir = path.join(root, 'data/agent/feedback');
  fs.mkdirSync(dir, { recursive: true });
  notesFile = path.join(dir, 'admin-notes.json');
}

let notesFile = '';

/* 审核备注：管理员在工单上手写的结论（「官网确实没写」「这条要人工补条款」）。
 * 单独放一个 JSON，不去改 JSONL 里的原始记录——原始反馈是不可变的证据，
 * 备注是可改的批注，两者混在一起，回头对不上账。 */
function readNotes() {
  if (!notesFile) return {};
  try {
    const j = JSON.parse(fs.readFileSync(notesFile, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

function writeNotes(map) {
  const tmp = notesFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(map, null, 1));
  fs.renameSync(tmp, notesFile);
}

export function setAdminNote(id, note = '', by = '') {
  if (!notesFile) throw new Error('feedback 未初始化');
  const key = String(id || '').trim();
  if (!key) throw new Error('缺少工单号');
  const map = readNotes();
  const text = String(note || '').trim().slice(0, 1200);
  if (!text) delete map[key];
  else map[key] = { note: text, by: String(by || '').slice(0, 60), at: new Date().toISOString() };
  writeNotes(map);
  return map[key] || null;
}

export function adminNote(id) {
  return readNotes()[String(id || '')] || null;
}

const REASONS = new Set(['wrong', 'not_found', 'off_topic', 'outdated', 'other']);

export function add({ userId = '', traceId = '', serviceId = '', question = '', reply = '', reason = '', note = '', agent = null }) {
  if (!dir) throw new Error('feedback 未初始化');
  const now = new Date();
  const rec = {
    id: 'fb_' + now.getTime().toString(36) + Math.random().toString(36).slice(2, 6),
    at: now.toISOString(),
    user: String(userId || '').slice(0, 60),
    service_id: String(serviceId || '').slice(0, 60),
    trace_id: String(traceId || '').slice(0, 60),
    question: String(question || '').slice(0, 500),
    reply: String(reply || '').slice(0, 1500),
    reason: REASONS.has(reason) ? reason : 'other',
    note: String(note || '').slice(0, 300),
    /* 判定轨迹摘要：知道这条走的是哪条路径、结论是什么，才谈得上归因 */
    path_id: (agent && (agent.path_id || agent.route)) || '',
    conclusion: (agent && agent.conclusion) || '',
    citations: ((agent && agent.citations) || []).map((c) => c.clause_id || c.article || '').filter(Boolean).slice(0, 10),
    status: 'open'
  };
  fs.appendFileSync(path.join(dir, now.toISOString().slice(0, 7) + '.jsonl'), JSON.stringify(rec) + '\n');
  return rec;
}

export function list(limit = 100) {
  if (!dir) return [];
  const notes = notesFile ? readNotes() : {};
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().reverse();
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    let lines = [];
    try {
      lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean);
    } catch {
      continue;
    }
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const rec = JSON.parse(lines[i]);
        const n = rec && notes[rec.id];
        if (n) { rec.admin_note = n.note; rec.admin_note_at = n.at; rec.admin_note_by = n.by; }
        out.push(rec);
      } catch {
        /* 单行损坏跳过，不影响其余 */
      }
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function stats() {
  const items = list(10000);
  const byReason = {};
  const byPath = {};
  for (const x of items) {
    byReason[x.reason] = (byReason[x.reason] || 0) + 1;
    const p = x.path_id || 'unknown';
    byPath[p] = (byPath[p] || 0) + 1;
  }
  return { total: items.length, by_reason: byReason, by_path: byPath };
}
