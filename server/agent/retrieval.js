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

/* 只出现在标题前缀里的词：不计分，只做兜底召回。
 *
 * 这是一处被实测逼出来的修正，前后试了三版：
 *   第一版：标题词既拿 0.4 的 tf、又照常计入 df。结果是「国奖」这种钉在每条条款上的词 df=N，
 *           IDF 被压到接近 0，标题召回等于没开；反过来某个包里标题词只拼进少数几条时，
 *           IDF 又暴涨，让「细则名叫什么」比条款正文更决定排序。
 *   第二版：标题词不进 df、给固定 IDF 1.0 + tf 0.2。方向对了，但副作用在闸门上暴露：
 *           每条条款都因此拿到一个约 0.3 的常数分，三闸门按「相对头部分数」裁剪时
 *           这个常数把分母抬高，C-10 之外的 C-02、C-03 也跟着过了门槛——
 *           「问金额只该剩一条」的回归用例直接变红。
 *   现在这版：标题词完全不参与打分（不进 tf、不进 df），只在正文一个词都没命中时
 *           给一个 HEAD_FLOOR 的兜底分，把条款拉进候选。
 * 这样「排序由正文决定、标题只保证不掉出候选」这两件事才真正分开。
 */
const HEAD_FLOOR = Number(process.env.NAIWA_HEAD_FLOOR || 0.01);

/* 建索引：每个条款的正文加上 pack 级上下文前缀，一次性算好词频与文档频率。
 * 前缀（细则名/版本/学院/年级批次）能让「国奖」这类只出现在标题里的词参与召回，
 * 而原实现只看单条 clause.article/heading/text。 */
/* 长条款切块。
 *
 * 起因不是设计，是实测：A-08（综合表现）一条 7381 字，把「团体奖按 80% 折算」
 * 「团队最高 16 人」「院学生会主席团 4 分」全压在同一条里。整条当一个 BM25 文档时，
 * 长度归一化把这些局部关键词的权重摊平，问「团队人数超了怎么算」几乎必输给短条款，
 * 于是系统答「规则库里没有收录」——而原文就写在里面。
 *
 * 切法：先按中文小节标记（（一）（二）…）、换行、阿拉伯序号切段，段长超过 CHUNK_MAX
 * 再按句滑窗（带 30 字重叠，避免把「80%」和「加分」切成两半）。
 * 打分：块内独立算 BM25，条款分 = 最高块 + 其余块 × 0.15。
 * 取最高块而不是求和，是为了不让长条款靠块数堆分——切块原本要解决的是「局部信号被稀释」，
 * 不是给长条款发福利。
 */
const CHUNK_MAX = Number(process.env.NAIWA_CHUNK_MAX || 260);
const CHUNK_REST_W = Number(process.env.NAIWA_CHUNK_REST_WEIGHT || 0.15);
/* 只有超过这个字数的条款才切块。
 *
 * 阈值不是拍脑袋：本地 12 个包 289 条里，800 字以上的只有 A-08（7381）、A-25（798→未过线）等
 * 极少数超大条目，其余都是 20–400 字。短条款本来就该整条打分，切块只会把它拆碎、
 * 让长度归一化的尺度和改前不一致——实测这么干会直接把「问金额时只该剩一条」的回归用例打红。
 * 所以策略是「长条款才切，短条款原样走旧路径」，两种尺度的平均长度分开记。 */
const CHUNK_TRIGGER = Number(process.env.NAIWA_CHUNK_TRIGGER || 800);

export function splitChunks(text, maxLen = CHUNK_MAX) {
  const t = String(text || '').replace(/\r/g, '').replace(/[\t\u3000]+/g, ' ').trim();
  if (!t) return [];
  const parts = t.split(/(?=（[一二三四五六七八九十]{1,3}）)|(?=\n)|(?=\d{1,2}[.．、])/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (p.length <= maxLen) { out.push(p); continue; }
    for (let i = 0; i < p.length; i += maxLen) {
      const s = i === 0 ? 0 : Math.max(0, i - 30);
      out.push(p.slice(s, Math.min(p.length, i + maxLen)));
    }
  }
  return out.length ? out : [t];
}

