/* 登录态持久化：证明「重启不掉线」。用 dynamic import 的 query 变化模拟进程重启（同一 data 目录重新读盘）。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'data', 'sessions.json');
const load = (tag) => import(pathToFileURL(path.join(root, 'server', 'auth.js')).href + '?r=' + tag);
const req = (t) => ({ headers: { cookie: 'nw_session=' + t } });

const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
const { makeTestUser } = await import('./lib-test-user.mjs');
let account = null;
try {
  const A = await load('A');
  account = makeTestUser(A, root, 'sess');
  const user = A.login({ username: account.username, password: account.password });
  assert.ok(user && user.id && user.college === '航空航天学院', '临时测试账号应可登录');

  const t1 = A.createSession(user);
  assert.ok(A.getSessionUser(req(t1)), '新令牌应在线');
  assert.ok(fs.existsSync(file), '登录态应落盘 data/sessions.json');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(onDisk.sessions[t1] && onDisk.sessions[t1].userId === user.id, '盘上应有该令牌与用户');
  const mode = fs.statSync(file).mode & 0o777;
  if (process.platform !== 'win32') assert.equal(mode, 0o600, '会话文件权限应为 0600，实际 ' + mode.toString(8));

  /* 模拟第一次重启：全新模块实例，只靠盘上数据认人 */
  const B = await load('B');
  assert.notEqual(B.sessions, A.sessions, '应是另一个进程的独立会话表');
  assert.ok(B.sessions.has(t1), '新进程应能从盘上恢复该令牌');
  assert.ok(B.getSessionUser(req(t1)), '重启后旧 cookie 必须仍然有效（否则就是以前被踢掉的现象）');

  /* 模拟第二次重启 + 登出 */
  const C = await load('C');
  assert.ok(C.getSessionUser(req(t1)), '再次重启仍有效');
  C.destroySession(t1);
  assert.ok(!C.getSessionUser(req(t1)), '登出后应立即失效');
  const D = await load('D');
  assert.ok(!D.getSessionUser(req(t1)), '登出也要落盘，重启后不得复活');

  /* 过期令牌：改盘上的时间戳，重启后必须被拒 */
  const t2 = D.createSession(user);
  const db = JSON.parse(fs.readFileSync(file, 'utf8'));
  db.sessions[t2].expiresAt = Date.now() - 1000;
  fs.writeFileSync(file, JSON.stringify(db, null, 2), { mode: 0o600 });
  const E = await load('E');
  assert.ok(!E.getSessionUser(req(t2)), '过期令牌不得换回身份');
  assert.ok(!E.sessions.has(t2), '过期令牌应被清掉');

  /* 坏文件不能把服务带崩 */
  fs.writeFileSync(file, '{这不是 json', 'utf8');
  const F = await load('F');
  assert.equal(F.sessions.size, 0, '坏文件应退化为空会话表');
  const t3 = F.createSession(user);
  assert.ok(F.getSessionUser(req(t3)), '坏文件后仍能正常登录');

  console.log('登录态持久化：落盘 / 0600 / 跨两次重启仍在线 / 登出失效 / 过期拒绝 / 坏文件容错，全部通过');
} finally {
  if (account) account.cleanup();
  if (before === null) { try { fs.unlinkSync(file); } catch (e) { /* 已删 */ } }
  else fs.writeFileSync(file, before, { encoding: 'utf8', mode: 0o600 });
}
