process.env.PORT = '8794';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 700));

const base = 'http://127.0.0.1:8794';
const login = await fetch(base + '/api/auth/login', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'admin123' })
});
const cookie = (login.headers.getSetCookie?.()[0] || login.headers.get('set-cookie') || '').split(';')[0];
const res = await fetch(base + '/api/chat', {
  method: 'POST',
  headers: { cookie, 'content-type': 'application/json' },
  body: JSON.stringify({
    messages: [{ role: 'user', content: '我是大三，专业排名 15%，没有不及格科目，能申请国家奖学金吗？' }],
    context: '服务：国家奖学金\n规则：测试规则\n[C-01] 第一条 评选条件：申请国家奖学金须为二年级及以上本科生，专业排名位于前 10%。'
  })
});
console.log('CHAT_HTTP=' + res.status);
const data = await res.json();
console.log(JSON.stringify({ ok: data.ok, model: data.model, reply: (data.reply || data.message || '').slice(0, 500) }, null, 2));
process.exit(0);