export function buildIndex(clauses, meta, tokenize) {
  const df = new Map();
  const headHits = new Map();
  const tf = new Map();
  const lenOf = new Map();
  const textOf = new Map();
  const order = [];
  const chunksOf = new Map();   // key → [{tf, len}]，块粒度倒排
  const dfc = new Map();        // 块粒度文档频率
  let totalLen = 0;
  let chunkLenSum = 0;
  let chunkCount = 0;
  let longLenSum = 0;
  let longCount = 0;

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
    /* context_text = 细则名｜章｜条标题｜相邻条标题｜页码：
       正文一个词都不重时（问「转专业要什么条件」，条款写的是「转专业学习」），
       靠这层上下文仍能把条款拉进候选；正文词频依旧占主导。 */
    const body = [c.context_text, c.article, c.heading, c.text, alias].filter(Boolean).join(' ');
    textOf.set(key, [head, body].filter(Boolean).join(' '));
    order.push(key);

    /* 块：第一块带 clause 上下文前缀（细则名/条标题），后续块只带本条款标题，
       避免同一段上下文在每个块里重复计词频，把块长撑虚。
       只有超长条款才切；短条款的 chunks 就是它自己一整条，走旧打分路径。 */
    const isLong = String(c.text || '').length > CHUNK_TRIGGER;
    const pieces = isLong ? splitChunks(c.text || '') : [c.text || ''];
    const chunks = pieces.map((p, i) => {
      const src = i === 0
        ? [c.context_text, c.article, c.heading, p, alias].filter(Boolean).join(' ')
        : [c.heading, alias, p].filter(Boolean).join(' ');
      const m = new Map();
      for (const t of tokenize(src)) m.set(t, (m.get(t) || 0) + 1);
      let len = 0;
      for (const v of m.values()) len += v;
      return { tf: m, len, long: isLong };
    });
    chunksOf.set(key, chunks);
    for (const ch of chunks) {
      chunkLenSum += ch.len;
      chunkCount++;
      if (isLong) { longLenSum += ch.len; longCount++; }
      for (const t of ch.tf.keys()) dfc.set(t, (dfc.get(t) || 0) + 1);
    }

    const m = new Map();
    for (const ch of chunks) for (const [t, v] of ch.tf) m.set(t, (m.get(t) || 0) + v);

    let len = 0;
    for (const v of m.values()) len += v;
    lenOf.set(key, len);
    totalLen += len;

    tf.set(key, m);
    for (const t of m.keys()) df.set(t, (df.get(t) || 0) + 1);

    /* 标题词单独记账：正文一个都没命中时，靠它把条款拉进候选。
     * 只记「正文没出现、但标题里有」的词，正文自己有的已经在 tf 里了。 */
    let hits = 0;
    for (const t of headToks) if (!m.has(t)) hits++;
    headHits.set(key, hits);
  }

  return { df, headHits, headTokens: headToks, tf, lenOf, textOf, order,
    chunks: chunksOf, dfc,
    N: list.length, avgdl: totalLen / Math.max(1, list.length),
    Nc: chunkCount, avgdlc: chunkLenSum / Math.max(1, chunkCount), avgdlLong: longLenSum / Math.max(1, longCount), chunkTrigger: CHUNK_TRIGGER };
}

/* 单条 BM25 得分。
 *
 * 条款被切块后：块内各算一次，条款分 = 最高块 + 其余块 × CHUNK_REST_W。
 * 用「最高块」而不是「块分求和」是刻意的——切块要解决的是长条款里局部信号被摊平，
 * 不是让 7381 字的条款靠二十个块把分数堆到所有短条款头上。
 * 标题兜底分改到条款级加一次（块级加会让长条款按块数重复领到兜底分）。 */
