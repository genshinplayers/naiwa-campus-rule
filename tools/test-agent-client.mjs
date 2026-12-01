/* 前端 Agent 呈现层（assets/js/agent-client.js）结构测试：极简 DOM 垫片，无浏览器依赖。
 * 断言：只用 textContent / createElement；步骤条 6 段；执行记录含规则版本、步骤、引用、缺失事实、复核；追问选项可点击回传。
 */
import assert from 'node:assert/strict';

class El {
  /* dataset 必须给：产品代码用 dataset.reason 记反馈原因是合法 DOM 用法，
     桩里缺了它就会在 appendFeedbackBar 崩掉，看起来像产品 bug */
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.className = ''; this._text = ''; this.listeners = {}; this.disabled = false; this.dataset = {}; this.hidden = false; }
  set className(v) { this._cls = v; } get className() { return this._cls; }
  setAttribute(k, v) { this.attrs[k] = v; }
  appendChild(c) { this.children.push(c); c.parent = this; return c; }
  set textContent(v) { this._text = String(v); this.children = []; } get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(v) { throw new Error('agent-client 不得使用 innerHTML'); }
  get classList() { const self = this; const list = () => (self._cls || '').split(/\s+/).filter(Boolean); return {
    add: (...c) => { const l = list(); for (const x of c) if (!l.includes(x)) l.push(x); self._cls = l.join(' '); },
    remove: (...c) => { self._cls = list().filter((x) => !c.includes(x)).join(' '); },
    contains: (x) => list().includes(x),
    toggle: (x, f) => { const has = list().includes(x); const want = f === undefined ? !has : f; if (want && !has) this.add(x); if (!want && has) this.remove(x); return want; }
  }; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn(); }
  querySelectorAll(sel) { const out = []; const walk = (e) => { for (const c of e.children) { if (sel === 'button' && c.tagName === 'BUTTON') out.push(c); walk(c); } }; walk(this); return out; }
  find(cls) { const out = []; const walk = (e) => { if ((e._cls || '').split(/\s+/).includes(cls)) out.push(e); for (const c of e.children) walk(c); }; walk(this); return out; }
}
globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => { const e = new El('#text'); e.textContent = t; return e; } };
globalThis.window = globalThis;
await import('../assets/js/agent-client.js');
const NW = globalThis.NW;

const agent = {
  conclusion: 'need_info', exception_applied: false, trace_id: 'tr_20261130_abcdef12',
  rule: { rule_id: 'xmu-national-scholarship-2026', version: '2026.2', title: '2026 年下半年国家奖学金、国家励志奖学金' },
  citations: [{ clause_id: 'C-03', article: '四、注意事项 2', heading: '国家奖学金排名', quote: '国家奖学金申请者成绩排名应位于同年级本专业前 10%' }],
  missing_facts: ['has_exceptional_evidence'],
  steps: [
    { tool: 'route_service', label: '识别事项', stage: 'route', status: 'ok', summary: 'eligibility → national-scholarship' },
    { tool: 'search_regulation', label: '检索规则', stage: 'retrieve', status: 'ok', summary: '命中 7 条' },
    { tool: 'load_rule_pack', label: '读取条件', stage: 'load', status: 'ok', summary: 'v2026.2' },
    { tool: 'extract_facts', label: '核对事实', stage: 'facts', status: 'ok', summary: '提取 5 项' },
    { tool: 'evaluate_conditions', label: '核对事实', stage: 'facts', status: 'ok', summary: 'need_info' },
    { tool: 'ask_user', label: '追问', stage: 'answer', status: 'ok', summary: '追问 has_exceptional_evidence' },
    { tool: 'save_trace', label: '保存记录', stage: 'answer', status: 'ok', summary: '已保存' }
  ],
  ask: { subject: 'has_exceptional_evidence', question: '你排名在前 10%–30% 之间，是否有突出表现证明？', options: [{ label: '我有突出表现证明', value: true }, { label: '没有突出表现证明', value: false }, { label: '不清楚', value: null }] },
  verifier: { ok: true, issues: [] }
};
const compact = NW.compactAgent(agent);
assert.equal(compact.trace_id, agent.trace_id); assert.equal(compact.steps.length, 7); assert.ok(!('deadline' in compact));

const bubble = new El('div');
let answered = null;
NW.appendAgentTrace(bubble, compact, (label) => { answered = label; });
const bar = bubble.find('agent-steps')[0];
assert.equal(bar.find('agent-step').length, 6, '步骤条 6 段');
assert.deepEqual(bar.find('agent-step').map((e) => (e._cls.match(/is-\w+/) || [])[0]), ['is-done', 'is-done', 'is-done', 'is-done', 'is-done', 'is-ask']);
assert.match(bar.find('agent-step-conclusion')[0].textContent, /待补充信息/);
const trace = bubble.find('agent-trace')[0];
const text = trace.textContent;
assert.match(text, /v2026\.2 · xmu-national-scholarship-2026/); assert.match(text, /\[C-03\]/); assert.match(text, /突出表现证明/); assert.match(text, /本次自动检查通过/);
assert.ok(!text.includes('保存记录'), 'save_trace 不展示');
const options = bubble.find('agent-ask-option');
assert.equal(options.length, 3);
options[0].click();
assert.equal(answered, '我有突出表现证明');
assert.ok(options.every((b) => b.disabled), '点击后选项禁用，避免重复提交');

