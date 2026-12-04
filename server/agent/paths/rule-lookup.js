/* 规则查询路径：问制度本身（「国奖排名要求」「保研要什么条件」），不判个人资格。
 * 产出：命中条款 + 允许表述，不给五态结论。
 */
import { topClauses, toCitation, clipForQuery, learnAliases, themeCoverage } from './_shared.js';
import { chatCompletion } from '../../llm.js';
import { resolveLevel, describeLevel } from './competition-catalog.js';
import { makeBrief } from '../brief.js';
import { relationBetween } from '../knowledge/store.js';

export const meta = {
  id: 'rule_lookup',
  label: '规则查询',
  description: '用户问制度本身的要求、标准、条件、流程，不涉及自己的情况',
  examples: ['国家奖学金的排名要求是什么', '保研有哪些条件', '综测怎么算的', '挂科对评奖有影响吗'],
  serviceTypes: ['national', 'inspirational', 'graduate-recommendation', 'comprehensive-assessment'],
  priority: 20,
  requiredEntities: [],
  searchHints: ['制度名称', '条件', '标准', '排名', '绩点', '流程'],
  tools: ['search_regulation', 'load_rule_pack'],
  maxSteps: 4,
  fallbackPath: 'out_of_scope',
  answerPrompt: '只解释规则本身：先给关键要求，再列原文依据。不要输出“符合/不符合”五态，不要索要用户的个人情况。'
};

