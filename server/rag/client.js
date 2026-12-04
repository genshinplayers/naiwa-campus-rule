/* 向量检索的 Node 侧：同步调用本机 sidecar，索引常驻内存。
 *
 * 为什么用同步 + curl：
 * 17 条路径的 topClauses 都是同步函数，改成 async 会牵动 orchestrator 与全部调用方；
 * 而一次查询只需 8ms 编码 + 约 20ms 进程启动，相对整体 8 秒延迟可忽略。
 * 换来的好处是：检索层的改动对上游完全透明。
 *
 * 失败即降级：sidecar 不在、超时、返回异常，一律返回 null，调用方走纯 BM25。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = process.env.NAIWA_RAG_PORT || '9188';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const INDEX_FILE = process.env.NAIWA_RAG_INDEX || path.join(HERE, '../../data/agent/vector-index.json');

let index = null;
let indexTried = false;
let failStreak = 0;
let skipUntil = 0;

export function loadIndex() {
  if (indexTried) return index;
  indexTried = true;
  try {
    const raw = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    index = raw && raw.packs ? raw : null;
  } catch {
    index = null;
  }
  return index;
}

export function indexStats() {
  const idx = loadIndex();
  if (!idx) return { ready: false };
  return { ready: true, model: idx.model, dim: idx.dim, packs: Object.keys(idx.packs).length };
}

/* 调 sidecar 编码；连续失败三次则熔断一分钟，避免每次提问都白等 2 秒 */
export function embedSync(texts, timeoutSec = 2, bypassBreaker = false) {
  if (!bypassBreaker && Date.now() < skipUntil) return null;
  try {
    const out = execFileSync(
      'curl',
      [
        '-s', '-m', String(timeoutSec), '-X', 'POST',
        '-H', 'Content-Type: application/json',
        '--data-binary', '@-',
        'http://127.0.0.1:' + PORT + '/embed'
      ],
      { input: JSON.stringify({ texts }), encoding: 'utf8', timeout: timeoutSec * 1000 + 800 }
    );
    const d = JSON.parse(out);
    if (!Array.isArray(d.vectors) || !d.vectors.length) throw new Error('empty');
    failStreak = 0;
    return d.vectors;
  } catch {
    /* 建库是离线批处理，单批慢是正常的，不该触发熔断 */
    if (!bypassBreaker && ++failStreak >= 3) skipUntil = Date.now() + 60000;
    return null;
  }
}

/* 点积即余弦：sidecar 已归一化 */
function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/* 按 pack 取该规则包的向量库，返回 [{clause_id, score}] 降序 */
export function vectorSearch(pack, query, k = 30) {
  if (!pack || !query) return null;
  const idx = loadIndex();
  if (!idx) return null;
  const entry = idx.packs[pack.rule_id];
  if (!entry || !entry.clause_ids || !entry.clause_ids.length) return null;

  const vecs = embedSync([String(query).slice(0, 500)]);
  if (!vecs || !vecs[0]) return null;
  const q = vecs[0];

  const scored = [];
  for (let i = 0; i < entry.clause_ids.length; i++) {
    const v = entry.vectors[i];
    if (!v || v.length !== q.length) continue;
    scored.push({ clause_id: entry.clause_ids[i], score: dot(q, v) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

/* 精排：把候选条款和问句一起送交叉编码器，返回与 docs 同序的相关性分数。
 *
 * 为什么和向量共用熔断：两者都在同一个 sidecar 进程里，进程挂了两件事一起失效；
 * 分开计数反而会让「进程活着但精排模型加载失败」这种情况一直空等超时。
 *
 * 超时给 5 秒（比编码宽）：精排模型是懒加载的，第一次调用要现加载约 10 秒——
 * 那一次注定超时，熔断挡住后续，直到模型在后台加载好。
 */
export function rerankSync(query, docs, timeoutSec = 5, bypassBreaker = false) {
  const list = Array.isArray(docs) ? docs : [];
  if (!query || !list.length) return null;
  if (!bypassBreaker && Date.now() < skipUntil) return null;
  try {
    const out = execFileSync(
      'curl',
      [
        '-s', '-m', String(timeoutSec), '-X', 'POST',
        '-H', 'Content-Type: application/json',
        '--data-binary', '@-',
        'http://127.0.0.1:' + PORT + '/rerank'
      ],
      { input: JSON.stringify({ query: String(query).slice(0, 500), documents: list }), encoding: 'utf8', timeout: timeoutSec * 1000 + 800 }
    );
    const d = JSON.parse(out);
    if (!Array.isArray(d.scores) || d.scores.length !== list.length) throw new Error('bad scores');
    failStreak = 0;
    return d.scores;
  } catch {
    if (!bypassBreaker && ++failStreak >= 3) skipUntil = Date.now() + 60000;
    return null;
  }
}

/* PDF → 纯文本：唯一走异步的接口。
 *
 * 与 embed / rerank 有三处刻意的不同：
 *   · 异步：一份 20 页通知要 3~8 秒，同步会卡死整个事件循环，期间所有请求排队；
 *   · 不参与熔断：解析是导入时的一次性动作，失败一次不该罚检索层停摆一分钟；
 *   · 超时 60 秒：find_tables 在表格密集页单页就可能超过 1 秒。
 *
 * 失败一律抛带可执行建议的中文错误，调用方直接透给用户。
 */
export async function parsePdfFile(absPath, timeoutMs = 60000) {
  if (typeof fetch !== 'function') throw new Error('当前 Node 不支持 fetch，需要 18 以上');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch('http://127.0.0.1:' + PORT + '/parse-pdf', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: absPath }),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('PDF 解析失败 HTTP ' + res.status));
    if (!data.text) throw new Error('PDF 中没有可提取的文字');
    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('PDF 解析超时（超过 ' + Math.round(timeoutMs / 1000) + ' 秒）');
    if (err && (err.cause || /fetch failed/i.test(String(err.message)))) {
      throw new Error('PDF 解析服务未启动（rag/sidecar.py），请先启动它再上传 PDF');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/* 建库时用：把索引写盘 */
export function writeIndex(obj) {
  fs.mkdirSync(path.dirname(INDEX_FILE), { recursive: true });
  fs.writeFileSync(INDEX_FILE, JSON.stringify(obj));
  index = obj;
  indexTried = true;
}
