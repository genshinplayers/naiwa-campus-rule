/* 全量重切：把已发布的规则包按「章 / 条 / 款」重新结构化，补关键词、上下文前缀与页码。
 *
 * 为什么要有这个脚本：老包是按 PDF 页切的（heading 直接是「PDF 第 1 页」），
 * 没有 keywords，检索只能靠正文逐字命中，问法一变就召不回来。
 *
 * 用法：
 *   node tools/rebuild-packs.mjs --dry          只看统计，不写盘
 *   node tools/rebuild-packs.mjs                写盘（自动备份 published-rules.json）
 *   node tools/rebuild-packs.mjs --only=school-scholarship
 *
 * 条款 id 尽量沿用旧的：按「新条文包含旧条文前 24 字」匹配，匹配上就继承
 * clause_id 与已结构化的 conditions/exceptions/checklist/deadline，
 * 避免前端锚点和历史案例里的引用失效。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { structureDocument } from '../server/agent/rule-struct.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rulesFile = path.join(root, 'data/published-rules.json');
const libraryDir = path.join(root, 'rule-files/library');

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const only = (args.find((a) => a.startsWith('--only=')) || '').replace('--only=', '');

const squash = (s) => String(s || '').replace(/\s/g, '');

/* 找这个包对应的原文：优先 rule_id 同名目录里最新的 source.md */
function findSource(ruleId, packVersion) {
  const dir = path.join(libraryDir, ruleId);
  if (!fs.existsSync(dir)) return null;
  const versions = fs.readdirSync(dir).filter((v) => fs.statSync(path.join(dir, v)).isDirectory());
  const preferred = versions.find((v) => v === packVersion) || versions.sort().pop();
  for (const v of [preferred, ...versions]) {
    const f = path.join(dir, v, 'source.md');
    if (fs.existsSync(f)) return { file: f, version: v, text: fs.readFileSync(f, 'utf8') };
  }
  return null;
}

function inherit(newText, oldClauses, used) {
  const flat = squash(newText);
  for (const c of oldClauses) {
    if (used.has(c.clause_id)) continue;
    const probe = squash(c.text).slice(0, 24);
    if (probe && flat.includes(probe)) return c;
  }
  return null;
}

const db = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
const report = [];
let changed = 0;

for (const [serviceId, entry] of Object.entries(db)) {
  if (only && serviceId !== only) continue;
  const pack = entry && entry.pack;
  if (!pack || !Array.isArray(pack.clauses) || !pack.clauses.length) continue;

  const src = findSource(pack.rule_id, pack.version);
  /* 没有原文就退而用现有条款拼回去：章信息会丢，但关键词与上下文仍能补上 */
  const raw = src ? src.text : pack.clauses.map((c) => String(c.text || '')).join('\n');
  const title = pack.title || pack.rule_id;

  let built;
  try {
    built = structureDocument(raw, { title });
  } catch (e) {
    report.push({ serviceId, ok: false, reason: e.message });
    continue;
  }
  if (!built.clauses.length) {
    report.push({ serviceId, ok: false, reason: '没有切出条款' });
    continue;
  }

  /* 两种模式：
     · 条数一致 → 全量替换（id 按位置一一对应，正文按新切分重写）
     · 条数不同 → 就地增强（不动 text / id / conditions，只补 chapter、page、keywords、context_text）
     条数一变就重排 id，会把 A-15、R-13 这类硬编码引用指到别的条款上，属于退化，不做。 */
  const oldList = pack.clauses;
  const prefix = (String((oldList[0] || {}).clause_id || 'C-01').match(/^([A-Za-z]+-)/) || ['C-'])[0];
  const sameCount = built.clauses.length === oldList.length;
  const used = new Set();
  const findNew = (oldText) => {
    const probe = squash(oldText).slice(0, 24);
    return probe ? built.clauses.find((c) => squash(c.text).includes(probe)) : null;
  };

  let clauses;
  if (sameCount) {
    const pairs = built.clauses.map((c, i) => ({ c, old: oldList[i] }));
    clauses = pairs.map(({ c, old }) => {
      used.add(old.clause_id);
      return {
        ...c,
        clause_id: old.clause_id,
        conditions: Array.isArray(old.conditions) ? old.conditions : [],
        exceptions: Array.isArray(old.exceptions) ? old.exceptions : [],
        checklist: Array.isArray(old.checklist) ? old.checklist : [],
        deadline: old.deadline || null,
        applies_to: old.applies_to || undefined,
        source_of_structure: 'restructured'
      };
    });
  } else {
    clauses = oldList.map((old) => {
      const hit = findNew(old.text) || {};
      const chapter = hit.chapter || '';
      const page = hit.page || old.page || null;
      const kw = (old.keywords && old.keywords.length ? old.keywords : hit.keywords) || [];
      return {
        ...old,
        chapter: old.chapter || chapter,
        page,
        keywords: kw,
        context_text: [
          title ? '【细则】' + title : '',
          (old.chapter || chapter) ? '【章】' + (old.chapter || chapter) : '',
          '【条】' + (old.article || '') + ' ' + (old.heading || ''),
          page ? '【页】第 ' + page + ' 页' : ''
        ].filter(Boolean).join('｜'),
        source_of_structure: 'enhanced'
      };
    });
  }

  const nextPack = {
    ...pack,
    clauses,
    cover_text: built.preamble || pack.cover_text || '',
    structure: {
      rebuilt_at: new Date().toISOString(),
      from_source: src ? path.relative(root, src.file) : 'clauses-joined',
      coverage: +built.coverage.toFixed(3),
      stats: built.stats
    },
    version: String(pack.version || '0') + '-struct'
  };

  const stat = {
    serviceId,
    ok: true,
    rule_id: pack.rule_id,
    from: src ? path.relative(root, src.file) : '现有条款拼接',
    mode: sameCount ? '全量替换' : '就地增强',
    before: pack.clauses.length,
    after: clauses.length,
    chapters: new Set(clauses.map((c) => c.chapter).filter(Boolean)).size,
    kw: +(clauses.reduce((n, c) => n + ((c.keywords || []).length), 0) / Math.max(1, clauses.length)).toFixed(1),
    page: clauses.filter((c) => c.page).length,
    coverage: +built.coverage.toFixed(3),
    inherited: 0
  };
  report.push(stat);

  if (!dry) {
    entry.pack = nextPack;
    changed++;
  }
}

if (!dry && changed) {
  const bak = rulesFile + '.bak-' + Date.now();
  fs.copyFileSync(rulesFile, bak);
  fs.writeFileSync(rulesFile, JSON.stringify(db, null, 2));
  console.log('备份：' + path.basename(bak));
}

console.log('\n服务 | 模式 | 条数 | 章 | 平均关键词 | 有页码 | 覆盖率');
for (const r of report) {
  if (!r.ok) { console.log(r.serviceId + ' | 失败 | ' + r.reason); continue; }
  console.log([r.serviceId, r.mode, r.after, r.chapters, r.kw, r.page, r.coverage].join(' | '));
}
console.log('\n' + (dry ? '预览模式，未写盘' : '已写盘，服务数：' + changed));
