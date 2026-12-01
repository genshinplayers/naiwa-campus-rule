import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const importsRoot = path.join(root, 'rule-files', 'imports');
const base = process.env.TEST_BASE || 'http://127.0.0.1:8787';
const doIngest = !process.argv.includes('--download-only');
fs.mkdirSync(importsRoot, { recursive: true });

function loadEnv() {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
}
loadEnv();

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

function readSources() {
  const code = fs.readFileSync(path.join(root, 'assets/js/sources.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox);
  return sandbox.window.NW.Sources || [];
}

const SERVICE_BY_TAG = [
  ['国家励志奖学金', 'inspirational-scholarship'],
  ['国家奖学金', 'national-scholarship'],
  ['优秀学生奖学金', 'excellent-student-scholarship'],
  ['校级奖学金', 'school-scholarship'],
  ['家庭经济困难', 'financial-aid'],
  ['助学金', 'financial-aid'],
  ['综合素质测评', 'comprehensive-assessment'],
  ['荣誉称号', 'honor-title'],
  ['转专业', 'transfer-major'],
  ['缓考', 'exam-adjustment'],
  ['重修', 'exam-adjustment'],
  ['免修', 'exam-adjustment'],
  ['学分认定', 'credit-transfer']
];
function serviceIdFor(source) {
  for (const tag of source.tags || []) {
    const hit = SERVICE_BY_TAG.find((x) => tag.indexOf(x[0]) !== -1 || x[0].indexOf(tag) !== -1);
    if (hit) return hit[1];
  }
  return '';
}

function stripHtml(html) {
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(nav|header|footer)[\s\S]*?<\/\1>/gi, ' ');
  // 厦门大学站点正文常见 class="v_news_content"；优先从正文起点切到页面末尾，
  // 避免先匹配到外层空的 class="content" 容器。
  const startRe = /<div[^>]+(?:id|class)=["'][^"']*(?:v_news_content|vsb_content|article-content|article_content)[^"']*["'][^>]*>/i;
  const start = s.match(startRe);
  if (start && start.index != null) s = s.slice(start.index + start[0].length);
  s = s.replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, '\n')
    .replace(/<br[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  return s.replace(/[ \t]+/g, ' ').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function linksFrom(html, baseUrl) {
  const out = [];
  const re = /href=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const u = new URL(m[1], baseUrl).href;
      if (!/xmu\.edu\.cn/i.test(u)) continue;
      if (/\.(pdf|docx?|xlsx?|zip)(\?|$)/i.test(u) || /\/info\//i.test(u) || /\/zczn\//i.test(u)) out.push(u);
    } catch (e) { /* skip */ }
  }
  return Array.from(new Set(out));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function fetchBuffer(url) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: ctrl.signal,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; NaiwaCampusRuleBot/1.0)' }
      });
      return { res, buf: Buffer.from(await res.arrayBuffer()) };
    } catch (e) {
      lastErr = e;
      await sleep(1500 * (attempt + 1));
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}

function pdfToText(file) {
  try {
    return execFileSync('pdftotext', [file, '-'], { encoding: 'utf8', maxBuffer: 30 * 1024 * 1024 }).trim();
  } catch (e) {
    return '';
  }
}

function detectExt(url, type) {
  if (/pdf/i.test(type || '') || /\.pdf(\?|$)/i.test(url)) return 'pdf';
  if (/wordprocessing|officedocument/i.test(type || '') || /\.docx(\?|$)/i.test(url)) return 'docx';
  if (/msword/i.test(type || '') || /\.doc(\?|$)/i.test(url)) return 'doc';
  return 'html';
}

