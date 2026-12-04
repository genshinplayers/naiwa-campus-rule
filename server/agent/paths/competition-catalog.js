/* 学业竞赛等级认定库：学院发布的《…学业竞赛等级认定库（2025年-2026年）》。
 * 作用只有一个 —— 把用户口中的赛事名对到库里的级别，别再去问「这是省级还是国家级」。
 * 库内没有的赛事一律返回 null，交回调用方按「未收录」处理，绝不猜级别。
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const FILE = path.join(ROOT, 'data/agent/catalogs/aero-competition-2026.json');

/* 级别从高到低，多处命中时用来排序 */
export const LEVEL_ORDER = ['international', 'national', 'provincial', 'regional', 'school', 'college'];

let cache = null;

export function loadCatalog() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    cache = { catalog_id: 'aero-competition-catalog-2026', count: 0, items: [] };
  }
  return cache;
}

const STOP = /[\s　,，。；;：:、·\-—_()（）【】\[\]“”"'’‘]/g;

function norm(s) {
  return String(s || '').normalize('NFKC').replace(STOP, '').toLowerCase();
}

/* 去掉「全国」「大学生」「竞赛」这类通用词后剩下的核心词，用来做弱匹配 */
const GENERIC = /(全国|中国|大学生|竞赛|大赛|比赛|挑战赛|创新创业|创新|国际|杯|第[一二三四五六七八九十\d]+届|暨)/g;

function core(s) {
  return norm(s).replace(GENERIC, '');
}

/* 最长公共子串：中文赛事名常带前后缀（「全国大学生」「（2019年及之后）」），
   包含匹配对不上，用 LCS 兜住 */
function lcs(a, b) {
  if (!a || !b) return '';
  const m = a.length, n = b.length;
  const dp = new Array(n + 1).fill(0);
  let best = 0, end = 0;
  for (let i = 1; i <= m; i++) {
    let prev = 0;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : 0;
      if (dp[j] > best) { best = dp[j]; end = j; }
      prev = tmp;
    }
  }
  return b.slice(end - best, end);
}

/* 口语简称 → 库内正式名（只补高频且不会混淆的） */
const MANUAL = [
  { test: /(^|[^a-z])cmc([^a-z]|$)/i, name: '全国大学生数学竞赛' },
  { test: /apmcm|亚太杯|亚太赛|亚太地区大学生数学建模/i, name: 'APMCM亚太地区大学生数学建模竞赛' },
  { test: /美赛|(^|[^a-z])mcm([^a-z]|$)|icm/i, name: '美国大学生数学建模竞赛' },
  { test: /蓝桥/i, name: '' },
  { test: /互联网\+|互联网大赛/, name: '中国国际大学生创新大赛' },
  /* 学生口语里的英文简称，认定库全称是「ACM-ICPC 国际大学生程序设计竞赛」之类，短词对不上 */
  { test: /(^|[^a-z])acm([^a-z]|$)|icpc|程序设计竞赛/i, name: '' },
  { test: /(^|[^a-z])apmcm([^a-z]|$)/i, name: 'APMCM亚太地区大学生数学建模竞赛' },
  { test: /挑战杯/, name: '挑战杯' },
  { test: /mathorcup|认证杯|五一数学建模/i, name: '' }
];

/* 返回 [{item, matched, exact}]，按级别从高到低 */
export function matchCompetition(text) {
  const t = norm(text);
  if (!t) return [];
  const cat = loadCatalog();
  const hits = [];
  const forced = MANUAL.find((m) => m.test.test(text));
  const forcedName = forced && forced.name ? forced.name : '';
  for (const item of cat.items) {
    const names = [item.name].concat(item.aliases || []);
    let best = '';
    for (const n of names) {
      const nn = norm(n);
      if (nn.length >= 4 && !/^[\d年及之前后]+$/.test(nn) && t.includes(nn)) { best = n; break; }
    }
    if (!best && forcedName && norm(item.name).startsWith(norm(forcedName))) best = forcedName;
    if (!best) {
      /* 弱匹配：核心词（如「机器人及人工智能」）出现在原话里，且长度够 */
      const c = core(item.name);
      if (c.length >= 4 && t.includes(c)) best = c;
    }
    if (!best) {
      /* 后缀差异用最长公共子串兜：≥5 个字，或覆盖较短一方的六成 */
      const nn = norm(item.name);
      const l = lcs(nn, t);
      /* 四个字以上的连续重合就认（「人工智能」「数学建模」都是有效线索），
         命中多条时由 resolveLevel 判是否多义，宁可多列候选也不漏 */
      if (l.length >= 4) best = l;
    }
    if (best) hits.push({ item, matched: best, exact: best === item.name, score: norm(best).length });
  }
  hits.sort((a, b) => b.score - a.score || LEVEL_ORDER.indexOf(a.item.level) - LEVEL_ORDER.indexOf(b.item.level));
  return hits;
}

