import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
(function loadEnv() {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
})();

const base = process.env.TEST_BASE || 'http://127.0.0.1:8787';
const username = process.env.ADMIN_USERNAME || 'admin';
const password = process.env.ADMIN_PASSWORD || '';
const serviceId = process.env.TEST_SERVICE || 'national-scholarship';
const query = process.env.TEST_QUERY || '我是大三，专业排名 15%，没有不及格科目，能申请国家奖学金吗？';
const login = await fetch(base + '/api/auth/login', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username, password })
});
const cookie = (login.headers.getSetCookie?.()[0] || login.headers.get('set-cookie') || '').split(';')[0];
if (!cookie) { console.log('LOGIN_FAILED'); process.exit(1); }
const res = await fetch(base + '/api/chat', {
  method: 'POST', headers: { cookie, 'content-type': 'application/json' },
  body: JSON.stringify({
    messages: [{ role: 'user', content: query }],
    serviceId: serviceId
  })
});
const data = await res.json();
console.log('CHAT_HTTP=' + res.status);
console.log(JSON.stringify({ ok: data.ok, model: data.model, reply: (data.reply || data.message || '').slice(0, 500) }, null, 2));
process.exit(0);
