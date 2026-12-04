/* 全库覆盖探针：判类说「不归我管」时，先问一句「库里到底有没有料」。
 *
 * 背景：最危险的路由错误不是判错路径，而是把该答的问题判成超范围（学生直接被拒）。
 * 判类靠模型，模型看不到 12 个包的全部正文，只能按标题与摘要猜；
 * 这里用规则库全文做一次廉价核对：问句关键词在库里出现得够多，就撤销「超范围」改走条款查询。
 *
 * 边界：L3 封闭清单（报销 / 宿舍 / 医保…）优先，命中清单时不做撤销——
 * 那些事项即使库里某条款恰好含同一个词，也不该被当依据端上去。
 */
import fs from 'node:fs';

const FILE = 'data/published-rules.json';
let cache = { mtime: 0, text: '', services: [] };

function load() {
  try {
    const st = fs.statSync(FILE);
    if (st.mtimeMs === cache.mtime) return cache;
    const rules = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const chunks = [];
    const services = [];
    for (const [sid, svc] of Object.entries(rules)) {
      const pack = svc.pack || {};
      services.push({ id: sid, title: String(pack.title || ''), scope: String(pack.scope || ''), issuer: String(pack.issuer || '') });
      chunks.push(String(pack.title || ''), String(pack.scope || ''), String(pack.matter_type || ''));
      for (const c of pack.clauses || []) {
        chunks.push(String(c.heading || ''), String(c.text || ''));
      }
    }
    cache = { mtime: st.mtimeMs, text: chunks.join('\n'), services };
    return cache;
  } catch {
    return cache;
  }
}

/* 泛词不进判断：它们在几乎每条条款里都出现，拿来做覆盖证据等于没证据 */
const GENERIC = /^(?:什么|怎么|多少|可以|能否|是否|需要|要求|条件|材料|时间|截止|区别|规定|政策|学校|学院|学生|学年|学期|今年|明年|现在|一般|具体|相关|情况|问题|办法|通知)$/;

export function coveredBy(tokens = []) {
  const { text, services } = load();
  if (!text) return { covered: false, hits: 0, tokens: [], services: [] };
  const list = [...new Set(tokens.map((t) => String(t || '').trim()).filter((t) => t.length >= 2 && t.length <= 12 && !GENERIC.test(t)))];
  const hitTokens = list.filter((t) => text.includes(t));
  const hitSvc = services.filter((s) => hitTokens.some((t) => (s.title + s.scope).includes(t))).map((s) => s.id);
  /* 两个以上关键词命中且至少有一个不是纯泛词，才算库里确实有料 */
  return { covered: hitTokens.length >= 2, hits: hitTokens.length, tokens: hitTokens, services: hitSvc };
}

/* 没有模型关键词时的兜底：取问句里最长的几个 3-4 字片段 */
export function topFragments(q, n = 8) {
  const t = String(q || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, ' ');
  const out = [];
  for (const seg of t.split(/\s+/)) {
    if (seg.length < 3) continue;
    for (let len = 4; len >= 3; len--) {
      for (let i = 0; i + len <= seg.length; i++) out.push(seg.slice(i, i + len));
    }
  }
  const seen = new Map();
  for (const x of out) seen.set(x, (seen.get(x) || 0) + 1);
  return [...seen.keys()].slice(0, n);
}