/* eligible + 复核未通过 */
const b2 = new El('div');
NW.appendAgentTrace(b2, NW.compactAgent({ ...agent, conclusion: 'manual_review', ask: null, verifier: { ok: false, issues: ['NUMBER_UNGROUNDED'] }, missing_facts: [] }), null);
assert.match(b2.find('agent-step-conclusion')[0].textContent, /需人工确认/);
assert.equal(b2.find('agent-step').filter((e) => /is-warn/.test(e._cls)).length, 1, '复核失败标记');
assert.match(b2.textContent, /存在问题：NUMBER_UNGROUNDED/);
assert.equal(b2.find('agent-ask').length, 0, '无追问时不渲染选项');
console.log('agent-client：步骤条 / 执行记录 / 追问选项 / 复核状态 渲染通过，未使用 innerHTML');

/* 执行树：按步骤渲染节点（不含 save_trace），摘要与耗时可见 */
const bubble2 = new El('div');
NW.appendAgentTrace(bubble2, Object.assign({}, compact, { steps: compact.steps.concat([{ tool: 'audit_verdict', label: '第二路复核', stage: 'verify', status: 'ok', summary: '第二路模型同意', latency_ms: 1200 }]) }), null);
const tree = bubble2.find('agent-tree')[0];
const nodes = tree.children.filter((c) => c.tagName === 'LI');
assert.equal(nodes.length, 7, '执行树节点数 = 步骤数 - save_trace + 复核');
assert.ok(nodes.every((n) => /is-(done|skipped)/.test(n._cls)), '历史消息里节点都是终态');
assert.match(tree.textContent, /第二路模型同意/); assert.match(tree.textContent, /1\.2 s/);
/* 折叠执行记录：历史答案旁挂出可折叠栏，点一下收起，再点展开并重播点亮过程 */
const logBar = bubble2.find('agent-log');
assert.equal(logBar.length, 1, '答案旁必须有可折叠执行记录');
const logHead = bubble2.find('agent-log-head')[0];
assert.ok(logHead && /执行记录/.test(logHead.textContent) && /重播/.test(logHead.textContent), '折叠栏文案');
const logBody = bubble2.find('agent-log-body')[0];
assert.ok(logBody && logBody.find('agent-tree').length === 1, '初始展开态渲染执行树');
NW.LIVE_PACE_MS = 0;
logHead.click();
assert.equal(logBody.hidden, true, '点一下收起');
assert.ok(/is-collapsed/.test(logBar[0]._cls), '收起态样式');
logHead.click();
assert.equal(logBody.hidden, false, '再点一下展开');
assert.equal(logBody.find('agent-steps').length, 1, '展开后重建执行视图并按真实顺序重播');
/* 无步骤时不挂折叠栏，避免出现点了没反应的空按钮 */
const bare = new El('div');
NW.appendAgentTrace(bare, Object.assign({}, compact, { steps: [] }), null);
assert.equal(bare.find('agent-log').length, 0, '无 steps 不渲染折叠栏');

