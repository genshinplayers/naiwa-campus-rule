/* 规则查询路径：问制度本身（「国奖排名要求」「保研要什么条件」），不判个人资格。
 * 产出：命中条款 + 允许表述，不给五态结论。
 */
import { topClauses, toCitation, clipForQuery } from './_shared.js';
import { resolveLevel, describeLevel } from './competition-catalog.js';
import { makeBrief } from '../brief.js';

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
  const pack = ctx.pack;
  /* 检索词必须带上 LLM1 解析出的关键词，否则「加分上限」这种说法召不回分值表 */
  const query = [ctx.text]
    .concat(Array.isArray(ctx.keywords) ? ctx.keywords : [])
    .concat([ctx.searchQuery || ''])
    .concat(ctx.expansions || [])
    .filter(Boolean).join(' ');
  let clauses = topClauses(pack, query, 5);
  /* 问上限/最高/封顶：这类问法本身不含分值表的字面，直接把含分值表的条款拉进来
     （R-09 就是「国际/全国赛：一等奖 5 分…」），否则只能答「规则没写」 */
  if (/上限|最高|最多|封顶|顶格|最大/.test(ctx.text)) {
    const table = (pack.clauses || []).filter((c) => /等奖/.test(String(c.text)) && /\d+\s*分/.test(String(c.text)));
    const seen = new Set();
    clauses = table.concat(clauses).filter((c) => {
      const k = c.clause_id || c.heading;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    }).slice(0, 5);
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
  /* 问题里点了具体赛事：直接引认定库那条，别只给通用口径 */
  const known = resolveLevel(query);
  const catalogCite = known.item
    ? [{ clause_id: '认定库-' + (known.item.no || 'NA'), heading: known.item.name, quote: '竞赛级别：' + (known.item.level_raw || known.item.level) + '（' + describeLevel(known.item) + '）' }]
    : [];
  return makeBrief({
    path_id: 'rule_lookup', service_id: ctx.serviceId, user_question: ctx.text,
    conclusion: null,
    citations: catalogCite.concat(clauses.map((c) => toCitation(c, pack, query))),
    facts: {},
    allowed_claims: (known.item ? ['认定库：' + describeLevel(known.item) + '，级别为' + (known.item.level_raw || known.item.level)] : [])
      .concat(clauses.slice(0, 5).map((c) => '依据[' + (c.clause_id || c.heading) + ']：' + clipForQuery(String(c.text || ''), query, 280))),
    forbidden_claims: ['不得把某一条要求说成整体结论', '不得判断该用户是否符合', '不得补充原文没有的条件'],
    next_question: null,
    style: /上限|最高|最多|封顶/.test(ctx.text)
      ? '问的是上限就直接说最高那档是几分、依据哪条，再把其余档列全；不要输出五态，控制在 160 字内'
      : '先回答问的那一项要求，再补 1-2 条相关条款；不要输出五态，控制在 180 字内'
  });
}