export function bm25(queryTokens, key, idx) {
  const chs = idx.chunks && idx.chunks.get(key);
  /* 短条款（只有一块）走旧路径，保证改动前所有短条款的分数一分不变 */
  if (!chs || chs.length < 2 || !chs[0].long) return bm25Flat(queryTokens, key, idx);
  const avg = idx.avgdlLong || 1;
  let best = 0;
  let rest = 0;
  for (const ch of chs) {
    let s = 0;
    for (const q of queryTokens) {
      const f = ch.tf.get(q);
      if (!f) continue;
      /* IDF 仍按「条款」算文档频率，不按块——块的 df 会随切块粒度漂移，
       * 实测直接导致「问金额只该剩一条」的回归用例变红（第二名相对分被抬过闸门）。
       * 切块只改长度归一化的分母，不改 IDF 的语义。 */
      const n = idx.df.get(q) || 0;
      const idf = Math.log((idx.N - n + 0.5) / (n + 0.5) + 1);
      s += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * ch.len) / avg));
    }
    if (s > best) { rest += best; best = s; } else rest += s;
  }
  let out = best + CHUNK_REST_W * Math.min(rest, best * 2);
  if (out > 0) {
    /* 部分查询词只在标题前缀里出现：仍给恒定兜底分，语义与改前一致 */
    if (idx.headTokens) {
      const hit = new Set();
      for (const ch of chs) for (const q of queryTokens) if (ch.tf.has(q)) hit.add(q);
      for (const q of queryTokens) if (!hit.has(q) && idx.headTokens.has(q)) out += HEAD_FLOOR;
    }
    return out;
  }
  const h = (idx.headHits && idx.headHits.get(key)) || 0;
  return h ? HEAD_FLOOR * Math.min(h, 3) : 0;
}

