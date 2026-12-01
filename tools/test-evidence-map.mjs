import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildEvidenceMap} from '../server/agent/evidence-map.js';
import {createConversations} from '../server/agent/conversations.js';
import {makeBrief} from '../server/agent/brief.js';
const pack={rule_id:'r',version:'2025',title:'实施办法',scope:{college:'航空航天学院',batch:'2025—2027'}};
const cite={rule_id:'r',version:'2025',clause_id:'R-08',quote:'综合成绩按82%和18%计算',page:3,url:'https://example.edu/policy'};
const map=buildEvidenceMap({agent:{citations:[cite],missing_facts:['grade_year'],ask:{question:'你是几年级？'},calculations:[{label:'综合成绩',score:77.4,formula:'90×82%+20×18%=77.4'}]},pack});
assert.equal(map.scope.college,'航空航天学院');assert.equal(map.scope.period,'2025—2027');
assert.equal(map.next_step,'你是几年级？');assert.equal(map.calculations[0].score,77.4);
assert.equal(buildEvidenceMap().status,'missing_evidence');
assert.equal(makeBrief({citations:[cite]}).citations[0].page,3);
assert.equal(makeBrief({citations:[{...cite,page:undefined}]}).citations[0].page,null);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naiwa-evidence-'));
try{
 const store=createConversations({dataDir:dir,readJson:(file,fallback)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return fallback;}}});
 const conv=store.create('u',{title:'test'});
 // API method contract tested by the existing conversation suite.
 const updated=store.save('u',conv.id,{messages:[{role:'assistant',content:'参考结果77.4分',agent:{citations:[cite],evidence_map:map}}]});
 const saved=store.get('u',conv.id).messages[0].agent;
 assert.equal(saved.evidence_map.calculations[0].score,77.4);assert.equal(saved.citations[0].page,3);assert.equal(saved.citations[0].version,'2025');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
await import('./test-agent-client.mjs');
const bubble=document.createElement('div');
NW.appendAgentTrace(bubble,NW.compactAgent({citations:[cite],evidence_map:map}),null);
assert.match(bubble.textContent,/2025—2027/);assert.match(bubble.textContent,/77.4/);assert.match(bubble.textContent,/PDF第3页/);assert.match(bubble.textContent,/你是几年级/);
assert.equal(bubble.find('agent-evidence-map')[0].children.filter(x=>x.tagName==='A').length,1);
const unsafe=document.createElement('div');NW.appendAgentTrace(unsafe,{citations:[{...cite,url:'javascript:alert(1)',page:null}],evidence_map:map},null);
assert.match(unsafe.textContent,/页码未提供/);assert.equal(unsafe.find('agent-evidence-map')[0].children.filter(x=>x.tagName==='A').length,0);
console.log('证据地图：范围/来源页码/公式/缺口/下一步/历史恢复/不安全链接过滤，通过');

