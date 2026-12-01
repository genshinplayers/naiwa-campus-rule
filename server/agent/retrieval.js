/* 检索核心：BM25 打分 + 条款上下文前缀 + RRF 融合
 *
 * 为什么换掉原来的打分器：
 * 原实现是「命中一个词 +1 或 +2」，有三个结构性缺陷——
 *   1. 没有 IDF：「学院」「学生」和「MathorCup」一样值钱，泛词把真信号淹掉；
 *   2. 没有长度归一化：长条款天然命中更多词，A-34 这类长条目几乎必进 top5；
 *   3. 没有词频饱和：同一词出现三次和一次同分。
 * 这三点正是 BM25 的设计目标，所以只替换打分函数，检索流程与调用方不动。
 *
 * 设计约束：本模块不自己切词，tokenize 由调用方注入，避免与 paths/_shared.js 循环依赖。
 */

const K1 = 1.5;   // 词频饱和系数：1.2–2.0 之间，中文短条款取中值
/* 长度归一化强度，默认 0.3（低于 BM25 惯例的 0.75），可调是为了能实测而不是靠手感定值。
 *
 * 这里有一段值得记住的弯路：最初在 44 条标注上测，B 从 0.75 往小调指标反而变差
 * （0.6/0.5/0.4 时 hit@1 由 58.1% 落到 54.8%），据此写下「短条款偏差与长度归一化无关」的结论。
 * 后来发现索引侧存在另一个 bug——切词复用了查询的 120 词上限，长条款末尾的 keywords 被整段截掉——
 * 修掉之后重测，结论完全反转：
 *   B=0.75  hit@1 75.0%  hit@3 94.2%  hit@5 98.1%  MRR 0.848
 *   B=0.6   hit@1 75.0%  hit@3 94.2%  hit@5 100%   MRR 0.853
 *   B=0.3   hit@1 76.9%  hit@3 92.3%  hit@5 100%   MRR 0.861
 *   B=0     hit@1 84.6%  hit@3 94.2%  hit@5 100%   MRR 0.901
 * 即「调参无效」的结论本身是被另一个 bug 污染的。取 0.3 而不是 0：
 * B=0 是完全不做长度归一化，长条款靠命中词多天然占优，在 52 条标注上最好但样本偏少，
 * 而校园条款里确实存在又长又泛的条目，风险留到标注扩到全部 12 个服务后再定。
 *
 * 另一条独立的已知限制：「大一想保研应该如何规划」仍会被 30 字的《诚信承诺书》顶到前面，
 * 根因是查询泛化（扩展后只剩「推免」能与条款重合），需靠查询改写解决，不是打分参数问题。 */
const B = (() => {
  const v = Number(process.env.NAIWA_BM25_B);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.3;
})();

/* 标题前缀的权重折扣。
 *
 * 为什么需要折扣：细则名（如「国家奖学金」）会被拼进每一条条款的检索文本，于是
 * 它在整个索引里的文档频率等于条款总数，IDF 趋近 0，但它的贡献仍是非零的常数。
 * 实测「国奖一年多少钱」在只有 8 条的细则里，8 条分数落在 0.3 到 0.25 之间——
 * 排序等于随机，真正含金额的条款排不进前列。
 *
 * 折扣后的效果：标题词仍参与召回（问「国奖」不会失配），但正文自己命中该词的
 * 条款会明显胜出。实测同一问句下，正文含「国家奖学金」的评审对象条款从第 3 位升到第 1 位。
 *
 * 取值保守：0.4。取 0.25 时排序变化更激进，但只靠标题召回的条款有掉出前五的风险。
 */
const HEAD_WEIGHT = Number(process.env.NAIWA_HEAD_WEIGHT || 0.4);

/* 建索引：每个条款的正文加上 pack 级上下文前缀，一次性算好词频与文档频率。
 * 前缀（细则名/版本/学院/年级批次）能让「国奖」这类只出现在标题里的词参与召回，
 * 而原实现只看单条 clause.article/heading/text。 */
