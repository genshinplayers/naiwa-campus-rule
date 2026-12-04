/* 运行指标：不只回答「答得对不对」，还要回答「慢在哪、降级了几次」。
 *
 * 两条轨道：
 *   请求级——AsyncLocalStorage 带着一个记账本穿过 path-router / 检索 / 工具 / 写话，
 *           每个模块往同一份账上加毫秒，最后一次请求结束就得到 route_ms / retrieval_ms / tool_ms；
 *   进程级——每个维度的耗时样本进环形队列，出 p50 / p95 / max。
 *           只报平均值会被一次 8 秒超时糊掉：平均 300ms 看着很好，p95 是 6000ms 才是真相。
 *
 * 计数类（fallback_total / auth_fail_total / config_reload_total）只增不减，
 * 重启清零——它们描述的是「这次进程活到现在都发生了什么」，不是历史累计。
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();
const KEEP = Math.max(20, Math.min(2000, Number(process.env.NAIWA_METRICS_KEEP || 200)));
export const DURATIONS = ['route_ms', 'intent_ms', 'routing_ms', 'retrieval_ms', 'rerank_ms', 'tool_ms', 'compose_ms', 'llm_ms', 'ttft_ms', 'total_ms'];
/* 对外固定的七段口径（对齐 Adaptive-rag 的 LatencyBreakdown）：
 * intent 规则识别 / routing 模型判类 / retrieval 检索 / rerank 精排 / tool 工具 / llm 写话 / total 全程。
 * 只报 total 时，一次 8 秒到底慢在检索还是慢在模型，前端和后台都看不出来。 */
export const LATENCY_KEYS = ['intent_ms', 'routing_ms', 'retrieval_ms', 'rerank_ms', 'tool_ms', 'llm_ms', 'ttft_ms', 'total_ms'];
const samples = Object.create(null);
DURATIONS.forEach((k) => { samples[k] = []; });
const counters = Object.create(null);
const startedAt = Date.now();

function push(name, ms) {
  const arr = samples[name] || (samples[name] = []);
  arr.push(ms);
  if (arr.length > KEEP) arr.shift();
}

/* 计数：name 由调用点决定，但限制种类数，避免被请求参数拼出无限多的 key 把内存撑爆 */
export function bump(name, n = 1) {
  const key = String(name || '').slice(0, 40);
  if (!key) return;
  if (!(key in counters) && Object.keys(counters).length >= 80) return;
  counters[key] = (counters[key] || 0) + (Number(n) || 1);
}

/* 记一次耗时（毫秒）。name 不在 DURATIONS 里的也收，方便临时加维度看数 */
export function addMs(name, ms) {
  const v = Math.max(0, Math.round(Number(ms) || 0));
  if (!name) return;
  push(name, v);
  const rec = als.getStore();
  if (rec) rec.ms[name] = (rec.ms[name] || 0) + v;
}

/* 请求级一次性事件（fallback 原因、走了哪条链路），随响应一起回给前端/后台 */
export function note(key, value) {
  const rec = als.getStore();
  if (!rec) return;
  rec.notes[String(key)] = value === undefined ? true : value;
}

export function measure(name, fn) {
  const t0 = Date.now();
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(() => addMs(name, Date.now() - t0));
    addMs(name, Date.now() - t0);
    return out;
  } catch (e) {
    addMs(name, Date.now() - t0);
    throw e;
  }
}

function finalize(rec) {
  const out = { total_ms: Math.max(0, Date.now() - rec.at) };
  for (const [k, v] of Object.entries(rec.ms)) out[k] = v;
  if (out.total_ms > 0) push('total_ms', out.total_ms);
  /* 七段随响应出去：前端执行条与后台排查用同一份口径，不再各自估 */
  out.latency = latencyFrom(rec.ms, out.total_ms);
  if (Object.keys(rec.notes).length) out.notes = Object.assign({}, rec.notes);
  return out;
}

/* 包住一次请求：内部的 addMs 都记到这一单上，返回值附带本单指标 */
export async function withRequest(fn) {
  const rec = { at: Date.now(), ms: Object.create(null), notes: Object.create(null) };
  const result = await als.run(rec, fn);
  return { result, metrics: finalize(rec) };
}

/* 七段延迟：缺的补 0；llm_ms 用 compose_ms 兜（写话只记一处，不维护两套名） */
function latencyFrom(ms, total) {
  const src = ms || Object.create(null);
  const out = Object.create(null);
  for (const k of LATENCY_KEYS) out[k] = Math.max(0, Math.round(Number(src[k]) || 0));
  if (!out.llm_ms) out.llm_ms = Math.max(0, Math.round(Number(src.compose_ms) || 0));
  out.total_ms = Math.max(out.total_ms, Math.round(Number(total) || 0));
  return out;
}

export function latencyOf() {
  const rec = als.getStore();
  return latencyFrom(rec ? rec.ms : null, rec ? Date.now() - rec.at : 0);
}

export function currentMetrics() {
  const rec = als.getStore();
  if (!rec) return null;
  return finalize(rec);
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

/* 一次快照：给 GET /api/admin/metrics 与后台体检面板用 */
export function snapshot() {
  const durations = {};
  for (const [k, arr] of Object.entries(samples)) {
    if (!arr.length) continue;
    const sorted = arr.slice().sort((a, b) => a - b);
    const sum = arr.reduce((a, b) => a + b, 0);
    durations[k] = { n: arr.length, p50: pct(sorted, 50), p95: pct(sorted, 95), max: sorted[sorted.length - 1], avg: Math.round(sum / arr.length) };
  }
  return {
    uptime_s: Math.round((Date.now() - startedAt) / 1000),
    keep: KEEP,
    counters: Object.assign({}, counters),
    durations,
    at: new Date().toISOString()
  };
}

export function resetMetrics() {
  for (const k of Object.keys(samples)) samples[k].length = 0;
  for (const k of Object.keys(counters)) delete counters[k];
}
