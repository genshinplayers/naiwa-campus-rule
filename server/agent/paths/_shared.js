/* 路径共用工具：检索、别名扩展、条款挑选。
 * 与 tools.js 的 search_regulation 同源，但这里不经过计划/工具预算，供路径直接同步调用。
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildIndex, bm25, rrf, rrfScored, resolveBudget, applyCutoff, dedupeSimilar } from '../retrieval.js';

/* 标题兜底分：必须与 retrieval.js 里的 HEAD_FLOOR 同量级，否则「兜底」会变成「加分」 */
const HEAD_FLOOR = Number(process.env.NAIWA_HEAD_FLOOR || 0.01);
import { vectorSearch, rerankSync } from '../../rag/client.js';
import { addMs, measure } from '../metrics.js';
import * as knowledge from '../knowledge/store.js';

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

/* 全称 → 学生口中的简称。
 *
 * 这张表是 A3 的另一半：原来的 ALIASES 只有「简称→全称」一个方向，
 * 学生打「国家奖学金」时不会额外去找「国奖」那条路径，而条款的人工别名、
 * 标题、往年通知里大量用的是简称。实测用全称提问的 hit@1 比用简称低 4 个百分点，
 * 差的就是这一半。
 *
 * 为什么单独一张表而不是往 ALIASES 里再抄一遍：一个全称可能对应多个简称、
 * 一个简称也可能对应多个全称，双向手抄两次必然漂移。这里只维护「全称→简称」，
 * 反向由 buildAliasTable 自动生成，改一处两边同时生效。 */
const SHORT_OF = {
  '国家奖学金': '国奖',
  '国家励志奖学金': '国励',
  '综合素质测评': '综测',
  '综合测评': '综测',
  '推荐免试': '保研',
  '推免': '保研',
  '中国大学生数学竞赛': 'CMC',
  '全国大学生数学竞赛': 'CMC',
  '中国大学生计算机设计大赛': 'CCCC',
  '全国大学生英语竞赛': 'NECCS',
  '亚太地区大学生数学建模竞赛': 'APMCM',
  '美国大学生数学建模竞赛': 'MCM',
  '大学生创新创业训练计划': '大创',
  '蓝桥杯全国软件和信息技术专业人才大赛': '蓝桥杯',
  '西门子杯中国智能制造挑战赛': '西门子杯'
};

/* 双向表：ALIASES 原样 + SHORT_OF 的反向边。合并后同一个 key 的多条合并去重。 */
const ALIAS_TABLE = (() => {
  const t = new Map();
  const add = (k, v) => {
    const key = String(k || '').toLowerCase();
    if (!key || !v || key === String(v).toLowerCase()) return;
    if (!t.has(key)) t.set(key, new Set());
    t.get(key).add(v);
  };
  for (const [k, list] of Object.entries(ALIASES)) for (const v of list) add(k, v);
  for (const [full, short] of Object.entries(SHORT_OF)) { add(full, short); add(short, full); }
  return t;
})();

/* 主题覆盖度：问句实词在召回条款正文里命中了多少。
 *
 * 为什么需要它：有一类题问的是资料库里根本没有的主题（「申请被拒能申诉吗」「处分没解除能申请吗」），
 * 检索照样会返回同主题的邻居条款（奖励对象、评审程序），答案看着像真的。
 * 覆盖率低到这个程度时，正确做法不是硬答，而是明说「没有直接对应的条款」。
 *
 * 为什么不用它当硬闸门：实测 66 题，覆盖率阈值想拦下这些超纲题就必然误伤正常题
 * （X=0.3 拦 5 条、误伤 12 条），因为中文同义改写（「志愿时长」vs「志愿服务时长」）不在字面上。
 * 所以只做「提示」，不做「拦截」。 */
const THEME_STOP = `的 了 是 有 能 吗 呢 啊 吧 和 与 或 我 你 他 可以 是否 要 需要 怎么 如何 什么 多少 哪些 哪个
今年 明年 去年 现在 目前 大概 直接 保证 应该 还是 如果 那 这 个 请 问 一下 情况 问题`.split(/\s+/).filter(Boolean);

export function themeCoverage(question, clauses) {
  let s = String(question || '');
  for (const w of THEME_STOP) s = s.split(w).join(' ');
  s = s.replace(/20\d\d\s*年?/g, ' ').replace(/[^\u4e00-\u9fa5a-z0-9]+/gi, ' ');
  const gs = new Set();
  for (const w of s.split(/\s+/).filter(Boolean)) {
    if (/[\u4e00-\u9fa5]/.test(w)) { for (let i = 0; i + 1 < w.length; i++) gs.add(w.slice(i, i + 2)); }
    else if (w.length >= 3) gs.add(w);
  }
  const list = [...gs];
  if (!list.length) return 1;   /* 全是虚词的问题不算超纲 */
  const hay = (clauses || []).map((c) => [c.heading, c.article, c.text].filter(Boolean).join(' ')).join(' ').toLowerCase();
  if (!hay) return 0;
  let hit = 0;
  for (const g of list) if (hay.includes(g.toLowerCase())) hit++;
  return hit / list.length;
}

export function expandAliases(query) {
  const text = String(query || '').normalize('NFKC').toLowerCase();
  const out = new Set();
  for (const [key, list] of ALIAS_TABLE) {
    if (key.length >= 2 && text.includes(key)) for (const x of list) out.add(x);
  }
  return [...out];
}

/* A5：模型反查别名。
 *
 * 为什么不是每次提问都现场调模型：这条路要额外一次 LLM 往返（1–3 秒），
 * 而检索一次只有十几毫秒，把它放在同步链路上等于让「查规则」变成「等模型」。
 *
 * 改成「先记下来、下次用」：命中缓存立刻扩展；未命中时本次照常检索，
 * 同时后台问一次模型「学生问这个，还可能怎么说」，结果落盘到
 * data/agent/alias-learned.json，同一个说法第二次出现时就有了别名。
 * 学习质量由人工在文件里删改兜底——它是纯增益层，写错只会多召回几条候选，
 * 不会让检索变慢或变空。
 */