export async function run(ctx) {
  /* 清单型问题（「我校有哪些奖学金，分别多少钱」）单独一条出口：
   * 它要的是一张跨办法的表，不是某一份办法里的某一项要求。
   * 走单包检索只会召回「兼得/公示」这类通用条款，模型手里没有金额，只能回「库里没有」；
   * 而学生换个说法再问一次，跨包检索又碰巧给出了金额——同一会话两个答案互相打脸。
   * listHits 由运行期用 collectListing 在全部已发布包里抽好，这里只负责排版。 */
  if (Array.isArray(ctx.listHits) && ctx.listHits.length >= 2) {
    const lb = listingBrief(ctx);
    if (lb) return lb;
  }
  const pack = ctx.pack;
  /* 检索词必须带上 LLM1 解析出的关键词，否则「加分上限」这种说法召不回分值表 */
  const query = [ctx.text]
    .concat(Array.isArray(ctx.keywords) ? ctx.keywords : [])
    .concat([ctx.searchQuery || ''])
    .concat(ctx.expansions || [])
    .filter(Boolean).join(' ');
  let clauses = topClauses(pack, query, 5);
  /* auto-patch[competition_grade_verification]：reorder 保研/加分/竞赛/一等奖（模板生成，非手写） */
  if (new RegExp("保研|加分|竞赛|一等奖").test(String(ctx.text))) {
    const __at = clauses.findIndex((c) => new RegExp("认定库|等级公示|竞赛等级").test(String(c.heading || '') + String(c.text || '')));
    if (__at > 0) clauses = [clauses[__at]].concat(clauses.slice(0, __at), clauses.slice(__at + 1));
  }
  /* auto-patch[research_score_cap_priority]：reorder 保研/科研分/上限（模板生成，非手写） */
  if (new RegExp("保研|科研分|上限").test(String(ctx.text))) {
    const __at = clauses.findIndex((c) => new RegExp("科研分上限|科研加分").test(String(c.heading || '') + String(c.text || '')));
    if (__at > 0) clauses = [clauses[__at]].concat(clauses.slice(0, __at), clauses.slice(__at + 1));
  }
  /* auto-patch[research_score_cap_priority]：demote 保研/科研分/上限（模板生成，非手写） */
  if (new RegExp("保研|科研分|上限").test(String(ctx.text))) {
    clauses = clauses.slice().sort((x, y) => (new RegExp("学业竞赛|竞赛分值").test(String(y.heading || '') + String(y.text || '')) ? -1 : 0) - (new RegExp("学业竞赛|竞赛分值").test(String(x.heading || '') + String(x.text || '')) ? -1 : 0));
  }
  /* 问句里的实词（科研/竞赛/专利…）：后面挑「上限是多少」的条款要用它排序，
     同一份办法里「满分」会出现好几次，不排序就会把总成绩 100 分当成科研分上限。 */
  const topicWords = String(ctx.text).match(/科研|竞赛|专利|论文|软著|成绩|综测|学业|发表|获奖/g) || [];
  const topical = (c) => topicWords.reduce((n, w) => n + (String(c.heading || '').indexOf(w) >= 0 ? 2 : 0) + (String(c.text || '').indexOf(w) >= 0 ? 1 : 0), 0);
  /* 问上限/最高/封顶：这类问法本身不含分值表的字面，直接把含分值表的条款拉进来
     （R-09 就是「国际/全国赛：一等奖 5 分…」），否则只能答「规则没写」 */
  if (/上限|最高|最多|封顶|顶格|最大/.test(ctx.text)) {
    /* 除了「分值表」，还要把写死总分口径的条款（「占考核成绩 20%（满分 20 分）」）拉到最前。
       否则问「科研分最高多少」只拿到 R-14 的「专利累计上限 10 分」，答案就变成 10 分——错得还挺像真的。 */
    /* 同一份办法里「满分」会出现好几次：总成绩满分 100、科研分满分 20、专利上限 10。
       按问句里的实词给候选排个序（标题命中权重更高），问科研就排到科研那条前面。 */
    const capTotal = (pack.clauses || []).filter((c) => /满分\s*\d+\s*分|占考核成绩\s*\d+\s*%/.test(String(c.text)))
      .slice().sort((a, b) => topical(b) - topical(a));
    const table = (pack.clauses || []).filter((c) => /等奖/.test(String(c.text)) && /\d+\s*分/.test(String(c.text)));
    /* 问句点名的项（专利/科研/竞赛）对应条款要保证进候选，否则被「满分」类条款挤出前 5 就抽不到 */
    const topicalClauses = (pack.clauses || []).filter((c) => topical(c) >= 2).slice().sort((a, b) => topical(b) - topical(a));
    const seen = new Set();
    clauses = topicalClauses.concat(capTotal).concat(table).concat(clauses).filter((c) => {
      const k = c.clause_id || c.heading;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    }).slice(0, 5);
  }
  /* 「最多/上限/最高」这类问题，光给条款会得到「把 R-09/R-12/R-13 整段堆一遍」的回答
     （线上真实反馈：「保研最高能加多少科研分」被学生标成答非所问）。
     条款里有「满分 20 分」这种明写的上限，就在 brief 里先把这句结论立起来，
     让 composer 有结论可写，而不是只能转述原文。抽不到就仍然留空，不许编。 */
  /* 上限结论：抽不到就留空，宁可不说也不编（与 research-score 的上限分支互为双保险） */
  let capConc = null;
  if (/上限|最高|最多|封顶|顶格|最大/.test(ctx.text)) {
    /* 两遍扫：先找「满分 X 分」这种总分口径（R-13 的「占考核成绩 20%（满分 20 分）」），
       找不到才退回「上限 X 分」的分项口径（R-14 专利上限 10 分）。
       只扫一遍会按检索排名先后抽，容易把「专利累计 10 分」当成「科研分最高 10 分」——那是错的。 */
    const pats = [
      /(?:满分|占总?成绩|占考核成绩[^，。；]{0,8})[^，。；]{0,6}?\s*(\d+(?:\.\d+)?)\s*分/,
      /(?:满分)[^，。；]{0,4}?\s*(\d+(?:\.\d+)?)\s*分/,
      /(?:上限|最高|最多|不超过)\s*(?:为|是|可达)?\s*(\d+(?:\.\d+)?)\s*分/
    ];
    /* 不是「谁先命中用谁」，而是「谁跟问句最贴用谁」：
       问科研分要比 R-13（科研，满分 20）胜过 R-08（总成绩满分 100）；
       问专利上限要比 R-14（专利累计上限 10）胜过 R-13。 */
    const cands = [];
    for (const c of clauses) {
      const t = String(c.text || '');
      /* 问句点了具体项（专利/科研/竞赛）时，条款跟这项一点不沾就不许拿来当结论——
         否则「专利上限多少」会被总成绩「满分 100 分」抢答。宁可空着，不编。 */
      if (topicWords.length && topical(c) === 0) continue;
      /* 总成绩构成那条（「满分 100 分由科研 20%…组成」）只在问总分时才配当上限结论 */
      if (/满分\s*100\s*分/.test(t) && !/总分|综合成绩|考核成绩|满分/.test(String(ctx.text))) continue;
      for (let i = 0; i < pats.length; i += 1) {
        const hit = t.match(pats[i]);
        if (hit) { cands.push({ c, hit, s: topical(c) * 3 + (pats.length - i) }); break; }
      }
    }
    cands.sort((x, y) => y.s - x.s);
    const m = cands.length ? cands[0].hit : null;
    if (m) {
      const c = cands[0].c;
      const t = String(c.text || '');
      const seg = t.split(/[。；]/).filter((x) => x.indexOf(m[0]) >= 0)[0] || m[0];
      const cid = c.clause_id || c.heading || '';
      /* 直接把数摆第一：学生问「最高多少」，第一句就该是「最多 20 分」，后面才是出处 */
      capConc = '最多 ' + m[1] + ' 分' + (cid ? '（' + cid + '）' : '') + '：' + seg.trim().replace(/^[，、\s]+/, '');
    }
  }

  if (!clauses.length) {
    return makeBrief({
      path_id: 'rule_lookup', service_id: ctx.serviceId, user_question: ctx.text,
      conclusion: null, citations: [], missing_facts: [],
      notes: '规则库里没有检索到与这条问题匹配的条款。',
      allowed_claims: ['说明当前资料库未收录该问题对应的原文'],
      forbidden_claims: ['不得凭空给出条件、分数线或比例'],
      next_question: null, style: '先说明没有找到依据，再建议核对部门，不超过 120 字'
    });
  }
  /* A4：关系型提问（「国奖和国励能同时拿吗」）的答案不在任何一条条款里，在两条之间。
   * 这类问题的检索结果往往给出一堆「各自的条件」，学生看完还是不知道能不能兼得。
   * 所以先查关系表：命中就把原句证据单独拿出来，作为「可以说的内容」的第一条。 */
  /* A5：答案没检索到时，后台问一次模型「这句话还可能怎么说」，学到的别名下次生效。
   * 不 await——它只影响下一次请求，等它会把这次回答拖慢一两秒，得不偿失。 */
  if (clauses.length < 2) learnAliases(ctx.text, aliasLearner);
  const rel = relationBrief(ctx.text);
  /* 问题里点了具体赛事：直接引认定库那条，别只给通用口径 */
  const contestish = /竞赛|比赛|大赛|挑战赛|赛事|杯赛|获奖|加分|级别/.test(String(ctx.text || ''));
  const known = contestish ? resolveLevel(query) : { item: null, candidates: [] };
  const catalogCite = known.item
    ? [{ clause_id: '认定库-' + (known.item.no || 'NA'), heading: known.item.name, quote: '竞赛级别：' + (known.item.level_raw || known.item.level) + '（' + describeLevel(known.item) + '）' }]
    : [];
  /* 覆盖率太低说明问的主题包里没有（超纲题）：不能当成「查到并回答了」，
     要在回答里说清「这是主题最接近的一条，不是直接对应条款」。不做拦截，只做提示。 */
  /* 覆盖率要按「整包」算，不是按召回的那 5 条算：
     问的是「包里有没有这个主题」，召回集本身就是同主题的邻居，拿它当分母永远不低。
     阈值 0.10 是 66 题实测出来的：0.10 触发 8 条（7 条是超纲题、1 条误伤），
     0.15 会触发 14 条（4 条误伤正常题）。 */
  /* 覆盖率按「本轮问句 + 上一轮原话」算：指代句单看只有几个虚词，
   * 不补上一轮会把一份正常回答判成「超纲」，然后挂一串不相干的官网通知。 */
  const covText = [String(ctx.text || ''), String(ctx.referContext || '')].filter(Boolean).join(' ');
  const cov = themeCoverage(covText, pack.clauses || clauses);
  const covMin = Number(process.env.NAIWA_THEME_COVER_MIN || 0.1);
  const thin = cov < covMin;
  /* 跨办法兜底命中时，必须让模型先说清「这项没有专门办法、依据来自哪份文件」——
     学生看到一条「第八条：志愿服务满 20 小时」却不知道它出自综测细则，会误以为是通用规定。 */
  const notes = [];
  if (ctx.crossPack) {
    const src = String(pack && pack.title || '').slice(0, 40);
    const cid = (ctx.crossPack.clause && (ctx.crossPack.clause.clause_id || ctx.crossPack.clause.article)) || '';
    notes.push('「' + String(ctx.text || '').slice(0, 20) + '」这件事没有单独发布的办法，下面的依据来自《' + src + '》' + (cid ? ' ' + cid : '') + '。回答开头必须先说明这一点（不要直接当成本事项的规定往外讲）。');
  }
  if (thin) notes.push('资料库里没有与这个问题直接对应的条款（主题覆盖率 ' + cov.toFixed(2) + '），下面的依据只是主题最接近的一条。回答时必须说明「这只能作参考、具体以学院或主管部门答复为准」，不得当成该问题的标准答案。');
  return makeBrief({
    path_id: 'rule_lookup', service_id: ctx.serviceId, user_question: ctx.text,
    conclusion: capConc,
    notes: notes.join(' '),
    citations: (relCitation(ctx.text, pack) || []).concat(catalogCite).concat(clauses.map((c) => toCitation(c, pack, query))),
    facts: {},
    allowed_claims: (capConc ? ['上限结论：' + capConc] : []).concat(rel ? [rel] : []).concat(known.item ? ['认定库：' + describeLevel(known.item) + '，级别为' + (known.item.level_raw || known.item.level)] : [])
      .concat(clauses.slice(0, 5).map((c) => '依据[' + (c.clause_id || c.heading) + ']：' + clipForQuery(String(c.text || ''), query, 280))),
    forbidden_claims: ['不得把某一条要求说成整体结论', '不得判断该用户是否符合', '不得补充原文没有的条件'],
    next_question: null,
    style: /上限|最高|最多|封顶/.test(ctx.text)
      ? '问的是上限就直接说最高那档是几分、依据哪条，再把其余档列全；不要输出五态，控制在 160 字内'
      : '先回答问的那一项要求，再补 1-2 条相关条款；不要输出五态，控制在 180 字内'
  });
}


