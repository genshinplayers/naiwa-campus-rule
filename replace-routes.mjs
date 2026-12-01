import fs from 'node:fs';

const file = 'C:/milk folk/server/index.js';
let s = fs.readFileSync(file, 'utf8');
const start = s.indexOf('const server = http.createServer');
const end = s.indexOf('server.listen(PORT');
if (start < 0 || end < 0 || end <= start) throw new Error('markers not found');

const block = `const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', \`http://\${req.headers.host || 'localhost'}\`);
  try {
    /* ---------- 认证 ---------- */
    if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      const user = getSessionUser(req);
      if (!user) return json(res, 401, { ok: false, message: '未登录' });
      return json(res, 200, { ok: true, user });
    }
    if (url.pathname === '/api/auth/register' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const user = register(body);
      const token = createSession(user);
      audit(user, 'register', user.id, user.username);
      return json(res, 200, { ok: true, user }, { 'set-cookie': sessionCookie(token) });
    }
    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const user = login(body);
      const token = createSession(user);
      audit(user, 'login', user.id, user.username);
      return json(res, 200, { ok: true, user }, { 'set-cookie': sessionCookie(token) });
    }
    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      const m = (req.headers.cookie || '').match(/nw_session=([^;]+)/);
      if (m) destroySession(decodeURIComponent(m[1]));
      return json(res, 200, { ok: true }, { 'set-cookie': clearSessionCookie() });
    }

    if (url.pathname === '/api/health') return json(res, 200, { ok: true, mode: 'full' });

    if (url.pathname === '/api/rules') {
      const file = path.join(rulesDir, 'index.json');
      let idx = { rules: [] };
      try { idx = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { /* empty */ }
      return json(res, 200, idx);
    }

    /* ---------- 学生上传 / 我的记录 ---------- */
    if (url.pathname === '/api/submissions' && req.method === 'GET') {
      const user = getSessionUser(req);
      if (!user) return json(res, 401, { ok: false, message: '未登录' });
      return json(res, 200, { ok: true, items: listSubmissions(user) });
    }
    if (url.pathname === '/api/submissions' && req.method === 'POST') {
      const user = getSessionUser(req);
      if (!user) return json(res, 401, { ok: false, message: '未登录' });
      const rawName = req.headers['x-filename'] || 'upload.txt';
      let filename = rawName;
      try { filename = decodeURIComponent(rawName); } catch (e) { /* keep */ }
      const ext = path.extname(filename).toLowerCase();
      const allowed = ['.docx', '.pdf', '.md', '.txt', '.html', '.doc'];
      if (!allowed.includes(ext)) return json(res, 400, { ok: false, message: '不支持的文件类型：' + ext });
      const buf = await readBody(req);
      const item = createSubmission(user, filename, buf);
      audit(user, 'upload', item.id, filename);
      return json(res, 200, { ok: true, item });
    }

    /* ---------- 管理员审核 ---------- */
    if (url.pathname === '/api/admin/submissions' && req.method === 'GET') {
      const admin = requireAdmin(req);
      if (!admin) return json(res, 403, { ok: false, message: '需要管理员权限' });
      const status = url.searchParams.get('status');
      let items = listSubmissions(admin);
      if (status && status !== 'all') items = items.filter((x) => x.status === status);
      return json(res, 200, { ok: true, items });
    }
    const reviewMatch = url.pathname.match(/^\\/api\\/admin\\/submissions\\/([^/]+)\\/review$/);
    if (reviewMatch && req.method === 'POST') {
      const admin = requireAdmin(req);
      if (!admin) return json(res, 403, { ok: false, message: '需要管理员权限' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const item = reviewSubmission(reviewMatch[1], admin, body.action, body.note);
      audit(admin, body.action === 'approve' ? 'approve' : 'reject', item.id, body.note || '');
      return json(res, 200, { ok: true, item });
    }
    const ingestMatch = url.pathname.match(/^\\/api\\/admin\\/submissions\\/([^/]+)\\/ingest$/);
    if (ingestMatch && req.method === 'POST') {
      const admin = requireAdmin(req);
      if (!admin) return json(res, 403, { ok: false, message: '需要管理员权限' });
      const item = getSubmission(ingestMatch[1]);
      if (!item) return json(res, 404, { ok: false, message: '提交不存在' });
      if (item.status !== 'approved') return json(res, 409, { ok: false, message: '只有已通过审核的提交才能吸收' });
      updateSubmission(item.id, { status: 'processing', error: null });
      try {
        const buf = fs.readFileSync(path.join(root, item.stored_path));
        const result = await processBuffer(buf, item.filename, {
          owner: process.env.ATOMGIT_OWNER, repo: process.env.ATOMGIT_REPO,
          branch: process.env.ATOMGIT_BRANCH || 'main', token: process.env.ATOMGIT_TOKEN
        });
        updateSubmission(item.id, { status: 'published', rule_id: result.rule_id, skill_path: result.skill_path, commit_url: result.commit_url, error: null });
        audit(admin, 'ingest', item.id, result.rule_id || '');
        return json(res, 200, { ok: true, item: getSubmission(item.id), result });
      } catch (e) {
        updateSubmission(item.id, { status: 'approved', error: e.message });
        audit(admin, 'ingest_failed', item.id, e.message);
        return json(res, 500, { ok: false, message: e.message });
      }
    }
    if (url.pathname === '/api/admin/audit' && req.method === 'GET') {
      const admin = requireAdmin(req);
      if (!admin) return json(res, 403, { ok: false, message: '需要管理员权限' });
      return json(res, 200, { ok: true, items: listAudit() });
    }

    if (url.pathname === '/api/atomgit/check' && req.method === 'POST') {
      const admin = requireAdmin(req);
      if (!admin) return json(res, 403, { ok: false, message: '需要管理员权限' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (!body.owner || !body.repo || !body.token) return json(res, 400, { ok: false, message: 'owner / repo / token 不能为空' });
      try {
        const data = await agGetRepo(body.owner, body.repo, body.token);
        return json(res, 200, { ok: true, full_name: data.full_name || (body.owner + '/' + body.repo) });
      } catch (e) { return json(res, 200, { ok: false, message: e.message }); }
    }
    if (url.pathname === '/api/ingest' && req.method === 'POST') {
      return await ingest(req, res);
    }

    /* ---------- 静态文件（屏蔽敏感目录） ---------- */
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const deny = ['/data/', '/uploads/', '/server/', '/scripts/', '/refs/', '/spike/', '/spike-out/', '/tools/', '/.env'];
    if (deny.some((p) => rel.startsWith(p))) return json(res, 404, { message: 'Not Found' });
    const file = path.join(root, rel);
    if (!file.startsWith(root)) return json(res, 403, { message: 'forbidden' });
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('404 Not Found'); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    });
  } catch (e) {
    json(res, 500, { ok: false, message: e.message || '服务器内部错误' });
  }
});

`;
s = s.slice(0, start) + block + s.slice(end);
fs.writeFileSync(file, s, 'utf8');
console.log('routes replaced');