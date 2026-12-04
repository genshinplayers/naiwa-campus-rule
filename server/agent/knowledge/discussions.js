/* 条款讨论：wiki 的第三层，也是唯一一层「多人写」的地方。
 *
 * 为什么值得做而最后做：学生最常说的其实是「这条和我们学院通知不一致」，
 * 而这句话不管怎么改检索、改作答都消化不了——它是一条对规则本身的信息，
 * 只能由人来处理。前两层（条款页、修订历史）解决「看得见、查得到」，
 * 这一层解决「说得上话」。
 *
 * 但它的成本也最高：一旦开放在条款下留言，就等于承接了内容审核与答复义务。
 * 所以这里的形态是刻意收窄的：
 *   · 学生只能「提问 / 报告不一致」，不能直接改条款正文；
 *   · 新提交一律 pending，管理员通过后才出现在条款页（发布制，不是开放编辑）；
 *   · 管理员可以挂一句答复，答复和技术答复一样受「不得下结论」约束。
 * 这就是「借 wiki 的形态，不借它的开放治理」——权威性来自发布锁，不是来自人人可改。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

let file = '';
let cache = null;
let mtimeMs = 0;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };

export function initDiscussions(projectRoot) {
  file = path.join(projectRoot || '', 'data/agent/clause-discussions.json');
  cache = null;
  mtimeMs = 0;
}

function load() {
  if (!file) return [];
  try {
    const st = fs.statSync(file);
    if (cache && st.mtimeMs === mtimeMs) return cache;
    const raw = readJson(file, []);
    cache = Array.isArray(raw) ? raw : [];
    mtimeMs = st.mtimeMs;
    return cache;
  } catch (e) {
    return cache || [];
  }
}

function save(list) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 1), 'utf8');
  fs.renameSync(tmp, file);
  cache = list;
  try { mtimeMs = fs.statSync(file).mtimeMs; } catch (e) { mtimeMs = 0; }
}

/* 提交：只收「问题」与「原文/口径不一致」两类，理由写清楚才收——
 * 否则它会退化成灌水入口，管理员一晚上全在看「这条看不懂」。 */
export const DISCUSS_KINDS = ['question', 'inconsistent'];

export function submit({ rule_id, version, clause_id, kind, text, user }) {
  const body = String(text || '').trim();
  if (!rule_id || !clause_id) return { ok: false, message: '缺少条款标识' };
  if (!DISCUSS_KINDS.includes(kind)) return { ok: false, message: '类型只能是提问或不一致' };
  if (body.length < 6) return { ok: false, message: '请把问题或依据写清楚（至少 6 个字）' };
  if (body.length > 600) return { ok: false, message: '内容过长（上限 600 字）' };
  const list = load().slice();
  const item = {
    id: 'd_' + crypto.randomBytes(5).toString('hex'),
    rule_id, version: version || '', clause_id, kind,
    text: body,
    status: 'pending',
    created_at: new Date().toISOString(),
    user_id: (user && user.id) || '',
    user_name: (user && (user.name || user.username)) || '匿名',
    reply: '',
    reviewed_by: '', reviewed_at: ''
  };
  list.push(item);
  save(list);
  return { ok: true, item };
}

export function listForClause(ruleId, version, clauseId, { includePending = false } = {}) {
  return load()
    .filter((d) => d.rule_id === ruleId && d.clause_id === clauseId && (!version || !d.version || d.version === version))
    .filter((d) => includePending || d.status === 'published')
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

export function listAll({ status = '' } = {}) {
  return load()
    .filter((d) => !status || d.status === status)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

/* 审核：通过即发布于条款页；驳回保留记录（学生能看到自己的提交被处理过，
 * 而不是石沉大海——这一条直接决定学生还会不会提第二次）。 */
export function review(id, action, { by = '', reply = '' } = {}) {
  const list = load().slice();
  const item = list.find((d) => d.id === id);
  if (!item) return { ok: false, message: '记录不存在' };
  if (!['approve', 'reject'].includes(action)) return { ok: false, message: '动作只能是 approve / reject' };
  item.status = action === 'approve' ? 'published' : 'rejected';
  item.reviewed_by = by || '';
  item.reviewed_at = new Date().toISOString();
  if (reply) item.reply = String(reply).slice(0, 300);
  save(list);
  return { ok: true, item };
}

export function stats() {
  const list = load();
  return {
    total: list.length,
    pending: list.filter((d) => d.status === 'pending').length,
    published: list.filter((d) => d.status === 'published').length,
    rejected: list.filter((d) => d.status === 'rejected').length
  };
}
