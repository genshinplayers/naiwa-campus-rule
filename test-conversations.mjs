/* 会话存储测试：node tools/test-conversations.mjs */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createConversations } from '../server/agent/conversations.js';

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-conv-'));
let clock = 1_700_000_000_000;
const now = () => ++clock;
const cv = createConversations({ dataDir: dir, readJson, now });

/* 1. 新建与列表 */
const a = cv.create('u1', { service_id: 'national-scholarship' });
const b = cv.create('u1', { title: '综测怎么算', service_id: 'comprehensive-assessment' });
assert.match(a.id, /^cv_[0-9a-f]{12,16}$/, '会话 id 形状');
assert.equal(cv.list('u1').length, 2, '两条会话');
assert.equal(cv.list('u1')[0].id, b.id, '新的在前');
assert.equal(cv.list('u1')[0].title, '综测怎么算', '显式标题保留');
assert.equal(cv.get('u1', a.id).service_id, 'national-scholarship', '服务绑定记下');

/* 2. 保存消息：自动标题、只认 user/assistant、超长截断、附件只留元信息 */
const long = 'x'.repeat(9000);
const saved = cv.save('u1', a.id, {
  messages: [
    { role: 'user', content: '我是航空航天学院大三，专业排名前8%，能申请国奖吗', ts: now() },
    { role: 'system', content: '不该进会话' },
    { role: 'assistant', content: long, ts: now() },
    { role: 'user', content: '没有', attachments: [{ id: 'att_1', name: '成绩单.txt', chars: 3200, text: '正文不该被复制进会话' }], ts: now() }
  ]
});
assert.ok(/^我是航空航天学院/.test(saved.title) && saved.title.endsWith('…') && saved.title.length === 25, '首条提问自动成标题（24 字 + 省略号）：' + saved.title);
assert.equal(saved.messages.length, 3, '非法 role 被丢弃');
assert.equal(saved.messages[1].content.length, 8000, '长回复截断到 8000 字');
assert.deepEqual(saved.messages[2].attachments, [{ id: 'att_1', name: '成绩单.txt', chars: 3200 }], '附件只记文件名与字数');
assert.ok(!JSON.stringify(saved).includes('正文不该被复制'), '会话文件不含附件正文');
assert.equal(cv.get('u1', a.id).messages.length, 3, '落盘可读回');

/* 精简 agent 结构随 assistant 消息落库：历史会话恢复时才有步骤条 / 执行树 / 重播动画（生产实测：旧回复只剩纯文本）。
   只收展示字段，裁掉多余键；引用截 400 字；user 消息不收 agent */
{
  const b = cv.create('u_agent', { service_id: 'national-scholarship' });
  cv.save('u_agent', b.id, { messages: [
    { role: 'user', content: '国家奖学金：我符合吗？', ts: now(), agent: { conclusion: 'eligible' } },
    { role: 'assistant', content: '结论：符合', ts: now(), agent: {
      conclusion: 'ineligible', exception_applied: false, trace_id: 'tr_1', internal_debug: '不该存',
      rule: { rule_id: 'xmu-national-scholarship-2026', version: '2026.2', title: '国奖', raw_pack: { big: 1 } },
      steps: [{ tool: 'route_service', label: '识别事项', stage: 'route', status: 'ok', summary: 's', latency_ms: 2, args: { secret: 1 } }],
      citations: [{ clause_id: 'C-03', article: '第八条', heading: '排名', quote: 'x'.repeat(500) }],
      missing_facts: ['grade_year'], ask: { subject: 'grade_year', question: '几年级？', options: [{ label: '大三' }] },
      verifier: { ok: true, issues: [] }
    } }
  ] });
  const m = cv.get('u_agent', b.id).messages;
  assert.equal(m[0].agent, undefined, 'user 消息不收 agent');
  const ag = m[1].agent;
  assert.ok(ag && ag.conclusion === 'ineligible' && ag.trace_id === 'tr_1', 'agent 结论与 trace 保留');
  assert.equal(ag.steps.length, 1); assert.equal(ag.steps[0].args, undefined, '步骤不存 args');
  assert.equal(ag.citations[0].quote.length, 400, '引用截到 400 字');
  assert.equal(ag.rule.raw_pack, undefined, '规则只留 id/version/title');
  assert.equal(ag.ask.options[0], '大三', '追问选项统一成字符串');
  assert.ok(!JSON.stringify(ag).includes('internal_debug') && !JSON.stringify(ag).includes('secret'), '裁掉未声明字段');
}

/* 3. 改名 / 置顶 / 排序 */
cv.patch('u1', a.id, { title: '国奖预检 · 前 8%', pinned: true });
const list = cv.list('u1');
assert.equal(list[0].id, a.id, '置顶排最前');
assert.equal(list[0].title, '国奖预检 · 前 8%', '改名生效');
cv.patch('u1', a.id, { pinned: false });
assert.equal(cv.list('u1')[0].id, a.id, '取消置顶后按活跃时间排（刚改过名的 a 最活跃）');
cv.patch('u1', b.id, { pinned: true });
assert.equal(cv.list('u1')[0].id, b.id, '置顶仍优先于时间');
cv.patch('u1', b.id, { pinned: false });

/* 4. 用户隔离与删除 */
cv.create('u2', { title: '别人的会话' });
assert.equal(cv.list('u2').length, 1, 'u2 只看得到自己');
assert.equal(cv.get('u2', a.id), null, '拿别人的 id 查不到');
assert.equal(cv.remove('u1', b.id), true, '删除成功');
assert.equal(cv.remove('u1', b.id), false, '重复删除返回 false');
assert.equal(cv.list('u1').length, 1, 'u1 剩一条');

/* 5. 数量与条数上限 */
for (let i = 0; i < 45; i++) cv.create('u3', { title: 'c' + i });
assert.equal(cv.list('u3').length, 40, '最多 40 条会话');
const many = cv.save('u3', cv.list('u3')[0].id, { messages: Array.from({ length: 200 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'm' + i })) });
assert.equal(many.messages.length, 120, '最多留 120 条消息');
assert.equal(many.messages[many.messages.length - 1].content, 'm199', '末条是最新一条');
assert.equal(many.messages[0].content, 'm80', '丢掉的是最早的 80 条');

/* 6. 坏文件不炸 */
fs.writeFileSync(path.join(dir, 'agent', 'conversations', 'deadbeef.json'), '{坏 JSON');
assert.deepEqual(cv.list('不存在的人'), [], '损坏文件按空处理');
assert.equal(cv.save('u1', 'cv_不存在', { messages: [] }), null, '改不存在的会话返回 null');

fs.rmSync(dir, { recursive: true, force: true });
console.log('会话存储：新建排序 / 自动标题 / 非法消息与截断 / 附件只留元信息 / 改名置顶 / 用户隔离 / 上限裁剪 / 坏文件容错，全部通过');
