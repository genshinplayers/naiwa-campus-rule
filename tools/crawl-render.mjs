/* 渲染抓取：给静态抓不到列表的站点用 Chromium 跑一遍 JS，再取 DOM。
 *
 * 为什么要单独一个脚本：教务处等站点的通知列表是 JS 异步填的，
 * curl 拿到的 HTML 里只有空壳（52 页 / 每页 9 条全抓不到）。
 *
 * 只在本机跑（本机有 Chromium），产物是一份 JSON，拷到服务器即可，
 * 服务器不需要装浏览器，内存零增量。
 *
 * 用法：node tools/crawl-render.mjs <输出路径>
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME_BIN || '/usr/local/bin/chromium';
const PER_PAGE_TIMEOUT = 30000;

const PAGES = [
  /* 教务处通知：52 页 × 9 条，覆盖 2020 至今 */
  ...Array.from({ length: 52 }, (_, i) => ({
    site: '教务处',
    url: `https://jwc.xmu.edu.cn/tzgg/${i + 1}.htm`
  })),
  { site: '航空航天学院', url: 'https://aerospace.xmu.edu.cn/sy/xydt/tzgg/zhtz.htm' },
  { site: '航空航天学院', url: 'https://aerospace.xmu.edu.cn/sy/rcpy/bkspy/tzgg.htm' },
  { site: '航空航天学院', url: 'https://aerospace.xmu.edu.cn/sy/rcpy/yjspy/tzgg.htm' },
  { site: '研究生院', url: 'https://gs.xmu.edu.cn/xxfw/xxdt.htm' },
  { site: '学生工作处', url: 'https://xsc.xmu.edu.cn/gztz.htm' },
  { site: '学生工作处', url: 'https://xsc.xmu.edu.cn/zczn/zczd.htm' },
  { site: '学生工作处', url: 'https://xsc.xmu.edu.cn/czfw/zzyr.htm' }
];

const NOISE = /^(首页|上一页|下一页|尾页|更多|返回|登录|注册|English|网站地图|联系我们|设为首页|加入收藏|下载|查看详情|详情|党建工作|思政教育|队伍建设|一站式社区|学院亮点|意见建议|机构概况|现任领导|部门职责|联系方式)$/;

function unesc(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/* 连续启动 Chromium 会互相抢同一个默认 profile，前几页正常、后面全空。
   每页给独立 user-data-dir，失败再重试一次。 */
let seq = 0;
function renderOnce(url) {
  const dir = '/tmp/crawl-profile-' + (seq++);
  return new Promise((resolve) => {
    const args = [
      '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--disable-extensions', '--no-first-run', '--mute-audio', '--no-default-browser-check',
      '--user-data-dir=' + dir,
      '--virtual-time-budget=6000', '--dump-dom', url
    ];
    execFile(CHROME, args, { timeout: PER_PAGE_TIMEOUT, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败无所谓 */ }
      if (err || !stdout) resolve({ ok: false, error: (err && err.message) || '空输出' });
      else resolve({ ok: true, html: stdout });
    });
  });
}

async function render(url) {
  let r = await renderOnce(url);
  if (!r.ok || r.html.length < 3000) {
    await new Promise((res) => setTimeout(res, 400));
    const again = await renderOnce(url);
    if (again.ok && again.html.length > (r.html || '').length) r = again;
  }
  return r;
}

function extract(html, baseUrl) {
  const out = [];
  const seen = new Set();
  /* 按 </a> 切块再逐块取 href/title。
     用一条大正则去匹配属性会贪婪吃掉 <a> 内部结构，之前 24 个候选全被解析成空标题。 */
  for (const raw of String(html).split(/<\/a>/i)) {
    const start = raw.lastIndexOf('<a');
    if (start < 0) continue;
    const tag = raw.slice(start);
    const hrefM = tag.match(/href="([^"]+)"/i);
    if (!hrefM) continue;
    const href = hrefM[1];
    if (!/\.htm|detail|content/i.test(href)) continue;

    const titleM = tag.match(/title="([^"]{6,120})"/i);
    let title;
    if (titleM) {
      /* title 属性是干净的，原样用；动它反而会把「2020-2021学年」切成「-2021学年」 */
      title = unesc(titleM[1]);
    } else {
      /* 可见文本里常混着日期，才需要清理 */
      const gt = tag.indexOf('>');
      title = unesc(gt >= 0 ? tag.slice(gt + 1) : '')
        .replace(/^[\d.\s]{0,12}(20\d{2})\s*[-年.月日\s]*/, '')
        .replace(/\s*20\d{2}\s*[-年]\s*\d{1,2}\s*[-月]\s*\d{1,2}\s*日?\s*$/, '')
        .replace(/^[>»\s]+/, '')
        .trim();
    }
    if (title.length < 8 || title.length > 90) continue;
    if (NOISE.test(title)) continue;
    if (!/[\u4e00-\u9fa5]/.test(title)) continue;

    let abs;
    try { abs = new URL(href, baseUrl).href; } catch { continue; }
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({ title, url: abs });
  }
  return out;
}

async function main() {
  const outFile = process.argv[2] || '/tmp/authority-index-local.json';
  const items = [];
  const dedupTitle = new Set();
  const report = [];

  for (const page of PAGES) {
    const r = await render(page.url);
    if (!r.ok) { report.push({ ...page, ok: false, error: r.error }); continue; }
    const got = extract(r.html, page.url);
    let added = 0;
    for (const it of got) {
      const key = it.title;
      if (dedupTitle.has(key)) continue;
      dedupTitle.add(key);
      items.push({ title: it.title, url: it.url, site: page.site, at: new Date().toISOString().slice(0, 10) });
      added++;
    }
    report.push({ site: page.site, url: page.url, ok: true, got: got.length, added });
    if (added) process.stderr.write(`[${page.site}] +${added} (${page.url})\n`);
  }

  fs.writeFileSync(outFile, JSON.stringify({ generated_at: new Date().toISOString(), count: items.length, items }, null, 1));
  const bySite = {};
  for (const it of items) bySite[it.site] = (bySite[it.site] || 0) + 1;
  console.log(JSON.stringify({ outFile, count: items.length, bySite, pages: report.length }, null, 1));
}

main().catch((e) => { console.error('抓取失败:', e.message); process.exit(1); });