/* 常见事项对：从用户问句里认出「同时提到哪两个事项」。
 * 只认这五对高频，不做开放式实体识别——关系表本身也只有这几类，
 * 认错了反而会把一条无关的兼得规则塞进答案。 */
const REL_PAIRS = [
  { a: 'national-scholarship', b: 'inspirational-scholarship', re: /国奖|国家奖学金/, re2: /国励|国家励志/ },
  { a: 'national-scholarship', b: 'excellent-student-scholarship', re: /国奖|国家奖学金/, re2: /优秀学生奖学金|校奖|校级奖/ },
  { a: 'inspirational-scholarship', b: 'excellent-student-scholarship', re: /国励|国家励志/, re2: /优秀学生奖学金|校奖|校级奖/ },
  { a: 'scholarship', b: 'inspirational-scholarship', re: /奖学金/, re2: /国励|国家励志/ }
];

function detectPair(text) {
  const t = String(text || '');
  /* 必须先有「兼得 / 同时 / 冲突 / 影响」这类关系词，否则只是提了两个奖，不是问关系 */
  if (!/兼得|同时|一起拿|都拿|冲突|影响|排他|只能一个/.test(t)) return null;
  for (const p of REL_PAIRS) if (p.re.test(t) && p.re2.test(t)) return [p.a, p.b];
  return null;
}

