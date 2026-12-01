/* 路径共用工具：检索、别名扩展、条款挑选。
 * 与 tools.js 的 search_regulation 同源，但这里不经过计划/工具预算，供路径直接同步调用。
 */

import { buildIndex, bm25, rrf, rrfScored, resolveBudget, applyCutoff } from '../retrieval.js';
import { vectorSearch, rerankSync } from '../../rag/client.js';

/* 必须整词保留的专名：长专名超过 8 字，二字滑窗会把它切碎，
 * 只剩「中国」「大学」「计算」这类泛词，反而召回一堆无关条款。 */
const USER_TERMS = [
  '文庆本栋亚南', '中国大学生数学竞赛', '中国大学生计算机设计大赛',
  '蓝桥杯全国软件和信息技术专业人才大赛', '西门子杯中国智能制造挑战赛',
  '亚太地区大学生数学建模竞赛', '美国大学生数学建模竞赛',
  '大学生创新创业训练计划', '综合素质测评', '国家励志奖学金',
  '国家奖学金', '推荐免试', '学业竞赛'
];

/* 开头的寒暄与意图词。学生真实提问是「麻烦帮我查一下国奖一年多少钱呀」，
 * 而条款里写的是「奖励标准为每人每年8000元」——多出来的十几个字既不参与命中，
 * 又会把 2-gram 的密度摊薄。剥掉之后检索词集中到「国奖/一年/多少钱」上。
 *
 * 只剥开头、最多四层，剥完不足两字就停：不碰句中，也不把「帮我」这类
 * 出现在句子中间的成分误删。本函数只服务检索，不参与路由判断——
 * 路由依赖「帮我判断」这类特征，先剥会让资格预检误判成规则查询。 */
const LEAD_FILLER = /^(?:请问一下|请问|想问一下|想问|想咨询一下|想咨询|麻烦你|麻烦您|麻烦|帮我查一下|帮我查|帮忙查一下|帮忙|劳烦|我想知道|我想问一下|我想问|我想了解|我想查询|能不能问一下|可以问一下|你好|您好|那个|就是|顺便问一下|问一下|查一下|看一下|看看)[\s,，、:：]*/;

export function cleanQuery(text) {
  let s = String(text ?? '').normalize('NFKC').trim();
  for (let i = 0; i < 4; i++) {
    const m = s.match(LEAD_FILLER);
    if (!m) break;
    const rest = s.slice(m[0].length);
    if (rest.trim().length < 2) break;
    s = rest;
  }
  return s.trim();
}

/* 把一句话切成检索词：中文按二字词滑窗 + 英文/数字整词，去掉虚词 */
/* 虚词：不区分条款的疑问修饰词。
 * 「具体」是个典型陷阱——它只出现在《学业成绩》这一条 21 字的短条款里（「具体要求」），
 * 一旦进了查询，靠长度优势能让这条与「竞赛加分」毫无关系的条款排到第一。实测
 * 「有哪些具体认可竞赛」原先把学业排名条款顶到 3.5 分，正确答案连前五都进不去。 */
const STOP = new Set(['请问', '一下', '这个', '那个', '什么', '哪些', '怎么', '如何', '可以', '需要', '的话', '是不', '不是', '有没有', '多少', '我们', '你们', '他们', '现在', '时候', '还是', '以及', '所以', '因为', '如果', '就是', '这些', '那些', '东西', '问题', '情况', '具体', '相关', '主要', '一般', '究竟', '到底']);

/* 输入上限：学生常直接把整份通知贴进来（数万字）。
 * 不设上限时，2-gram 会产生上万个词，而 BM25 对每条条款都要遍历全部查询词，
 * 单次检索退化成数十万次循环，接口直接卡死。截断到 400 字与向量侧保持一致，
 * 词数另设 120 上限，超出的低信息量碎片丢掉不影响召回。 */
const MAX_QUERY_CHARS = 400;
const MAX_TERMS = 120;

/* 切词本体：不含任何长度上限，供索引侧使用。
 * 索引侧必须不设上限——keywords 是人工维护的检索别名，拼在条款正文末尾，
 * 一旦按查询的 120 词上限截断，长条款（如综测的竞赛加分表，正文近 500 字）
 * 的别名会被整段切掉，写进去的关键词等于没写。
 * 这正是「国奖的别名生效、综测的别名失效」的原因：前者条款短，后者被截断。 */
