/* 把规则库里「上传了但没发布」的文件全部做成可检索包。
 *
 * 现状：rule-files/library 下有 24 份原文，published-rules 只有 12 个服务，
 * 剩下的（还款救助、勤工助学、免修、重修、学院评奖通知…）根本没进检索，
 * 问到了只能说「资料里没有」——不是没资料，是没入包。
 *
 * 策略（不动现有包，零覆盖风险）：每个未发布目录生成一个独立服务与独立包，
 * service_id 用 lib-xxxxxx；已发布同名标题的目录跳过。
 *
 * 用法：node tools/publish-library-packs.mjs --dry
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { structureDocument } from '../server/agent/rule-struct.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rulesFile = path.join(root, 'data/published-rules.json');
const servicesFile = path.join(root, 'services', 'index.json');
const libraryDir = path.join(root, 'rule-files/library');
const dry = process.argv.includes('--dry');

const db = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
const services = JSON.parse(fs.readFileSync(servicesFile, 'utf8'));

const cleanTitle = (dir) => dir.replace(/-[0-9a-f]{6}$/i, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
const norm = (s) => String(s || '').replace(/[\s\u3000]/g, '');

/* 标题二元组相似度：同一份文件常以不同命名重复上传（「国家奖学金 国家励志奖学金管理暂行办法」
   在库里既有已发布包、又有一份 library 原文），不拦住就会出两个包、各说各的 */
function bigrams(s) {
  const t = norm(s);
  const out = new Set();
  for (let i = 0; i + 2 <= t.length; i++) out.add(t.slice(i, i + 2));
  return out;
}
function similar(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / Math.min(A.size, B.size);
}

/* 已在库里的标题（用于避免重复发布同一份文件） */
const haveTitles = new Set(Object.values(db).map((v) => norm((v.pack && v.pack.title) || '')));
const haveRuleIds = new Set(Object.values(db).map((v) => (v.pack && v.pack.rule_id) || ''));

const rows = [];
const newServices = [];

for (const dir of fs.readdirSync(libraryDir)) {
  const dirPath = path.join(libraryDir, dir);
  if (!fs.statSync(dirPath).isDirectory()) continue;
  if (haveRuleIds.has(dir)) continue;

  const versions = fs.readdirSync(dirPath).filter((v) => fs.statSync(path.join(dirPath, v)).isDirectory()).sort();
  const srcFile = versions.map((v) => path.join(dirPath, v, 'source.md')).filter((f) => fs.existsSync(f)).pop();
  if (!srcFile) continue;

  const title = cleanTitle(dir);
  /* 只认「标题互相包含」这种硬重复；二元组相似度会把「勤工助学」和「管理助理」、
     「新闻传播学院通知」和「经济学科通知」全判成同源，误杀比重复更糟 */
  const dup = Object.values(db).map((v) => (v.pack && v.pack.title) || '').find((t) => {
    const a = norm(t), b = norm(title);
    if (!a || !b) return false;
    return (a.includes(b) || b.includes(a)) && Math.min(a.length, b.length) >= 10;
  });
  if (dup) { rows.push({ dir, skip: '与已发布包同源：' + dup.slice(0, 20) }); continue; }

  const text = fs.readFileSync(srcFile, 'utf8');
  const built = structureDocument(text, { title });
  if (!built.clauses.length) { rows.push({ dir, skip: '未切出条款' }); continue; }
  /* 长文档只切出一两条 = 没有条款标记，整篇成了一块，入包也搜不到，交人工看 */
  if (built.clauses.length < 3 && text.replace(/\s/g, '').length > 500) {
    rows.push({ dir, skip: '切分失败（' + built.clauses.length + ' 条 / ' + text.length + ' 字），需人工确认' });
    continue;
  }

  const hash = crypto.createHash('sha1').update(dir).digest('hex').slice(0, 6);
  const ruleId = 'lib-' + hash;
  const serviceId = 'lib-' + hash;
  const version = new Date().toISOString().replace(/\D/g, '').slice(0, 14);

  db[serviceId] = {
    rule_id: ruleId,
    version,
    service_id: serviceId,
    source: 'library-backfill',
    submission_id: null,
    published_at: new Date().toISOString(),
    published_by: 'rebuild-packs',
    pack: {
      schema_version: '1.0',
      rule_id: ruleId,
      title,
      matter_type: 'rule',
      issuer: '',
      doc_no: '',
      version,
      effective_from: null,
      effective_to: null,
      status: 'published',
      scope: '校级',
      source: { filename: path.basename(srcFile), path: path.relative(root, srcFile) },
      clauses: built.clauses,
      conflicts: [],
      alternatives: [],
      cover_text: built.preamble,
      structure: {
        rebuilt_at: new Date().toISOString(),
        from_source: path.relative(root, srcFile),
        coverage: +built.coverage.toFixed(3),
        stats: built.stats
      }
    }
  };

  newServices.push({
    id: serviceId,
    name: title.slice(0, 30),
    summary: (built.clauses[0].heading || '').slice(0, 60),
    keywords: Array.from(new Set(built.clauses.flatMap((c) => (c.keywords || []).slice(0, 4)))).slice(0, 24),
    status: 'published',
    hidden: true
  });

  rows.push({ dir, clauses: built.clauses.length, kw: built.stats.avg_keywords, page: built.stats.with_page, coverage: +built.coverage.toFixed(3) });
}

console.log('\n文件 | 条数 | 平均关键词 | 有页码 | 覆盖率');
for (const r of rows) {
  if (r.skip) { console.log(r.dir + ' | 跳过：' + r.skip); continue; }
  console.log([r.dir, r.clauses, r.kw, r.page, r.coverage].join(' | '));
}

if (!dry && newServices.length) {
  const bak = rulesFile + '.bak-' + Date.now();
  fs.copyFileSync(rulesFile, bak);
  fs.writeFileSync(rulesFile, JSON.stringify(db, null, 2));
  services.services = (services.services || []).concat(newServices);
  fs.writeFileSync(servicesFile, JSON.stringify(services, null, 2));
  console.log('\n新增服务 ' + newServices.length + ' 个，已发布；备份 ' + path.basename(bak));
} else {
  console.log('\n' + (dry ? '预览模式，未写盘' : '没有需要补的文件') + '｜待新增 ' + newServices.length + ' 个');
}