let aliasLearned = null;
let aliasLearning = new Set();
let aliasStoreFile = '';

export function initAliasStore(file) {
  aliasStoreFile = file || '';
  aliasLearned = null;
}

function ensureLearned() {
  if (aliasLearned) return aliasLearned;
  aliasLearned = new Map();
  if (!aliasStoreFile) return aliasLearned;
  try {
    const raw = JSON.parse(fs.readFileSync(aliasStoreFile, 'utf8'));
    for (const [k, v] of Object.entries(raw || {})) if (Array.isArray(v)) aliasLearned.set(k, v.filter(Boolean).slice(0, 6));
  } catch (e) { /* 文件不存在是常态 */ }
  return aliasLearned;
}

/* 同步部分：只读缓存，永不阻塞 */
export function learnedAliases(query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const map = ensureLearned();
  return map.get(q) || [];
}

/* 异步部分：后台学一条，失败静默。调用方不需要 await。 */
export function learnAliases(query, llm) {
  const q = String(query || '').trim();
  if (!q || q.length < 4 || q.length > 60 || !llm || !aliasStoreFile) return;
  const map = ensureLearned();
  if (map.has(q) || aliasLearning.has(q)) return;
  aliasLearning.add(q);
  Promise.resolve()
    .then(() => llm(q))
    .then((words) => {
      const list = (Array.isArray(words) ? words : [])
        .map((w) => String(w || '').trim())
        .filter((w) => w && w !== q && w.length >= 2 && w.length <= 24)
        .slice(0, 4);
      if (!list.length) return;
      map.set(q, list);
      /* 只保留最近 500 条，文件不能被无限写大 */
      if (map.size > 500) {
        const keep = [...map.entries()].slice(-500);
        aliasLearned = new Map(keep);
      }
      try {
        fs.mkdirSync(path.dirname(aliasStoreFile), { recursive: true });
        fs.writeFileSync(aliasStoreFile, JSON.stringify(Object.fromEntries(aliasLearned), null, 1), 'utf8');
      } catch (e) { /* 写不进去只是没学到，不影响回答 */ }
    })
    .catch(() => {})
    .finally(() => aliasLearning.delete(q));
}


/* ---------- A2：复合条件问句拆开检索 ----------
 *
 * 症状：一句话里并列两三个条件（「大二排名 30% 和 挂过一科还能申国奖吗」），
 * 整串丢进 BM25 后 2-gram 被摊薄，没有任何一条条款能同时命中所有条件，
 * 于是命中的是「恰好也提到排名」的那条泛条款，真正讲挂科的 A-01 排到五名开外。
 *
 * 为什么必须加护栏而不是无脑按「和」切：
 *   「电子和通信」是一个专业名，「国奖和国励能不能同时拿」问的是一项兼得规则而不是两个条件。
 *   前者切开会把实体拆碎，后者切开会丢掉「同时」这个关键语义（那是 A4 关系表要处理的）。
 * 所以只在「切分点两侧都各自像一个可检索的条件」时才拆：每段至少 3 字，
 * 且要么含条件词（排名/挂科/时间/材料…），要么含事项名（奖/赛/计划/办法）。
 * 一段都切不出来就返回空数组，调用方按原句单路检索——拆分是增益，不是前提。
 */
const COND_MARKER = /排名|绩点|学分|成绩|挂科|重修|补考|时间|截止|日期|材料|名额|比例|兼得|冲突|条件|要求|标准|加分|扣分|年级|专业|体测|志愿|工时|竞赛|论文|专利|处分|违纪|金额|多少|几/;
const ITEM_MARKER = /奖|赛|杯|计划|项目|办法|细则|规定|条例|通知|认定|评审/;

function looksLikeCondition(seg) {
  const s = String(seg || '').trim();
  if (s.length < 3 || s.length > 40) return false;
  return COND_MARKER.test(s) || ITEM_MARKER.test(s);
}