function rawTerms(text) {
  const set = new Set();
  const s = String(text || '').toLowerCase();
  for (const w of USER_TERMS) if (s.includes(w)) set.add(w);
  for (const w of s.split(/[^\u4e00-\u9fa5a-z0-9.%]+/)) {
    if (!w) continue;
    if (/^[a-z0-9.%]+$/.test(w)) { if (w.length >= 2) set.add(w); continue; }
    for (let i = 0; i < w.length - 1; i++) {
      const t = w.slice(i, i + 2);
      if (!STOP.has(t)) set.add(t);
    }
    if (w.length >= 3 && w.length <= 8) set.add(w);
  }
  return set;
}

/* 索引条款用：不截断 */
export function termsForIndex(text) {
  return [...rawTerms(text)];
}

/* 查询用：先剥寒暄，再按 400 字 / 120 词封顶 */
export function terms(query) {
  const text = cleanQuery(query).toLowerCase().slice(0, MAX_QUERY_CHARS);
  return [...rawTerms(text)].slice(0, MAX_TERMS);
}

/* 官方别名：缩写 → 全称。规则库里写的是全称，用户常说缩写，不扩展就检索不到。 */
export const ALIASES = {
  cmc: ['中国大学生数学竞赛', '全国大学生数学竞赛'],
  '全国大学生数学竞赛': ['中国大学生数学竞赛', 'CMC'],
  cccc: ['中国大学生计算机设计大赛'],
  '计算机设计大赛': ['中国大学生计算机设计大赛', 'CCCC'],
  necss: ['全国大学生英语竞赛'],
  '全国大学生英语竞赛': ['NECCS'],
  apmcm: ['亚太地区大学生数学建模竞赛'],
  mcm: ['美国大学生数学建模竞赛'],
  icm: ['美国大学生数学建模竞赛'],
  '蓝桥杯': ['蓝桥杯全国软件和信息技术专业人才大赛'],
  '西门子杯': ['西门子杯中国智能制造挑战赛'],
  '大创': ['大学生创新创业训练计划'],
  '挑战杯': ['挑战杯全国大学生课外学术科技作品竞赛'],
  '互联网+': ['中国国际大学生创新大赛'],
  '国奖': ['国家奖学金'],
  '国励': ['国家励志奖学金'],
  '综测': ['综合素质测评', '综合测评'],
  '保研': ['推免', '推荐免试'],
  '推免': ['推荐免试', '保研']
};

export function expandAliases(query) {
  const text = String(query || '').normalize('NFKC').toLowerCase();
  const out = new Set();
  for (const [key, list] of Object.entries(ALIASES)) {
    if (text.includes(key)) for (const x of list) out.add(x);
  }
  return [...out];
}

/* 条款打分：BM25。索引按 clauses 数组缓存，同一个 pack 反复提问不会重复建库。
 *
 * 相比原来的「命中 +1/+2」，BM25 自动处理三件事：
 *   IDF——「学院」这类到处都是的词权重趋近 0，「MathorCup」这类稀有词权重高；
 *   长度归一化——长条款不再天然占优；
 *   词频饱和——同一个词出现十次不会比出现三次强十倍。
 */
const INDEX_CACHE = new WeakMap();

function indexFor(pack, clauses) {
  let idx = INDEX_CACHE.get(clauses);
  if (!idx) {
    /* 索引用不截断的切词：查询侧才需要 120 词上限，索引侧截断会切掉条款末尾的关键词 */
    idx = buildIndex(clauses, pack || {}, termsForIndex);
    INDEX_CACHE.set(clauses, idx);
  }
  return idx;
}

