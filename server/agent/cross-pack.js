/* 跨包兜底检索：识别到的服务里找不到时，去全部已发布包里再找一遍。
 *
 * 触发场景：库里明明有《国家助学贷款学生还款救助暂行办法》《勤工助学管理规定》，
 * 但路由先按问句认到了 financial-aid，只在这一个包里检索，于是答「资料里没有」——
 * 不是没有，是没查。这里补第二遍：主包命中太弱就换到命中最强的那个包。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const publishedFile = path.join(root, 'data/published-rules.json');

let cache = { mtime: 0, packs: [] };

function loadPacks() {
  let stat;
  try { stat = fs.statSync(publishedFile); } catch { return []; }
  if (stat.mtimeMs === cache.mtime) return cache.packs;
  try {
    const db = JSON.parse(fs.readFileSync(publishedFile, 'utf8'));
    const packs = Object.values(db)
      .map((v) => v && v.pack)
      .filter((p) => p && Array.isArray(p.clauses) && p.clauses.length)
      .map((p) => ({
        pack: p,
        index: p.clauses.map((c) => ({
          c,
          hay: [c.context_text, c.article, c.heading, c.text].filter(Boolean).join(' '),
          kw: Array.isArray(c.keywords) ? c.keywords.join(' ') : ''
        }))
      }));
    cache = { mtime: stat.mtimeMs, packs };
    return packs;
  } catch {
    return cache.packs;
  }
}

const FUNC = new Set('的了和与及或在为对按由等其并而则于以将把被从到这那上下内外前后中什么怎么可以需要请问一下是否哪些如何这个那个'.split(''));

function terms(text) {
  const out = new Set();
  const runs = String(text || '').toLowerCase().match(/[\u4e00-\u9fa5]+/g) || [];
  for (const run of runs) {
    for (let n = 2; n <= 4; n++) {
      for (let i = 0; i + n <= run.length; i++) {
        const t = run.slice(i, i + n);
        if (!FUNC.has(t[0]) && !FUNC.has(t[t.length - 1])) out.add(t);
      }
    }
  }
  for (const t of String(text || '').match(/[a-z]{3,}|\d+(?:\.\d+)?%?/g) || []) out.add(t.toLowerCase());
  return out;
}

/* 主包命中弱不弱：问句的实词在主包全部条款里出现的比例 */
export function weakHit(pack, query, threshold = 0.5) {
  const clauses = (pack && pack.clauses) || [];
  if (!clauses.length) return true;
  const qs = Array.from(terms(query));
  if (!qs.length) return false;
  const hay = clauses.map((c) => [c.context_text, c.heading, c.text, (c.keywords || []).join(' ')].filter(Boolean).join(' ')).join(' ');
  let hit = 0;
  for (const t of qs) if (hay.includes(t)) hit++;
  return hit / qs.length < threshold;
}

/* 全库检索：返回 [{pack, clause, score}]，分高者在前 */
export function searchAll(query, k = 4) {
  const qs = Array.from(terms(query));
  if (!qs.length) return [];
  const scored = [];
  for (const { pack, index } of loadPacks()) {
    for (const row of index) {
      let score = 0;
      for (const t of qs) {
        if (row.hay.includes(t)) score += 1 + t.length * 0.2;
        if (row.kw && row.kw.includes(t)) score += 1.2;
      }
      if (score > 0) scored.push({ pack, clause: row.c, score: score / Math.sqrt(qs.size) });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  /* 同一个包最多取两条，避免一个包刷屏 */
  const perPack = new Map();
  const out = [];
  for (const s of scored) {
    const id = s.pack.rule_id;
    const n = perPack.get(id) || 0;
    if (n >= 2) continue;
    perPack.set(id, n + 1);
    out.push(s);
    if (out.length >= k) break;
  }
  return out;
}
