/* 路由覆盖层（借鉴 Adaptive-RAG 的 intent_overlay）：
 *
 * 模型主判，覆盖层只对「模型容易判岔、但句子本身有稳定特征」的问句做强制纠偏。
 * 原来这些纠偏散在 path-runtime 里七八个 if 中，问题有三：
 *   1) 改一条要通读全段，容易互相影响；
 *   2) 没有任何命中计数，不知道哪条例外还活着、哪条早就是死代码；
 *   3) via 只写 'llm+fix'，事后看不出是哪条规则改的。
 *
 * 现在统一成一张表：每条 {id, 适用条件, 改成什么, 原因}，命中就 bump('overlay_<id>')，
 * envelope.via 记成 'overlay:<id>'。表里没有的规则一律不动模型结论。
 */
import { bump, note as noteMetric } from './metrics.js';

/* 执行顺序有讲究：先纠「问的是哪类事」，再纠「服务归属」，最后才是清单类。
   顺序一乱，后面的规则会把前面已经纠对的路径又改回去。 */
export const OVERLAYS = [
  {
    id: 'award-score',
    /* 「我拿了一等奖能加几分」：模型爱判成资格预检，其实是算分 */
    when: ({ q, env }) => env.path_id === 'eligibility_precheck'
      && /加.{0,2}分|几分|计几分/.test(q)
      && /一等奖|二等奖|三等奖|一等|二等|三等|获奖|拿了|获得|拿到/.test(q)
      && !/能不能|是否有资格|够不够|什么条件|符合什么/.test(q),
    to: 'score_calculation',
    reason: '已说明具体奖项在问加分',
    confidence: 0.8
  },
  {
    id: 'award-score-contest',
    /* 「MathorCup 团队三等奖综测加多少」：模型判成 rule_lookup 去条款库里找赛事名，
     * 条款原文根本不会写「MathorCup」，于是答「规则库里没有收录」——而认定库里有这条赛事、
     * 分值表也在包里。凡是同时给了赛事线索和奖级、又问分值的，一律走分值计算。 */
    when: ({ q, env }) => ['rule_lookup', 'eligibility_precheck', 'catalog_lookup'].includes(env.path_id)
      && /(cup|杯|竞赛|大赛|挑战赛|建模|数学应用|mathor|mcm|icm|apmcm|蓝桥|acm|美赛)/i.test(q)
      && /一等奖|二等奖|三等奖|特等奖|金奖|银奖|铜奖|国一|国二|国三|省一|省二|省三|一等|二等|三等/.test(q)
      && /加多少|加几分|几分|多少分|加分|计分|算分|分值/.test(q),
    to: 'score_calculation',
    reason: '已给出赛事与奖级并在问分值',
    confidence: 0.85
  },
  {
    id: 'grade-threshold',
    /* 「保研英语四级要多少分」被判成分值计算：规则判类只看「多少分」三个字，
     * 分不清「要求达到多少分」和「加多少分」。这类问句的对象是成绩门槛，
     * 该去条款里查，不是去加分表里算。 */
    when: ({ q, env }) => ['score_calculation', 'eligibility_precheck'].includes(env.path_id)
      && /(四级|六级|雅思|托福|toefl|gre|英语|外语|成绩|绩点|加权)/i.test(q)
      && /多少分|几分|多少|什么要求|要求/.test(q)
      && !/加多少分|加分|计分|计入|折算|分值/.test(q),
    to: 'rule_lookup',
    reason: '问的是成绩门槛不是加分',
    confidence: 0.8
  },
  {
    id: 'postgrad-vs-assessment',
    /* 「重修过了，保研算多少分」被判成分值计算，去综测加分表里找，必然找不到——
     * 保研与综测是两套算法，问句里出现保研/推免又没说综测，就不该进综测算分路径。 */
    when: ({ q, env }) => env.path_id === 'score_calculation'
      && /保研|推免/.test(q)
      && !/综测|综合测评|综合表现|奖学金/.test(q),
    to: 'rule_lookup',
    reason: '问的是保研口径不是综测加分',
    confidence: 0.78
  },
  {
    id: 'award-conflict',
    /* 「国奖和国励能同时拿吗」：问的是兼得规则，不是某个人的资格 */
    when: ({ q, env }) => env.path_id === 'eligibility_precheck'
      && /同时(拿|获得|申请|参评|兼得)|能不能同时|可以同时|兼得|冲突|互斥/.test(q)
      && /国家奖学金|国奖|国家励志|国励|校级奖学金|校奖|优秀学生奖学金|院级奖学金/.test(q),
    to: 'rule_lookup',
    reason: '问的是两项奖学金的兼得规则',
    confidence: 0.8
  },
  {
    id: 'contest-content',
    /* 「RoboMaster 是什么比赛」：问的是比什么，不是级别。只在库里唯一命中且带简介时改判 */
    when: ({ q, env, reg, askContent, explain }) => {
      if (!reg.get('catalog_lookup') || !askContent(q) || /加分|分值|几分|算多少/.test(q)) return false;
      if (!['rule_lookup', 'contest_recommendation', 'catalog_lookup'].includes(env.path_id)) return false;
      const exp = explain(q);
      return Boolean(exp && exp.item);
    },
    to: 'catalog_lookup',
    reason: '问的是赛事内容与赛制，改按赛事介绍作答',
    confidence: 0.8
  },
  {
    id: 'contest-exclude',
    /* 「不是数学建模，只是数学相关的竞赛」：按剩下的方向列清单，并剔掉被否掉的那类 */
    when: ({ q, env, reg, negM, clean, exclude, listByTopic }) => {
      if (!reg.get('catalog_lookup') || !negM || !/竞赛|比赛|赛事|大赛/.test(q)) return false;
      if (/加分|分值|几分|多少分/.test(q)) return false;
      const tp = listByTopic(clean, 12);
      return tp.items.filter((i) => !exclude || !String(i.name || '').includes(exclude)).length >= 2;
    },
    to: 'catalog_lookup',
    reason: '纠正句：排除被否掉的方向后列竞赛清单',
    confidence: 0.85
  },
  {
    id: 'contest-max-score',
    /* 「哪些竞赛加分最多」：模型爱只回 5 分/4 分，不给赛事名 */
    when: ({ q, env, reg }) => reg.get('contest_recommendation')
      && /竞赛|比赛|赛事/.test(q)
      && /加分最多|加分最高|分值最高|最加分|加分最多的/.test(q)
      && !/哪些|有什么|有没有/.test(q.replace(/加分最多|加分最高|分值最高|最加分|加分最多的/g, '')),
    to: 'contest_recommendation',
    reason: '问的是哪几项赛事加分最多，列清单',
    confidence: 0.8
  },
  {
    id: 'contest-list',
    /* 「推荐几个能加分的竞赛」：有方向词就列该类清单，没方向就按级别推荐 */
    when: ({ q, env, reg, listByTopic }) => {
      if (!/竞赛|比赛|赛事|大赛/.test(q)) return false;
      if (!/推荐|哪些|有什么|有没有|哪几|能参加|可以参加|该打|值得|适合|来几个|介绍几个/.test(q)) return false;
      if (/怎么|如何|规定|标准|流程|规则|政策|上限|比例|多少分|几分|材料/.test(q)) return false;
      return Boolean(reg.get(listByTopic(q, 12).items.length >= 2 ? 'catalog_lookup' : 'contest_recommendation'));
    },
    to: ({ listByTopic, q }) => (listByTopic(q, 12).items.length >= 2 ? 'catalog_lookup' : 'contest_recommendation'),
    reason: '按方向查竞赛库清单',
    confidence: 0.85
  },
  {
    id: 'volunteer-hours',
    /* 「志愿 30 小时能加多少分」：明确是工时基础分，走确定性分值路径 */
    when: ({ q, env, serviceId }) => /志愿/.test(q)
      && /\d+(?:\.\d+)?\s*(?:小时|工时)/.test(q)
      && /多少分|几分|算分|加分|计分|基础分|分.{0,3}多少/.test(q)
      && !/专项|表彰|十佳|救灾|见义勇为/.test(q)
      && (serviceId || env.service_id) === 'comprehensive-assessment',
    to: 'score_calculation',
    reason: '明确累计工时基础分计算',
    confidence: 0.8
  }
];

/* 依次应用，返回新 envelope 与命中的规则 id 列表（同名规则只记一次） */
export function applyOverlays(ctx) {
  let env = ctx.envelope;
  const applied = [];
  for (const rule of OVERLAYS) {
    let ok = false;
    try { ok = Boolean(rule.when(Object.assign({}, ctx, { env, q: ctx.qText }))); } catch (e) { ok = false; }
    if (!ok) continue;
    const to = typeof rule.to === 'function' ? rule.to(Object.assign({}, ctx, { q: ctx.qText })) : rule.to;
    if (!to || to === env.path_id) continue;
    env = Object.assign({}, env, {
      path_id: to,
      via: 'overlay:' + rule.id,
      reason: rule.reason,
      confidence: Math.max(Number(env.confidence) || 0, rule.confidence || 0.8)
    });
    applied.push(rule.id);
    bump('overlay_total');
    bump('overlay_' + rule.id);
    noteMetric('overlay', rule.id);
  }
  return { envelope: env, applied };
}