export function scoreClauses(clauses, query, pack) {
  const set = terms([query].concat(expandAliases(query)).join(' '));
  const list = Array.isArray(clauses) ? clauses : [];
  if (!set.length || !list.length) return [];

  const idx = indexFor(pack, list);
  const scored = [];
  list.forEach((clause, i) => {
    const key = idx.order[i];
    let score = bm25(set, key, idx);
    /* 零命中直接跳过：以前「有 conditions 就 +1」让任意条款都能入围，
       于是问「报销怎么弄」也会把国奖条款当依据答出来 */
    if (!(score > 0)) return;
    /* 带 conditions 的条款更可能是硬条件，给 8% 温和加权，不改变主体排序 */
    if ((clause.conditions || []).length) score *= 1.08;
    scored.push(Object.assign({}, clause, { score: Math.round(score * 1000) / 1000 }));
  });
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

const keyOf = (c) => c.clause_id || c.article;

/* 精排要看的文本，必须与建向量索引时用的是同一段——否则 BM25/向量用一个文本、
 * 交叉编码器看另一个，多路信号就不是在评判同一份内容。 */
function docTextOf(c, pack) {
  if (!c) return '';
  const head = [pack && pack.title, pack && pack.version && 'v' + pack.version, pack && pack.college].filter(Boolean).join(' ');
  const alias = Array.isArray(c.keywords) ? c.keywords.join(' ') : (c.alias || '');
  const body = [c.article, c.heading, c.text, alias].filter(Boolean).join(' ');
  return [head, body].filter(Boolean).join(' ');
}

/* 精排候选池：只重排融合后的前 N。
 *
 * 为什么不重排全部：候选有几十条，逐对算交叉编码器是 O(n) 次前向；
 * 排名靠后的条款本来也进不了最终答案，重排它们纯属浪费。
 *
 * 精排只做「档内重排」，不动档位顺序——这一点是实测撞出来的，不是设计出来的：
 *   RRF 的分数是离散的（双通道命中 2/61、单通道 1/61），min-max 归一后整片并列。
 *   第一版按「0.5×名次 + 0.5×精排」加权，看着合理，实际一加权就等于让精排接管全部排序，
 *   因为它对并列项有连续区分度，而名次信号只有两档。
 *   结果 hit@1 从 80.8% 掉到 76.9%，MRR 从 0.885 掉到 0.861 —— 比纯 BM25 还差。
 *   而且调权重没用：0.2/0.3/0.5/0.7/1.0 五个取值指标一模一样，因为只要权重非零，
 *   精排就在决定并列项的顺序。这个「权重不敏感」本身就是上面判断错了的信号。
 * 现在的规则：先按 RRF 分数分档，档内才看精排分。
 *   多路共识（BM25 和语义都命中）永远优先于单路命中，精排只在同档里挑更贴题的那条。 */
const RERANK_POOL = Number(process.env.NAIWA_RERANK_POOL || 0);

/* 两路召回 + RRF 融合。
 * 为什么两路都查而不是先判断用哪路：路由要额外调模型判类型，增加延迟且边界难处理；
 * 我们已经在 LLM1 做过业务路由，检索层再路由一次是重复决策。两路并行、按排名融合更稳。
 * 为什么用 RRF 不用加权求和：BM25 分数无上界、余弦在 0–1，量纲不同，直接相加等于让 BM25 主导。
 *
 * 注意：向量那一路依赖 sidecar 与预建索引，任一缺失就静默退回纯 BM25——不降级成错误答案。
 *
 * 条数与裁剪（v0.16）：
 *   预算由 resolveBudget 一次性推导，保证「召回不少于最终」；
 *   纯 BM25 一路是连续分数域，可上三闸门裁剪——分数摊平或断层明显时少给几条，
 *   比硬凑 5 条更接近「依据里没有就是没有」。
 *   融合一路是离散档位（双通道 2/61、单通道 1/61，相对落差恒为 0.5），
 *   任何小于 0.5 的比例阈值都会把单通道命中整片砍掉，所以只做条数控制。
 */
/* 多查询变体：同一个问题换几种说法分别检索，再 RRF 融合。
 *
 * 为什么不能把变体拼成一个长串去检索：BM25 的每个词都在同一份文档长度上分摊权重，
 * 串越长、越长尾，真正有区分度的那个词越容易被稀释成噪声。
 * 教学项目里那条「MultiQuery 检索扩写」讲的正是这件事——扩写要扩「路数」，不是扩「字串」。
 *
 * 变体来源按成本从低到高：
 *   原问 → 去疑问词的核心词 → 别名扩展 → 上游 LLM 抽的关键词
 * 前三个是纯规则、零延迟，第四个来自已经跑过的 LLM1 路由，不额外调用模型。
 */
export function queryVariants(text, extra = []) {
  const base = String(text || '').trim();
  if (!base) return [];
  const out = [base];
  const core = base
    .replace(/[？?。！!，,、；;：:（）()「」"']/g, ' ')
    .replace(/怎么|怎样|如何|多少钱|多少|哪些|哪个|什么|是否|是不是|能不能|可不可以|可以吗|行不行|吗|呢|啊|呀|的|了|有|要/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (core && core !== base) out.push(core);
  const exp = expandAliases(base);
  if (exp && exp.length) out.push(exp.join(' '));
  if (Array.isArray(extra) && extra.length) out.push(extra.filter(Boolean).join(' '));
  /* 去重后最多 4 路：再多，RRF 里每一路的贡献被摊到 1/4，反而不如两路干净 */
  return [...new Set(out.map((s) => String(s).trim()).filter(Boolean))].slice(0, 4);
}

export function topClauses(pack, query, k = 5, opts = {}) {
  const clauses = (pack && pack.clauses) || [];
  if (!clauses.length) return [];

  const budget = resolveBudget(k, opts);
  /* 每路独立检索。默认只有原问这一路，行为与 v0.17 完全一致。 */
  const variants = (Array.isArray(opts.queries) ? opts.queries : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const queries = variants.length ? variants : [String(query || '')];

  const bm = scoreClauses(clauses, queries[0], pack);
  /* 变体不是平等的：原问永远权重 1，其余 0.5。
   * 实测等权时 hit@1 从 80.8% 掉到 67.3%——「去疑问词」抠出来的碎词串
   * 会把一堆只沾边的条款推进融合前列，RRF 里各路同权就等于给噪声投票。 */
  const SIDE_W = Number(process.env.NAIWA_VARIANT_WEIGHT || 0.5);
  const lists = [];
  const weights = [];
  queries.forEach((q, i) => {
    const w = i === 0 ? 1 : SIDE_W;
    lists.push(scoreClauses(clauses, i === 0 ? q : q, pack).slice(0, budget.recall).map(keyOf));
    weights.push(w);
    const v = vectorSearch(pack, q, budget.recall);
    if (v && v.length) { lists.push(v.map((x) => x.clause_id)); weights.push(w); }
  });
  /* 第一条 list 必须就是原问的 BM25（上面 bm 已经算过，复用它的顺序做兜底与精排） */
  const hasVec = weights.length > queries.length;

  if (!hasVec) {
    const cut = applyCutoff(bm.slice(0, budget.recall), opts.cutoff);
    return cut.items.slice(0, budget.final);
  }

  const fused = rrfScored(lists, 60, weights).map((e) => ({ key: e.key, score: e.score }));

  const byId = new Map();
  for (const c of clauses) byId.set(keyOf(c), c);
  const bmScore = new Map(bm.map((c) => [keyOf(c), c.score]));

  /* 精排：失败或超时就保持融合顺序（rerankSync 返回 null），不影响作答。
   * 注意 fused 是 [{key, score}]，下面统一取 key 成字符串数组——
   * 之前这里留着对象数组没转，非精排分支的 byId.get(id) 全部取不到，
   * 52 条标注集体退回纯 BM25（hit@1 80.8%→76.9%），而「关掉精排反而变差」
   * 这种反常本身就该是先查代码而不是调参。 */
  let ranked = fused.map((x) => x.key);
  if (RERANK_POOL > 0 && fused.length > 1) {
    const poolN = Math.min(fused.length, RERANK_POOL);
    const head = fused.slice(0, poolN);
    const scores = rerankSync(queries[0], head.map((x) => docTextOf(byId.get(x.key), pack)));
    if (scores) {
      ranked = head
        .map((x, i) => ({ key: x.key, rank: x.score, ce: scores[i] }))
        /* 档位差是 1/61，精排分差可能到 ±10，必须两级比较而不是相加 */
        .sort((a, b) => b.rank - a.rank || b.ce - a.ce || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map((e) => e.key)
        .concat(fused.slice(poolN).map((x) => x.key));
    }
  }

  const out = [];
  for (const id of ranked) {
    const c = byId.get(id);
    if (!c) continue;
    /* 只独中向量的条款 BM25 分为 0，如实记 0，不伪造成正数 */
    out.push(Object.assign({}, c, { score: bmScore.get(id) || 0 }));
    if (out.length >= budget.final) break;
  }
  return out.length ? out : bm.slice(0, budget.final);
}

/* 条款原文往往很长，关键句在中段（如 A-34 的「累计志愿服务满 80 小时」）。
   直接从头切会把它切掉，导致模型答「原文没写」。按问句相关性挑句子窗口。 */
export function clipForQuery(text, query, max = 600) {
  const s = String(text || '');
  if (s.length <= max) return s;
  const terms = String(query || '').split(/[\s,，。、；;：:？?]+/).filter((t) => t.length >= 2);
  const sentences = s.split(/(?<=[。；;])/).filter(Boolean);
  if (!sentences.length) return s.slice(0, max);
  let best = 0, bestHit = -1;
  sentences.forEach((sen, i) => {
    const hit = terms.reduce((n, t) => n + (sen.includes(t) ? 1 : 0), 0);
    if (hit > bestHit) { bestHit = hit; best = i; }
  });
  let out = sentences[best];
  let lo = best, hi = best;
  while (out.length < max && (lo > 0 || hi < sentences.length - 1)) {
    if (hi < sentences.length - 1 && out.length + sentences[hi + 1].length <= max) out += sentences[++hi];
    else if (lo > 0 && out.length + sentences[lo - 1].length <= max) out = sentences[--lo] + out;
    else break;
  }
  return out.length > max ? out.slice(0, max) : out;
}

export function toCitation(clause, pack, query) {
  const full = String(clause.text || '');
  return {
    clause_id: clause.clause_id || '',
    heading: clause.heading || clause.article || '',
    quote: query ? clipForQuery(full, query, 600) : full.slice(0, 600),
    rule_id: (pack && pack.rule_id) || clause.rule_id || '',
    version: (pack && pack.version) || clause.version || ''
    , page:Number.isInteger(clause.page)&&clause.page>0?clause.page:null,
    title:pack?.title || '',url:clause.url || pack?.source?.url || ''
  };
}

/* 从条款原文里抓出「数字 + 单位」的计分描述，供分值路径给候选，不让模型自己编 */
export function numbersWithUnit(text) {
  const out = [];
  const s = String(text || '');
  const re = /(\d+(?:\.\d+)?)\s*(分|分\/项|项|个|人|次|门|%|％|元|日|天|周|月|年)/g;
  let m;
  while ((m = re.exec(s))) out.push({ value: Number(m[1]), unit: m[2], index: m.index });
  return out;
}

/* 中文奖项级别归一：用户说「省一」「一等奖」「国家级一等奖」都能对上条款里的写法 */
export const AWARD_LEVELS = [
  { key: 'national_first', label: '国家级/全国一等奖', pattern: /(国际|全国|国家|国赛)[^，。；]{0,8}(一|1)\s*等|(一|1)\s*等[^，。；]{0,6}(国家|全国)/ },
  { key: 'national_second', label: '国家级/全国二等奖', pattern: /(国际|全国|国家|国赛)[^，。；]{0,8}(二|2)\s*等|(二|2)\s*等[^，。；]{0,6}(国家|全国)/ },
  { key: 'national_third', label: '国家级/全国三等奖', pattern: /(国际|全国|国家|国赛)[^，。；]{0,8}(三|3)\s*等|(三|3)\s*等[^，。；]{0,6}(国家|全国)/ },
  { key: 'provincial_first', label: '省级一等奖', pattern: /(省|赛区|地区)[^，。；]{0,8}(一|1)\s*等|(一|1)\s*等[^，。；]{0,6}(省|赛区|地区)/ },
  { key: 'provincial_second', label: '省级二等奖', pattern: /(省|赛区|地区)[^，。；]{0,8}(二|2)\s*等|(二|2)\s*等[^，。；]{0,6}(省|赛区|地区)/ },
  { key: 'provincial_third', label: '省级三等奖', pattern: /(省|赛区|地区)[^，。；]{0,8}(三|3)\s*等|(三|3)\s*等[^，。；]{0,6}(省|赛区|地区)/ },
  { key: 'school_level', label: '校级', pattern: /校级|校[一二三1-3]等|校赛|院赛|学院赛|校内赛|校内竞赛/ }
];

export function guessAwardLevel(text) {
  const s = String(text || '').normalize('NFKC');
  for (const l of AWARD_LEVELS) if (l.pattern.test(s)) return l.key;
  /* 「省一」「国一」这种口语缩写 */
  if (/省一|省1|省赛一等/.test(s)) return 'provincial_first';
  if (/省二|省2/.test(s)) return 'provincial_second';
  if (/省三|省3/.test(s)) return 'provincial_third';
  if (/国一|国1|国特/.test(s)) return 'national_first';
  if (/国二|国2/.test(s)) return 'national_second';
  if (/国三|国3/.test(s)) return 'national_third';
  return '';
}
