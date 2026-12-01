/* 规则补丁落地：把诊断草稿真正写进规则库，并同步生产绑定。
 *
 * 设计约束：
 *  1. 只有三类能自动落 —— 加别名、改条款正文、加条款；代码类（提示词/引擎）一律拒绝，交人工。
 *  2. 任何一次写入都先备份原件，写到临时文件再 rename，写坏也不至于丢包。
 *  3. 生产读的是 data/published-rules.json 里内嵌的 pack 副本，不是 rules/ 下的文件，
 *     所以必须两处同改，否则「库里改了、线上没变」。
 */
import fs from 'node:fs';
import path from 'node:path';

export const APPLICABLE = {
  add_alias: '给条款补关键词，修检索召回（retrieval_miss）',
  edit_clause: '改条款正文，修表述漂移（compose_drift）',
  add_clause: '新增条款，修规则缺失（rule_missing，必须带出处）'
};

function readJson(p, d) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; }
}

function backup(root, file, tag) {
  const dir = path.join(root, 'data/agent/repair/backup');
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, tag + '-' + path.basename(file) + '-' + Date.now() + '.json');
  fs.copyFileSync(file, dst);
  return path.relative(root, dst);
}

function writeAtomic(file, obj) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1) + '\n');
  fs.renameSync(tmp, file);
}

function indexEntries(root) {
  return readJson(path.join(root, 'rules/index.json'), { rules: [] }).rules || [];
}

/* target 可能是 rule_id、service_id 或标题关键词，三种都认，要求唯一命中 */
function resolveTarget(root, target, serviceHint) {
  const t = String(target || '').trim();
  const entries = indexEntries(root);
  const published = readJson(path.join(root, 'data/published-rules.json'), {});
  const matchBound = (svc) => {
    const b = published[svc];
    if (!b || !b.pack) return null;
    const rid = b.rule_id || b.pack.rule_id;
    const ver = b.version || b.pack.version;
    const hit = entries.find((e) => e.rule_id === rid && e.version === ver);
    return hit ? { entry: hit, service_id: svc, rule_id: rid } : null;
  };

  /* 工单自带的 service_id 最可信：生产实际绑定哪个版本就改哪个，
     避免同一 rule_id 多版本时改到未发布的旧版 */
  if (serviceHint) {
    const hit = matchBound(String(serviceHint));
    if (hit && (!t || t === hit.rule_id || t === String(serviceHint))) return hit;
  }
  if (!t) return { error: '补丁没有指定目标（target 为空）且工单未标服务' };

  const bound = published[t];
  if (bound && bound.pack) {
    const hit = entries.find((e) => e.rule_id === (bound.rule_id || bound.pack.rule_id) && e.version === (bound.version || bound.pack.version));
    if (hit) return { entry: hit, service_id: t };
  }
  const byId = entries.filter((e) => e.rule_id === t);
  if (byId.length === 1) return { entry: byId[0] };
  if (byId.length > 1) {
    /* 多版本时只剩一条路：看哪个版本真的绑在生产上，唯一才敢改 */
    const svcs = Object.keys(published).filter((s) => published[s] && published[s].pack && (published[s].rule_id || published[s].pack.rule_id) === t);
    const vers = [...new Set(svcs.map((s) => published[s].version || published[s].pack.version))];
    if (vers.length === 1) {
      const hit = byId.find((e) => e.version === vers[0]);
      if (hit) return { entry: hit, service_id: svcs[0] };
    }
    return { error: 'rule_id 命中多个版本且生产绑定不唯一，无法确定改哪一个：' + byId.map((e) => e.version).join(' / ') };
  }
  const bySvc = entries.filter((e) => e.service_id === t);
  if (bySvc.length === 1) return { entry: bySvc[0] };
  const byLike = entries.filter((e) => String(e.title || '').includes(t));
  if (byLike.length === 1) return { entry: byLike[0] };
  return { error: '找不到规则包：' + t, candidates: entries.slice(0, 8).map((e) => ({ rule_id: e.rule_id, title: String(e.title || '').slice(0, 30) })) };
}

function packFile(root, entry) {
  const cands = [];
  if (entry.path) cands.push(path.resolve(root, entry.path), path.resolve(root, 'rules', entry.path));
  cands.push(path.join(root, 'rules', entry.rule_id + '.json'));
  return cands.find((f) => fs.existsSync(f)) || '';
}

function findClause(pack, content) {
  const clauses = pack.clauses || [];
  const id = String(content.clause_id || '');
  const article = String(content.article || '');
  if (id) return clauses.find((c) => c.clause_id === id) || null;
  if (article) return clauses.find((c) => String(c.article || '') === article) || null;
  return null;
}