export function buildIndex(clauses, meta, tokenize) {
  const df = new Map();
  const tf = new Map();
  const lenOf = new Map();
  const textOf = new Map();
  const order = [];
  let totalLen = 0;

  const head = [meta && meta.title, meta && meta.version && 'v' + meta.version, meta && meta.college]
    .filter(Boolean)
    .join(' ');
  const headToks = new Set(head ? tokenize(head) : []);
  const list = Array.isArray(clauses) ? clauses : [];

  for (const c of list) {
    const key = c.clause_id || c.article || 'c' + order.length;
    /* keywords/alias 是人工维护的检索别名：条款正文用「奖励标准」，学生问「多少钱」，
       字面上一个词都不重，只靠正文永远召不回来。别名一并进索引，参与 BM25。 */
    const alias = Array.isArray(c.keywords) ? c.keywords.join(' ') : (Array.isArray(c.alias) ? c.alias.join(' ') : (c.keywords || c.alias || ''));
    const body = [c.article, c.heading, c.text, alias].filter(Boolean).join(' ');
    textOf.set(key, [head, body].filter(Boolean).join(' '));
    order.push(key);

    const m = new Map();
    for (const t of tokenize(body)) m.set(t, (m.get(t) || 0) + 1);
    /* 标题词只补正文没出现的，且只给折扣权重——正文自己命中时不去动它 */
    for (const t of headToks) if (!m.has(t)) m.set(t, HEAD_WEIGHT);

    let len = 0;
    for (const v of m.values()) len += v;
    lenOf.set(key, len);
    totalLen += len;

    tf.set(key, m);
    for (const t of m.keys()) df.set(t, (df.get(t) || 0) + 1);
  }

  return { df, tf, lenOf, textOf, order, N: list.length, avgdl: totalLen / Math.max(1, list.length) };
}

/* 单条 BM25 得分 */
export function bm25(queryTokens, key, idx) {
  const m = idx.tf.get(key);
  if (!m) return 0;
  const dl = idx.lenOf.get(key) || 0;
  const avgdl = idx.avgdl || 1;
  let s = 0;
  for (const q of queryTokens) {
    const f = m.get(q);
    if (!f) continue;
    const n = idx.df.get(q) || 0;
    /* 加 1 的平滑形式，保证只出现在一条里的词也有正贡献且不为负 */
    const idf = Math.log((idx.N - n + 0.5) / (n + 0.5) + 1);
    s += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * dl) / avgdl));
  }
  return s;
}

