import { makeBrief } from '../brief.js';
import { toCitation } from './_shared.js';
export const meta={
 id:'recommendation_score',label:'推免总成绩计算',description:'按已发布学院规则计算学业成绩和考核总分的加权结果；不是竞赛单项分。',
 examples:['推免学业成绩90分，考核成绩20分，综合成绩多少？','推免总成绩82/18怎么算？'],
 serviceTypes:['graduate-recommendation'],priority:9,requiredEntities:['academic_score','assessment_score'],
 searchHints:['综合排名成绩','82%','18%'],tools:['load_rule_pack','calculate_score'],maxSteps:3,
 fallbackPath:'rule_lookup',answerPrompt:'仅照计算结果表达；区别考核总分与内部各项，不得将单项分重复加权。'
};
export async function run(ctx){
 const pack=ctx.pack, text=ctx.text;
 const clause=pack?.clauses?.find(c=>c.clause_id==='R-08'&&/82%/.test(c.text)&&/18%/.test(c.text));
 if(!clause || ctx.serviceId!=='graduate-recommendation')return makeBrief({path_id:meta.id,service_id:ctx.serviceId,user_question:text,notes:'未找到当前服务已发布的推免总成绩公式，不能计算。'});
 const base={path_id:meta.id,service_id:ctx.serviceId,user_question:text,citations:[toCitation(clause,pack)],
  allowed_claims:['综合排名成绩=学业成绩×82%+考核成绩×18%','考核总分是百分制；科研20、竞赛60、综合表现20是其内部项目，不能把已经合计的考核总分再次按20/60/20加权'],
  notes:'按已发布2025年修订办法参考计算；适用于2025—2027年推免工作，后续年度待当年文件确认。学业分须为教务认定换算后的百分制成绩，不能直接把绩点当百分制。',
  forbidden_claims:['不得把3分竞赛单项分直接当考核总分','不得把排名百分位当学业百分制分数','不得保证获得推免资格或录取']};
 const academic=[...text.matchAll(/学业(?:综合)?成绩(?:分)?\s*(?:改为|改成|为|是|[:：=])?\s*(\d+(?:\.\d+)?)\s*分/g)].at(-1);
 const assessment=[...text.matchAll(/考核(?:总分|成绩|分)(?:总分)?\s*(?:改为|改成|为|是|[:：=])?\s*(\d+(?:\.\d+)?)\s*分/g)].at(-1);
 if(!academic || !assessment)return makeBrief({...base,missing_facts:[...(!academic?['教务换算后的学业成绩（百分制）']:[]),...(!assessment?['已认定的考核总分（百分制）']:[])],next_question:{subject:!academic?'academic_score':'assessment_score',question:!academic?'教务换算后的学业成绩是多少分（百分制）？':'已认定的考核总分是多少分（百分制，不是单项竞赛分）？'}});
 const a=Number(academic[1]),b=Number(assessment[1]);
 if(a<0||a>100||b<0||b>100)return makeBrief({...base,allowed_claims:['输入分数须在0—100分范围内，请核对百分制学业分和考核总分。'],next_question:{subject:'scores',question:'请重新提供0—100分的学业成绩和考核总分。'}});
 const score=Math.round((a*82+b*18)*100)/10000;
 return makeBrief({...base,facts:{academic_score:a,assessment_score:b},calculations:[{label:'推免综合排名成绩（参考）',score,formula:a+'×82%+'+b+'×18%='+score}],allowed_claims:base.allowed_claims.concat('参考结果'+score+'分，不代表个人资格已满足')});
}