/* 在内存里应用补丁，返回 {pack, changes} 或抛错；不碰磁盘 */
function patchInMemory(pack, patch) {
  const type = String(patch.type || '');
  const content = patch.content && typeof patch.content === 'object' ? patch.content : {};
  const changes = [];
  const clauses = pack.clauses || (pack.clauses = []);

  if (type === 'add_alias') {
    const clause = findClause(pack, content);
    if (!clause) throw new Error('没找到要加别名的条款：' + (content.clause_id || content.article || '(未指定)'));
    const raw = content.keywords || content.alias || [];
    const add = (Array.isArray(raw) ? raw : String(raw).split(/[,，、\s]+/)).map((s) => String(s).trim()).filter(Boolean);
    if (!add.length) throw new Error('补丁没有给出任何关键词');
    /* 检索（retrieval.js）优先读 keywords，alias 只是兜底；
       旧包只有 alias 时把原值并进来一起写 keywords，两条路都能命中 */
    const field = 'keywords';
    const legacy = Array.isArray(clause.alias) ? clause.alias : [];
    const before = Array.isArray(clause.keywords) ? clause.keywords.slice() : legacy.slice();
    const merged = before.slice();
    add.forEach((k) => { if (!merged.includes(k)) merged.push(k); });
    if (merged.length === before.length) return { pack, changes: [], note: '关键词已存在，无需改动' };
    clause[field] = merged;
    changes.push({ clause: clause.clause_id || clause.article, field, before, after: merged });
    return { pack, changes };
  }

  if (type === 'edit_clause') {
    const clause = findClause(pack, content);
    if (!clause) throw new Error('没找到要修改的条款：' + (content.clause_id || content.article || '(未指定)'));
    const text = String(content.text || '').trim();
    if (text.length < 6) throw new Error('新正文过短，拒绝写入');
    if (text === String(clause.text || '').trim()) return { pack, changes: [], note: '正文未变化' };
    const before = clause.text;
    clause.text = text;
    if (content.heading) clause.heading = String(content.heading).slice(0, 80);
    changes.push({ clause: clause.clause_id || clause.article, field: 'text', before: String(before || '').slice(0, 120), after: text.slice(0, 120) });
    return { pack, changes };
  }

  if (type === 'add_clause') {
    const text = String(content.text || '').trim();
    if (text.length < 10) throw new Error('新增条款正文过短或缺失');
    const source = String(patch.source_url || content.source_url || '').trim();
    if (!/^https?:\/\//i.test(source)) throw new Error('新增条款必须给出可核验出处（http/https），否则不接受');
    const article = String(content.article || '').trim() || String(clauses.length + 1);
    if (clauses.some((c) => String(c.article || '') === article)) throw new Error('条款号已存在：' + article);
    const clause = {
      clause_id: String(content.clause_id || 'c' + Date.now().toString(36)),
      article,
      heading: String(content.heading || '').slice(0, 80) || undefined,
      text,
      conditions: content.conditions || [],
      exceptions: content.exceptions || [],
      checklist: content.checklist || [],
      deadline: content.deadline || null,
      source_url: source
    };
    clauses.push(clause);
    changes.push({ clause: clause.clause_id, field: 'new', after: text.slice(0, 120) });
    return { pack, changes };
  }

  throw new Error('不支持自动应用的补丁类型：' + (type || '(空)'));
}

/* 主入口：record 是 diagnose 落盘的记录；返回落地结果 */
export function applyPatch(root, record) {
  const patch = (record && record.patch) || {};
  const type = String(patch.type || 'none');
  if (!APPLICABLE[type]) {
    return {
      ok: false,
      needs_manual: true,
      reason: '该补丁类型不在自动落地范围（' + type + '）。' + (type === 'prompt_fix' || type === 'engine_fix' ? '提示词/引擎改动要改代码并回归测试，必须人工做。' : '没有可执行的补丁。')
    };
  }

  const found = resolveTarget(root, patch.target, record && record.service_id);
  if (found.error) return { ok: false, needs_manual: true, reason: found.error, candidates: found.candidates };

  const entry = found.entry;
  const file = packFile(root, entry);
  if (!file) return { ok: false, needs_manual: true, reason: '规则包文件不存在：' + (entry.path || entry.rule_id) };

  const original = readJson(file, null);
  if (!original) return { ok: false, needs_manual: true, reason: '规则包不是合法 JSON，拒绝改动：' + file };

  const pack = JSON.parse(JSON.stringify(original));
  let applied;
  try { applied = patchInMemory(pack, patch); } catch (e) {
    return { ok: false, needs_manual: true, reason: String(e.message || e) };
  }
  if (!applied.changes.length) {
    return { ok: true, changed: false, rule_id: pack.rule_id, version: pack.version, note: applied.note || '无实际改动' };
  }

  const backups = [backup(root, file, record.id || 'patch')];
  writeAtomic(file, pack);

  /* 索引里的条款数与时间要跟着动，否则列表显示旧的 */
  const idxFile = path.join(root, 'rules/index.json');
  const idx = readJson(idxFile, { rules: [] });
  let idxChanged = false;
  (idx.rules || []).forEach((r) => {
    if (r.rule_id === pack.rule_id && r.version === pack.version) {
      r.clause_count = (pack.clauses || []).length;
      r.updated_at = new Date().toISOString();
      idxChanged = true;
    }
  });
  if (idxChanged) { backups.push(backup(root, idxFile, record.id || 'patch')); writeAtomic(idxFile, idx); }

  /* 生产绑定：同 rule_id + version 的 pack 是副本，必须一起换 */
  const pubFile = path.join(root, 'data/published-rules.json');
  const pub = readJson(pubFile, {});
  const synced = [];
  Object.keys(pub).forEach((svc) => {
    const e = pub[svc];
    if (!e || !e.pack) return;
    const rid = e.rule_id || e.pack.rule_id;
    const ver = e.version || e.pack.version;
    if (rid === pack.rule_id && ver === pack.version) {
      e.pack = pack;
      e.patched_at = new Date().toISOString();
      synced.push(svc);
    }
  });
  if (synced.length) { backups.push(backup(root, pubFile, record.id || 'patch')); writeAtomic(pubFile, pub); }

  return {
    ok: true,
    changed: true,
    type,
    rule_id: pack.rule_id,
    version: pack.version,
    title: pack.title,
    changes: applied.changes,
    production_synced: synced,
    production_note: synced.length ? '已同步生产绑定：' + synced.join('、') : '该版本未绑定任何生产服务，改动只进规则库，线上不受影响',
    backups
  };
}