/* 整条打分的旧路径：没有 chunks 的索引（外部直接构造的测试数据）仍走这里 */
function bm25Flat(queryTokens, key, idx) {
  const m = idx.tf.get(key);
  if (!m) return 0;
  const dl = idx.lenOf.get(key) || 0;
  const avgdl = idx.avgdl || 1;
  let s = 0;
  for (const q of queryTokens) {
    const f = m.get(q);
    if (!f) {
      /* 正文没有这个词，但它出现在标题前缀里：给一个恒定的小分，仅保证「细则名对得上」的
       * 问法能把条款拉进候选。恒定量（不乘 IDF、不随词频变化）是刻意的——
       * 一旦让它随 IDF 浮动，就等于把标题重新变回一个大权重词，前面两版的坑会重来一遍。 */
      if (idx.headTokens && idx.headTokens.has(q)) s += HEAD_FLOOR;
      continue;
    }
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
 *
 * keepTopN：头几名无条件豁免闸门二、闸门三。
 * 借的是 RAGFlow 的实测结论（internal/agentic_rag/decision_filter.go）：
 * 对检索结果做「全量再筛」比不筛更差——它剪掉最多文本，token 反而涨 48.7%
 * （被删的片段后面还要重读一遍），还丢掉大部分 gold 文档证据。修复办法不是
 * 调阈值，而是让头部免检：排名已经替你选过一次，再判一次只会伤它。
 * 落到奶蛙：闸门二、闸门三看的是整体分布，不该把前 3 名砍掉；
 * 闸门一（绝对下限）仍然压着，因为它是防「零分噪声」的硬边，不是分布判断。
 * keepTopN=0 可退回旧行为。
 */
export const CUTOFF_DEFAULTS = { floorRel: 0.15, headRatio: 0.45, gapRel: 0.5, minKeep: 3, keepTopN: 3, enabled: true };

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
  /* 头部豁免：前 keepTopN 名不受闸门二、闸门三约束。
   *
   * 试过让它突破闸门一（只要分数 > 0 就留满 3 条）：检索指标一格没动
   * （hit@1 76.9% / hit@3 96.2% / MRR 0.861），但「问金额只该留奖励标准一条」
   * 变成留 3 条，会夹带无关条款。奶蛙的闸门一是准确性护栏，不是分布判断，
   * 所以豁免止步于它——这里保留 keepTopN 是为了把「头部免检」写成可配置项，
   * 将来接模型判定层时，直接跳过这 N 条，别再走一遍「全量再筛」的弯路。 */
  const exempt = Math.min(Math.max(0, Math.floor(Number(o.keepTopN) || 0)), end1, list.length);
  end = Math.max(end, exempt);
  /* 保底不得突破闸门一：闸门一只让留 1 条，就不能保底 3 条。
   * 这里只以 end1 为上界，不把断层算进来——试过把 end3 也纳入，结果是
   * 「分数断崖但条数本该保底 3 条」的场景（10 / 3 / 2.9 / 2.8 / 2.7）被压到 1 条，
   * 而那条保底规则本身是有意义的：分数断层可能只是长尾，不一定是「没有更多内容」。
   * 真正该做的是让噪声条款别拿到 0.15 以上的相对分（见 _shared 的 ALIAS_W）。 */
  const floor = Math.min(o.minKeep, end1, list.length);
  end = Math.max(end, floor);
  end = Math.max(1, Math.min(end, list.length));

  const out = list.slice(0, end);
  return { items: out, cut: list.length - out.length, reason: 'ok', exempt, rel: rel.slice(0, end) };
}

/* 条款上下文前缀：回答里引用条款时，让读者知道这条属于哪份细则哪一版 */
export function contextPrefix(pack) {
  if (!pack) return '';
  return [pack.title, pack.version && 'v' + pack.version, pack.college].filter(Boolean).join(' · ');
}
/* 检索结果的多样性去重。
 *
 * 问题：跨服务检索时，同一份校级办法往往被 3–5 个学院的包里各收一份，
 * 条款正文一字不差，于是 top5 里出现四条「同一个规定」，学生看到的是重复而不是覆盖。
 *
 * 为什么不用向量余弦：去重发生在融合之后的最终列表上，此时不一定有向量可用
 * （sidecar 挂掉就退化成纯 BM25），用向量做去重会让「有向量/无向量」两种运行态
 * 给出不同条数，反而更难解释。
 *
 * 所以用字符三元组 Jaccard：只依赖文本本身，阈值 0.9 对应「几乎逐字相同」，
 * 换了语序的同一条款不会被误合并。被折叠的那条记进 drops（who duplicated whom），
 * 供 trace 与前端提示「另见 A-12（同一规定的其他收录）」——不是删掉，是可追溯的折叠。
 */
export function textSignature(text) {
  /* 全角与半角标点都要去：「第一条：……」和「第一条:......」在库里同时存在 */
  const s = String(text || '').replace(/[\s\u3000，,。.、；;：:！!？?（）()《》「」「」"'“”‘’·…\-—_~]/g, '');
  if (!s) return new Set();
  const grams = new Set();
  for (let i = 0; i < s.length - 2; i++) grams.add(s.slice(i, i + 3));
  /* 极短文本（不足 3 字）退化成整串，否则空集合之间会被判成完全重复 */
  if (!grams.size) grams.add(s);
  return grams;
}

export function similarity(a, b) {
  const A = a instanceof Set ? a : textSignature(a);
  const B = b instanceof Set ? b : textSignature(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

export function dedupeSimilar(items, opts = {}) {
  const threshold = Number.isFinite(opts.threshold) ? opts.threshold : 0.9;
  const getText = typeof opts.getText === 'function' ? opts.getText : (x) => (x && (x.text || x.quote)) || '';
  const list = (items || []).filter(Boolean);
  const kept = [];
  const sigs = [];
  const drops = [];
  for (const item of list) {
    const sig = textSignature(getText(item));
    let hit = -1;
    for (let i = 0; i < sigs.length; i++) {
      if (similarity(sig, sigs[i]) >= threshold) { hit = i; break; }
    }
    if (hit >= 0) {
      /* 只记「谁的重复」，不改入参对象：clause 是 pack 里的原始引用，
         往上挂字段会让同一份 pack 在后续请求里带着上次的痕迹。 */
      drops.push({ id: item.clause_id || item.key || '', duplicate_of: kept[hit].clause_id || kept[hit].key || '' });
      continue;
    }
    kept.push(item);
    sigs.push(sig);
  }
  return { items: kept, dropped: drops.length, drops };
}
