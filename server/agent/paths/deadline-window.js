/* 时限路径：问「什么时候截止 / 什么时候开始」。只认原文日期，不推算。 */
import { topClauses, toCitation } from './_shared.js';
import { makeBrief } from '../brief.js';

export const meta = {
  id: 'deadline_window',
  label: '时限查询',
  description: '用户问申报开始/截止时间、材料提交期限',
  examples: ['国奖什么时候截止', '保研材料什么时候交', '申请窗口开放到几号'],
  serviceTypes: ['national', 'inspirational', 'graduate-recommendation', 'comprehensive-assessment'],
  priority: 30,
  requiredEntities: [],
  searchHints: ['截止', '时间', '日期', '报送', '受理'],
  tools: ['load_rule_pack', 'get_deadline'],
  maxSteps: 3,
  fallbackPath: 'rule_lookup',
  answerPrompt: '只给原文写明的日期与口径（报送截止 ≠ 学生提交截止）；没有写就说不确定。'
};

const DATE = /(\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*日|\d{4}-\d{1,2}-\d{1,2}|[上下]半年|第[一二三四\d]+批/g;

export async function run(ctx) {
  const pack = ctx.pack;
  /* 时限条款常常挂在「材料与时限」这种标题下、正文里才有日期，
     用检索打分（要求命中用户原话的词）会把它们筛掉，所以这里直接扫全包 */
  const packClauses = (pack && pack.clauses) || [];
  const clauses = packClauses.filter((c) => c.deadline?.window || /截止|时限|时间|日期|报送|受理|办理|申请|提交/.test([c.heading, c.text].join(' ')));
  const hits = topClauses(pack, ctx.text, 3);
  const year = ctx.text.match(/(20\d{2})\s*年/)?.[1];
  const policyYears = JSON.stringify(pack?.scope || '') + ' ' + (pack?.version || '');
  if (year && !policyYears.includes(year) && !(pack?.clauses || []).some((c) => c.deadline?.window?.includes(year))) {
    return makeBrief({path_id:meta.id,service_id:ctx.serviceId,user_question:ctx.text,
      notes:'未找到'+year+'年这项申请窗口的通知。往年日期不能作为新年度截止日期。',
      allowed_claims:['未找到'+year+'年申请截止原文，请核对学院当年通知'],
      forbidden_claims:['不得将往年日期写作新年度截止时间']});
  }
  const timed = clauses.filter((c) => c.deadline?.window);
  if (timed.length) return makeBrief({path_id:meta.id,service_id:ctx.serviceId,user_question:ctx.text,
    citations:timed.map((c)=>toCitation(c,pack,ctx.text)),
    allowed_claims:timed.map((c)=>'['+c.clause_id+'] '+c.heading+'：'+c.deadline.window+'；'+(c.deadline.place || '')+'；'+(c.deadline.note || '')),
    notes:'依据已发布版本'+pack.version+'。材料报送截止、成绩/成果取得截止与学生个人申请截止不是同一事项；未明确的学生截止须另查班级通知。往年时限仅供了解流程。',
    forbidden_claims:['不得把成绩或成果取得期限说成推免申请截止','不得把班级/学院报送截止当作学生提交截止'],
    style:'分别列出时间的事项、提交主体、文件版本；不推断未写明的当前窗口。'});
  const found = [];
  for (const c of clauses) {
    const dates = [...String(c.text || '').matchAll(DATE)].map((m) => m[0]);
    if (dates.length) found.push({ clause: c, dates });
  }
  if (!found.length) {
    return makeBrief({
      path_id: 'deadline_window', service_id: ctx.serviceId, user_question: ctx.text,
      citations: clauses.slice(0, 2).concat(hits.slice(0, 1)).map((c) => toCitation(c, pack)),
      notes: '规则原文没有写明具体日期。',
      allowed_claims: ['说明原文未写明日期', '提示查看当年通知'],
      forbidden_claims: ['不得推算或编造截止日期'],
      style: '说明不确定并给核对方向，不超过 100 字'
    });
  }
  const datesAll = found.flatMap((f) => f.dates);
  return makeBrief({
    path_id: 'deadline_window', service_id: ctx.serviceId, user_question: ctx.text,
    citations: found.slice(0, 3).map((f) => toCitation(f.clause, pack)),
    allowed_claims: ['原文出现的时间：' + [...new Set(datesAll)].slice(0, 6).join('、')],
    forbidden_claims: ['不得把学校报送截止说成学生提交截止', '不得推算未写明的日期'],
    style: '先给原文时间，再说明口径差异；不超过 120 字'
  });
}
