import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');
const pendingDir = path.join(root, 'rule-files', 'pending');
const file = path.join(dataDir, 'submissions.json');
fs.mkdirSync(pendingDir, { recursive: true });

function read() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { items: [] }; }
}
function write(db) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(db, null, 2), 'utf8');
}
function safeName(name) { return String(name || 'upload').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120); }

export function createSubmission(user, filename, buf) {
  const db = read();
  const id = 's_' + crypto.randomBytes(6).toString('hex');
  const stored = path.join(pendingDir, id + '__' + safeName(filename));
  fs.writeFileSync(stored, buf);
  const item = {
    id, title: filename.replace(/\.[^.]+$/, ''), filename, stored_path: path.relative(root, stored).split(path.sep).join('/'),
    uploader_id: user.id, uploader_name: user.name, college: user.college || '',
    status: 'pending', note: '', created_at: new Date().toISOString(),
    reviewed_by: null, reviewed_at: null, rule_id: null, skill_path: null, commit_url: null, error: null
  };
  db.items.unshift(item);
  write(db);
  return item;
}

export function listSubmissions(user) {
  const db = read();
  const items = user.role === 'admin' ? db.items : db.items.filter((x) => x.uploader_id === user.id);
  return items;
}
export function getSubmission(id) { return read().items.find((x) => x.id === id) || null; }
export function updateSubmission(id, patch) {
  const db = read();
  const item = db.items.find((x) => x.id === id);
  if (!item) throw new Error('提交不存在');
  Object.assign(item, patch);
  write(db);
  return item;
}
export function reviewSubmission(id, admin, action, note) {
  const item = getSubmission(id);
  if (!item) throw new Error('提交不存在');
  if (item.status !== 'pending') throw new Error('该提交不是待审核状态');
  if (action === 'approve') {
    return updateSubmission(id, { status: 'approved', note: note || '', reviewed_by: admin.name, reviewed_at: new Date().toISOString() });
  }
  if (action === 'reject') {
    return updateSubmission(id, { status: 'rejected', note: note || '未通过审核', reviewed_by: admin.name, reviewed_at: new Date().toISOString() });
  }
  throw new Error('未知审核动作');
}