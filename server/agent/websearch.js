/* 给作答链路用的「上网」工具，分两层：
 *
 *   1. 权威索引（厦大 6 个官网的标题，本地 JSON）—— 默认先查这层
 *   2. 站外兜底（本地 SearXNG，仅百度/必应）—— 只在前一层不够时补，且必须过相关性过滤
 *
 * 为什么这么分：实测搜索引擎对「厦门大学 国家奖学金」返回厦门旅游攻略，
 * 直接喂给模型就是污染。宁可少给，也不给错。
 */
import fs from 'node:fs';
import path from 'node:path';

const INDEX_TTL = 5 * 60 * 1000;
const STALE_HOURS = 24;
/* SearXNG 的地址只写到端口，/search 由下面的 searxOnce 拼。
 *
 * 这里曾经写着 'http://127.0.0.1:8888/search'，而 searxOnce 又拼一次 '/search?format=json'，
 * 于是每条请求实际打到 /search/search——SearXNG 直接 404，兜底通道从未真正通过。
 * 因为 404 被当成「这一趟没拿到」，上层重试后走熔断，日志里只剩「搜索不可用」，
 * 没有人会怀疑是地址拼错。现在接受带不带 /search 两种写法，统一规范化成 base。 */
const SEARX = String(process.env.NAIWA_SEARX_URL || 'http://127.0.0.1:8888')
  .trim()
  .replace(/\/+$/, '')
  .replace(/\/search$/, '');

/* ---------- 站外通道的熔断与退避 ----------
 *
 * 为什么要熔断：SearXNG 是独立进程，挂掉时每次请求都要等满超时。公网网关有 30 秒硬超时，
 * 而这条通道只是「厦大索引不够时补两条线索」的兜底——为了兜底把整个回答拖到超时是错的。
 *
 * 参数取舍：
 *   单次超时 3.5 秒（原 8 秒）——本地 SearXNG 正常返回在 1 秒内，8 秒只在故障时才会用到；
 *   重试 1 次、间隔 0.8 秒——立刻重试仍是失败，给一点间隔即可，不做 1/2/4 的完整退避，
 *     否则最坏累积 3.5+1+3.5+2+3.5 秒，已经吃掉半个网关预算；
 *   连续 3 次失败断 60 秒——失败计数按「一次调用」计，不按「一次尝试」计。
 *
 * 改前的一个隐患：非 2xx 时直接 return [] 而不抛错，于是服务返回 500 永远不会触发熔断，
 * 表现是「搜索一直空、日志一直干净」。现在非 2xx 一律计入失败。
 */
const SEARX_TIMEOUT_MS = Number(process.env.NAIWA_SEARX_TIMEOUT_MS || 3500);
const SEARX_ATTEMPTS = 2;
const SEARX_RETRY_GAP_MS = Number(process.env.NAIWA_SEARX_RETRY_GAP_MS || 800);
const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = Number(process.env.NAIWA_SEARX_COOLDOWN_MS || 60000);

const breaker = { fails: 0, openUntil: 0, lastError: '' };

export function breakerState() {
  const now = Date.now();
  return {
    state: now < breaker.openUntil ? 'open' : 'closed',
    consecutive_failures: breaker.fails,
    retry_in_ms: Math.max(0, breaker.openUntil - now),
    last_error: breaker.lastError
  };
}

/* 测试与运维用：复位熔断，不必重启进程 */
export function resetBreaker() {
  breaker.fails = 0; breaker.openUntil = 0; breaker.lastError = '';
}

function noteFail(e) {
  breaker.fails += 1;
  breaker.lastError = String((e && e.message) || e || '').slice(0, 120);
  if (breaker.fails >= BREAKER_THRESHOLD) breaker.openUntil = Date.now() + BREAKER_COOLDOWN_MS;
}

function noteOk() {
  breaker.fails = 0;
  breaker.openUntil = 0;
  breaker.lastError = '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cache = { at: 0, items: [], generated_at: '' };

export function indexState(root) {
  const items = loadIndex(root);
  return { items: items.length, generated_at: cache.generated_at, stale: isStale() };
}

function loadIndex(root) {
  if (cache.items.length && Date.now() - cache.at < INDEX_TTL) return cache.items;
  const file = path.join(root, 'data/agent/authority-index.json');
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    cache = { at: Date.now(), items: Array.isArray(d.items) ? d.items : [], generated_at: d.generated_at || '' };
  } catch {
    cache = { at: Date.now(), items: [], generated_at: '' };
  }
  return cache.items;
}

function isStale() {
  if (!cache.generated_at) return true;
  const age = Date.now() - new Date(cache.generated_at).getTime();
  return age > STALE_HOURS * 3600 * 1000;
}

/* 中文按 2-gram 切，英文按词。够用且不引入分词依赖 */
/* 疑问词、时间虚词先把整个短语删掉，再切 2-gram。
   否则「今年综测什么时候截止」切成 9 个片段，命中 1 个也只有 11%，
   明明标题里有「综合素质测评」却匹配不上。 */
