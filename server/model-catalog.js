/* 可选模型目录。
 *
 * 2026-12-02 起只留 DeepSeek-V4.1-Flash：GLM 免费档限流、写 JS 也弱，
 * Xing4.1 限时免费随时可能停，多模型切换的实际收益抵不上「每个模型各排一次队」的代价。
 * 只保留一个模型、两个平台通道（硅基流动 / 基元律动），额度与限流互相独立，
 * 一个通道挂了立刻换另一个——这条路实测比多模型更稳。
 *
 * 想恢复多模型：把别的项加回数组即可，orderedModels / 调度池 / 前端选择器都是按数组驱动的。
 */
export const MODEL_CANDIDATES = [
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash', label: 'DeepSeek-V4.1-Flash', provider: 'siliconflow', providerLabel: '硅基流动', priority: 1, badge: '可用', note: '硅基流动 / 基元律动双通道',
    /* 同一个模型挂在两个平台上：随机起手，失败自动换另一个 */
    providers: [
      { provider: 'siliconflow', model: 'deepseek-ai/DeepSeek-V4.1-Flash' },
      { provider: 'tokenrhythm', model: 'deepseek-v4.1-flash-1017' }
    ] }
];

const CACHE_MS = 10 * 60 * 1000;
let cache = { at: 0, models: [] };
let inFlight = null;

/* 一个平台可以有多把 key：同一个模型、同一个地址，额度和限流各自独立。
 * 以前一个平台只读一把 key，多出来的 key 无处安放，等于白买。
 * 命名约定：主变量 + 主变量_2 + 平台通用变量，都支持逗号/空格分隔写多把。 */
function keysOf(env, names) {
  const out = [];
  for (const n of names) {
    const v = env(n);
    if (!v) continue;
    for (const raw of String(v).split(/[,\s]+/)) {
      const k = raw.trim();
      if (k && !out.includes(k)) out.push(k);
    }
  }
  return out;
}

export function providerConfig(provider) {
  const env = (name, fallback) => (process.env[name] || fallback || '').trim();
  if (provider === 'zhipu') {
    const keys = keysOf(env, ['LLM_FALLBACK_API_KEY', 'LLM_FALLBACK_API_KEY_2', 'LLM_API_KEY']);
    return { provider: 'zhipu', label: 'GLM', keys, key: keys[0] || '',
      base: env('LLM_FALLBACK_BASE_URL', env('LLM_BASE_URL', 'https://open.bigmodel.cn/api/paas/v4')).replace(/\/+$/, ''),
      timeoutMs: Number(env('LLM_FALLBACK_TIMEOUT_MS', '60000')) || 60000 };
  }
  if (provider === 'tokenrhythm') {
    const keys = keysOf(env, ['DEEPSEEK_ALT_API_KEY', 'DEEPSEEK_ALT_API_KEY_2', 'TOKENRHYTHM_API_KEY']);
    return { provider: 'tokenrhythm', label: '基元律动', keys, key: keys[0] || '',
      base: env('DEEPSEEK_ALT_BASE_URL', 'https://tokenrhythm.studio/v1').replace(/\/+$/, ''),
      timeoutMs: Number(env('DEEPSEEK_ALT_TIMEOUT_MS', '45000')) || 45000 };
  }
  const keys = keysOf(env, ['LLM_PRIMARY_API_KEY', 'LLM_PRIMARY_API_KEY_2', 'SILICONFLOW_API_KEY']);
  return { provider: 'siliconflow', label: '硅基流动', keys, key: keys[0] || '',
    base: env('LLM_PRIMARY_BASE_URL', env('SILICONFLOW_BASE_URL', 'https://api.siliconflow.cn/v1')).replace(/\/+$/, ''),
    timeoutMs: Number(env('LLM_PRIMARY_TIMEOUT_MS', '45000')) || 45000 };
}

/* 可用通道（provider × key）总数：启动登记、面板只读都用它 */
export function endpointCount() {
  return ['siliconflow', 'tokenrhythm', 'zhipu'].reduce((n, p) => n + Math.max(0, providerConfig(p).keys.length), 0);
}

/* 一个模型可能挂在多个平台上：返回随机打乱后的通道列表。
 * 随机是为了把请求分摊到两个 key 上（各自的额度和限流独立）；
 * 洗牌而不是只抽一个，是为了第一个通道失败时能立刻退到另一个，而不是整条请求挂掉。 */
/* 通道熔断：某个通道刚失败过就冷置一段时间，避免每次都白等它超时/403。
 * 冷却只调顺序、不删通道——冷却期内的通道仍排最后作为兜底，冷却到期自动恢复参与随机。 */
const endpointCooldown = new Map();
const COOLDOWN_MS = Number(process.env.DEEPSEEK_ALT_COOLDOWN_MS || 5 * 60 * 1000) || 5 * 60 * 1000;
const epKey = (ep) => ep.provider + '::' + ep.model + '::k' + (Number(ep && ep.keyIndex) || 0);
export function markEndpointFailed(ep, ms = COOLDOWN_MS) {
  if (!ep) return;
  endpointCooldown.set(epKey(ep), Date.now() + ms);
}
export function markEndpointOk(ep) {
  if (ep) endpointCooldown.delete(epKey(ep));
}
export function endpointCooling(ep) {
  const until = endpointCooldown.get(epKey(ep));
  return Boolean(until && Date.now() < until);
}