function relationBrief(text) {
  const pair = detectPair(text);
  if (!pair) return '';
  const r = relationBetween(pair[0], pair[1]);
  if (!r || !r.evidence) return '';
  const label = r.type === 'exclusive' ? '不得兼得' : r.type === 'alternative' ? '可以同时获得' : '有前置条件';
  return '关系：这两项' + label + '（依据原文：「' + r.evidence + '」[' + r.rule_id + ' ' + r.clause_id + ']）';
}

function relCitation(text, pack) {
  const pair = detectPair(text);
  if (!pair) return null;
  const r = relationBetween(pair[0], pair[1]);
  if (!r || !r.evidence) return null;
  return [{
    clause_id: r.clause_id || '关系',
    heading: '两项事项的关系（' + (r.type === 'exclusive' ? '互斥' : r.type === 'alternative' ? '可兼得' : '前置') + '）',
    quote: r.evidence,
    rule_id: r.rule_id || '',
    version: r.version || '',
    title: (pack && pack.title) || '',
    /* 关系证据来自另一份文件时，标明它不是当前细则的条款，避免学生点开对不上 */
    note: r.rule_id && pack && r.rule_id !== pack.rule_id ? '出自《' + r.rule_id + '》' : ''
  }];
}


/* 反查别名的模型调用：只要同义问法，不要解释。
 * 上限 4 条、每条 24 字，是为了让学到的东西一定能塞进检索词而不把原问摊薄。 */
