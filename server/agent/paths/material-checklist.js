/* 材料清单路径：问「要交什么材料」，只从规则原文里列，不补「一般建议」。 */
import { topClauses, toCitation } from './_shared.js';
import { makeBrief } from '../brief.js';

export const meta = {
  id: 'material_checklist',
  label: '材料清单',
  description: '用户问申报某项需要提交哪些材料、表格、证明',
  examples: ['国奖要交什么材料', '保研需要准备哪些材料', '申请表在哪里下载'],
  serviceTypes: ['national', 'inspirational', 'graduate-recommendation', 'comprehensive-assessment'],
  priority: 30,
  requiredEntities: [],
  searchHints: ['材料', '申请表', '证明', '提交', '盖章'],
  tools: ['load_rule_pack', 'get_checklist'],
  maxSteps: 3,
  fallbackPath: 'rule_lookup',
  answerPrompt: '按原文列材料，一项一行；原文没写的不要补。区分「原文必交」与「建议准备」。'
};

/* 只认「完整的材料名词」。之前用「…表」结尾的贪婪匹配，会把「有突出表现者可适当放宽」抽成材料「有突出表」 */
const ITEM = /(申请(?:审批)?表|申请表|推荐信|成绩单|证明材料|获奖证书|证书复印件?|困难(?:认定)?证明|承诺书|个人申请|材料清单|学生证复印件)/g;

export async function run(ctx) {
  const pack = ctx.pack;
  const award = ctx.serviceId === 'national-scholarship' ? 'national' : ctx.serviceId === 'inspirational-scholarship' ? 'inspirational' : '';
  const structured = [];
  for (const clause of pack?.clauses || []) {
    if (award === 'national' && clause.clause_id === 'C-06') continue;
    if (award === 'inspirational' && clause.clause_id === 'C-03') continue;
    for (const item of clause.checklist || []) {
      if (!item.item || item.applies_to && item.applies_to !== award && item.applies_to !== 'both') continue;
      structured.push({ clause, item });
    }
  }
  if (structured.length) {
    const claims = structured.map(({ clause, item }) => {
      const role = /班长|班级负责人|学院.*(?:汇总|提交)/.test(item.channel || '') && !/申请学生/.test(item.channel || '') ? '班级/学院汇总' : '申请人准备';
      const condition = item.only_on_exception ? '仅走特殊/例外通道时需要' : item.format === '前置条件' ? '前置条件，不等于另交纸质证明' : role;
      return '[' + clause.clause_id + '] ' + item.item + '（' + condition + '；' + [item.format, item.channel].filter(Boolean).join('；') + '）';
    });
    return makeBrief({ path_id: meta.id, service_id: ctx.serviceId, user_question: ctx.text,
      citations: [...new Map(structured.map(({clause}) => [clause.clause_id,toCitation(clause,pack,ctx.text)])).values()],
      allowed_claims: claims, notes: '按已发布文件版本 ' + pack.version + ' 列示；缺当年通知时仅作往年参考，待当年文件确认。',
      forbidden_claims: ['不得把条件材料说成人人必交', '不得把国奖和国励两套申请表都要求同一人提交', '不得把班级汇总材料全说成学生个人必交'],
      style: '保留每项适用条件、份数和提交主体；注明依据版本。' });
  }
  /* 同 deadline：材料条款常藏在「材料与时限」标题下，按原话检索会漏，直接扫全包 */
  const clauses = ((pack && pack.clauses) || []).filter((c) => /材料|申请表|证明|提交|盖章|清单/.test([c.heading, c.text].join(' ')))
    .concat(topClauses(pack, ctx.text, 3)).filter((c, i, a) => a.findIndex((x) => x.clause_id === c.clause_id) === i);
  const items = [];
  for (const c of clauses) {
    /* 只在讲「交什么/附什么」的句子里找材料名 */
    const sentences = String(c.text || '').split(/[。；\n]/).filter((x) => /提交|材料|申请|附件|需交|应附|一并/.test(x));
    for (const sent of sentences) {
      for (const m of sent.matchAll(ITEM)) {
        const v = m[1].trim();
        if (v.length >= 3 && !items.some((x) => x.name === v)) items.push({ name: v, clause_id: c.clause_id || '' });
      }
    }
  }
  if (!items.length) {
    return makeBrief({
      path_id: 'material_checklist', service_id: ctx.serviceId, user_question: ctx.text,
      citations: clauses.slice(0, 3).map((c) => toCitation(c, pack)),
      notes: '规则原文里没有列出可直接引用的材料清单。',
      allowed_claims: ['说明原文未列清单', '建议查看当年通知附件'],
      forbidden_claims: ['不得自行编造材料项'],
      style: '说明未列清单并给核对方向，不超过 100 字'
    });
  }
  return makeBrief({
    path_id: 'material_checklist', service_id: ctx.serviceId, user_question: ctx.text,
    citations: clauses.slice(0, 4).map((c) => toCitation(c, pack)),
    allowed_claims: items.slice(0, 8).map((i) => '[' + i.clause_id + '] 原文提到' + i.name + '，是否必交须结合该句条件核对'),
    forbidden_claims: ['不得新增原文之外的材料', '不得把建议说成必交'],
    style: '一项一行列出材料，末尾注明来自哪条原文；不超过 160 字'
  });
}