async function collect(source) {
  const dir = path.join(importsRoot, source.id);
  fs.mkdirSync(dir, { recursive: true });
  const manifestFile = path.join(dir, 'manifest.json');
  if (fs.existsSync(manifestFile)) {
    try {
      const old = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      if (old.ok && old.text_length >= 120) {
        if (old.ingested === undefined) {
          const idx = readJson(path.join(root, 'rules', 'index.json'), { rules: [] });
          old.ingested = (idx.rules || []).some((r) => r.title === source.title);
          fs.writeFileSync(manifestFile, JSON.stringify(old, null, 2), 'utf8');
        }
        return old;
      }
    } catch (e) { /* redo */ }
  }

  if (source.id === 'notice-2026') {
    const existing = path.join(root, source.local || '');
    const out = { id: source.id, title: source.title, ok: fs.existsSync(existing), skipped: 'already-absorbed', text_length: 0 };
    fs.writeFileSync(manifestFile, JSON.stringify(out, null, 2));
    return out;
  }
  if (!source.url) {
    const out = { id: source.id, title: source.title, ok: false, error: 'no-url' };
    fs.writeFileSync(manifestFile, JSON.stringify(out, null, 2));
    return out;
  }

  const { res, buf } = await fetchBuffer(source.url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + source.url);
  const type = res.headers.get('content-type') || '';
  const ext = detectExt(source.url, type);
  const original = path.join(dir, 'original.' + ext);
  fs.writeFileSync(original, buf);

  let text = '';
  let chosenUrl = source.url;
  if (ext === 'pdf') {
    text = pdfToText(original);
  } else if (ext === 'docx' || ext === 'doc') {
    text = '';
  } else {
    const html = buf.toString('utf8');
    text = stripHtml(html);
    if (text.length < 1800) {
      const candidates = linksFrom(html, source.url).slice(0, 5);
      let best = text;
      for (const u of candidates) {
        try {
          const got = await fetchBuffer(u);
          if (!got.res.ok) continue;
          const t = got.res.headers.get('content-type') || '';
          const e2 = detectExt(u, t);
          const cand = path.join(dir, 'attachment-' + Buffer.from(u).toString('hex').slice(0, 10) + '.' + e2);
          fs.writeFileSync(cand, got.buf);
          const txt = e2 === 'pdf' ? pdfToText(cand) : (e2 === 'html' ? stripHtml(got.buf.toString('utf8')) : '');
          if (txt.length > best.length) { best = txt; chosenUrl = u; }
        } catch (e) { /* skip attachment */ }
      }
      text = best;
    }
  }

  text = String(text || '').replace(/\r\n/g, '\n').trim();
  fs.writeFileSync(path.join(dir, 'source.txt'), text, 'utf8');
  const out = {
    id: source.id,
    title: source.title,
    url: source.url,
    chosen_url: chosenUrl,
    original: path.relative(root, original).split(path.sep).join('/'),
    content_type: type,
    text_length: text.length,
    service_id: serviceIdFor(source),
    ok: text.length >= 120
  };
  fs.writeFileSync(manifestFile, JSON.stringify(out, null, 2));
  return out;
}

async function login() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || '';
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const cookie = (res.headers.getSetCookie?.()[0] || res.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie) throw new Error('管理员登录失败');
  return cookie;
}

async function ingest(source, manifest, cookie) {
  const text = fs.readFileSync(path.join(importsRoot, source.id, 'source.txt'), 'utf8');
  if (text.length < 120) return { id: source.id, ok: false, error: 'text too short' };
  const filename = source.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) + '.txt';
  const res = await fetch(base + '/api/ingest', {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/octet-stream',
      'x-filename': encodeURIComponent(filename),
      'x-title': encodeURIComponent(source.title),
      'x-service-id': manifest.service_id || ''
    },
    body: Buffer.from(text, 'utf8')
  });
  const data = await res.json().catch(() => ({}));
  const manifestFile = path.join(importsRoot, source.id, 'manifest.json');
  let m = {};
  try { m = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch (e) { /* ignore */ }
  m.ingested = Boolean(res.ok && data.ok);
  m.rule_id = data.rule_id || m.rule_id || '';
  m.ingest_error = res.ok && data.ok ? null : (data.message || ('HTTP ' + res.status));
  fs.writeFileSync(manifestFile, JSON.stringify(m, null, 2), 'utf8');
  return { id: source.id, ok: res.ok && data.ok, status: res.status, ...data };
}

const sources = readSources();
const only = process.argv.find((x) => x.startsWith('--only='));
const selected = only ? sources.filter((s) => s.id === only.slice(7)) : sources;
const cookie = doIngest ? await login() : '';
const results = [];
for (const source of selected) {
  try {
    const m = await collect(source);
    let ing = null;
    if (doIngest && m.ok && m.text_length >= 120 && !m.ingested) ing = await ingest(source, m, cookie);
    else if (m.ingested) ing = { id: source.id, ok: true, skipped: true };
    results.push({ id: source.id, title: source.title, download: m, ingest: ing });
    console.log('[' + source.id + '] download=' + (m.ok ? 'ok' : 'fail') + ' text=' + (m.text_length || 0) + ' ingest=' + (ing ? (ing.ok ? (ing.skipped ? 'already' : 'ok') : 'fail') : 'skip'));
    await sleep(700);
  } catch (e) {
    results.push({ id: source.id, title: source.title, error: e.message });
    console.error('[' + source.id + '] ERROR ' + e.message);
  }
}
const report = path.join(importsRoot, 'import-report.json');
fs.writeFileSync(report, JSON.stringify(results, null, 2), 'utf8');
console.log('REPORT=' + report);
console.log('SUMMARY=' + JSON.stringify({
  total: results.length,
  downloaded: results.filter((x) => x.download && x.download.ok).length,
  ingested: results.filter((x) => x.ingest && x.ingest.ok).length,
  failed: results.filter((x) => x.error || (x.download && !x.download.ok)).length
}));
