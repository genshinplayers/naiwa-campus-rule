/* Display contract: evidence availability and verification are separate facts, never a confidence score. */
const text=(v,n=600)=>String(v??'').slice(0,n);
export function cleanEvidenceMap(value){
 if(!value || typeof value!=='object')return null;
 const list=(v,n=12)=>Array.isArray(v)?v.slice(0,n):[];
 return {status:text(value.status,30),scope:{college:text(value.scope?.college,100),cohort:text(value.scope?.cohort,100),period:text(value.scope?.period,160)},
  rules:list(value.rules).map(r=>({rule_id:text(r.rule_id,100),version:text(r.version,40),title:text(r.title,200)})),
  gaps:list(value.gaps).map(x=>text(x,200)),next_step:text(value.next_step,400),reference_note:text(value.reference_note,600),
  calculations:list(value.calculations,6).map(c=>({label:text(c.label,100),score:typeof c.score==='number'&&Number.isFinite(c.score)?c.score:null,formula:text(c.formula,300)}))};
}
export function buildEvidenceMap({agent={},pack=null,notes=''}={}){
 const citations=agent.citations||[];
 const rules=new Map();
 if(pack)rules.set(pack.rule_id+'@'+pack.version,{rule_id:pack.rule_id,version:pack.version,title:pack.title});
 for(const c of citations)if(c.rule_id)rules.set(c.rule_id+'@'+c.version,{rule_id:c.rule_id,version:c.version,title:c.title|| (c.rule_id===pack?.rule_id?pack.title:'')});
 const scope=pack?.scope||{};
 const gaps=(agent.missing_facts||[]).map(x=>typeof x==='string'?x:x.label||x.subject).filter(Boolean);
 if(!citations.length)gaps.push('尚无可定位的引用条款');
 return cleanEvidenceMap({status:!citations.length?'missing_evidence':agent.verifier?.ok===false?'needs_review':'has_evidence',
  scope:{college:scope.college||'',cohort:scope.cohort||scope.grade||'',period:scope.batch||scope.batch_year||scope.policy_scope||''},rules:[...rules.values()],gaps,
  next_step:agent.ask?.question || (agent.conclusion==='manual_review'?'向学院负责老师核对适用范围及裁量条款。':gaps.length?'补充缺失事实或提供对应年度原件。':'核对原文适用范围；个人资格及最终结果仍由主管部门审核。'),
  reference_note:notes || '展示已加载文件版本，不表示已确认该版本适用于所有年度；没有当年文件时须明确按往年文件参考。',calculations:agent.calculations||[]});
}