/* 唯一命中才给级别；多义时返回 candidates 交调用方列选项，不猜 */
export function resolveLevel(text) {
  const hits = matchCompetition(text);
  if (!hits.length) return { level: '', item: null, candidates: [] };
  const awardYear=String(text).match(/(20\d{2})\s*年/)?.[1];
  const scoped = hits.filter(h=> {
    const before=h.item.name.match(/(20\d{2})年及之前/);
    const after=h.item.name.match(/(20\d{2})年及之后/);
    return !(awardYear && (before && Number(awardYear)>Number(before[1]) || after && Number(awardYear)<Number(after[1])));
  });
  if(awardYear && /mathor[\s-]*cup/i.test(text) && /高校数学建模/.test(text) && Number(awardYear)>2023) return {level:'',item:null,candidates:[],scopeGap:'旧赛事条目只覆盖2023年及之前，请核对证书正式名称和获奖年度。'};
  if(!scoped.length)return {level:'',item:null,candidates:[],scopeGap:'赛事年度不在检索到的条目范围内。'};
  hits.splice(0,hits.length,...scoped);
  /* 最相关的那条明显领先就直接定（「APMCM 亚太地区大学生数学建模竞赛」vs 只共有「数学建模」) */
  /* 说了库里的全称，就是它，不再看别的 */
  const exact = hits.filter((h) => h.exact);
  if (exact.length) return { level: exact[0].item.level, item: exact[0].item, candidates: exact };
  const top = hits[0];
  const second = hits[1];
  if (!second || top.score - second.score >= 3 || top.score >= second.score * 1.3) {
    return { level: top.item.level, item: top.item, candidates: hits };
  }
  /* 同分那一组级别一致（如「恩智浦」2019 前后两条、美赛口径变化），直接取 */
  const tied = hits.filter((h) => h.score === top.score);
  const tiedLevels = [...new Set(tied.map((h) => h.item.level))];
  if (tiedLevels.length === 1) return { level: tiedLevels[0], item: tied[0].item, candidates: tied };
  return { level: '', item: null, candidates: hits.slice(0, 4) };
}

/* 给 brief 用的一句话：赛事名 + 认定级别 */
export function describeLevel(item) {
  if (!item) return '';
  const map = { international: '国际级', national: '国家级', provincial: '省级', regional: '区域级', school: '校级', college: '院级' };
  return item.name + '（' + (map[item.level] || item.level_raw || '级别未注明') + '）';
}

/* ---------------------------------------------------------------
 * 校级《本科生学业竞赛项目库》—— 学院认定库之外的第二个口径。
 * 认定库决定「加分几分」，校库只说明「学校认这是几级赛事」，
 * 两者都没有时才说「不在任何库里」。
 * --------------------------------------------------------------- */
const BANK_FILE = path.join(ROOT, 'data/agent/catalogs/xmu-competition-bank-2021.json');
let bankCache = null;

export function loadBank() {
  if (bankCache) return bankCache;
  try {
    bankCache = JSON.parse(fs.readFileSync(BANK_FILE, 'utf8'));
  } catch (e) {
    bankCache = { items: [] };
  }
  return bankCache;
}

