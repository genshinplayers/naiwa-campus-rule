/* 知识视图的读取层：条款页、双链、修订历史、关系、FAQ。
 *
 * 数据由 tools/build-knowledge.mjs 离线构建到 data/agent/knowledge.json，
 * 这里只负责「读 + 查 + 按 mtime 热更新」。不在这里算任何东西——
 * 计算放进构建脚本，是因为它要扫全库；查询层必须保持 O(索引) 的轻。
 *
 * 热更新：构建脚本跑完不需要重启 Node。mtime 变了就重新加载，做一次浅拷贝级别的替换，
 * 正在进行的请求拿着旧对象也不会被改坏（只读）。
 */
import fs from 'node:fs';
import path from 'node:path';

let store = null;
let storeFile = '';
let mtimeMs = 0;
let root = '';

export function initKnowledge(projectRoot) {
  root = projectRoot || '';
  storeFile = path.join(root, 'data/agent/knowledge.json');
  store = null;
  mtimeMs = 0;
}

function load() {
  if (!storeFile) return { clauses: {}, backlinks: {}, relations: [], faq: [], stats: {} };
  try {
    const st = fs.statSync(storeFile);
    if (store && st.mtimeMs === mtimeMs) return store;
    const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    store = {
      clauses: raw.clauses || {},
      backlinks: raw.backlinks || {},
      relations: raw.relations || [],
      faq: raw.faq || [],
      stats: raw.stats || {}
    };
    mtimeMs = st.mtimeMs;
    return store;
  } catch (e) {
    /* 文件不在（首次部署还没构建）时返回空视图：条款页会显示"暂无链接信息"，
       而不是让整个规则库接口 500。 */
    return store || { clauses: {}, backlinks: {}, relations: [], faq: [], stats: {} };
  }
}

export const clauseKey = (ruleId, version, clauseId) => ruleId + '@' + version + '#' + clauseId;

export function stats() { return load().stats; }

export function getClause(ruleId, version, clauseId) {
  const s = load();
  const key = clauseKey(ruleId, version, clauseId);
  const meta = s.clauses[key];
  if (!meta) return null;
  return Object.assign({ key }, meta);
}

/* 反向链接：谁引用了这一条。返回的是「可点开的条款」，不是裸编号——
 * wiki 的价值就在这一步，学生看到的应该是能跳转的另一条条款，而不是 "A-30" 四个字符。 */
export function backlinksOf(ruleId, version, clauseId) {
  const s = load();
  const key = clauseKey(ruleId, version, clauseId);
  const list = (s.backlinks[key] || []).map((k) => {
    const c = s.clauses[k];
    return c ? { key: k, rule_id: c.rule_id, version: c.version, clause_id: c.clause_id, heading: c.heading || c.article, title: c.title } : null;
  }).filter(Boolean);
  return list;
}

export function outlinksOf(ruleId, version, clauseId) {
  const s = load();
  const c = s.clauses[clauseKey(ruleId, version, clauseId)];
  if (!c) return [];
  return (c.links_out || []).map((k) => {
    const t = s.clauses[k];
    return t ? { key: k, rule_id: t.rule_id, version: t.version, clause_id: t.clause_id, heading: t.heading || t.article, title: t.title } : null;
  }).filter(Boolean);
}

/* 关系查询：给了哪些服务，就返回与它们相关的互斥/兼得/前置关系。
 * 只返回能带出证据原句的——没有原句的关系等于模型自己编的，不能给学生看。 */
export function relationsFor(serviceIds, limit = 6) {
  const s = load();
  const want = new Set((serviceIds || []).filter(Boolean));
  if (!want.size) return [];
  const out = [];
  for (const r of s.relations) {
    if (!r.evidence) continue;
    if (!want.has(r.from_service) || !want.has(r.to_service)) continue;
    out.push(r);
    if (out.length >= limit) return out;
  }
  return out;
}

/* 关系表的另一面：一个问题里同时提到两个服务时，直接告诉他们是什么关系。
 * 「国奖和国励能同时拿吗」这类问题是学生最高频的关系型提问（见 A4 清单），
 * 而条款检索回答不了它——因为答案不在某一条里，在两条之间。 */
export function relationBetween(a, b) {
  const s = load();
  return s.relations.find((r) => r.evidence && ((r.from_service === a && r.to_service === b) || (r.from_service === b && r.to_service === a))) || null;
}

