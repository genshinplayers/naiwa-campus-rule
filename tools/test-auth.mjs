import fs from 'node:fs';

process.env.PORT = '8793';
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD = 'admin123';
process.env.STUDENT_USERNAME = 'student';
process.env.STUDENT_PASSWORD = 'student123';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 500));
const base = 'http://127.0.0.1:8793';
function cookieFrom(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}
async function req(path, opts = {}, cookie) {
  const headers = Object.assign({}, opts.headers || {});
  if (cookie) headers.Cookie = cookie;
  return fetch(base + path, Object.assign({}, opts, { headers }));
}

const out = {};
// 未登录
let r = await req('/api/submissions');
out.unauth = r.status;

// 学生登录
r = await req('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'student', password: 'student123' }) });
const stuCookie = cookieFrom(r);
out.studentLogin = r.status;
r = await req('/api/auth/me', {}, stuCookie);
out.studentMe = await r.json();

// 学生上传
const buf = fs.readFileSync('C:/milk folk/refs/notice.docx');
r = await req('/api/submissions', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'notice.docx' }, body: buf }, stuCookie);
const upload = await r.json();
out.upload = { status: r.status, id: upload.item && upload.item.id, state: upload.item && upload.item.status };

// 学生访问管理员接口应 403
r = await req('/api/admin/submissions', {}, stuCookie);
out.studentAdmin = r.status;

// 管理员登录
r = await req('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin123' }) });
const adminCookie = cookieFrom(r);
out.adminLogin = r.status;
r = await req('/api/admin/submissions?status=pending', {}, adminCookie);
const queue = await r.json();
out.queue = { status: r.status, count: queue.items && queue.items.length };

// 审核通过 + 吸收
const id = upload.item.id;
r = await req('/api/admin/submissions/' + id + '/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'approve', note: '测试通过' }) }, adminCookie);
out.approve = { status: r.status, item: (await r.json()).item && (await Promise.resolve({ status: 'ok' })) };
r = await req('/api/admin/submissions/' + id + '/ingest', { method: 'POST' }, adminCookie);
const ingest = await r.json();
out.ingest = { status: r.status, ok: ingest.ok, rule_id: ingest.result && ingest.result.rule_id, clauses: ingest.result && ingest.result.clauses };

// 学生看自己的记录
r = await req('/api/submissions', {}, stuCookie);
const mine = await r.json();
out.studentItems = mine.items && mine.items.map((x) => ({ id: x.id, status: x.status, rule_id: x.rule_id }));

console.log(JSON.stringify(out, null, 2));
process.exit(0);