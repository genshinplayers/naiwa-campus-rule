import fs from 'node:fs';

/* 邮箱注册 / 邮箱登录回归。会临时写 data/users.json，跑完恢复原样，避免污染本地账号库。 */
const USERS = new URL('../data/users.json', import.meta.url);
const backup = fs.existsSync(USERS) ? fs.readFileSync(USERS, 'utf8') : null;

process.env.PORT = '8794';
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD = 'admin123';
process.env.STUDENT_USERNAME = 'student';
process.env.STUDENT_PASSWORD = 'student123';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 600));

const base = 'http://127.0.0.1:8794';
const stamp = Date.now().toString(36);
const email = `qa.${stamp}@stu.xmu.edu.cn`;

function cookieFrom(res) {
  return String(res.headers.get('set-cookie') || '').split(';')[0];
}
async function post(path, body) {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})), cookie: cookieFrom(res) };
}
function assert(cond, message) {
  if (!cond) throw new Error('断言失败：' + message);
}

const results = [];
try {
  /* 1. 邮箱注册：成功、邮箱统一小写、用户名自动生成 */
  let r = await post('/api/auth/register', { email: email.toUpperCase(), password: 'Passw0rd!', name: '邮箱测试', college: '航空航天学院' });
  assert(r.status === 200 && r.body.ok, '邮箱注册应成功，实际 ' + r.status + ' ' + JSON.stringify(r.body));
  assert(r.body.user.email === email, '邮箱应统一为小写');
  assert(r.body.user.username && r.body.user.username.length >= 4, '应自动生成用户名');
  assert(r.cookie.includes('nw_session='), '注册后应直接下发登录态');
  results.push('邮箱注册成功并自动登录');

  /* 2. 同一邮箱大小写不同重复注册应被拒绝 */
  r = await post('/api/auth/register', { email: email.toUpperCase(), password: 'Passw0rd!', name: '重复' });
  assert(!r.body.ok && /已注册/.test(r.body.message || ''), '重复邮箱应被拒绝');
  results.push('重复邮箱被拒绝');

  /* 3. 用大写邮箱登录 */
  r = await post('/api/auth/login', { username: email.toUpperCase(), password: 'Passw0rd!' });
  assert(r.status === 200 && r.body.ok, '大写邮箱应能登录');
  results.push('大写邮箱登录成功');

  /* 4. 用自动生成的用户名仍可登录（老客户端兼容） */
  r = await post('/api/auth/login', { username: r.body.user.username, password: 'Passw0rd!' });
  assert(r.body.ok, '自动生成的用户名应能登录');
  const cookie = r.cookie;
  results.push('用户名登录兼容');

  /* 5. /api/auth/me 带出邮箱 */
  const me = await fetch(base + '/api/auth/me', { headers: { Cookie: cookie } }).then((x) => x.json());
  assert(me.ok && me.user.email === email, '/api/auth/me 应返回邮箱');
  results.push('/api/auth/me 返回邮箱');

  /* 6. 邮箱格式错误 */
  r = await post('/api/auth/register', { email: 'not-an-email', password: 'Passw0rd!', name: '格式错' });
  assert(!r.body.ok && /邮箱/.test(r.body.message || ''), '非法邮箱应被拒绝');
  results.push('非法邮箱被拒绝');

  /* 7. 老的「用户名 + 密码」注册仍可用（脚本与旧客户端兼容） */
  r = await post('/api/auth/register', { username: 'qa' + stamp, password: 'Passw0rd!', name: '旧式注册' });
  assert(r.body.ok && r.body.user.email === '', '用户名注册应保留兼容');
  results.push('用户名注册兼容');

  console.log('邮箱注册登录：' + results.length + ' 项通过');
  results.forEach((x) => console.log('  ✓ ' + x));
} finally {
  /* 恢复账号库，测试账号不留在 data/users.json */
  if (backup !== null) fs.writeFileSync(USERS, backup, 'utf8');
  setTimeout(() => process.exit(0), 100);
}