export function decomposeQuery(text, max = 3) {
  const base = String(text || '').normalize('NFKC').trim();
  /* 太短的句子没有并列结构可拆，直接放弃，省掉后面所有判断 */
  if (base.length < 8) return [];
  const raw = base
    .replace(/[？?。！!]/g, ' ')
    .split(/[，,；;、]|\s*(?:并且|而且|还有|以及|同时|另外|再加|加上|外加|和|与|跟)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (raw.length < 2) return [];
  const parts = raw.filter(looksLikeCondition);
  /* 拆完只剩一段，等于没拆；一段不剩说明整句是个实体名，也不能拆 */
  if (parts.length < 2) return [];
  /* 超过上限时留最长的几段：长段带的信息多，短段多半是「还有吗」这类尾巴 */
  const picked = parts.length > max
    ? parts.slice().sort((a, b) => b.length - a.length).slice(0, max)
    : parts;
  return [...new Set(picked)];
}

/* ---------- B1：查询抽两层关键词（具体实体层 / 主题层） ----------
 *
 * 为什么分两层：学生的两种问法在检索上是两类问题。
 *   「CMC 一等奖加几分」——实体明确，缺的是条款里的写法（"中国大学生数学竞赛"）；
 *   「综测是怎么算的」——没有实体，只有主题，而条款里可能一次都不写"综测"二字。
 * 混在一路时实体词会把主题词压死（IDF 差一个量级），
 * 于是「只有主题没有实体」的问法几乎必然召回到带实体的无关条款。
 *
 * 拆成两层分别检索再按命中数加权，和 A2 共用同一套融合机制，
 * 区别只是 A2 拆的是「条件」，这里拆的是「抽象层级」。
 */
const TOPIC_WORDS = [
  '奖学金', '助学金', '助学贷款', '保研', '推免', '综测', '综合素质测评', '综合测评',
  '评优', '荣誉称号', '优秀学生', '竞赛', '学分', '学籍', '免修', '重修', '转专业',
  '资助', '勤工助学', '违纪', '处分', '体测', '志愿服务', '社会实践', '论文', '专利'
];

export function twoLayerQuery(text) {
  const s = String(text || '').normalize('NFKC');
  const entity = new Set();
  /* 书名号、引号里的内容：学生提到文件或奖项常会加书名号 */
  for (const m of s.matchAll(/[《「“"]([^》」”"]{2,30})[》」”"]/g)) entity.add(m[1]);
  /* 带事项后缀的短语：「国家奖学金」「蓝桥杯」「大创计划」 */
  for (const m of s.matchAll(/[\u4e00-\u9fa5A-Za-z]{2,10}(?:奖学金|助学金|竞赛|大赛|挑战赛|杯|计划|项目|办法|细则|规定|条例)/g)) entity.add(m[0]);
  /* 英文缩写：CMC / APMCM / NECCS，这类词在条款里几乎只以全称出现，必须单独成路 */
  for (const m of s.matchAll(/[A-Za-z]{2,10}/g)) if (m[0].length >= 2) entity.add(m[0]);
  const topic = TOPIC_WORDS.filter((w) => s.includes(w));
  return {
    entity: [...entity].filter((x) => x.length >= 2).slice(0, 4),
    topic: [...new Set(topic)].slice(0, 3)
  };
}

/* ---------- B5：条款级生效窗口 ----------
 * 包级 effective_from/to 只说明「这份文件什么时候有效」，但一份 2025 修订版里
 * 常夹着「自 2024 年 9 月起执行」的过渡条款，也会保留「本条自公布之日起废止」的旧条。
 * 这些时间只写在条款正文里，包级字段覆盖不到，改版时也就答不了「这条是不是新增的」。
 * 这里读离线抽取的结果（data/agent/clause-window.json，由 tools/build-knowledge.mjs 生成），
 * 只做一件事：已过期的条款不参与召回；没有标注的一律视为长期有效，绝不推测。
 */
let clauseWindows = null;
let clauseWindowFile = '';

export function initClauseWindows(file) {
  clauseWindowFile = file || '';
  clauseWindows = null;
}

function ensureWindows() {
  if (clauseWindows) return clauseWindows;
  clauseWindows = new Map();
  if (!clauseWindowFile) return clauseWindows;
  try {
    const raw = JSON.parse(fs.readFileSync(clauseWindowFile, 'utf8'));
    for (const [k, v] of Object.entries(raw || {})) clauseWindows.set(k, v);
  } catch (e) { /* 没有这个文件就全部视为有效 */ }
  return clauseWindows;
}

export function clauseActive(clause, now = new Date()) {
  const key = String((clause && clause.clause_id) || '');
  if (!key) return true;
  const w = ensureWindows().get(key);
  if (!w) return true;
  const today = now.toISOString().slice(0, 10);
  if (w.effective_to && String(w.effective_to).slice(0, 10) < today) return false;
  if (w.effective_from && String(w.effective_from).slice(0, 10) > today) return false;
  return true;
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

/* 别名扩展词的权重折扣。
 *
 * 这一条是实测撞出来的：A3 把「国奖」扩成「国家奖学金」之后，
 * 问「国奖一年多少钱」时，凡是正文提过「国家奖学金」的条款（评审对象、排名、兼得限制）
 * 全都拿到了接近第一的分数——因为「国家奖学金」这个词把它们和 C-10（奖励标准）拉平了。
 * 学生的问法里真正有区分度的是「多少钱」，扩展出来的全称只负责「别漏召回」，
 * 不该负责「决定排序」。
 *
 * 取值 0.3 而不是「一半」：0.45 时「国奖一年多少钱」的第二名相对分仍有 0.22，
 * 过得了绝对下限闸门（0.15），于是「只该剩一条」的回归用例保底成三条。
 * 0.3 之后第二名落到 0.15 以下，被闸门一正常裁掉——不是为了让测试变绿而调，
 * 而是「第二名只有首条 15% 的信息量」这件事本身就不该进答案。 */
const ALIAS_W = Number(process.env.NAIWA_ALIAS_WEIGHT || 0.3);

/* 只有别名对得上、原词一个都没命中的条款，再打一次折。
 *
 * 语义很直白：学生问「国奖一年多少钱」，条款讲的是「评审对象是二年级以上」——
 * 两者唯一的交集是「国奖 / 国家奖学金」这一个词。这种匹配是「同名不同题」，
 * 应该进候选（万一没有更好的呢），但不该跟「真的在讲金额」的条款排在同一档。
 * 0.7 的折扣把「问金额」的第二名从相对分 0.158 压到 0.111，正好落到绝对下限之外。 */
const ALIAS_ONLY_W = Number(process.env.NAIWA_ALIAS_ONLY_WEIGHT || 0.7);

/* 问句/条款的否定语气：只用于排序纠偏，不参与过滤 */
const NEG_Q = /不能|不得|不可以|禁止|不允许|哪些情况.*不|什么情况.*不/;
const NEG_C = /不能申请|不得申请|不予|禁止|不可以|不具备|不得参评|不能参评/;
const TEAM_Q = /团体|团队|组队|参赛人数/;

export function scoreClauses(clauses, query, pack) {
  const baseTokens = terms(cleanQuery(query));
  const aliasAll = terms(expandAliases(query).join(' '));
  const aliasTokens = aliasAll.filter((t) => !baseTokens.includes(t));
  const list = Array.isArray(clauses) ? clauses : [];
  if ((!baseTokens.length && !aliasTokens.length) || !list.length) return [];

  const idx = indexFor(pack, list);
  const scored = [];
  list.forEach((clause, i) => {
    const key = idx.order[i];
    const baseScore = baseTokens.length ? bm25(baseTokens, key, idx) : 0;
    const aliasScore = aliasTokens.length ? bm25(aliasTokens, key, idx) : 0;
    let score = baseScore + ALIAS_W * aliasScore;
    if (!(baseScore > 0) && aliasScore > 0) score *= ALIAS_ONLY_W;
    if (!(score > 0)) {
      /* 正文零命中，但标题前缀命中了：给一个兜底分让它进候选。
       * 这是 A3「别名双向补」落地时唯一安全的形态——正文命中永远优先，
       * 标题只保证「细则名对得上」的问法不至于空手而归（比如只问「国家奖学金」四个字）。 */
      const h = (idx.headHits && idx.headHits.get(key)) || 0;
      if (!h) return;
      score = HEAD_FLOOR * Math.min(h, 3);
    }
    /* 带 conditions 的条款更可能是硬条件，给 8% 温和加权，不改变主体排序 */
    if ((clause.conditions || []).length) score *= 1.08;
    /* 否定型条款（「有以下情况之一者不能申请转专业」）在问「要什么条件」时不该当主答。
       实测：问「转专业有什么条件」，排第一的是 C-22「不能申请转专业」的四种情形，
       模型照着答，学生拿到的是一份「什么情况下不行」的清单，正面条件一条没有。
       问句里没有否定词时把否定条款压到 0.8；问句本身带「不能/不得/不可以」时不压，
       因为那时要的就是这份负面清单。 */
    if (!NEG_Q.test(query) && NEG_C.test(String(clause.heading || '') + String(clause.text || '').slice(0, 40))) score *= 0.8;
    /* 「团体」≠「先进集体」。问「综测团体奖怎么折算」，排第一的却是「先进集体按省部级/校级/院级
       加 0.5/0.3/0.2 分」——集体荣誉和个人竞赛团体奖是两回事，答错了方向。
       问句说的是团体/团队、而条款讲的是先进集体/集体荣誉时压一档。 */
    if (TEAM_Q.test(query) && /先进集体|集体荣誉|班集体|团支部/.test(String(clause.heading || '') + String(clause.text || '').slice(0, 60))) score *= 0.7;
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
const RERANK_DOMINANT = process.env.NAIWA_RERANK_DOMINANT === '1';
/* 只在「前两名几乎并列」时才值得精排。
 *
 * 为什么要有这道闸：RRF 里双通道命中比单通道多一份 1/61≈0.0164，档位差一旦拉开，
 * 精排给多少分都翻不过来（实测 9 条失败题，pool=10、v2-m3-int8、档位优先和精排主导
 * 四种组合跑完，名次一格没动）。而并列时精排确实能裁决——那才是它该出手的地方。
 * 这不是把精排关掉，是把「花 3 秒算 10 条然后什么都不改」变成「只在需要裁决时算」。 */
const RERANK_GAP = Number(process.env.NAIWA_RERANK_GAP || 0.01);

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

/* 规则包生命周期：只有 active 且未过期的包才参与检索。
 *
 * 归档版本仍可能留在发布文件里（历史绑定、回滚备份、旧版对比），一旦被召回，
 * 旧规则就会串进答案——学生看到的是两年前的评审条件，而界面上写着「2026 版」。
 * 判定只在源码这一处，调用方不必各自记得过滤。
 *
 * 用 status 显式标 archived/draft 时立即失效；effective_to 已过当天也失效。
 * effective_to 为空视为长期有效（多数校级文件如此），不做推测。
 */
export function packActive(pack, now = new Date()) {
  if (!pack) return false;
  const st = String(pack.status || 'active').toLowerCase();
  if (st !== 'active' && st !== 'published') return false;
  const to = pack.effective_to ? String(pack.effective_to).slice(0, 10) : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(to) && to < now.toISOString().slice(0, 10)) return false;
  return true;
}

/* 查询降级链：检索不能因为输入形态而中断。
 *
 * 三级依次尝试：原样 → 去掉符号（保留百分号）→ 只留中文与字母数字。
 * 学生贴进来的问句常带全角符号、表情、代码片段（「C++ 能加分吗」「？？？」），
 * 这些字符本身不参与命中，但在极端输入下会让切词结果为空，检索返回空集，
 * 上层就会把「没检索到」误报成「规则库没有收录」。
 * 三级都切不出词时返回空串，由调用方给可解释的兜底，而不是抛错。
 */
export function degradeQuery(text) {
  const raw = String(text ?? '');
  const tiers = [raw];
  const noSym = raw.replace(/[^\u4e00-\u9fa5A-Za-z0-9\s%]/g, ' ').replace(/\s+/g, ' ').trim();
  if (noSym && noSym !== raw) tiers.push(noSym);
  const plain = raw.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
  if (plain && !tiers.includes(plain)) tiers.push(plain);
  for (let i = 0; i < tiers.length; i++) {
    if (terms(tiers[i]).length) return { query: tiers[i], tier: i, degraded: i > 0 };
  }
  return { query: '', tier: tiers.length, degraded: true };
}

/* 检索异常绝不能穿透到接口层：一次分词或向量侧异常，会让整轮问答 500，
 * 学生看到的是「服务器内部错误」，而不是「这条没找到依据」。 */
function safeScore(clauses, q, pack) {
  try { return scoreClauses(clauses, q, pack); }
  catch (e) {
    try { return scoreClauses(clauses, String(q).replace(/[^\u4e00-\u9fa5A-Za-z0-9\s]/g, ' '), pack); }
    catch (e2) { return []; }
  }
}

/* B7：问题层召回。
 *
 * 规则库里的条款是「制度语言」，学生问的是「学生语言」，字面重合天然低。
 * 但库里已经有一份人工标注过的「问题 → 该命中的条款」——那是学生语言写的问题，
 * 比条款正文更接近新问题。所以先拿新问题跟历史问题比相似度，够像就直接把
 * 当年标注的条款提到最前面。
 *
 * 只做「前置」不做「替换」：条款检索结果一条不少，FAQ 只是让对的排前面。
 * 这样即使 FAQ 匹配错了，后面仍有完整的检索兜底——它的风险上限是「排序退化成原样」。
 */
function faqHits(pack, query) {
  if (!pack || !pack.rule_id) return [];
  let hit = null;
  try {
    hit = knowledge.faqMatch(String(query || ''), { rule_id: pack.rule_id });
  } catch (e) { return []; }
  if (!hit) return [];
  const out = [];
  for (const k of hit.item.keys || []) {
    const m = /^(.+)@([^#]+)#(.+)$/.exec(k);
    if (!m) continue;
    /* 只在同一个包内前置：跨包同编号条款指的是另一件事，前置过来就是张冠李戴 */
    if (m[1] !== pack.rule_id || (pack.version && m[2] !== pack.version)) continue;
    const c = (pack.clauses || []).find((x) => x.clause_id === m[3]);
    if (c) out.push(Object.assign({}, c, { score: Number(c.score) || 0, from_faq: true }));
  }
  return out;
}

/* 自动检索路数：什么时候才值得多查几路。
 *
 * 这里有一段必须记下来的实测：把「拆条件（A2）+ 拆层级（B1）+ 别名」无条件下沉到
 * 每一次检索，52 条标注上的 hit@1 从 75.0% 掉到 67.3%、hit@5 从 98.1% 掉到 94.2%。
 * 原因不是拆分本身错，而是 RRF 的语义：多一路就多一份 1/61 的底票，
 * 本来靠原问稳稳排第一的条款，被「在其他子问题里排第二」的条款反超——
 * 也就是说，扩展只在「原问本来就没把握」的时候才是净收益，在「原问已经对」的时候是纯噪声。
 *
 * 所以改成触发式：
 *   原问单路先算（就是 v0.17 的行为，基线不动），只在下列情况追加子查询二次融合：
 *     ① 一条都没召回；② 召回条数不够填满答案；③ 头部不突出（top1/top2 < 1.15）；
 *     ④ 明确存在并列条件结构（decomposeQuery 切出 ≥2 段）。
 * ① ② 是「检索失败」的直接信号，③ 是「排序自己在犹豫」，④ 是「问句本身就在问两件事」。
 * 四条都不满足就原路返回，不引入任何额外路数。
 */
const SWITCH_ON = () => process.env.NAIWA_AUTO_QUERIES !== '0';

function shouldExpand(text, scored, finalK) {
  if (!SWITCH_ON()) return false;
  /* 一条都没召回：扩展是唯一的补救手段，此时怎么加都不会比空集更差 */
  if (!scored.length) return true;
  /* 「召回不足」「头部不突出」这两条试过，是净损失：它们出现的频率远高于真正需要拆分的情况，
     每多一条误触，就把原本排第一的条款压下去一次（52 条标注上 hit@1 −5.8pt）。
     现在只留最硬的一条信号——句子里确实并列了两件以上独立的事。 */
  return decomposeQuery(text).length >= 2;
}

/* 扩展路数：明确按「拆条件 → 拆层级 → 已学别名」排序，先给最可能有用的。
 * 不含原问（原问已经在 lists[0] 里），最多 3 路——加在原问之上总路数不超过 4，
 * 与 v0.16 调 queryVariants 时的拐点一致。 */
function expandQueries(text, primary) {
  const base = String(text || '').trim();
  const out = [];
  for (const q of decomposeQuery(base)) out.push(q);      /* A2 */
  const layers = twoLayerQuery(base);                     /* B1 */
  if (!twoLayerQuery(primary).entity.length && layers.entity.length) out.push(layers.entity.join(' '));
  if (layers.topic.length) out.push(layers.topic.join(' '));
  for (const q of learnedAliases(base)) out.push(q);      /* A5 */
  return [...new Set(out.map((x) => String(x || '').trim()).filter((x) => x && x !== primary))].slice(0, 3);
}

/* retrieval_ms 只统计「BM25 + 向量 + 融合」这一段，不含后面的 brief 构造与计算，
 * 否则慢在写话上也会算成检索慢，指标就没法指路了。 */
export function topClauses(pack, query, k = 5, opts = {}) {
  const t0 = Date.now();
  try {
    return topClausesRaw(pack, query, k, opts);
  } finally {
    addMs('retrieval_ms', Date.now() - t0);
  }
}

function topClausesRaw(pack, query, k = 5, opts = {}) {
  const raw = (pack && pack.clauses) || [];
  if (!raw.length) return [];
  /* 归档/过期包直接不召回，见 packActive 注释 */
  if (!packActive(pack)) return [];
  /* B5：条款级生效窗口。包还有效但某条已写「自 xxxx 起废止」时，不该再把它当依据。 */
  const clauses = opts.withExpired ? raw : raw.filter((c) => clauseActive(c));
  if (!clauses.length) return [];

  const budget = resolveBudget(k, opts);
  /* 显式传 queries 时以传入为准（调用方要精确控制），否则先按原问单路。 */
  const explicit = (Array.isArray(opts.queries) ? opts.queries : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  /* 原问先过一遍降级链：全角符号、表情、代码片段切不出词时，退到去符号版本再检索，
     否则「C++ 能加分吗」这类问法会在分词阶段就变成空集，被误报成「规则库未收录」。 */
  const dg = degradeQuery(explicit[0] || query || '');
  const primary = dg.query || explicit[0] || String(query || '');
  const bm = safeScore(clauses, primary, pack);
  const SIDE_W = Number(process.env.NAIWA_VARIANT_WEIGHT || 0.5);
  const lists = [];
  const weights = [];
  /* 有没有向量路：只看 lists 是否比 queries 长（每路最多补一条向量结果） */
  let vecRoutes = 0;

  const queries = explicit.length ? explicit : [primary];
  queries.forEach((q, i) => {
    const w = i === 0 ? 1 : SIDE_W;
    const qq = i === 0 ? primary : q;
    lists.push(safeScore(clauses, qq, pack).slice(0, budget.recall).map(keyOf));
    weights.push(w);
    let v = null;
    try { v = vectorSearch(pack, qq, budget.recall); } catch (e) { v = null; }
    if (v && v.length) { lists.push(v.map((x) => x.clause_id)); weights.push(w); vecRoutes++; }
  });

  /* 触发式扩展：只有原问这一路，且命中信号弱 / 句子里确实并列了两件事，才追加子查询。 */
  if (!explicit.length && shouldExpand(primary, bm, budget.final)) {
    for (const q of expandQueries(String(query || ''), primary)) {
      lists.push(safeScore(clauses, q, pack).slice(0, budget.recall).map(keyOf));
      weights.push(SIDE_W);
      let v = null;
      try { v = vectorSearch(pack, q, budget.recall); } catch (e) { v = null; }
      if (v && v.length) { lists.push(v.map((x) => x.clause_id)); weights.push(SIDE_W); vecRoutes++; }
    }
  }

  /* 第一条 list 必须就是原问的 BM25（上面 bm 已经算过，复用它的顺序做兜底与精排） */
  const hasVec = vecRoutes > 0;
  const multi = lists.length > 1;
  if (process.env.NAIWA_RERANK_DEBUG === '1') {
    console.error('[retr] rule_id=' + (pack && pack.rule_id) + ' lists=' + lists.length + ' vec=' + vecRoutes + ' pool=' + RERANK_POOL);
  }

  const byId = new Map();
  for (const c of clauses) byId.set(keyOf(c), c);
  const bmScore = new Map(bm.map((c) => [keyOf(c), c.score]));

  /* B4：候选池按预算的两倍取，去重后再截到 final。
     只取 final 条再去的后果是「4 条重复、剩 1 条」，条数永远填不满。 */
  const poolSize = Math.max(budget.final * 2, budget.final + 2);
  const finish = (ordered) => {
    const cand = [...faqHits(pack, query)];
    for (const item of ordered) {
      const c = typeof item === 'string' ? byId.get(item) : item;
      if (!c) continue;
      cand.push(c);
      if (cand.length >= poolSize) break;
    }
    const { items: uniq, dropped, drops } = dedupeSimilar(cand, {
      threshold: Number(process.env.NAIWA_DEDUPE_THRESHOLD || 0.9),
      getText: (c) => [c.heading || '', c.text || ''].join(' ')
    });
    const out = uniq.slice(0, budget.final).map((c) => Object.assign({}, c, {
      /* 只独中向量的条款 BM25 分为 0，如实记 0，不伪造成正数 */
      score: bmScore.get(keyOf(c)) || 0
    }));
    /* 去重统计挂在数组上：调用方要写 trace 时能取到，不取也不影响 */
    out.dropped = dropped;
    out.drops = drops;
    out.routes = queries.length;
    return out;
  };

  /* 单路且无向量：保持原行为，走连续分数域的三闸门裁剪（可解释性最好） */
  if (!multi && !hasVec) {
    const cut = applyCutoff(bm.slice(0, budget.recall), opts.cutoff);
    return finish(cut.items);
  }

  const fused = rrfScored(lists, 60, weights).map((e) => ({ key: e.key, score: e.score }));

  /* 精排：失败或超时就保持融合顺序（rerankSync 返回 null），不影响作答。
   * 注意 fused 是 [{key, score}]，下面统一取 key 成字符串数组——
   * 之前这里留着对象数组没转，非精排分支的 byId.get(id) 全部取不到，
   * 52 条标注集体退回纯 BM25（hit@1 80.8%→76.9%），而「关掉精排反而变差」
   * 这种反常本身就该是先查代码而不是调参。 */
  let ranked = fused.map((x) => x.key);
  const rankGap = fused.length > 1 ? fused[0].score - fused[1].score : 1;
  if (RERANK_POOL > 0 && fused.length > 1 && rankGap < RERANK_GAP) {
    const poolN = Math.min(fused.length, RERANK_POOL);
    const head = fused.slice(0, poolN);
    const scores = measure('rerank_ms', () => rerankSync(queries[0], head.map((x) => docTextOf(byId.get(x.key), pack))));
    if (process.env.NAIWA_RERANK_DEBUG === '1') {
      console.error('[rerank] pool=' + poolN + ' ' + (scores ? 'ok ' + scores.slice(0, 3).map((n) => n.toFixed(2)).join('/') : 'null'));
    }
    if (scores) {
      ranked = head
        .map((x, i) => ({ key: x.key, rank: x.score, ce: scores[i] }))
        /* 档位差是 1/61，精排分差可能到 ±10，必须两级比较而不是相加。
         *
         * 默认仍是「档位优先、同档位内看精排」——双通道命中的结构性优势不能丢。
         * 打开 NAIWA_RERANK_DOMINANT 则反过来：精排分主导，档位只做同分兜底。
         * 这么设是为了实测一个问题：现在精排几乎翻不动名次，究竟是模型不行，
         * 还是被 RRF 档位锁死了。开关只影响前 poolN 名内部排序。 */
        .sort(RERANK_DOMINANT
          ? (a, b) => b.ce - a.ce || b.rank - a.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
          : (a, b) => b.rank - a.rank || b.ce - a.ce || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map((e) => e.key)
        .concat(fused.slice(poolN).map((x) => x.key));
    }
  }

  const out = finish(ranked);
  return out.length ? out : finish(bm.slice(0, budget.final));
}

/* 条款原文往往很长，关键句在中段（如 A-34 的「累计志愿服务满 80 小时」）。
   直接从头切会把它切掉，导致模型答「原文没写」。按问句相关性挑句子窗口。 */
export function clipForQuery(text, query, max = 600) {
  const s = String(text || '');
  if (s.length <= max) return s;
  /* 切词必须和检索、pickSentences 用同一套（2-gram + 专名）。
   *
   * 原来是按空格/标点切：`query.split(/[\s,，。、；;：:？?]+/)`。
   * 中文学生问句没有空格，整句会变成一个 term——「团队人数超过上限怎么算分」拿去
   * 逐句 includes 必然全 miss，于是打分器停在第一句，窗口取到的是 A-08 的开头
   * （政治思想素质…），真正写着「最高不超过 16 人」的那句反而被截掉。
   * 表现就是检索明明命中了条款，作答却说「现有资料未收录相关规则」。
   * 换成 terms() 之后同一个问句能落到「团队」「人数」「上限」上，窗口才对得准。 */
  const keys = terms(String(query || ''));
  const sentences = s.split(/(?<=[。；;])/).filter(Boolean);
  if (!sentences.length) return s.slice(0, max);
  /* 句子级 IDF：像「团队」这种在 A-08 里出现七八次的词，命中它说明不了什么；
     「上限」「人数」只出现在一两句里，命中才是真信号。
     没有这层权重时，「团队人数超过上限怎么算」会选中讲「团队按 50% 折算」那段，
     模型只看到半条规则，就把另一半自己补了——答得理直气壮但是错的。 */
  const df = new Map();
  for (const sen of sentences) for (const k of keys) if (sen.includes(k)) df.set(k, (df.get(k) || 0) + 1);
  const wOf = (k) => { const n = df.get(k) || 0; return n <= 2 ? 2.5 : (n <= 4 ? 1.6 : 1); };
  /* 主体错配降权：条款级降权管不到选句，而「命中了正确条款、却选了条款里讲另一件事的那句」
     正是事实类剩下的主要失分。两条实测过的错法：
     ① 问「团体奖怎么折算」选到「先进集体 0.5/0.3/0.2」——同一条款里两件事挨着写；
     ② 问「转专业有什么条件」选到「有下列情况之一者不得转专业」——否定句信息量大、术语多，
        反而比正面条件更容易被关键词打中。 */
  const qTuan = /团体|团队|集体项目/.test(String(query || ''));
  const qNeg = /不能|不得|不予|禁止|取消|不符合|没资格/.test(String(query || ''));
  const PENALTY = {
    subject: (sen) => (qTuan && /先进集体|先进班级|优秀班集体/.test(sen) && !/团体|团队/.test(sen) ? 0.3 : 1),
    negative: (sen) => (!qNeg && /不得|不予|不能|不再|取消资格|不具备/.test(sen) ? 0.55 : 1),
  };
  let best = 0, bestHit = -1;
  sentences.forEach((sen, i) => {
    let hit = keys.reduce((n, t) => n + (sen.includes(t) ? wOf(t) : 0), 0);
    /* 与 pickSentences 一致：同分时含数字的句子优先，条款里的关键句基本都带数字 */
    if (/\d/.test(sen)) hit += 0.25;
    hit *= PENALTY.subject(sen) * PENALTY.negative(sen);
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

/* B2：把「引用到条款」下沉到「引用到句」。
 *
 * 现状的 evidence-map 只能指到条款级，学生打开一条 300 字的条款还要自己找那句话——
 * 人工抽 20 条看定位准确率时，真正的痛点不是「没给条款」，是「给了条款但不知道看哪一句」。
 *
 * 做法：按问句词在句子里出现的密度挑最多 3 句，连句子在整个条款正文里的序号一起返回。
 * 序号是从 0 起的句索引，前端据此高亮；不返回字符偏移是因为条款会被 clip 改写，
 * 偏移在前后端之间不一致，序号不会。
 */
export function pickSentences(text, query, max = 3) {
  const raw = String(text || '');
  if (!raw) return [];
  const sentences = raw.split(/(?<=[。；;！？!?])/).map((s) => s.trim()).filter(Boolean);
  if (!sentences.length) return [{ index: 0, text: raw.slice(0, 200), hit: 0 }];
  /* 用检索同一套切词（2-gram + 专名）挑句，而不是按空格切：
   * 「挂科和志愿时长」这样的一整串在句子里当然找不到，2-gram 才能落到「挂科」「志愿」上。 */
  const keys = terms(String(query || ''));
  const scored = sentences.map((sen, index) => {
    let hit = 0;
    for (const k of keys) if (sen.includes(k)) hit++;
    /* 含数字的句子在同分时优先：条款里的关键句几乎都带数字或期限 */
    if (/\d/.test(sen)) hit += 0.25;
    return { index, text: sen, hit };
  });
  const best = scored.slice().sort((a, b) => b.hit - a.hit || a.index - b.index).slice(0, max);
  /* 一句都没命中时退回前两句——「原文没写」也要让人看见正文，不能空手 */
  const chosen = best.some((x) => x.hit >= 0.25) ? best : scored.slice(0, Math.min(2, max));
  return chosen.sort((a, b) => a.index - b.index);
}

export function toCitation(clause, pack, query) {
  const full = String(clause.text || '');
  const picked = query ? pickSentences(full, query, 3) : [];
  return {
    clause_id: clause.clause_id || '',
    heading: clause.heading || clause.article || '',
    quote: query ? clipForQuery(full, query, 600) : full.slice(0, 600),
    rule_id: (pack && pack.rule_id) || clause.rule_id || '',
    version: (pack && pack.version) || clause.version || ''
    , page:Number.isInteger(clause.page)&&clause.page>0?clause.page:null,
    title:pack?.title || '',url:clause.url || pack?.source?.url || '',
    /* 精确到句：quote 是给人读的窗口，quote_sentences 是给前端定位高亮用的 */
    quote_sentences: picked.map((x) => ({ index: x.index, text: x.text.slice(0, 220) })),
    /* 规则的时间出处：published 是这份文件进入系统的日期，effective 是原文自己标注的施行日期。
       两者都可能与「现在」不同，用户问「这规定什么时候出的」时，答的应当是前者，
       后者只能作为「原文写的是」转述，不能当成事实生效日——12 个包里有 7 个的
       effective_from 是批量导入当天写进去的。 */
    published: (pack && pack.published_at) ? String(pack.published_at).slice(0, 10) : '',
    effective: (pack && pack.effective_from) ? String(pack.effective_from).slice(0, 10) : ''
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

/* 清单型提问（「我校有哪些奖学金，分别多少钱」）的跨办法抽取。
 *
 * 为什么不能只走单包：问「有哪些」是在要一张表，任何一份办法都只覆盖自己那一项，
 * 单包检索只能召回「兼得/年限/公示」这类通用条款，模型手里一个金额都没有，
 * 于是只能回「库里没有专门条款」——2026-12-03 线上真实案例：
 * 同一句话第一次拒答，紧接着说了一句无关的话，反而把 8000/5000/七类校级奖全列出来了。
 * 两次答案互相打脸，根因不是上下文丢了，是清单问题根本没有对应路径。
 *
 * 闸门：只收奖助贷补勤工主题的包；条款必须带金额或奖励标准；
 * 每包最多 2 条；一包连一条金额都抽不到就不进清单，不拿一般规定凑行数。
 */
export function collectListing(packs, question, limit = 8) {
  const q = String(question || '');
  /* 只认「数字 + 元/万元」：加上「每人每年」「奖励标准」这种短语，
   * 「评审领导小组负责…每人每年」的条款也会被当成金额条款混进清单。 */
  const MONEY = /\d[\d,]*(?:\.\d+)?\s*(?:万元|元)/;
  const TOPIC = /奖|助|贷|补|资助|勤工/;
  const seen = new Set();
  const out = [];
  for (const p of packs || []) {
    if (!p || !Array.isArray(p.clauses) || !p.clauses.length) continue;
    const rid = p.rule_id || p.service_id;
    if (!rid || seen.has(rid)) continue;
    /* lib-* 是原始文件的副本包（云端保留给条款页用），内容与正式包重复：
     * 放进清单会出现「第一条和第三条一模一样」的重复行。 */
    if (/^lib-/.test(String(p.service_id || '')) || /^lib-/.test(String(rid))) continue;
    const mark = String(p.title || '') + ' ' + String(p.service_id || '');
    if (!TOPIC.test(mark)) continue;
    /* 问「奖学金」时不要把急助金/贷款/勤工岗混进清单：
     * 它们也有金额，但学生问的是奖，混进去会让清单看起来像「随便凑了八条」。 */
    if (/奖学金/.test(q) && !/奖学金|助学金|励志/.test(mark)) continue;
    seen.add(rid);
    let hits = [];
    try { hits = topClauses(p, q + ' 金额 标准 每人每年 奖励', 5) || []; } catch { hits = []; }
    /* 先看检索召回里有没有金额；没有就在整包里找「写死了钱」的条款。
     * 只靠检索会把「奖励对象」「基本条件」当成金额条款塞进清单——
     * 实测清单里一半是条件、一条 8000 都没有，学生当然说答错了。 */
    const rich = hits.filter((c) => MONEY.test(String(c.text || '')));
    /* 同一条办法里可能有好几段写钱：优先取「金额出现次数最多」的那段，
     * 它通常是完整的分档表（一等/二等/若干项各多少），而不是只提了一句的那条。 */
    const bucks = (c) => (String(c.text || '').match(/\d[\d,]*(?:\.\d+)?\s*(?:万元|元)/g) || []).length;
    let pick = rich.slice().sort((a, b) => bucks(b) - bucks(a)).slice(0, 2);
    if (!pick.length) {
      const pool = (p.clauses || []).filter((c) => MONEY.test(String(c.text || ''))
        && /奖|助|资助|补助|贷款|勤工/.test(String(c.text || ''))
        && /每人|每生|\/\s*人|每学年|每学年|标准|金额|资助/.test(String(c.text || '')));
      const overlap = (c) => {
        let n = 0;
        for (const w of ['奖学金', '助学金', '国家', '校级', '优秀学生', '励志', '社会', '专项']) {
          if (String(c.text || '').includes(w) && q.includes(w)) n += 1;
        }
        return n;
      };
      pick = pool.slice().sort((a, b) => overlap(b) - overlap(a)).slice(0, 2);
    }
    /* 清单只收「这一句里真的有钱」的条款：
     * 放宽到「含标准/奖励」就会把「评审领导小组由…组成」也当成金额条款，
     * 清单里一半行没有数字，学生第一眼就判答错。 */
    pick = pick.filter((c) => MONEY.test(String(c.text || '')));
    if (!pick.length) continue;
    out.push({ pack: p, clauses: pick, money: rich.length });
  }
  const score = (pack) => {
    const t = String(pack.title || '') + ' ' + String(pack.service_id || '');
    let s = 0;
    for (const w of ['奖学金', '助学金', '励志', '优秀学生', '国家', '校级', '社会', '贷款', '补助', '勤工']) {
      if (t.includes(w) && q.includes(w)) s += 1;
    }
    return s;
  };
  /* 先按「与问句主题贴不贴」排，再按有没有金额：
   * 只按金额排的话，问「奖学金」会先跳出一堆急助金档位，学生第一眼就觉得答偏了。 */
  out.sort((a, b) => (score(b.pack) - score(a.pack)) || (b.money - a.money));
  return out.slice(0, limit);
}