async function aliasLearner(question) {
  const out = await chatCompletion({
    messages: [
      { role: 'system', content: '你是检索增强助手。给出同一问题的其他中文问法，只输出 JSON 字符串数组，最多 4 条，每条不超过 20 字，不要解释。' },
      { role: 'user', content: String(question || '').slice(0, 100) }
    ],
    temperature: 0.4,
    max_tokens: 120
  });
  const raw = String((out && out.content) || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const arr = JSON.parse(raw);
  return Array.isArray(arr) ? arr : [];
}

/* 清单型 brief：一张跨办法的金额表。
 * 只输出「条款里确实写了金额」的行，抽不到就不列——清单最容易被编，
 * 少一行是可接受的，多一行假数字会让整份清单失去信任。 */
function moneySentences(text, k = 2) {
  const sents = String(text || '').split(/[。；\n]/).map((x) => x.trim()).filter(Boolean);
  const money = sents.filter((x) => /(\d[\d,]*)\s*(?:元|万元)|每人每年|\d+\s*元\s*\/\s*[人学年]/.test(x));
  return (money.length ? money : sents).slice(0, k).join('；');
}

function listingBrief(ctx) {
  const rows = (ctx.listHits || []).filter((r) => r && r.pack && Array.isArray(r.clauses) && r.clauses.length);
  const citations = [];
  const claims = [];
  const usedPack = new Set();
  for (const r of rows) {
    for (const c of r.clauses) {
      if (citations.length >= 10) break;
      const cit = toCitation(c, r.pack, ctx.text);
      cit.quote = moneySentences(c.text, 7).slice(0, 420) || String(c.text || '').slice(0, 200);
      cit.quote_sentences = [];
      citations.push(cit);
      claims.push('《' + String(r.pack.title || '').slice(0, 28) + '》' + (c.clause_id || '') + '：' + cit.quote.slice(0, 180));
    }
    usedPack.add(String(r.pack.rule_id || r.pack.service_id || ''));
    if (citations.length >= 10) break;
  }
  if (!citations.length) return null;
  return makeBrief({
    path_id: 'rule_lookup', service_id: ctx.serviceId, user_question: ctx.text,
    /* 结论只说「有哪几条依据」，不替学校下「一共就这些」的判断：
     * 库里没有的项目确实存在（港澳台侨奖学金正文是图片），说「全部」就会误导。 */
    conclusion: '资料库里能查到金额依据的奖助项目共 ' + usedPack.size + ' 项，逐项列在下面，每项后面是出处编号；库里没有金额依据的项目不在其中。',
    citations,
    facts: {},
    notes: '这是跨办法汇总的清单，每一行都来自不同文件，回答里必须逐行标出处，不得把各文件的数字混成一个总数。',
    allowed_claims: claims,
    forbidden_claims: [
      '不得补写清单里没有的金额、名额、比例或条件',
      '不得把某一项的要求套到另一项上',
      '不得把不同文件的金额相加成一个总数'
    ],
    next_question: null,
    list_mode: true,
    style: '清单型问题：按项目分行列出「项目名或档位 — 金额 — 依据编号」，可以列 6-8 行，本条覆盖通用行数上限；库里没写金额的项目不要编，直接不列'
  });
}
