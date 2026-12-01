/* 权威源索引：抓厦大各官网的通知/公告标题，存本地，供作答时检索。
 *
 * 为什么不用搜索引擎：实测服务器 IP 走百度被 302 反爬、必应中国忽略 site: 限定，
 * 搜「厦门大学 国家奖学金」返回厦门旅游攻略。与其修引擎，不如直接抓官网。
 *
 * 抓的是列表页里的标题和链接，正文等真要用时再 fetch 那一页。
 */
import fs from 'node:fs';
import path from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

/* 每个站抓哪些页：首页能覆盖最新 10–20 条，列表页有就多抓几页 */
const SITES = [
  { name: '厦门大学主站', base: 'https://www.xmu.edu.cn', pages: ['https://www.xmu.edu.cn/'] },
  { name: '厦大新闻网', base: 'https://news.xmu.edu.cn', pages: ['https://news.xmu.edu.cn/'] },
  /* 教务处是唯一找到「tzgg/N.htm」分页的站，抓到前 8 页（约 160 条）；
     其余站点只能抓首页，够覆盖最新，历史靠后续补列表页。 */
  { name: '教务处', base: 'https://jwc.xmu.edu.cn', pages: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `https://jwc.xmu.edu.cn/tzgg/${n}.htm`) },
  { name: '学生工作处', base: 'https://xsc.xmu.edu.cn', pages: ['https://xsc.xmu.edu.cn/'] },
  { name: '研究生院', base: 'https://gs.xmu.edu.cn', pages: ['https://gs.xmu.edu.cn/'] },
  { name: '航空航天学院', base: 'https://aerospace.xmu.edu.cn', pages: ['https://aerospace.xmu.edu.cn/'] }
];

/* 导航词、按钮词，不是通知标题 */
const NOISE = /^(首页|上一页|下一页|尾页|更多|更多>>|返回|登录|注册|EN|English|网站地图|联系我们|设为首页|加入收藏|下载|查看详情|详情)$/;

function clean(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLinks(html, baseUrl) {
  const out = [];
  const re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{1,200}?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const title = clean(m[2]);
    if (!title || title.length < 8 || title.length > 90) continue;
    if (NOISE.test(title)) continue;
    if (!/[\u4e00-\u9fa5]/.test(title)) continue;
    /* 只要文章页，不要栏目页（栏目页标题通常是「通知公告」这类短文） */
    if (!/(info\/|detail|content|\/tzgg\/|\.htm)/i.test(m[1])) continue;
    let abs;
    try { abs = new URL(m[1], baseUrl).href; } catch { continue; }
    if (!/^https?:/.test(abs)) continue;
    out.push({ title, url: abs });
  }
  return out;
}

async function fetchPage(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 800 * 1024) return { ok: false, error: '页面过大' };
    /* 教务处等老站点是 GB18030/GBK，按 utf8 解标题会全变乱码、被中文过滤剔光。
       Node 18 自带完整 ICU，TextDecoder 支持 gbk。 */
    let html = buf.toString('utf8');
    const head = html.slice(0, 2000).toLowerCase();
    if (/charset=["']?(gb2312|gbk|gb18030)/.test(head)) {
      try { html = new TextDecoder('gb18030').decode(buf); } catch { /* 解不了就用 utf8 结果 */ }
    }
    return { ok: true, html, url: res.url };
  } catch (e) {
    return { ok: false, error: (e && e.name === 'AbortError') ? '超时' : (e.message || String(e)) };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const root = path.resolve(process.argv[2] || '.');
  const items = [];
  const report = [];
  const seen = new Set();
  const seenTitle = new Set();

  for (const site of SITES) {
    let count = 0;
    for (const page of site.pages) {
      const r = await fetchPage(page);
      if (!r.ok) { report.push({ site: site.name, page, ok: false, error: r.error }); continue; }
      for (const link of extractLinks(r.html, r.url)) {
        if (seen.has(link.url)) continue;
        /* 同一标题常因栏目不同出现多次（如航院转专业细则），按标题去重 */
        const tk = link.title.replace(/^\d{2}\.\d{2}\s*\d{4}\s*/, '');
        if (seenTitle.has(tk)) continue;
        seen.add(link.url);
        seenTitle.add(tk);
        items.push({ title: link.title, url: link.url, site: site.name, at: new Date().toISOString().slice(0, 10) });
        count++;
      }
      report.push({ site: site.name, page, ok: true, got: count });
    }
  }

  const outDir = path.join(root, 'data/agent');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'authority-index.json');

  /* 合并而不是覆盖：渲染抓取（带 Chromium 的机器跑）能拿到 850 条历史通知，
     本脚本在服务器上只抓得到首页百来条。直接覆盖会把历史条目全冲掉。 */
  let existing = [];
  try { existing = JSON.parse(fs.readFileSync(file, 'utf8')).items || []; } catch { existing = []; }
  const seenUrl = new Set(items.map((i) => i.url));
  for (const it of existing) {
    if (!it || !it.url || seenUrl.has(it.url)) continue;
    seenUrl.add(it.url);
    items.push(it);
  }

  fs.writeFileSync(file, JSON.stringify({ generated_at: new Date().toISOString(), count: items.length, items }, null, 1));

  console.log(JSON.stringify({ file, count: items.length, report }, null, 1));
}

main().catch((e) => { console.error('抓取失败:', e.message); process.exit(1); });
