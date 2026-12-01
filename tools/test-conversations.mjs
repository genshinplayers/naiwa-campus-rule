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
