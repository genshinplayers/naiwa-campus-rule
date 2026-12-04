#!/usr/bin/env node
/* A1：把「写成人话的参评条件」抽成结构（subject / label / op / value）。
 *
 * 为什么值得做：条款正文里条件是一整段中文（「参评年度内必修课或专业选修课有挂科且未重修通过者不得参评」），
 * 而引擎要的是 {subject, op, value}。现在 12 个包里大部分条款的 conditions 是空的，
 * 于是资格预检只能靠人写死的规则，新导入的文件永远进不了引擎。
 *
 * 为什么只产出「提案」不改规则包：抽错一条条件的后果是「本来能申的学生被判定不符合」，
 * 这个错误比答不上来严重得多。所以本脚本只写到 data/agent/condition-proposals.json，
 * 由管理员在规则体检面板逐条确认后再合入——和 repair 面板「扫描 → 提案 → 确认 → 应用」同一条路径。
 *
 * 用法：
 *   node tools/structurize-conditions.mjs                # 全量扫描并抽取
 *   node tools/structurize-conditions.mjs --limit 20     # 只抽前 20 条（试跑）
 *   node tools/structurize-conditions.mjs --rule <id>    # 只抽某个包
 *   node tools/structurize-conditions.mjs --dry          # 只统计待抽条款，不调模型
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/* 工具脚本不走 server/index.js 的 .env 加载，这里自己读一遍：
 * 直接在命令行跑时 process.env 里只有 shell 环境，模型 key 全在 .env 里。 */
(() => {
  try {
    const file = path.join(ROOT, '.env');
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (e) { /* 没有 .env 就靠外部环境变量 */ }
})();

/* 必须在 .env 灌进 process.env 之后再加载 llm.js：它的依赖（model-catalog）
 * 是在模块顶层读 key 的，静态 import 会被提升到 IIFE 之前，结果就是
 * 「.env 明明有 key，模型却说未配置」——这个坑踩过一次，用动态 import 绕开。 */
const { chatCompletion } = await import('../server/llm.js');

const LIB = path.join(ROOT, 'rule-files/library');
const OUT = path.join(ROOT, 'data/agent/condition-proposals.json');

const argv = process.argv.slice(2);
const LIMIT = Number((argv[argv.indexOf('--limit') + 1] || 0)) || 0;
const ONLY_RULE = argv.includes('--rule') ? argv[argv.indexOf('--rule') + 1] : '';
const DRY = argv.includes('--dry');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };

/* 只抽「条件类」条款：含禁止/须/应当/条件这类规范词，且现有 conditions 少于 2 条。
 * 分值表、材料清单、时间窗口不是条件，抽成条件反而会让引擎拿它们做判定。 */
const COND_SIGNAL = /不得|不予|须|应当|应同时|条件|资格|要求|满足|以上|未|无/;
const NOT_COND = /分值|计分|加分表|材料|提交|截止|时间|地点|联系方式|附件/;

function listTargets() {
  const out = [];
  if (!fs.existsSync(LIB)) return out;
  for (const ruleId of fs.readdirSync(LIB)) {
    if (ONLY_RULE && ruleId !== ONLY_RULE) continue;
    const dir = path.join(LIB, ruleId);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const version of fs.readdirSync(dir)) {
      const file = path.join(dir, version, 'rule_pack.json');
      if (!fs.existsSync(file)) continue;
      const pack = readJson(file, null);
      if (!pack || !Array.isArray(pack.clauses)) continue;
      for (const c of pack.clauses) {
        const text = String(c.text || '');
        if (text.length < 20) continue;
        if (!COND_SIGNAL.test(text) || NOT_COND.test(text)) continue;
        if ((c.conditions || []).length >= 2) continue;
        out.push({ rule_id: pack.rule_id, version: pack.version, title: pack.title, clause: c });
      }
    }
  }
  return out;
}

const SYSTEM = [
  '你把中文校园规章的条款抽成结构化条件。',
  '输出 JSON 数组，每个元素形如：{"subject":"snake_case 英文键","label":"中文短句，说明要满足什么","op":"eq|gte|lte|in|not_in|exists","value":true|false|数字|字符串数组}',
  '规则：',
  '1. 只抽「参评者需要满足/不得具备」的条件，不抽分值、材料、时间、地点。',
  '2. subject 用已有键优先：grade_year, academic_rank_percentile, failed_courses_count, discipline_violation, other_scholarship, is_transfer_student, volunteer_hours, gpa, credit_total。新键自己起，全小写下划线。',
  '3. 一条条款里的多个并列情形要拆成多个条件，不要合并成一句。',
  '4. 数字必须来自原文，不得推测。原文没有数字就用布尔或枚举。',
  '5. 抽不出条件就返回 []，不要硬编。',
  '只输出 JSON，不要解释。'
].join('\n');

