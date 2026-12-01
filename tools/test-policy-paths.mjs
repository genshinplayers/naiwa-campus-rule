import assert from 'node:assert/strict';
import fs from 'node:fs';
import { run as materials } from '../server/agent/paths/material-checklist.js';
import { run as deadline } from '../server/agent/paths/deadline-window.js';
const bindings=JSON.parse(fs.readFileSync(new URL('../data/published-rules.json',import.meta.url),'utf8'));
for(const serviceId of ['national-scholarship','inspirational-scholarship']){
 const pack=bindings[serviceId].pack;
 const result=await materials({pack,serviceId,text:'申请需要哪些材料？'});
 const claims=result.allowed_claims.join('\n');
 assert.ok(claims.includes(serviceId==='national-scholarship'?'国家奖学金申请审批表':'国家励志奖学金申请表'));
 assert.ok(!claims.includes(serviceId==='national-scholarship'?'国家励志奖学金申请表':'国家奖学金申请审批表'));
 assert.ok(claims.includes('班级/学院汇总'));
 if(serviceId==='national-scholarship')assert.ok(claims.includes('仅走特殊/例外通道时需要'));
 const future=await deadline({pack,serviceId,text:'2028年申请截止是什么时候？'});
 assert.equal(future.citations.length,0);
 assert.ok(future.notes.includes('未找到2028'));
}
const pack=bindings['graduate-recommendation'].pack;
const d=await deadline({pack,serviceId:'graduate-recommendation',text:'推免什么时候截止？'});
assert.ok(d.notes.includes('成绩/成果取得截止'));
assert.ok(d.forbidden_claims.some(x=>x.includes('推免申请截止')));
console.log('材料适用奖项/例外/提交主体、未来日期缺口、成果截止与申请截止区分：通过');
