import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AG_BASE = 'https://api.atomgit.com/api/v5';

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
  return out;
}

const fileEnv = loadEnv(path.join(root, '.env'));
const env = Object.assign({}, fileEnv, process.env);
const owner = (env.ATOMGIT_OWNER || '').trim();
const repo = (env.ATOMGIT_REPO || '').trim();
const branch = (env.ATOMGIT_BRANCH || 'main').trim();
const token = (env.ATOMGIT_TOKEN || '').trim();

if (!owner || !repo || !token) {
  console.error('缺少 ATOMGIT_OWNER / ATOMGIT_REPO / ATOMGIT_TOKEN。可写 .env 或设置环境变量。');
  process.exit(1);
}

const ownerPath = owner.includes('/') ? owner.replace('/', '%2F') : owner;
const skipDirs = new Set(['.git', 'node_modules', 'refs', 'spike', 'spike-out', 'tools', 'uploads']);
const skipFiles = new Set(['.env', 'package-lock.json']);

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      if (!skipDirs.has(name)) walk(full, out);
    } else {
      if (!skipFiles.has(name) && !name.endsWith('.log')) out.push({ full, rel });
    }
  }
  return out;
}

async function putFile(rel, buf) {
  const encoded = rel.split('/').map(encodeURIComponent).join('/');
  const url = `${AG_BASE}/repos/${ownerPath}/${repo}/contents/${encoded}`;
  let sha = null;
  const head = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }
  });
  if (head.ok) {
    const j = await head.json().catch(() => null);
    if (j && j.type === 'file') sha = j.sha;
  }
  const body = {
    content: buf.toString('base64'),
    message: (sha ? 'update: ' : 'create: ') + rel,
    branch
  };
  if (sha) body.sha = sha;
  let res = await fetch(`${url}?access_token=${encodeURIComponent(token)}`, {
    method: sha ? 'PUT' : 'POST',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  let data = await res.json().catch(() => ({}));
  if (!res.ok && body.branch) {
    // 空仓库可能还没有 main 分支：退回默认分支再试一次
    delete body.branch;
    res = await fetch(`${url}?access_token=${encodeURIComponent(token)}`, {
      method: sha ? 'PUT' : 'POST',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    data = await res.json().catch(() => ({}));
  }
  if (!res.ok) throw new Error(rel + ' → ' + (data.message || ('HTTP ' + res.status)));
  return sha ? 'updated' : 'created';
}

const files = walk(root);
console.log(`准备提交 ${files.length} 个文件到 ${owner}/${repo}@${branch}`);
let ok = 0;
for (const f of files) {
  try {
    const status = await putFile(f.rel, fs.readFileSync(f.full));
    ok++;
    console.log(`[${ok}/${files.length}] ${status} ${f.rel}`);
  } catch (e) {
    console.error('失败：' + e.message);
  }
  await new Promise((r) => setTimeout(r, 120));
}
console.log(`完成：${ok}/${files.length}。仓库：https://atomgit.com/${owner}/${repo}`);
