#!/usr/bin/env node
/* 增量建库的判定测试（不需要 RAG sidecar）
 *
 * 用 --dry-run 核对三件事：
 *   1 没有旧索引时，每个包都必须标记「需重建」
 *   2 旧索引哈希与当前正文一致时，必须标记「复用」
 *   3 只改一个包的正文，必须只有该包「需重建」，其余「复用」
 * 第 3 条是这项改动存在的全部理由：一个关键词不该触发几百条重新编码。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const INDEX = path.join(root, 'data/agent/vector-index.json');
const TOOL = path.join(root, 'tools/build-vector-index.mjs');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  >> ' + extra : '')); }
}

/* 备份原索引，测试结束无条件恢复，避免污染真实数据 */
const backup = fs.existsSync(INDEX) ? fs.readFileSync(INDEX) : null;
function restore() {
  if (backup) fs.writeFileSync(INDEX, backup);
  else if (fs.existsSync(INDEX)) fs.unlinkSync(INDEX);
}

function run(...args) {
  return execFileSync(process.execPath, [TOOL, ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/* 解析 dry-run 输出：`+ ruleId  9 条（需重建）  hash` */
function parsePlan(out) {
  const rows = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*([+ =])\s+(\S+)\s+(\d+)\s*条（(复用|需重建)）\s+([0-9a-f]+)/);
    if (m) rows.push({ mark: m[1], ruleId: m[2], count: Number(m[3]), action: m[4], hash: m[5] });
  }
  return rows;
}

try {
  console.log('\n-- 1 无旧索引 --');
  if (fs.existsSync(INDEX)) fs.unlinkSync(INDEX);
  const plan0 = parsePlan(run('--incremental', '--dry-run'));
  /* 按 rule_id 去重后是 9 个包：12 个 service 里有几个共用同一份细则 */
  ok('解析到全部规则包（≥9）', plan0.length >= 9, '实际 ' + plan0.length);
  ok('全部标记需重建', plan0.every((r) => r.action === '需重建'));

  console.log('\n-- 2 索引与正文一致 --');
  const packs = {};
  for (const r of plan0) {
    packs[r.ruleId] = {
      title: r.ruleId,
      version: 'test',
      services: [],
      clause_ids: new Array(r.count).fill('x'),
      vectors: new Array(r.count).fill([0, 0, 0]),
      content_hash: r.hash
    };
  }
  fs.mkdirSync(path.dirname(INDEX), { recursive: true });
  fs.writeFileSync(INDEX, JSON.stringify({ generated_at: 'test', dim: 3, packs }));
  const plan1 = parsePlan(run('--incremental', '--dry-run'));
  ok('全部标记复用', plan1.every((r) => r.action === '复用'), plan1.filter((r) => r.action !== '复用').map((r) => r.ruleId).join(','));

  console.log('\n-- 3 只改一个包 --');
  const victim = plan1[0].ruleId;
  packs[victim].content_hash = 'deadbeefdeadbeef';
  fs.writeFileSync(INDEX, JSON.stringify({ generated_at: 'test', dim: 3, packs }));
  const plan2 = parsePlan(run('--incremental', '--dry-run'));
  const rebuilt = plan2.filter((r) => r.action === '需重建');
  ok('只有一个包重建', rebuilt.length === 1, '实际 ' + rebuilt.length);
  ok('重建的正是被改的包', rebuilt[0] && rebuilt[0].ruleId === victim);
  ok('其余全部复用', plan2.filter((r) => r.action === '复用').length === plan2.length - 1,
    '复用 ' + plan2.filter((r) => r.action === '复用').length + ' / 共 ' + plan2.length);

  console.log('\n-- 4 向量条数不符时不得复用 --');
  packs[victim].content_hash = plan2.find((r) => r.ruleId === victim).hash;
  packs[victim].vectors = [[0, 0, 0]];   // 条数与条款数不一致
  fs.writeFileSync(INDEX, JSON.stringify({ generated_at: 'test', dim: 3, packs }));
  const plan3 = parsePlan(run('--incremental', '--dry-run'));
  const v3 = plan3.find((r) => r.ruleId === victim);
  ok('条数不符仍判重建', v3 && v3.action === '需重建');
} finally {
  restore();
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
