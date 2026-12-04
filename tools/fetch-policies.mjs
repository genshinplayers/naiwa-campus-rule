/* 抓厦大官网站内「政策制度」原文，存成可结构化的纯文本。
 * 只抓 server 端渲染的 info 页（正文在 div.v_news_content），附件 PDF 不追。
 * 用法：node tools/fetch-policies.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'data/agent/policies');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const TARGETS = [
  ['discipline-2024', 'https://xsc.xmu.edu.cn/info/1014/35271.htm', '厦门大学学生违纪处分规定（2024 年修订）'],
  ['appeal-2018', 'https://xsc.xmu.edu.cn/info/1014/9364.htm', '厦门大学学生申诉办法（2018 年修订）'],
  ['national-grant-2021', 'https://xsc.xmu.edu.cn/info/1014/17281.htm', '厦门大学本科生国家助学金管理暂行办法（2021 年修订）'],
  ['relief-antai', 'https://xsc.xmu.edu.cn/info/1014/32611.htm', '厦门大学“安踏和敏学生爱心急救金”实施办法'],
  ['relief-zhoutang', 'https://xsc.xmu.edu.cn/info/1014/17411.htm', '厦门大学“周詠棠爱心急助金”实施办法'],
  ['relief-guangdong', 'https://xsc.xmu.edu.cn/info/1014/16632.htm', '厦门大学“广东校友会爱心急助金”实施办法'],
  ['relief-notice-typhoon', 'https://xsc.xmu.edu.cn/info/1017/111272.htm', '关于组织台风强降雨灾害受灾学生申请临时困难补助的通知'],
  ['loan-2015', 'https://xsc.xmu.edu.cn/info/1014/9383.htm', '厦门大学国家助学贷款管理暂行规定（厦大学〔2015〕34 号）'],
  ['loan-notice-campus', 'https://xsc.xmu.edu.cn/info/1017/111422.htm', '关于组织学生申办 2026-2027 学年校园地国家助学贷款的通知'],
  ['loan-notice-syd', 'https://xsc.xmu.edu.cn/info/1017/111282.htm', '关于做好 2026-2027 学年生源地信用助学贷款高校确认工作的通知'],
  ['workstudy-2022', 'https://xsc.xmu.edu.cn/info/1014/25251.htm', '厦门大学学生勤工助学管理规定（2022 年修订）'],
  ['assistant-2022', 'https://xsc.xmu.edu.cn/info/1014/25261.htm', '厦门大学学生管理助理聘任管理细则（2022 年修订）'],
  ['yanbao-2025', 'https://xsc.xmu.edu.cn/info/1014/107692.htm', '厦门大学燕宝奖学金评审办法（2025 年 10 月制定）'],
  ['hmt-2023', 'https://xsc.xmu.edu.cn/info/1014/103871.htm', '厦门大学港澳台及华侨学生奖学金评审办法（厦大学〔2023〕8 号）'],
  ['dorm-apply', 'https://xsc.xmu.edu.cn/info/1058/34081.htm', '厦门大学学生入住、退宿、调宿申请流程']
];

function decode(buf) {
  let html = buf.toString('utf8');
  if (/charset=["']?(gb2312|gbk|gb18030)/i.test(html.slice(0, 3000))) {
    try { html = new TextDecoder('gb18030').decode(buf); } catch { /* keep utf8 */ }
  }
  return html;
}

const clean = (s) => s
  .replace(/<script[\s\S]*?<\/script>/gi, '')
  .replace(/<style[\s\S]*?<\/style>/gi, '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#\d+;/g, '')
  .replace(/[ \t\u00a0]+/g, ' ')
  .split('\n').map((l) => l.trim()).filter((l) => l)
  .join('\n');

async function grab([slug, url, expect]) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
    if (!res.ok) return { slug, ok: false, error: 'HTTP ' + res.status };
    const html = decode(Buffer.from(await res.arrayBuffer()));
    const m = html.match(/<div[^>]+class="[^"]*v_news_content[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)
      || html.match(/<div[^>]+id="vsb_content"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i);
    if (!m) return { slug, ok: false, error: '未找到正文容器' };
    const body = clean(m[1]);
    const dateM = html.match(/发布时间：\s*(\d{4})年(\d{1,2})月(\d{1,2})日/);
    const date = dateM ? `${dateM[1]}-${String(dateM[2]).padStart(2, '0')}-${String(dateM[3]).padStart(2, '0')}` : null;
    const titleM = html.match(/<title>([\s\S]*?)<\/title>/i);
    const title = titleM ? clean(titleM[1]).replace(/-厦门大学.*$/, '').trim() : expect;
    fs.writeFileSync(path.join(outDir, slug + '.json'), JSON.stringify({
      slug, title, expect_title: expect, url, date, fetched_at: new Date().toISOString(),
      chars: body.replace(/\s/g, '').length, text: body
    }, null, 1));
    return { slug, ok: true, chars: body.replace(/\s/g, '').length, date, title };
  } catch (e) {
    return { slug, ok: false, error: e.name === 'AbortError' ? '超时' : e.message };
  } finally { clearTimeout(timer); }
}

fs.mkdirSync(outDir, { recursive: true });
const rows = [];
for (const t of TARGETS) {
  const r = await grab(t);
  rows.push(r);
  console.log(r.ok ? `ok   ${r.slug} ${r.chars}字 ${r.date || ''} ${r.title}` : `FAIL ${r.slug} ${r.error}`);
  await new Promise((r2) => setTimeout(r2, 400));
}
console.log('\n成功', rows.filter((r) => r.ok).length, '/', rows.length);
