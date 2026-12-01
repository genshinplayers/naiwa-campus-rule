/* 进度流端到端：本地起服务 → 注册/登录 → POST /api/chat/stream 解析 SSE → 校验事件顺序与响应头；再校验 /api/chat 非流式仍可用。
 * 用法：node tools/test-chat-stream.mjs（端口 8797，使用本地 data/） */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8797, base = 'http://127.0.0.1:' + PORT;
const srv = spawn(process.execPath, [path.join(root, 'server/index.js')], { env: Object.assign({}, process.env, { PORT: String(PORT), AGENT_MODE: 'orchestrator' }), stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let up = false;
for (let i = 0; i < 40 && !up; i++) { try { up = (await fetch(base + '/api/health')).ok; } catch { await sleep(250); } }
if (!up) { srv.kill(); throw new Error('服务未启动：' + log.slice(-400)); }

const post = (p, body, cookie) => fetch(base + p, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, cookie ? { Cookie: cookie } : {}), body: JSON.stringify(body) });
const u = 'ssetest_' + Date.now();
const reg = await post('/api/auth/register', { username: u, password: 'Test1234!', name: '流式测试', college: '航空航天学院' });
assert.ok(reg.ok, '注册：' + reg.status);
const login = await post('/api/auth/login', { username: u, password: 'Test1234!' });
assert.ok(login.ok, '登录：' + login.status);
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
assert.ok(cookie, '拿到会话 Cookie');
const messages = [{ role: 'user', content: '我是航空航天学院大三，专业排名前8%，没有挂科，没有其他奖学金，没有转专业，我能申请国奖吗？' }];

/* 1. SSE：响应头 + 事件序列 */
const res = await post('/api/chat/stream', { messages, context: '', serviceId: 'national-scholarship' }, cookie);
assert.equal(res.status, 200);
assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
assert.equal((res.headers.get('cache-control') || '').toLowerCase(), 'no-cache, no-transform');
assert.equal(res.headers.get('x-accel-buffering'), 'no', '告知 Nginx 不缓冲');
const text = await res.text();
const events = [];
for (const frame of text.split('\n\n')) {
  const ev = /^event: (.+)$/m.exec(frame); const data = /^data: (.*)$/m.exec(frame);
  if (ev) events.push({ event: ev[1], data: data ? JSON.parse(data[1]) : {} });
}
const types = events.map((e) => (e.event === 'step' && e.data.type) || e.event);
assert.equal(types[0], 'start', '首帧 start'); assert.equal(types.at(-1), 'done', '末帧 done');
assert.ok(types.includes('route') && types.includes('plan') && types.includes('verify') && types.includes('fallback') === false, '编排路径进度事件：' + types.join(','));
assert.ok(types.filter((t) => t === 'step').length >= 5, '至少 5 个步骤事件');
assert.ok(!text.includes('排名前8%'), '事件不含用户原文');
assert.equal(events[0].event, 'start'); assert.ok(events[0].data.mode, 'start 带运行模式');
const plan = events.find((e) => e.data && e.data.type === 'plan');
if (plan) assert.ok(plan.data.steps.every((x) => x.tool && x.label && x.stage), 'plan 事件每步含 tool/label/stage');
const done = events.at(-1).data;
assert.equal(done.status, 200); assert.ok(done.body.ok && done.body.reply, 'done 帧带完整回复');
if (done.body.agent) assert.match(done.body.agent.trace_id, /^tr_\d{8}_[a-f0-9]+$/, 'done 带 trace_id');

/* 1b. 对话附件：上传 → 带 id 提问 → 执行树出现 read_attachment，附件事实参与判定 */
const txt = '专业排名前 8%，没有挂科，没有其他奖学金，没有转专业。';
const upRes = await fetch(base + '/api/chat/files', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent('成绩单.txt') }, body: txt });
const ud = await upRes.json();
assert.ok(upRes.status === 200 && ud.ok && ud.file.id.startsWith('att_'), '上传附件：' + JSON.stringify(ud));
assert.equal(ud.file.chars, txt.length, '返回正文字数');
const bad = await fetch(base + '/api/chat/files', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent('x.pdf') }, body: '%PDF-1.4' });
assert.equal((await bad.json()).ok, false, 'PDF 被拒绝并提示');
const r3 = await post('/api/chat/stream', { messages: [{ role: 'user', content: '我是航空航天学院大三，这份成绩单能申国奖吗？' }], context: '', serviceId: 'national-scholarship', attachments: [ud.file.id] }, cookie);
const t3 = await r3.text();
assert.match(t3, /read_attachment/, '进度里有读取附件步骤');
const d3 = JSON.parse(/event: done\ndata: ([\s\S]*?)\n\n(?=event: done|$)/.exec(t3)[1]);
assert.equal(d3.body.agent.conclusion, 'eligible', '附件事实参与判定：' + d3.body.agent.conclusion + ' ' + JSON.stringify(d3.body.agent.missing_facts));
assert.ok(!t3.includes(txt), '进度流不含附件正文');

/* 2. 非流式仍可用，结构与流式一致 */
const r2 = await post('/api/chat', { messages, context: '', serviceId: 'national-scholarship' }, cookie);
const d2 = await r2.json();
assert.equal(r2.status, 200); assert.equal(d2.ok, true);
if (done.body.agent && d2.agent) assert.equal(d2.agent.conclusion, done.body.agent.conclusion, '同一问题流式/非流式结论一致');
console.log('进度流端到端：响应头 / start → 进度 → done 顺序 / 不含原文 / 非流式一致，通过（' + types.join(' → ') + '）');
srv.kill();
