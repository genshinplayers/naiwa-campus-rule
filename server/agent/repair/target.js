/* 补丁目标解析：target 可能是 rule_id、service_id 或标题关键词，三种都认，要求唯一命中。
 *
 * 单独成文件是为了让「这条补丁能不能落地」的判定（patch-normalize.js 的 applyability）
 * 和真正落地（apply.js）用同一套规则 —— 否则后台显示「可应用」，点下去还是报找不到包。
 */
import fs from 'node:fs';
import path from 'node:path';

function readJson(p, d) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; }
}

export function indexEntries(root) {
  return readJson(path.join(root, 'rules/index.json'), { rules: [] }).rules || [];
}

/* target 可能是 rule_id、service_id 或标题关键词，三种都认，要求唯一命中 */
export function resolveTarget(root, target, serviceHint) {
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

  /* 模型爱把 target 写成「national-scholarship / 检索链路（rule_id: …）」这种夹注。
     整串匹配不上时，按分隔符切开逐段试，仍然要求唯一命中——宁可判要人工，不可改错包。 */
  const segs = t.split(/[\/｜|：:（(\s]+/).map((x) => x.trim()).filter((x) => x.length >= 4);
  for (const seg of segs) {
    const boundSeg = published[seg];
    if (boundSeg && boundSeg.pack) {
      const hit = entries.find((e) => e.rule_id === (boundSeg.rule_id || boundSeg.pack.rule_id) && e.version === (boundSeg.version || boundSeg.pack.version));
      if (hit) return { entry: hit, service_id: seg };
    }
    const idSeg = entries.filter((e) => e.rule_id === seg);
    if (idSeg.length === 1) return { entry: idSeg[0] };
    const svcSeg = entries.filter((e) => e.service_id === seg);
    if (svcSeg.length === 1) return { entry: svcSeg[0] };
  }
  return { error: '找不到规则包：' + t, candidates: entries.slice(0, 8).map((e) => ({ rule_id: e.rule_id, title: String(e.title || '').slice(0, 30) })) };
}


/* 判定用：能不能解析出唯一目标包。不写盘 */
export function canResolve(root, target, serviceHint) {
  const r = resolveTarget(root, target, serviceHint);
  return r && !r.error ? { ok: true, rule_id: r.rule_id || (r.entry && r.entry.rule_id) || '' } : { ok: false, reason: (r && r.error) || '无法确定规则包' };
}