const STOP_PHRASES = ['什么时候', '什么时间', '什么', '怎么办', '怎么', '如何', '请问', '今年', '明年', '去年', '是否', '可以', '能否', '有没有', '告诉', '知道', '一下'];

function grams(q) {
  let text = String(q || '').toLowerCase();
  for (const p of STOP_PHRASES) text = text.split(p).join(' ');
  const raw = text.replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ').split(/\s+/).filter(Boolean);
  const out = new Set();
  for (const w of raw) {
    if (/[\u4e00-\u9fa5]/.test(w)) {
      /* 单字词没意义，至少两字 */
      for (let i = 0; i + 1 < w.length; i++) out.add(w.slice(i, i + 2));
    } else if (w.length >= 2) {
      out.add(w);
    }
  }
  return [...out];
}

export function searchAuthority(root, query, k = 5) {
  const items = loadIndex(root);
  const gs = grams(query);
  if (!gs.length) return [];
  const scored = [];
  for (const it of items) {
    const t = String(it.title || '').toLowerCase();
    let hit = 0;
    for (const g of gs) if (t.includes(g)) hit++;
    const score = hit / gs.length;
    /* 低于 1/4 的 2-gram 命中就当作无关，宁缺毋滥 */
    if (score < 0.25) continue;
    if (crossSchool(query, t + ' ' + String(it.url || '').toLowerCase())) continue;
    scored.push({ title: it.title, url: it.url, site: it.site, score: Number(score.toFixed(2)) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

/* 站外兜底：SearXNG 常返回跑偏结果，这里再用查询词二次过滤一遍。
 * 抛错表示「这一趟没拿到」——由上层决定重试与熔断，不在本函数里吞掉。 */
async function searxOnce(query) {
  const url = SEARX + '/search?format=json&q=' + encodeURIComponent(query);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEARX_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36', Accept: 'application/json' }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const XMU_NAME = /厦门大学|厦大/;

/* 院校一致性：问厦大的事，结果里却只有别的高校，就是串校噪音。
 * 实测：问「厦大教务处电话」，站外召回「厦门理工学院教务处电话」，词面命中和「厦大教务处」几乎一样高。
 * 官网索引和站外结果都要过这一关。 */
function crossSchool(query, hay) {
  if (!XMU_NAME.test(String(query || ''))) return false;
  if (XMU_NAME.test(hay)) return false;
  return /[\u4e00-\u9fa5]{2,7}(?:大学|学院)/.test(hay);
}

function filterRemote(data, query, k, minRatio = 0.5, keepOrder = false, anchor = '') {
  const gs = grams(query);
  /* 分母只用中文 gram：纯数字 gram（2026 → 20/02/26）谁都能命中，会把命中率稀释掉 */
  const zh = gs.filter((g) => /[\u4e00-\u9fa5]/.test(g));
  const denom = Math.max(zh.length, 1);
  const dbg = process.env.NAIWA_SEARCH_DEBUG === '1';
  /* 问「电话/地址/官网/在哪」时，入口页本身就是答案所在，不能当垃圾踢掉 */
  const wantContact = /电话|联系方式|地址|官网|网址|入口|在哪|怎么走|办公时间/.test(String(query || '') + String(anchor || ''));
  const out = [];
  for (const r of (data.results || [])) {
    const title = String(r.title || '');
    const url = String(r.url || '');
    const hay = (title + ' ' + String(r.content || '')).toLowerCase();
    const score = Number((zh.filter((g) => hay.includes(g)).length / denom).toFixed(2));
    let skip = '';
    if (score < minRatio) skip = 'score ' + score + ' < ' + minRatio;
    else if (crossSchool(anchor || query, hay)) skip = '跨校';
    /* 百科词条、站点首页：查具体通知时必然占位，任何阈值下都该踢 */
    else if (/百度百科|维基百科|搜狗百科|360百科/.test(title)) skip = '百科';
    else if (!wantContact && /欢迎您|^首页$|教务服务平台/.test(title) && /\/(?:index\.(?:html?|php))?$/.test(url)) skip = '入口页';
    else if (!wantContact && /^https?:\/\/[^/]+\/?$/.test(url)) skip = '首页地址';
    if (dbg) console.log('[search]', skip ? 'DROP:' + skip : 'KEEP', title.slice(0, 46));
    if (skip) continue;
    const isXmu = /xmu\.edu\.cn/.test(url);
    const isEdu = /\.edu\.cn/.test(url);
    out.push({
      title,
      url,
      site: isXmu ? '厦大官网' : isEdu ? '高校官网' : '站外（需核实）',
      score,
      rank: isXmu ? 2 : isEdu ? 1 : 0
    });
  }
  /* 默认（规则回答末尾附线索）：按词面命中率排，同分官网优先。
     keepOrder（用户显式说上网搜）：引擎自己的相关度序通常更准，只做 junk 剔除。 */
  if (!keepOrder) out.sort((a, b) => (b.score - a.score) || (b.rank - a.rank));
  return out.slice(0, k).map(({ rank, ...rest }) => rest);
}

/* 带熔断与一次重试的站外检索：返回 { items, breaker, error? } */
async function searchSearxng(query, k = 5, minRatio = 0.5, keepOrder = false, anchor = '') {
  if (Date.now() < breaker.openUntil) {
    return { items: [], breaker: 'open', error: breaker.lastError };
  }
  let lastErr = null;
  for (let attempt = 0; attempt < SEARX_ATTEMPTS; attempt++) {
    try {
      const data = await searxOnce(query);
      noteOk();
      return { items: filterRemote(data, query, k, minRatio, keepOrder, anchor), breaker: 'closed' };
    } catch (e) {
      lastErr = e;
      if (attempt < SEARX_ATTEMPTS - 1) await sleep(SEARX_RETRY_GAP_MS);
    }
  }
  noteFail(lastErr);
  return { items: [], breaker: 'closed', error: String((lastErr && lastErr.message) || lastErr) };
}

/* 对外唯一入口：默认先厦大索引，后站外。
 * prefer='remote'：用户显式说「上网搜」时才用——必须真的出网。
 * 本地索引只有 999 条、且更新慢，拿它冒充「上网」最容易让用户觉得根本没搜。 */
export async function webSearch(root, query, { k = 5, prefer = 'local' } = {}) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, error: '查询为空', items: [] };

  if (prefer === 'remote') {
    /* 中文搜索把「厦大/厦门大学」当地名处理，一整句会被拆成「厦门」去搜旅游攻略——
       实测问「厦大 2026 推免实施办法」回来的是厦门市百科和旅游攻略。
       所以再补两路：去掉校名的版本（焦点落在「推免/实施办法」），以及它的 site: 限定。
       校名过滤仍按原句做，别校的推免通知进不来。 */
    const bare = q.replace(/厦门大学|厦大/g, ' ').replace(/\s+/g, ' ').trim();
    const queries = [q];
    if (bare && bare !== q && bare.length >= 3) {
      queries.push(bare);
      if (XMU_NAME.test(q)) queries.push(bare + ' site:xmu.edu.cn');
    }
    const [batches, local] = await Promise.all([
      Promise.all(queries.map((x) => searchSearxng(x, k, -1, true, q))),
      Promise.resolve(searchAuthority(root, q, 2))
    ]);
    const seen = new Set();
    const remoteItems = [];
    for (const b of batches) {
      for (const it of (b.items || [])) {
        const key = it.url || it.title;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        remoteItems.push(it);
      }
    }
    const remote = { items: remoteItems, breaker: batches.some((b) => b.breaker === 'open') ? 'open' : 'closed',
      error: batches.map((b) => b.error).filter(Boolean).join('；') || '' };
    /* 本地索引命中排前面（官网收录过的更可信），但不再挤掉外网结果 */
    const items = [...local, ...remote.items].slice(0, k);
    const degraded = remote.breaker === 'open' || Boolean(remote.error);
    return {
      ok: items.length > 0,
      source: items.length ? 'searxng' : 'none',
      note: degraded
        ? '站外搜索暂时不可用' + (remote.error ? '（' + remote.error + '）' : '')
        : (items.length ? '站外搜索结果，需逐条点开核实' : '站外没搜到'),
      degraded,
      breaker: breakerState(),
      items
    };
  }

  const local = searchAuthority(root, q, k);
  if (local.length >= 3) {
    return { ok: true, source: 'authority', note: '全部来自厦大官网索引', items: local, breaker: breakerState().state };
  }

  /* 索引过旧时顺手更新，不阻塞本次返回 */
  if (isStale()) {
    try {
      const { spawn } = await import('node:child_process');
      spawn('node', ['tools/crawl-authority.mjs', root], { cwd: root, detached: true, stdio: 'ignore' }).unref();
    } catch { /* 更新失败不影响检索 */ }
  }

  const remote = await searchSearxng(q, Math.max(2, k - local.length));
  const items = [...local, ...remote.items].slice(0, k);
  const degraded = remote.breaker === 'open' || Boolean(remote.error);
  return {
    ok: items.length > 0,
    source: local.length ? 'mixed' : 'searxng',
    note: local.length
      ? '前半部分来自厦大官网索引，标「站外」的需要人工核实'
      : (degraded
        ? '站外搜索暂时不可用，本次只给出厦大索引结果；不要据此说「查不到」'
        : '厦大索引未命中，以下为站外结果，必须核实后才能引用'),
    /* 降级要如实标注：调用方据此在回答里说明「站外搜索暂不可用」，
       而不是把「搜不到」当成「不存在」 */
    degraded,
    breaker: breakerState(),
    items
  };
}