async function extractOne(item) {
  const c = item.clause;
  const payload = {
    细则: item.title,
    版本: item.version,
    条款编号: c.clause_id,
    条号: c.article || '',
    标题: c.heading || '',
    正文: String(c.text || '').slice(0, 800),
    已有条件: c.conditions || []
  };
  const out = await chatCompletion({
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: JSON.stringify(payload) }],
    temperature: 0,
    max_tokens: 600
  });
  const raw = String((out && out.content) || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => x && x.subject && x.label)
    .slice(0, 8)
    .map((x, i) => normalize({
      cond_id: (c.clause_id || 'C') + '-p' + (i + 1),
      subject: String(x.subject).slice(0, 40),
      label: String(x.label).slice(0, 80),
      op: ['eq', 'gte', 'lte', 'in', 'not_in', 'exists'].includes(x.op) ? x.op : 'eq',
      value: x.value === undefined ? null : x.value
    }));
}

/* 规范化：模型对「否定」的表达不稳定。
 *
 * 实测两种写法都出现过：「不得有弄虚作假」被写成 {op:'not_in', value:[true]}，
 * 也有写成 {op:'eq', value:false} 的。前者在引擎里不是合法组合（not_in 期望数组里的枚举值，
 * 不是布尔），直接合入会让这条条件永远判不出来——比不抽更糟。
 * 所以统一成「布尔条件一律 eq + false 表示禁止」：label 里有否定词就正过来。
 */
function normalize(cond) {
  const neg = /不得|不予|禁止|无|未|没有|不得有/.test(cond.label);
  if (cond.op === 'not_in' && Array.isArray(cond.value) && cond.value.every((v) => typeof v === 'boolean')) {
    cond.op = 'eq';
    cond.value = cond.value.includes(true) ? false : true;
  }
  if (neg && cond.op === 'eq' && cond.value === true) cond.value = false;
  if (neg && cond.op === 'not_in') { cond.op = 'eq'; cond.value = false; }
  /* gte/lte 必须是数字，模型给了字符串就转；转不动就降级成 exists，不编数字 */
  if ((cond.op === 'gte' || cond.op === 'lte') && typeof cond.value !== 'number') {
    const n = Number(String(cond.value).replace(/[^0-9.]/g, ''));
    cond.value = Number.isFinite(n) ? n : null;
    if (cond.value === null) cond.op = 'exists';
  }
  if (cond.op === 'exists') cond.value = true;
  return cond;
}

async function main() {
  const targets = listTargets();
  console.log('待抽条款：' + targets.length + ' 条');
  if (DRY) {
    const byRule = {};
    for (const t of targets) byRule[t.rule_id] = (byRule[t.rule_id] || 0) + 1;
    for (const [k, v] of Object.entries(byRule)) console.log('  ' + k + '：' + v);
    return;
  }
  const list = LIMIT ? targets.slice(0, LIMIT) : targets;
  const proposals = [];
  const failed = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    try {
      const conds = await extractOne(item);
      if (conds.length) {
        proposals.push({
          rule_id: item.rule_id, version: item.version, clause_id: item.clause.clause_id,
          heading: item.clause.heading || item.clause.article || '',
          proposed: conds,
          existing: item.clause.conditions || [],
          status: 'pending',
          at: new Date().toISOString()
        });
      }
    } catch (e) {
      failed.push({ rule_id: item.rule_id, clause_id: item.clause.clause_id, error: String(e.message || e).slice(0, 120) });
    }
    process.stdout.write('\r抽取进度 ' + (i + 1) + '/' + list.length + '（成功 ' + proposals.length + '，失败 ' + failed.length + '）   ');
  }
  process.stdout.write('\n');

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({
    generated_at: new Date().toISOString(),
    scanned: list.length,
    proposals,
    failed
  }, null, 1), 'utf8');
  console.log('提案已写入 ' + path.relative(ROOT, OUT));
  console.log('  有效提案 ' + proposals.length + ' 条，失败 ' + failed.length + ' 条');
  console.log('  下一步：人工在规则体检面板逐条确认，确认后才写入 rule_pack.json');
}

main().catch((e) => { console.error(e); process.exit(1); });
