/* 对比路径：两个奖项/项目之间怎么选。只做规则维度对比，不做个人推荐。 */
import { topClauses, toCitation } from './_shared.js';
import { makeBrief } from '../brief.js';

export const meta = {
  id: 'comparison',
  label: '对比',
  description: '用户在同一类事项的两个项目之间做比较（如国奖与国励）',
  examples: ['国奖和国励有什么区别', '国奖和国励哪个更适合我', '综测和保研加分是一回事吗'],
  serviceTypes: ['national', 'inspirational', 'graduate-recommendation', 'comprehensive-assessment'],
  priority: 40,
  requiredEntities: [],
  searchHints: ['区别', '条件', '金额', '名额', '兼得'],
  tools: ['load_rule_pack', 'search_regulation'],
  maxSteps: 4,
  fallbackPath: 'rule_lookup',
  answerPrompt: '按维度并列对比（条件/金额/名额/兼容性），不做个人推荐，需要时提示本人情况才算得出。'
};

export async function run(ctx) {
  const packs = ctx.packs || [];
  /* 国奖与国励共用同一个规则包，不去重会把同一条款说两遍 */
  const seenRule = new Set();
  const requested=[[/国奖|国家奖学金/,'national-scholarship'],[/国励|国家励志|励志奖/,'inspirational-scholarship'],[/推免|保研/,'graduate-recommendation'],[/综测|综合测评|综合素质测评/,'comprehensive-assessment']].filter(([re])=>re.test(ctx.text)).map(([,id])=>id);
  const missing=requested.filter(id=>!packs.some(p=>p.service_id===id));
  if(requested.length<2 || missing.length)return makeBrief({path_id:meta.id,service_id:ctx.serviceId,user_question:ctx.text,
    notes:missing.length?'待补充已发布依据：'+missing.join('、'):'请明确要比较的两个事项。',forbidden_claims:['不得用其他事项规则补齐比较依据']});
  const picked = packs.filter((p) => requested.includes(p.service_id))
    .filter((p) => { const k = p.rule_id || p.title; if (seenRule.has(k)) return false; seenRule.add(k); return true; })
    .slice(0, 3);
  const blocks = [];
  const citations = [];
  for (const p of picked) {
    for (const c of topClauses(p, ctx.text, 2)) {
      blocks.push(String(p.title || p.rule_id) + '｜[' + (c.clause_id || '') + '] ' + String(c.text || '').slice(0, 120));
      citations.push(toCitation(c, p));
    }
  }
  if (blocks.length < 2) {
    return makeBrief({
      path_id: 'comparison', service_id: ctx.serviceId, user_question: ctx.text,
      citations, notes: '规则库里可对比的原文不足两条。',
      allowed_claims: ['说明可对比依据不足'], forbidden_claims: ['不得凭印象对比'],
      style: '说明依据不足并建议分别提问，不超过 100 字'
    });
  }
  return makeBrief({
    path_id: 'comparison', service_id: ctx.serviceId, user_question: ctx.text,
    citations: citations.slice(0, 5),
    allowed_claims: blocks.slice(0, 6),
    forbidden_claims: ['不得替用户下“更适合”的结论', '不得编造金额与名额'],
    style: '两三个维度并列，用小标题或分号隔开；不超过 200 字'
  });
}
