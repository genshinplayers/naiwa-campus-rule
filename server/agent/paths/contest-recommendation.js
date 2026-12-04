/* 竞赛推荐：保研/综测该打哪些比赛。
 * 只说「库内级别最高、分值最高的是哪几项」，不评判哪个好拿奖 —— 那属于经验判断，原文没有。
 * 分值来源 R-09（推免）或 A-15（综测），推荐范围限定在认定库内，库外的不推荐（R-18）。
 */
import { makeBrief } from '../brief.js';
import { toCitation } from './_shared.js';
import { loadCatalog, matchBank, describeBankLevel, LEVEL_ORDER } from './competition-catalog.js';

export const meta = {
  id: 'contest_recommendation',
  label: '竞赛推荐',
  description: '用户问保研/综测该参加哪些比赛、哪些赛事加分高、有哪些国家级竞赛',
  examples: ['我得保研，推荐打什么比赛', '哪些竞赛加分最多', '航空航天学院有什么值得打的比赛'],
  serviceTypes: ['graduate-recommendation', 'comprehensive-assessment'],
  priority: 8,
  requiredEntities: [],
  searchHints: ['竞赛', '国家级', '推荐', '加分'],
  tools: ['load_rule_pack'],
  maxSteps: 3,
  fallbackPath: 'rule_lookup',
  answerPrompt: '只按库里级别和分值推荐，说明为什么这几项排前面，不要评价难易。'
};

/* 方向 → 赛事名关键词。用户没说方向时用「本院相关」这一组 */
const DIRS = [
  { test: /编程|代码|算法|软件|程序/, tags: ['程序设计', '软件', '计算机', '蓝桥', '嵌入式', '人工智能'], label: '偏编程算法' },
  { test: /硬件|电路|电子|嵌入式|单片机|控制/, tags: ['电子设计', '集成电路', '嵌入式', '智能汽车', '自动化', '机器人'], label: '偏硬件控制' },
  { test: /建模|数学|统计|数据分析/, tags: ['数学建模', '数学竞赛', '统计建模', '市场调查'], label: '偏数理建模' },
  { test: /机器人|robomaster|robocon|机甲/i, tags: ['机器人', '机甲'], label: '偏机器人' },
  { test: /无人机|飞行器|航模|航空|航天|空天/, tags: ['飞行器', '无人机', '航模', '航空航天'], label: '偏航空航天' }
];
const AERO = ['机器人', '飞行器', '航模', '无人机', '航空航天', '智能汽车', '电子设计', '自动化', '控制'];

/* 认定库的 level_raw 有的写「省级(2019年之前)、国际级(2019年及之后)」，推荐里不展开历史，统一简化 */
const lvlCn = (i) => (i.level === 'international' ? '国际级' : (i.level === 'national' ? '国家级' : (i.level === 'provincial' ? '省级' : '校级')));