/* 实时视图：事件驱动，运行中节点转圈、阶段点亮、结论回填 */
const liveBubble = new El('div'); const liveRow = new El('div'); liveRow.appendChild(liveBubble);
NW.LIVE_PACE_MS = 0; /* 测试不节流；节流回放另测 */
const live = NW.mountAgentLive(liveBubble);
assert.equal(liveBubble.find('agent-step').length, 6, '实时状态栏 6 段');
live.handle({ type: 'route', kind: 'eligibility', service_id: 'graduate-recommendation' });
assert.ok(liveBubble.find('agent-step')[0]._cls.includes('is-active'), '路由阶段点亮');
live.handle({ type: 'plan', rule: { rule_id: 'aero-graduate-recommendation-2025', version: '2025.7' }, steps: [
  { tool: 'route_service', label: '识别事项', stage: 'route' }, { tool: 'search_regulation', label: '检索规则', stage: 'retrieve' }, { tool: 'load_rule_pack', label: '读取规则包', stage: 'load' }, { tool: 'extract_facts', label: '提取事实', stage: 'facts' }, { tool: 'evaluate_conditions', label: '引擎判定', stage: 'facts' }, { tool: 'save_trace', label: '保存记录', stage: 'answer' }
] });
const liveNodes = () => liveBubble.find('agent-tree')[0].children.filter((c) => c.tagName === 'LI');
assert.equal(liveNodes().length, 5, '计划节点不含 save_trace');
assert.ok(liveNodes()[0]._cls.includes('is-running') && liveNodes()[1]._cls.includes('is-pending'), '首个节点转圈，其余待命');
live.handle({ type: 'step', step: { tool: 'route_service', stage: 'route', status: 'ok', summary: 'eligibility → graduate-recommendation', latency_ms: 3, seq: 1 } });
assert.ok(liveNodes()[0]._cls.includes('is-done') && liveNodes()[1]._cls.includes('is-running'), '完成后点亮，下一个开始转圈');
live.handle({ type: 'step', step: { tool: 'search_regulation', stage: 'retrieve', status: 'ok', summary: '命中 11 条候选条款', latency_ms: 850, seq: 2 } });
assert.ok(liveBubble.find('agent-step')[1]._cls.includes('is-done'), '检索阶段点亮');
live.handle({ type: 'step', step: { tool: 'evaluate_conditions', stage: 'facts', status: 'ok', summary: '结论 ineligible，缺失 0 项', latency_ms: 2, seq: 5 } });
/* 计划外步骤先发 running：模型复核十几秒期间必须有转圈节点与「正在…」提示（生产实测反馈） */
live.handle({ type: 'step', step: { tool: 'audit_verdict', stage: 'verify', status: 'running', why: '高风险结论触发第二路模型复核', summary: '第二路模型正在逐条核对引用与事实…' } });
assert.equal(liveNodes().length, 6, '计划外步骤（复核）running 即追加节点');
assert.ok(liveNodes()[5]._cls.includes('is-running'), '复核节点在 running 时转圈');
assert.ok(liveBubble.find('agent-step')[4]._cls.includes('is-active'), '复核阶段在 running 时就点亮为进行中');
assert.ok(/正在逐条核对/.test(liveBubble.find('agent-step-conclusion')[0]._text), '状态栏显示等待文案：' + liveBubble.find('agent-step-conclusion')[0]._text);
live.handle({ type: 'step', step: { tool: 'audit_verdict', stage: 'verify', status: 'ok', summary: '第二路模型同意', latency_ms: 1100, seq: 6 } });
assert.equal(liveNodes().length, 6, '终态事件复用同一节点，不重复追加');
assert.ok(liveNodes()[5]._cls.includes('is-done'), '复核节点完成后点亮');
live.handle({ type: 'verify', ok: true, issues: [], audit: { agree: true, skipped: null } });
assert.ok(liveBubble.find('agent-step')[4]._cls.includes('is-done'), '复核阶段点亮');
live.handle({ type: 'done', conclusion: 'ineligible', engine_conclusion: 'ineligible' });
assert.match(liveBubble.find('agent-step-conclusion')[0].textContent, /存在阻断项/);
assert.ok(liveNodes().every((n) => !/is-(running|pending)/.test(n._cls)), '结束后没有转圈节点');
assert.ok(!JSON.stringify(liveBubble.textContent).includes('undefined'), '不出现 undefined');

/* 节流回放：事件排队按 LIVE_PACE_MS 逐条应用，wait() 在放完后兑现 */
NW.LIVE_PACE_MS = 5;
const pacedBubble = new El('div'); const paced = NW.mountAgentLive(pacedBubble);
const order = [];
paced.handle({ type: 'route', kind: 'eligibility' }); paced.handle({ type: 'plan', steps: [{ tool: 'route_service', stage: 'route' }, { tool: 'search_regulation', stage: 'retrieve' }] });
const liveNow = () => pacedBubble.find('agent-tree')[0].children.filter((c) => c.tagName === 'LI');
assert.equal(liveNow().length, 0, '排队中，尚未应用后续事件');
await paced.wait();
assert.equal(liveNow().length, 2, '放完后计划节点全部应用');
paced.handle({ type: 'step', step: { tool: 'route_service', status: 'ok', latency_ms: 2, seq: 1 } }); paced.handle({ type: 'step', step: { tool: 'search_regulation', status: 'ok', latency_ms: 2, seq: 2 } }); paced.handle({ type: 'done', conclusion: 'eligible' });
let waited = false; paced.wait().then(function () { waited = true; });
await new Promise((r) => setTimeout(r, 2));
assert.equal(waited, false, '回放未结束时 wait 不兑现');
await paced.wait();
assert.ok(liveNow().every((n) => n._cls.includes('is-done')), '回放结束节点全部完成');
NW.LIVE_PACE_MS = 0;

/* SSE 解析：跨块半包、多行 data */
const parser = NW.createSSEParser();
const out1 = parser.push('event: step\ndata: {"type":"route","kind":"eligibi');
assert.equal(out1.length, 0, '半包不出事件');
const out2 = parser.push('lity"}\n\nevent: done\ndata: {"status":200,\ndata: "body":{}}\n\n');
assert.equal(out2.length, 2); assert.equal(out2[0].event, 'step'); assert.equal(out2[0].data.kind, 'eligibility');
assert.equal(out2[1].event, 'done'); assert.equal(out2[1].data.body && typeof out2[1].data.body, 'object', '多行 data 合并解析');
console.log('agent-client：执行树节点 / 实时状态栏与转圈 / 结论回填 / SSE 半包解析 通过');