/* 三四个字母的英文缩写靠包含/LCS 都对不上，单独给别名 */
const BANK_ALIAS = [
  { test: /(^|[^a-z])acm([^a-z]|$)|icpc/i, name: 'ACM-ICPC 国际大学生程序设计竞赛' },
  { test: /蓝桥/i, name: '蓝桥杯全国软件和信息技术专业人才大赛' },
  { test: /(^|[^a-z])igem([^a-z]|$)/i, name: '国际遗传工程机器大赛（iGEM Competition）' },
  { test: /(^|[^a-z])cupt([^a-z]|$)/i, name: '中国大学生物理学术竞赛（CUPT）' }
];

export function matchBank(text) {
  const t = norm(text);
  if (!t) return [];
  const bank = loadBank();
  const hits = [];
  for (const a of BANK_ALIAS) {
    if (!a.test.test(text)) continue;
    for (const item of bank.items) {
      if (norm(item.name).includes(norm(a.name).slice(0, 6))) hits.push({ item, matched: a.name });
    }
  }
  for (const item of bank.items) {
    const n = norm(item.name);
    let best = '';
    if (t.includes(n)) best = n;
    else {
      const c = core(n);
      if (c && c.length >= 3 && t.includes(c)) best = c;
      else {
        const l = lcs(t, n);
        if (l.length >= 4 && l.length >= n.length * 0.4) best = l;
      }
    }
    if (best) hits.push({ item, matched: best });
  }
  hits.sort((a, b) => b.matched.length - a.matched.length);
  return hits;
}

export function describeBankLevel(item) {
  const map = { international: '国际级', national: '国家级' };
  return (map[item.level] || item.level) + (item.tier === 'top' ? '顶级赛事' : '赛事');
}

/* ---------------------------------------------------------------
 * 分类 / 属性 / 简介 —— 让作答层真能说清「这是个什么比赛」。
 * 认定库原本只有级别，学生问「XX 比什么」只能答「国家级」，
 * 等于没答；这里把 category（学科分类）、tags（属性标签）、
 * intro（简介）暴露出来，供路径拼回答，也供按主题列清单。
 * --------------------------------------------------------------- */
const TOPICS = [
  { test: /英语|外语|外研社|翻译|口译|写作大赛|阅读大赛|ncecs/i, label: '英语', cat: '外语', tags: ['英语'] },
  { test: /数模|数学建模|建模竞赛/i, label: '数模', cat: '数学建模', tags: ['数学建模'] },
  { test: /数学竞赛|数学类|数学相关|密码|统计建模|统计/i, label: '数理统计', cat: '', tags: ['数学', '统计', '密码'] },
  { test: /机器人|robomaster|robocon|robocup|机甲/i, label: '机器人', cat: '机器人与智能控制', tags: ['机器人'] },
  { test: /无人机|飞行器|航模|航空航天|航空|航天|空天/i, label: '航空航天', cat: '航空航天', tags: ['无人机', '飞行器'] },
  { test: /电子设计|电赛|电路|硬件|单片机|嵌入式|芯片|fpga|虚拟仪器|仪器仪表|传感器/i, label: '电子硬件', cat: '电子与嵌入式', tags: ['电子设计', '嵌入式'] },
  { test: /编程|算法|程序|软件|计算机|cod(ing)?|acm|蓝桥|大数据|人工智能|ai/i, label: '编程算法', cat: '程序设计', tags: ['程序设计', '人工智能'] },
  { test: /机械|车辆|汽车|智能车|工程训练|制图|成图|结构设计|切削|刀具/i, label: '机械结构', cat: '机械与车辆', tags: ['机械', '智能车'] },
  { test: /材料|热处理|化工|化学|冶金/i, label: '材料化工', cat: '材料与化工', tags: ['材料', '化工'] },
  { test: /能源|节能|减排|太阳能|新能源|环保|碳中和/i, label: '能源环境', cat: '能源与环境', tags: ['能源', '环保'] },
  { test: /建筑|土木|测绘|住宅|绿色建筑/i, label: '建筑土木', cat: '土木建筑与测绘', tags: ['建筑', '结构'] },
  { test: /生物|生命|医学|合成生物|igem/i, label: '生物医学', cat: '生物与医学', tags: ['生物'] },
  { test: /创业|创新创业|互联网\+|挑战杯|创青春|商业|商赛|电子商务|创客|案例/i, label: '创新创业', cat: '经管与创新创业', tags: ['创新创业'] },
  { test: /设计|三维|3d|产品|艺术|数媒|教育技术/i, label: '设计艺术', cat: '设计与艺术', tags: ['设计'] },
  { test: /自动化|plc|智能制造|电气|控制|仿真|冰壶/i, label: '自动化控制', cat: '机器人与智能控制', tags: ['自动化', '仿真'] }
];