export async function run(ctx) {
  const pack = ctx.pack;
  const text = ctx.text || '';
  const packId = String((pack && pack.rule_id) || '') + ' ' + String(ctx.serviceId || '');
  const isAssess = /comprehensive-assessment|综测/.test(packId);

  const cat = loadCatalog();
  const dir = DIRS.find((d) => d.test.test(text));
  const tags = dir ? dir.tags : AERO;
  const dirLabel = dir ? dir.label : '本院相关';

  /* 只在国家级及以上里挑：保研 5 分、综测 4 分，都是最高档。
     过时版本（2019 年之前）、研究生赛事、已停办的不进推荐。 */
  const BAD = /研究生|2019\s*年之前|2019\s*年及之前|已停办|停办/;
  const pool = (cat.items || []).filter((i) => (i.level === 'national' || i.level === 'international') && !BAD.test(i.name));
  /* 通用顶级赛事恒定占两个名额：挑战杯、互联网+、数学建模、电子设计这类各院都认 */
  const GENERIC = [/挑战杯.*课外学术/, /互联网\+/, /数学建模竞赛$|全国大学生数学建模竞赛/, /全国大学生电子设计竞赛/];
  const generic = [];
  /* 用户已经点了方向，就少放通用赛事，别让「机器人类」里混进挑战杯 */
  for (const re of (dir ? GENERIC.slice(0, 1) : GENERIC)) {
    const one = pool.find((i) => re.test(i.name) && !generic.includes(i));
    if (one) generic.push(one);
  }
  const hit = pool.filter((i) => tags.some((t) => i.name.includes(t)) && !generic.includes(i))
    .sort((a, b) => {
      /* 先看名字命中几个方向词（「机器人大赛」比「智能汽车」更像机器人赛），再按级别 */
      const ca = tags.filter((t) => a.name.includes(t)).length;
      const cb = tags.filter((t) => b.name.includes(t)).length;
      if (cb !== ca) return cb - ca;
      const lv = LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level);
      if (lv) return lv;
      return String(a.no).localeCompare(String(b.no));
    });
  const picked = generic.concat(hit.length ? hit : pool.filter((i) => !generic.includes(i))).slice(0, 6);

  const scoreOf = (lvl) => (lvl === 'international' || lvl === 'national' ? (isAssess ? 4 : 5) : (isAssess ? 1.8 : 3));
  const calc = picked.map((i) => ({
    label: i.name + '（' + lvlCn(i) + '）',
    score: scoreOf(i.level),
    formula: (isAssess ? 'A-15 学术竞赛表：国家级及以上一等奖 ' : 'R-09：国际/全国赛一等奖 ') + scoreOf(i.level) + ' 分'
  }));
  const list = picked.map((i) => i.name);

  const r09 = (pack.clauses || []).find((c) => c.clause_id === 'R-09');
  const r18 = (pack.clauses || []).find((c) => c.clause_id === 'R-18');
  const a15 = (pack.clauses || []).find((c) => c.clause_id === 'A-15');
  const cites = [];
  if (isAssess && a15) cites.push(toCitation(a15, pack, text));
  if (!isAssess && r09) cites.push(toCitation(r09, pack, text));
  if (r18) cites.push(toCitation(r18, pack, text));
  cites.push(...picked.slice(0, 4).map((i) => ({
    clause_id: '认定库-' + (i.no || 'NA'), heading: i.name,
    quote: '级别：' + lvlCn(i)
  })));

  const claims = [
    '按' + (isAssess ? '综测 A-15 学术竞赛表' : '推免 R-09') + '，' + dirLabel + '这几项在认定库里级别最高、分值最高 ——',
    picked.map((i, n) => (n + 1) + '. ' + list[n] + '（' + lvlCn(i) + '，一等奖 ' + scoreOf(i.level) + ' 分）').join(' '),
    '加分只认《学业竞赛等级认定库》，库外赛事按 R-18 不予加分',
    '个别赛事级别有过调整（如美赛 2019 年前按省级、之后按国际级），以学院当年公示为准',
    '同质化赛事累计不超过 3 项，第 3 项按 0.5 权重；校级赛事最多选 2 项',
    '推荐依据只有级别和分值，赛题难度、获奖概率原文没有写，我不做判断'
  ];

  const bankOnly = matchBank(text);
  if (bankOnly.length) claims.push('你提到的赛事若不在认定库，只能按校库级别由学院评审组认定，不计入上面的推荐');

  return makeBrief({
    path_id: 'contest_recommendation', service_id: ctx.serviceId, user_question: ctx.text,
    citations: cites, calculations: calc,
    allowed_claims: claims,
    forbidden_claims: ['不得评价哪个赛事更容易获奖', '不得推荐认定库以外的赛事作为加分来源', '不得给出获奖概率'],
    next_question: dir ? null : {
      subject: 'contest_direction',
      question: '你更偏哪个方向？我按方向再筛一遍。',
      options: [{ label: '编程算法' }, { label: '硬件控制' }, { label: '数理建模' }, { label: '航空航天' }]
    },
    style: '先列 4-5 项赛事和分值，再说 R-18 的限制，最后一句说明推荐只基于级别分值；不超过 200 字'
  });
}
