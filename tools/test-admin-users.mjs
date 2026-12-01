/* 账号管理（后台用户表）测试：列表、改角色、停用/恢复、重置密码、删除及各项护栏。
   跑完恢复 data/users.json 与 data/sessions.json。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const usersFile = path.join(root, 'data', 'users.json');
const sessionFile = path.join(root, 'data', 'sessions.json');
const backups = new Map();
for (const f of [usersFile, sessionFile]) backups.set(f, fs.existsSync(f) ? fs.readFileSync(f) : null);
function restore() {
  for (const [f, buf] of backups) {
    if (buf === null) { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } } else fs.writeFileSync(f, buf);
  }
}

const auth = await import('../server/auth.js');

let pass = 0; const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  ok   ' + name); }
  else { fails.push(name + (extra ? ' -> ' + extra : '')); console.log('  FAIL ' + name + (extra ? ' -> ' + extra : '')); }
}
function throws(fn, match, name) {
  try { fn(); ok(false, name, '未抛错'); } catch (e) { ok(new RegExp(match).test(e.message), name, e.message); }
}

try {
  const db = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  const admin = db.users.find((u) => u.role === 'admin');
  ok(!!admin, '存在管理员账号', admin && admin.username);

  console.log('[1] 列表');
  const list = auth.listUsers();
  ok(Array.isArray(list) && list.length === db.users.length, '数量与库一致', `${list.length}/${db.users.length}`);
  ok(list.every((u) => 'username' in u && 'email' in u && 'role' in u && 'disabled' in u && 'created_at' in u), '字段齐全');
  ok(list.every((u) => !('password_hash' in u) && !('salt' in u)), '不返回密码哈希与盐');

  console.log('[2] 建测试账号');
  const a = auth.register({ email: 'admin-test-a@stu.xmu.edu.cn', password: 'password123', name: '测试甲' });
  const b = auth.register({ email: 'admin-test-b@stu.xmu.edu.cn', password: 'password123', name: '测试乙' });
  ok(a.id && b.id, '注册两个测试账号', a.username + '/' + b.username);

  console.log('[3] 角色变更');
  const promoted = auth.updateUser({ id: a.id, role: 'admin' }, admin);
  ok(promoted.role === 'admin', '可提升为管理员');
  const demoted = auth.updateUser({ id: a.id, role: 'user' }, admin);
  ok(demoted.role === 'user', '可降回学生');
  throws(() => auth.updateUser({ id: admin.id, role: 'user' }, { id: admin.id }), '不能取消自己', '不能取消自己的管理员');

  console.log('[4] 停用/恢复');
  auth.updateUser({ id: b.id, disabled: true }, admin);
  throws(() => auth.login({ username: 'admin-test-b@stu.xmu.edu.cn', password: 'password123' }), '已被停用', '停用后无法登录');
  const back = auth.updateUser({ id: b.id, disabled: false }, admin);
  ok(back.disabled === false, '可恢复使用');
  ok(!!auth.login({ username: 'admin-test-b@stu.xmu.edu.cn', password: 'password123' }), '恢复后可登录');
  throws(() => auth.updateUser({ id: admin.id, disabled: true }, { id: admin.id }), '不能停用自己', '不能停用自己');

  console.log('[5] 会话踢下线');
  const userB = auth.listUsers().find((u) => u.id === b.id);
  const token = auth.createSession({ id: userB.id });
  const fakeReq = { headers: { cookie: `nw_session=${token}` } };
  ok(!!auth.getSessionUser(fakeReq), '停用前会话有效');
  auth.updateUser({ id: b.id, disabled: true }, admin);
  ok(auth.getSessionUser(fakeReq) === null, '停用后会话立即失效');

  console.log('[6] 重置密码');
  throws(() => auth.updateUser({ id: b.id, password: '123' }, admin), '至少 8 位', '短密码被拒');
  auth.updateUser({ id: b.id, password: 'newpassword456', disabled: false }, admin);
  throws(() => auth.login({ username: 'admin-test-b@stu.xmu.edu.cn', password: 'password123' }), '密码错误', '旧密码失效');
  ok(!!auth.login({ username: 'admin-test-b@stu.xmu.edu.cn', password: 'newpassword456' }), '新密码可登录');

  console.log('[7] 删除');
  throws(() => auth.deleteUser({ id: admin.id }, { id: admin.id }), '不能删除自己', '不能删除自己');
  const gone = auth.deleteUser({ id: b.id }, admin);
  ok(gone.username && !auth.listUsers().some((u) => u.id === b.id), '删除后从列表消失', gone.username);
  throws(() => auth.deleteUser({ id: 'u_not_exist' }, admin), '不存在', '删除不存在的账号报错');

  console.log('[8] 最后一个管理员护栏');
  const admins = auth.listUsers().filter((u) => u.role === 'admin');
  ok(admins.length >= 1, '至少一个管理员', String(admins.length));
  if (admins.length === 1) {
    throws(() => auth.deleteUser({ id: admins[0].id }, { id: 'someone-else' }), '至少要保留一个', '不能删最后一个管理员');
  } else {
    console.log('  skip 存在多个管理员，跳过最后管理员用例');
  }
} finally {
  restore();
}

console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`);
if (fails.length) { fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