/* 一句话领域说明，接在级别后面 */
export function describeField(item) {
  if (!item) return '';
  const tags = (item.tags || []).slice(0, 3).join('·');
  if (item.category && tags) return item.category + '（' + tags + '）';
  return item.category || tags || '';
}

/* 主题识别：问句里点到的方向，可能命中多个（「数模和英语」） */
export function detectTopics(text) {
  const t = String(text || '');
  return TOPICS.filter((x) => x.test.test(t));
}

function hitTopic(item, topic) {
  if (!item) return false;
  if (topic.cat && item.category === topic.cat) return true;
  const bag = [item.name, (item.tags || []).join(','), item.category || ''].join(' ');
  return topic.tags.some((tg) => bag.includes(tg));
}

/* 按主题列清单：只列认定库内、带级别的条目，按级别从高到低 */
export function listByTopic(text, limit = 12) {
  const topics = detectTopics(text);
  if (!topics.length) return { topics: [], items: [] };
  const cat = loadCatalog();
  const seen = new Set();
  const items = [];
  for (const item of cat.items) {
    if (!topics.some((t) => hitTopic(item, t))) continue;
    const key = startOf(item.name);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  items.sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level) || String(a.no).localeCompare(String(b.no)));
  return { topics: topics.map((t) => t.label), items: items.slice(0, limit), total: items.length };
}

/* 同一赛事的不同年份口径（「恩智浦杯（2019 年及之后）」）在清单里只留一条 */
function startOf(name) {
  return norm(name).replace(/20\d{2}.*$/, '').slice(0, 12);
}

/* 问句是不是在问「这是什么比赛 / 比什么」 */
export function asksAboutContent(text) {
  return /什么比赛|是干什么|干什么的|比什么|比的是什么|比赛内容|什么内容|怎么比|什么项目|介绍一下|介绍下|是啥|难不难|含金量|怎么样/.test(String(text || ''));
}

/* 介绍类只认强命中：名字里的核心词被问到，或连续 6 字以上重合。
   弱匹配（「创意大赛」这种尾部泛词）能帮定级时多列候选，但拿它去解释
   赛事内容会把「火星殖民创意大赛」讲成机械创新大赛，宁可说没收录。 */
function strongHit(item, t) {
  const names = [item.name].concat(item.aliases || []);
  for (const n of names) {
    const nn = norm(n);
    if (nn.length >= 4 && t.includes(nn)) return true;
    const c = core(n);
    if (c.length >= 3 && t.includes(c)) return true;
    const l = lcs(nn, t);
    if (l.length >= 6 && core(l).length >= 4) return true;
    /* 英文缩写（iGEM、APMCM、NECCS）中文写不进 core，靠缩写互认 */
    for (const w of t.match(/[a-z]{3,}/g) || []) {
      if (nn.includes(w)) return true;
    }
  }
  return false;
}

/* 唯一命中且带简介 → 交给作答层说清赛制 */
export function explainCompetition(text) {
  const hits = matchCompetition(text);
  if (!hits.length) return null;
  const t = norm(text);
  const withIntro = hits.filter((h) => h.item && h.item.intro && strongHit(h.item, t));
  if (!withIntro.length) return null;
  const top = withIntro[0];
  /* 多个不同赛事同分（「数学建模」泛问）不硬挑一个 */
  const rivals = withIntro.filter((h) => h !== top && h.score >= top.score && startOf(h.item.name) !== startOf(top.item.name));
  return { item: top.item, intro: top.item.intro, rivals: rivals.slice(0, 3).map((r) => r.item) };
}
