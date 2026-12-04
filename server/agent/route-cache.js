/* 路由缓存：同一句话不必每次都花两秒问模型。
 *
 * 为什么值得缓存：判类现在是整条链路里最慢的一段（2.1–2.4 s），
 * 而校园里的问句重复率极高——「国奖多少钱」「综测加分上限」一天被问几十遍，
 * 每遍都让模型从 3425 tokens 的提示词里重判一次，纯属浪费。
 *
 * 为什么安全：
 *   1. 只缓存首轮（没有 assistant 的上下文）。多轮时判类要看前文，缓存会串；
 *   2. 键里带规则包指纹（published-rules.json 的 mtime）。发一个新包，旧判定立刻失效，
 *      不会出现「补了条款还按老路径答」；
 *   3. 键里带 serviceId。同一个问句在国奖页和综测页，判出来的服务可能不同；
 *   4. 只缓存模型真判过的（via='llm'）。超时兜底的 heuristic 结果不缓存——
 *      那是「没判出来」的产物，固化下来等于把偶发故障变成常态。
 *
 * 命中后 envelope 的 via 记成 'cache'：前端执行树会显示「缓存」，
 * 后台也能从 overlay/route 的计数里看出有多少比例是命中，而不是以为模型突然变快了。
 */
import fs from 'node:fs';
import path from 'node:path';

const TTL_MS = Number(process.env.NAIWA_ROUTE_CACHE_TTL_MS || 10 * 60 * 1000);
const MAX_ENTRIES = Number(process.env.NAIWA_ROUTE_CACHE_MAX || 500);

const store = new Map();
let hits = 0;
let misses = 0;
let lastClear = null;

function norm(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s，。？！、；;：:,.?!]+/g, '')
    .slice(0, 160);
}

export function keyOf({ text, serviceId = '', fp = '' } = {}) {
  return String(serviceId || '') + '|' + String(fp || '') + '|' + norm(text);
}

/* 规则包指纹：文件 mtime，秒级足够。取不到就返回 'norules'，
 * 这样无规则包的实例（纯开发环境）也不会互相命中。 */
export function fingerprintOf(root) {
  try { return String(fs.statSync(path.join(root || '.', 'data', 'published-rules.json')).mtimeMs).slice(0, 13); } catch (e) { return 'norules'; }
}

export function get(opts = {}) {
  const k = keyOf(opts);
  const v = store.get(k);
  if (!v) { misses += 1; return null; }
  if (Date.now() - v.at > TTL_MS) { store.delete(k); misses += 1; return null; }
  store.delete(k);
  store.set(k, v);
  hits += 1;
  return v.envelope;
}

export function put(opts = {}, envelope) {
  if (!envelope || !envelope.path_id) return envelope;
  const k = keyOf(opts);
  /* 只存判定本身，不存事件、不存计时 */
  const slim = {
    path_id: envelope.path_id,
    service_id: envelope.service_id,
    confidence: envelope.confidence,
    via: 'cache',
    reason: envelope.reason || '',
    entities: envelope.entities || {},
    facts: envelope.facts || [],
    keywords: envelope.keywords || [],
    search_query: envelope.search_query || '',
    candidates: envelope.candidates || undefined
  };
  store.set(k, { at: Date.now(), envelope: slim });
  while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value);
  return envelope;
}

export function clear(reason = '') {
  const n = store.size;
  store.clear();
  lastClear = { at: new Date().toISOString(), reason, dropped: n };
  return { ok: true, dropped: n };
}

export function cacheStats() {
  const total = hits + misses;
  return { size: store.size, max: MAX_ENTRIES, ttl_ms: TTL_MS, hits, misses, hit_rate: total ? +(hits / total * 100).toFixed(1) : 0, last_clear: lastClear };
}