/* ---------- B7：问题级检索 ----------
 * 规则库里已经有一份人工标注过的「问题 → 该命中的条款」（retrieval-gold）。
 * 直接拿它做一层问题索引：新问题先跟历史问题比相似度，够像就把当年标注的条款提上来。
 * 为什么值得做：条款正文是「制度语言」，学生说的是「学生语言」，
 * 两者的字面重合度天然低；而「历史问题」本身就是学生语言，比条款更接近新问题。
 *
 * 阈值 0.72 是保守取值：宁可不命中，也不能把「国奖多少钱」匹配到「国励怎么申请」。
 * 命中后只做「前置」不做「替换」——条款检索结果仍然完整保留，FAQ 只是把对的排到前面。
 */
function sig(text) {
  const s = String(text || '').replace(/[\s\u3000，,。.、；;：:！!？?（）()《》「」"'“”‘’·…\-—_~]/g, '');
  const set = new Set();
  for (let i = 0; i < s.length - 2; i++) set.add(s.slice(i, i + 3));
  if (!set.size && s) set.add(s);
  return set;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export function faqMatch(query, opts = {}) {
  const s = load();
  if (!s.faq.length) return null;
  const q = sig(query);
  if (!q.size) return null;
  const threshold = Number.isFinite(opts.threshold) ? opts.threshold : 0.72;
  let best = null;
  let bestScore = 0;
  for (const item of s.faq) {
    const score = jaccard(q, sig(item.q));
    if (score < threshold) continue;
    /* 同包优先：同一份细则里的问法可比性最高 */
    const bonus = opts.rule_id && item.rule_id === opts.rule_id ? 0.06 : 0;
    if (score + bonus > bestScore) { bestScore = score + bonus; best = item; }
  }
  return best ? { item: best, score: bestScore } : null;
}

/* ---------- 条款级修订历史 ----------
 * wiki 里学生最常问的其实不是「现在是什么」，而是「这条什么时候变的」。
 * 规则包本身是按 version 整包存的，所以修订历史可以精确到条款：
 * 同一个 rule_id 的多个 version 里，同 clause_id 的正文逐句比对。
 *
 * 用逐句而不是逐字 diff：条款是法条体，改动几乎总是整句替换；
 * 逐字 diff 会把「2024」→「2025」这种小改渲染成一堆碎片，反而看不清改了什么。
 */
function sentencesOf(text) {
  return String(text || '')
    .split(/(?<=[。；;：:])|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function diffSentences(before, after) {
  const a = sentencesOf(before);
  const b = sentencesOf(after);
  const out = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    const x = a[i] || '';
    const y = b[i] || '';
    if (x === y) { out.push({ op: 'same', text: y }); continue; }
    if (x && !y) { out.push({ op: 'removed', text: x }); continue; }
    if (!x && y) { out.push({ op: 'added', text: y }); continue; }
    out.push({ op: 'changed', before: x, after: y });
  }
  return out;
}

export function clauseHistory(ruleId, clauseId) {
  const s = load();
  const dir = path.join(root, 'rule-files/library', ruleId);
  if (!ruleId || !fs.existsSync(dir)) return [];
  const versions = [];
  for (const version of fs.readdirSync(dir)) {
    const file = path.join(dir, version, 'rule_pack.json');
    if (!fs.existsSync(file)) continue;
    let pack = null;
    try { pack = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { continue; }
    const c = (pack.clauses || []).find((x) => x.clause_id === clauseId);
    if (!c) continue;
    versions.push({
      version: pack.version || version,
      effective_from: pack.effective_from || '',
      status: pack.status || 'active',
      heading: c.heading || c.article || '',
      text: c.text || '',
      version_note: pack.version_note || ''
    });
  }
  /* 版本号按字符串比较会错（2025.9 vs 2025.10），拆成数字段比较 */
  const num = (v) => String(v).split(/[.\-]/).map((x) => Number(x) || 0);
  versions.sort((x, y) => {
    const a = num(x.version), b = num(y.version);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d) return d;
    }
    return 0;
  });
  const out = [];
  for (let i = 0; i < versions.length; i++) {
    const cur = versions[i];
    const prev = versions[i - 1] || null;
    out.push({
      version: cur.version,
      effective_from: cur.effective_from,
      status: cur.status,
      heading: cur.heading,
      is_first: !prev,
      changed: prev ? prev.text !== cur.text : true,
      diff: prev ? diffSentences(prev.text, cur.text) : [],
      note: cur.version_note || ''
    });
  }
  return out;
}

/* 条款里出现的「第X条」在别的版本里对应哪一条——改版时学生最需要知道「旧版第几条等于新版第几条」。
 * 这里只做同包同名 heading 的匹配，匹配不到就如实说没有，不做模糊猜测。 */
export function clauseAcrossVersions(ruleId, clauseId) {
  const hist = clauseHistory(ruleId, clauseId);
  if (hist.length <= 1) return [];
  return hist.map((h) => ({ version: h.version, heading: h.heading, status: h.status, changed: h.changed }));
}
