import fs from 'node:fs';
import path from 'node:path';

process.env.PORT = '8795';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 600));

const base = 'http://127.0.0.1:8795';
const root = 'C:/milk folk';
const filename = 'e2e-llm-test-' + Date.now() + '.txt';
const text = '第一条 申请测试规则须为二年级及以上本科生。\n第二条 专业排名须位于同年级本专业前百分之十。\n';
let item = null, result = null, cookie = '';

try {
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' })
  });
  cookie = (login.headers.getSetCookie?.()[0] || login.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie) throw new Error('登录失败：' + (await login.text()));

  const up = await fetch(base + '/api/submissions', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(filename) },
    body: Buffer.from(text, 'utf8')
  });
  const upJson = await up.json();
  if (!up.ok) throw new Error('上传失败：' + JSON.stringify(upJson));
  item = upJson.item;

  const review = await fetch(base + '/api/admin/submissions/' + item.id + '/review', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'approve' })
  });
  if (!review.ok) throw new Error('审核失败：' + (await review.text()));

  const ingest = await fetch(base + '/api/admin/submissions/' + item.id + '/ingest', { method: 'POST', headers: { cookie } });
  const ingestJson = await ingest.json();
  if (!ingest.ok) throw new Error('吸收失败：' + JSON.stringify(ingestJson));
  result = ingestJson.result;
  const pack = JSON.parse(fs.readFileSync(path.join(root, result.pack_path), 'utf8'));
  console.log(JSON.stringify({
    ok: true,
    rule_id: result.rule_id,
    clauses: result.clauses,
    extracted_by: result.extracted_by,
    pack_path: result.pack_path,
    original_path: result.original_path,
    conditions: pack.clauses.flatMap((c) => c.conditions || []).map((c) => ({ subject: c.subject, op: c.op, value: c.value }))
  }, null, 2));
} finally {
  try {
    if (result) {
      fs.rmSync(path.join(root, 'rule-files/library', result.rule_id), { recursive: true, force: true });
      fs.rmSync(path.join(root, 'skills', result.rule_id), { recursive: true, force: true });
      if (result.original_path) fs.rmSync(path.join(root, result.original_path), { force: true });
    }
    if (item) {
      fs.rmSync(path.join(root, 'rule-files/pending', path.basename(item.stored_path)), { force: true });
      const idxFile = path.join(root, 'rules/index.json');
      if (fs.existsSync(idxFile)) {
        const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
        idx.rules = (idx.rules || []).filter((r) => r.rule_id !== (result && result.rule_id));
        fs.writeFileSync(idxFile, JSON.stringify(idx, null, 2), 'utf8');
      }
      const dbFile = path.join(root, 'data/submissions.json');
      if (fs.existsSync(dbFile)) {
        const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
        db.items = (db.items || []).filter((x) => x.id !== item.id);
        fs.writeFileSync(dbFile, JSON.stringify(db, null, 2), 'utf8');
      }
    }
    console.log('CLEANUP_OK');
  } catch (e) {
    console.log('CLEANUP_ERR=' + e.message);
  }
  process.exit(0);
}