/* 一次性数据修复：给 2026 国奖/国励包补一条「奖励标准」条款（原包只有评审对象、排名、
 * 兼得等条件，独独没有金额），并把包版本推进到 2026.3。
 *
 * 来源可核验：《厦门大学本科生国家奖学金、国家励志奖学金管理暂行办法（2020 修订）》第五条，
 * 原文见 rule-files/library/厦门大学本科生国家奖学金-国家励志奖学金管理暂行办法-2020-修订-4bd083/0.1-source-review1/source.md
 *
 * 不改任何已有条款，只追加 C-10，避免影响既有引用编号与五态判定。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2] || process.cwd();
const SRC = path.join(ROOT, 'rule-files/library/xmu-national-scholarship-2026/2026.2/rule_pack.json');
const DIR = path.join(ROOT, 'rule-files/library/xmu-national-scholarship-2026/2026.3');
const OUT = path.join(DIR, 'rule_pack.json');
const INDEX = path.join(ROOT, 'rules/index.json');

const pack = JSON.parse(fs.readFileSync(SRC, 'utf8'));

if (pack.clauses.some((c) => c.clause_id === 'C-10')) {
  console.log('已存在 C-10，跳过');
  process.exit(0);
}

pack.version = '2026.3';
pack.status = 'active';
pack.effective_from = pack.effective_from || '2026-09-01';
pack.clauses.push({
  clause_id: 'C-10',
  article: '第五条',
  heading: '奖励标准',
  text: '本科生国家奖学金的奖励标准为每人每年8000元人民币；国家励志奖学金的奖励标准为每人每年5000元人民币。',
  keywords: ['多少钱', '金额', '奖励标准', '一年多少', '发多少', '奖金', '标准', '8000', '5000', '8000元', '5000元', '国家奖学金多少', '国励多少'],
  conditions: [],
  exceptions: [],
  checklist: [],
  deadline: null,
  source_note: '《厦门大学本科生国家奖学金、国家励志奖学金管理暂行办法（2020 修订）》第五条'
});

fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(pack, null, 1));
console.log('写入', OUT, '条款数', pack.clauses.length);

const idx = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
idx.rules = Array.isArray(idx.rules) ? idx.rules : [];
const base = idx.rules.find((r) => r.rule_id === 'xmu-national-scholarship-2026');
if (!base) { console.log('索引里没有该 rule_id，终止'); process.exit(1); }
idx.rules = idx.rules.filter((r) => !(r.rule_id === 'xmu-national-scholarship-2026' && r.version === '2026.3'));
idx.rules.push({
  rule_id: 'xmu-national-scholarship-2026',
  title: base.title,
  version: '2026.3',
  status: 'active',
  service_id: base.service_id || 'national-scholarship',
  matter_type: base.matter_type,
  clause_count: pack.clauses.length,
  path: 'rule-files/library/xmu-national-scholarship-2026/2026.3/rule_pack.json',
  updated_at: new Date().toISOString()
});
idx.updated_at = new Date().toISOString();
fs.writeFileSync(INDEX, JSON.stringify(idx, null, 2));
console.log('索引已登记 2026.3，共', idx.rules.length, '条');