export function endpointsFor(model) {
  const bases = Array.isArray(model && model.providers) && model.providers.length
    ? model.providers.map((e) => ({ provider: e.provider, model: e.model || model.id }))
    : [{ provider: model.provider, model: model.id }];

  /* 按「key」而不是「平台」展开：同一个平台两把 key 就是两条独立通道，
     各有自己的并发、冷却和额度；以前按平台分，第二把 key 根本用不上。 */
  const list = [];
  for (const b of bases) {
    const keys = providerConfig(b.provider).keys;
    if (!keys.length) { list.push(Object.assign({}, b, { key: '', keyIndex: 0, laneId: b.provider })); continue; }
    keys.forEach((k, i) => list.push(Object.assign({}, b, {
      key: k,
      keyIndex: i,
      /* 第一条沿用老 id（siliconflow / tokenrhythm），第二条起加 #序号，历史记账不断档 */
      laneId: i === 0 ? b.provider : b.provider + '#' + (i + 1)
    })));
  }

  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = list[i]; list[i] = list[j]; list[j] = t;
  }
  /* 冷却中的通道挪到最后：本次仍会兜底尝试，但不会挡在可用的通道前面 */
  const fresh = list.filter((e) => !endpointCooling(e));
  const cooling = list.filter((e) => endpointCooling(e));
  return fresh.concat(cooling);
}

export function modelById(id) {
  return MODEL_CANDIDATES.find((m) => m.id === id) || null;
}

export function orderedModels(preferredId) {
  const preferred = modelById(preferredId);
  const rest = MODEL_CANDIDATES.filter((m) => m !== preferred).slice().sort((a, b) => a.priority - b.priority);
  return preferred ? [preferred, ...rest] : rest;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* 可用性探测也走双通道：随机到哪个先试哪个，一个通道挂了不影响这个模型被判成不可用 */
async function requestModel(model, { timeoutMs = 12000 } = {}) {
  const trails = [];
  for (const ep of endpointsFor(model)) {
    try {
      return await requestOneEndpoint(ep, model, timeoutMs);
    } catch (e) {
      trails.push(providerConfig(ep.provider).label + '：' + e.message);
    }
  }
  throw new Error(trails.join(' | ') || '没有可用通道');
}

async function requestOneEndpoint(ep, model, timeoutMs) {
  const p = providerConfig(ep.provider);
  const key = ep.key || p.key;
  if (!key) throw new Error('未配置 ' + p.label + ' key');
  const body = {
    model: ep.model,
    messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
    temperature: 0,
    max_tokens: 128
  };
  if (model.provider === 'zhipu') body.thinking = { type: 'disabled' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(p.base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const text = await res.text().catch(() => '');
    let data = {};
    try { data = JSON.parse(text); } catch (e) { /* keep empty */ }
    const meta = data && data.ResponseMeta;
    if (meta && meta.ErrorCode) throw new Error(meta.ErrorCode + '：' + String(meta.ErrorMessage || '').slice(0, 140));
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? String(data.choices[0].message.content || '')
      : '';
    if (!res.ok) throw new Error('HTTP ' + res.status + (text ? '：' + text.slice(0, 160) : ''));
    if (!content.trim()) throw new Error('空响应');
    return { content: content.trim(), endpoint: ep.provider, latency_ms: 0 };
  } finally {
    clearTimeout(timer);
  }
}

export async function testModel(model, { retries = 1 } = {}) {
  const started = Date.now();
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await requestModel(model, { timeoutMs: 6000 });
      return { id: model.id, label: model.label, provider: model.provider, providerLabel: model.providerLabel, badge: model.badge, note: model.note, priority: model.priority, latency_ms: Date.now() - started, available: true };
    } catch (e) {
      last = e;
      const msg = String(e.message || '');
      if (!/429|1305/.test(msg) || attempt === retries) break;
      await sleep(1500 * (attempt + 1));
    }
  }
  return { id: model.id, label: model.label, provider: model.provider, providerLabel: model.providerLabel, badge: model.badge, note: model.note, priority: model.priority, latency_ms: Date.now() - started, available: false, error: last ? last.message : '不可用' };
}

/* 串行探测 6 个模型会让首次请求拖到分钟级，超过公网网关 30 秒硬超时直接 502。
 * 改成并行 + 整体硬上限：哪个先回算哪个，超时的按不可用处理，不再阻塞整条接口。 */
const PROBE_HARD_MS = Number(process.env.MODELS_PROBE_TIMEOUT_MS || 12000) || 12000;

function probeWithGuard(model) {
  let timer = null;
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => resolve({
      id: model.id, label: model.label, provider: model.provider, providerLabel: model.providerLabel,
      badge: model.badge, note: model.note, priority: model.priority, latency_ms: PROBE_HARD_MS,
      available: false, error: '探测超时'
    }), PROBE_HARD_MS);
  });
  const probe = testModel(model, { retries: 0 }).catch((e) => ({
    id: model.id, label: model.label, provider: model.provider, providerLabel: model.providerLabel,
    badge: model.badge, note: model.note, priority: model.priority, latency_ms: 0,
    available: false, error: e.message || '不可用'
  }));
  return Promise.race([probe, guard]).finally(() => { if (timer) clearTimeout(timer); });
}

export async function listAvailableModels({ refresh = false } = {}) {
  if (!refresh && cache.models.length && Date.now() - cache.at < CACHE_MS) {
    return { models: cache.models, tested_at: new Date(cache.at).toISOString(), cached: true };
  }
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const settled = await Promise.all(MODEL_CANDIDATES.map(probeWithGuard));
    const available = settled.filter((r) => r && r.available);
    cache = { at: Date.now(), models: available };
    return { models: available, tested_at: new Date(cache.at).toISOString(), cached: false };
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}