/* 全库打分并排序，返回 [{key, score}] */
export function rankAll(queryTokens, idx) {
  const out = [];
  for (const key of idx.order) {
    const s = bm25(queryTokens, key, idx);
    if (s > 0) out.push({ key, score: s });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

/* RRF 倒数排名融合：k=60，rank 从 0 起（首名得 1/61）。
 * 两路结果分数尺度不同（BM25 无上界、余弦有界），不能直接相加，只能看排名。
 *
 * 平手必须按标识字典序定序（v0.16.1）。
 * 改前用 Array.sort 只比分数，而 Array.sort 不保证稳定语义、Map 的插入顺序又取决于
 * 分支的遍历顺序——同样的两路候选换个输入顺序，输出顺序就变。表现是「同一个问题
 * 问两次，第一条依据不一样」，很难复现也很难归因。
 * 比较用 < / > 而不是 localeCompare：后者受运行环境 locale 影响，跨机器可能不同。
 */
function byScoreThenKey(a, b) {
  if (b[1] !== a[1]) return b[1] - a[1];
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}

/* 权重：默认两路等权。留参数是为了将来接入第三路（如图谱扩展）时不需要改签名，
 * 权重为 0 表示该路停用；停用的分支不参与融合，也不会把候选带进来。 */
export function rrfScored(lists, k = 60, weights = null) {
  const acc = new Map();
  (lists || []).forEach((list, li) => {
    if (!Array.isArray(list)) return;
    const w = Array.isArray(weights) ? (Number(weights[li]) || 0) : 1;
    if (!(w > 0)) return;
    list.forEach((key, i) => {
      acc.set(key, (acc.get(key) || 0) + w / (k + i + 1));
    });
  });
  return [...acc.entries()].sort(byScoreThenKey).map((e) => ({ key: e[0], score: e[1] }));
}

export function rrf(lists, k = 60, weights = null) {
  return rrfScored(lists, k, weights).map((e) => e.key);
}

/* 检索预算：召回条数与最终条数必须满足「召回不少于最终」。
 *
 * 为什么要显式推导：旧实现里召回写死 30、最终写死 5，两处各自演化。
 * 一旦有人把最终条数调到 8 而召回仍是 5，结果就会「只有 5 条却说没有更多」。
 * 将来接精排时，池子取召回的前缀，也必须不小于最终条数——这条不变式写在返回值里，
 * 调用方只读不猜。 */
export function resolveBudget(finalK, opts = {}) {
  const final = Math.max(1, Math.floor(Number(opts.final) || Number(finalK) || 5));
  const recall = Math.max(final, Math.floor(Number(opts.recall) || 30));
  return { final, recall };
}

/* 连续分数域的三闸门级联裁剪。
 *
 * 只有一路（BM25）能给出连续分数；RRF 融合后是离散档位（双通道 2/61、单通道 1/61），
 * 相对落差恒为 0.5，任何小于 0.5 的阈值都会把单通道命中整片砍掉，
 * 所以融合路径不走这里，只做条数控制。这条限制与 CodeSeek 的实测结论一致。
 *
 * 三个闸门：
 *   一 绝对下限：相对分低于 floorRel 的一律丢弃，它同时是保底条数的上界；
 *   二 相对头部：只保留不低于头部分数 headRatio 倍的前缀；
 *   三 断层：相邻两项跌幅超过 gapRel 视为断崖，截断在断崖之前。
 *
 * 只做前缀裁剪，绝不中间挖洞；返回的 cut 是砍掉的条数，供 trace 记录。
 */
export const CUTOFF_DEFAULTS = { floorRel: 0.15, headRatio: 0.45, gapRel: 0.5, minKeep: 3, enabled: true };

export function applyCutoff(items, opts = {}) {
  const o = Object.assign({}, CUTOFF_DEFAULTS, opts);
  const list = (items || []).filter(Boolean);
  if (!o.enabled || list.length <= o.minKeep) return { items: list, cut: 0, reason: 'bypass' };

  const scoreOf = typeof o.getScore === 'function' ? o.getScore : (x) => x.score;
  const raw = list.map((x) => { const v = Number(scoreOf(x)); return Number.isFinite(v) ? v : 0; });
  const top = Math.max.apply(null, raw);
  if (!(top > 0)) return { items: list, cut: 0, reason: 'no_score' };
  const rel = raw.map((s) => s / top);

  /* 闸门一：绝对下限（严格大于） */
  let end1 = 0;
  while (end1 < rel.length && rel[end1] > o.floorRel) end1++;
  /* 闸门二：相对头部 */
  let end2 = 0;
  while (end2 < rel.length && rel[end2] >= o.headRatio) end2++;
  /* 闸门三：断层 */
  let end3 = rel.length;
  for (let i = 1; i < rel.length; i++) {
    if (rel[i - 1] - rel[i] > o.gapRel) { end3 = i; break; }
  }

  let end = Math.min(end1, end2, end3);
  /* 保底不得突破闸门一：闸门一只让留 1 条，就不能保底 3 条 */
  const floor = Math.min(o.minKeep, end1, list.length);
  end = Math.max(end, floor);
  end = Math.max(1, Math.min(end, list.length));

  const out = list.slice(0, end);
  return { items: out, cut: list.length - out.length, reason: 'ok', rel: rel.slice(0, end) };
}

/* 条款上下文前缀：回答里引用条款时，让读者知道这条属于哪份细则哪一版 */
export function contextPrefix(pack) {
  if (!pack) return '';
  return [pack.title, pack.version && 'v' + pack.version, pack.college].filter(Boolean).join(' · ');
}
