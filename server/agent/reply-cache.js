/* 同问题缓存：同一个 service_id 下、问题归一化后完全一致，直接复用上次答案。
 *
 * 为什么安全：只缓存「单轮、无历史、无追问上下文」的请求；
 * 归一会抹掉空白与标点差异（「国奖多少钱？」「国奖多少钱」视为同一问）。
 * 为什么不缓存多轮：追问的答案依赖前文，缓存会串答案。
 *
 * 观察期默认 10 分钟、LRU 200 条——先看命中率，再决定要不要延长。
 */
const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 200;

const store = new Map();
let hits = 0;
let misses = 0;
let lastClear = null;

function norm(question) {
  return String(question || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s，。？！、；;：:,.?!]+/g, '')
    .slice(0, 160);
}

export function keyOf(serviceId, question) {
  return String(serviceId || '') + '|' + norm(question);
}

export function get(serviceId, question) {
  const k = keyOf(serviceId, question);
  const v = store.get(k);
  if (!v) { misses++; return null; }
  if (Date.now() - v.at > TTL_MS) { store.delete(k); misses++; return null; }
  /* LRU：命中后移到队尾 */
  store.delete(k);
  store.set(k, v);
  hits++;
  return v.payload;
}

export function put(serviceId, question, payload) {
  const k = keyOf(serviceId, question);
  store.set(k, { at: Date.now(), payload });
  while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value);
  return payload;
}

/* 规则发布后必须整体失效：key 里带的只是问句，不含规则版本，
 * 所以发布一个包时旧答案会继续命中 10 分钟，把新条款挡在外面
 * （「国奖一年多少钱」补了 C-10 后仍答「没有金额规定」就是这么来的）。 */
export function clear(reason = '') {
  const n = store.size;
  store.clear();
  misses = 0;
  hits = 0;
  lastClear = { at: new Date().toISOString(), reason, dropped: n };
  return { ok: true, dropped: n };
}

export function cacheStats() {
  const total = hits + misses;
  return { size: store.size, max: MAX_ENTRIES, ttl_ms: TTL_MS, hits, misses, hit_rate: total ? +(hits / total * 100).toFixed(1) : 0, last_clear: lastClear };
}
