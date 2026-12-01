import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAgent} from '../server/agent/orchestrator.js';
import {createPathRuntime} from '../server/agent/path-runtime.js';
const bindings=JSON.parse(fs.readFileSync(new URL('../data/published-rules.json',import.meta.url),'utf8'));
const states=new Map();
const memory={Rule:{serviceIds:()=>Object.keys(bindings),get:id=>bindings[id]},Session:{pendingFor:()=>[...states.values()].find(s=>s.pending_question),get:(_,id)=>states.get(id)}};
const services=Object.keys(bindings).map(id=>({id,name:id}));
const runtime=createPathRuntime({services,memory,log:{warn(){},info(){},log(){}}});
let messages=[];
async function turn(content,serviceId='graduate-recommendation'){
 messages.push({role:'user',content});
 const result=await runtime.route({messages,serviceId,user:{id:'regression'},persist:(sid,q,pid,context,history)=>states.set(sid,{service_id:sid,pending_question:q,path_id:pid,path_context:context,path_history:history})});
 messages.push({role:'assistant',content:result.reply||''});
 return result;
}
let r=await turn('推免总成绩82%和18%怎么算？');
assert.equal(r.agent.ask.subject,'academic_score');
r=await turn('90分');assert.equal(r.agent.ask.subject,'assessment_score');
r=await turn('20分');assert.equal(r.agent.calculations[0].score,77.4);
assert.equal(states.get('graduate-recommendation').pending_question,null);
states.set('stale',{service_id:'national-scholarship',path_id:'eligibility_precheck',pending_question:{subject:'college'}});
r=await turn('不对，学业成绩改为80分');assert.equal(r.agent.calculations[0].score,69.2);
states.delete('stale');
for(let score=79;score>=20;score--){
 messages=messages.slice(-11);
 r=await turn('不对，学业成绩改为'+score+'分');
 assert.equal(r.agent.calculations[0].score,Math.round((score*82+20*18)*100)/10000);
}
messages=[];
r=await turn('推免总成绩82%和18%怎么算？');
r=await turn('国家奖学金需要哪些材料？');
assert.equal(r.agent.service_id,'national-scholarship');
assert.equal(r.agent.path_id,'material_checklist');
messages=[];
r=await turn('20分');assert.notEqual(r.agent?.path_id,'recommendation_score');
messages=[];
r=await turn('综测志愿服务20小时加多少分？','comprehensive-assessment');assert.equal(r.agent.calculations[0].score,1);
r=await turn('不对，改为19小时','comprehensive-assessment');assert.equal(r.agent.calculations[0].score,0);
messages=[];r=await turn('我有30小时志愿工时，综测基础分是多少？','comprehensive-assessment');assert.equal(r.agent.calculations[0].score,1.5);
const {run:compare}=await import('../server/agent/paths/comparison.js');
const comparison=await compare({packs:Object.entries(bindings).map(([service_id,b])=>({...b.pack,service_id})),text:'综测和保研有什么区别',serviceId:'comprehensive-assessment'});
assert.ok(comparison.citations.length);
assert.ok(comparison.citations.every(c=>c.rule_id===bindings['comprehensive-assessment'].pack.rule_id || c.rule_id===bindings['graduate-recommendation'].pack.rule_id));
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'naiwa-multiturn-'));
fs.writeFileSync(path.join(dataDir,'published-rules.json'),JSON.stringify(bindings));
try{
 const agent=createAgent({root,dataDir,servicesFile:path.join(root,'services/index.json'),skillsDir:path.join(root,'skills'),legacyChat:async()=>({status:200,body:{reply:'legacy'}}),verifiedPolicyAnswer:()=>null,mode:'orchestrator',llm:null});
 const user={id:'grade-regression',role:'user',college:'航空航天学院'};
 const history=[{role:'user',content:'我是航院大三，专业排名前8%，没有挂科，没有其他奖学金，没有转专业，我能申请国奖吗？'}];
 let out=await agent.handle({messages:history,serviceId:'national-scholarship',user});
 assert.equal(out.body.agent.conclusion,'eligible');
 history.push({role:'assistant',content:out.body.reply},{role:'user',content:'不对，我是大一'});
 out=await agent.handle({messages:history,serviceId:'national-scholarship',user});
 assert.equal(out.body.agent.conclusion,'ineligible');
}finally{fs.rmSync(dataDir,{recursive:true,force:true});}
console.log('连续补分、完成后纠正、清理追问、切换事项、新对话隔离：通过');
