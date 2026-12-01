#!/usr/bin/env node
/* 规则包体检与版本差异（命令行）
 *
 * 用法：
 *   node tools/pack-doctor.mjs --check-all                  体检当前已发布的所有包
 *   node tools/pack-doctor.mjs --check <pack.json>          体检单个包
 *   node tools/pack-doctor.mjs --diff <旧.json> <新.json>   比较两个版本
 *   node tools/pack-doctor.mjs --diff-latest <library目录>  自动比较该目录下最新的两个版本
 *   加 --json 输出机器可读结果（有 error 时退出码为 1）
 */
import fs from 'node:fs';
import path from 'node:path';
import { validatePack, diffPack, describeDiff } from '../server/agent/pack-lint.js';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

function printResult(r) {
  const name = (r.pack && (r.pack.rule_id + ' / ' + r.pack.version)) || r.file;
  if (r.ok && !r.warns.length) {
    console.log('  ✓ ' + name + '  ' + (r.pack.clauses || []).length + ' 条');
    return;
  }
  console.log((r.ok ? '  ! ' : '  ✗ ') + name);
  for (const e of r.errors) console.log('      [error] ' + (e.where ? e.where + '：' : '') + e.message);
  for (const w of r.warns) console.log('      [warn ] ' + (w.where ? w.where + '：' : '') + w.message);
}

if (args.includes('--check-all')) {
  const pub = readJson(path.join(ROOT, 'data/published-rules.json'));
  const results = [];
  for (const [serviceId, entry] of Object.entries(pub)) {
    const pack = entry.pack || entry;
    if (!pack || !Array.isArray(pack.clauses)) continue;
    const r = validatePack(pack, { expectRuleId: pack.rule_id || '', expectVersion: pack.version || '' });
    results.push({ service: serviceId, ...r, pack });
  }
  if (asJson) {
    console.log(JSON.stringify(results.map((r) => ({ service: r.service, ok: r.ok, errors: r.errors, warns: r.warns })), null, 2));
  } else {
    console.log('\n== 已发布规则包体检（' + results.length + ' 个服务） ==');
    for (const r of results) printResult(r);
    const bad = results.filter((r) => !r.ok).length;
    const warnOnly = results.filter((r) => r.ok && r.warns.length).length;
    console.log('\n结论：' + (bad ? bad + ' 个有 error，不能发布；' : '无 error；') + warnOnly + ' 个仅有提醒');
  }
  process.exit(results.some((r) => !r.ok) ? 1 : 0);
}

const checkIdx = args.indexOf('--check');
if (checkIdx >= 0) {
  const file = args[checkIdx + 1];
  if (!file) { console.error('用法：--check <pack.json>'); process.exit(2); }
  const pack = readJson(path.resolve(ROOT, file));
  const r = validatePack(pack, { expectRuleId: pack.rule_id || '', expectVersion: pack.version || '' });
  const row = { file, ...r, pack };
  if (asJson) console.log(JSON.stringify({ ok: r.ok, errors: r.errors, warns: r.warns }, null, 2));
  else { console.log('\n== 体检 =='); printResult(row); }
  process.exit(r.ok ? 0 : 1);
}

const diffIdx = args.indexOf('--diff');
if (diffIdx >= 0) {
  const [a, b] = args.slice(diffIdx + 1);
  if (!a || !b) { console.error('用法：--diff <旧.json> <新.json>'); process.exit(2); }
  const d = diffPack(readJson(path.resolve(ROOT, a)), readJson(path.resolve(ROOT, b)));
  if (asJson) console.log(JSON.stringify(d, null, 2));
  else {
    console.log('\n== 版本差异 ==');
    console.log('  ' + (d.from ? d.from.version : '无') + ' → ' + (d.to ? d.to.version : '无'));
    console.log(describeDiff(d).split('\n').map((l) => '  ' + l).join('\n'));
  }
  process.exit(0);
}

const latestIdx = args.indexOf('--diff-latest');
if (latestIdx >= 0) {
  const dir = path.resolve(ROOT, args[latestIdx + 1] || '');
  if (!dir || !fs.existsSync(dir)) { console.error('用法：--diff-latest <library 下的包目录>'); process.exit(2); }
  /* 版本号按数值比较，不能用字符串排序：'2025.10' 会排到 '2025.9' 前面 */
  const versions = fs.readdirSync(dir)
    .filter((v) => fs.existsSync(path.join(dir, v, 'rule_pack.json')))
    .sort((a, b) => {
      const pa = a.split('.').map(Number);
      const pb = b.split('.').map(Number);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d;
      }
      return 0;
    });
  if (versions.length < 2) { console.error('该目录下不足两个版本，无法比较：' + dir); process.exit(2); }
  const prev = path.join(dir, versions[versions.length - 2], 'rule_pack.json');
  const last = path.join(dir, versions[versions.length - 1], 'rule_pack.json');
  const d = diffPack(readJson(prev), readJson(last));
  if (asJson) console.log(JSON.stringify(d, null, 2));
  else {
    console.log('\n== 版本差异：' + path.basename(dir) + ' ==');
    console.log('  ' + versions[versions.length - 2] + ' → ' + versions[versions.length - 1]);
    console.log(describeDiff(d).split('\n').map((l) => '  ' + l).join('\n'));
  }
  process.exit(0);
}

console.log('用法：--check-all | --check <file> | --diff <a> <b> | --diff-latest <dir>  [--json]');
process.exit(2);
