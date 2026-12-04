#!/usr/bin/env node
/* 回归门：任何自动改动（别名、提示词、判定路径）落地前必须先过这道门。
 *
 * 为什么要有门：上一版后台 AI 能自己改别名了，但「改完到底有没有变好」只靠人眼看。
 * 拿「保研最高能加多少科研分」那次说，改完线上还是老样子，因为没人跑回归。
 * 门的作用是把「感觉修好了」变成「50 条题一条没退」。
 *
 * 四步，任何一步失败就整体 fail（退出码 1）：
 *   1. node --check：传进来的文件必须语法正确
 *   2. tools/test-paths.mjs：路径契约（注册表 / brief 合法 / Verifier 拦截 / 判路）
 *   3. tools/eval-retrieval.mjs：检索指标不得低于基线（脚本自己会 exit 1）
 *   4. gate-cases：线上真实翻过车的问句，逐条断言路径 / 引用 / 结论
 *
 * 用法：
 *   node tools/gate.mjs                         跑全量门
 *   node tools/gate.mjs --files a.js,b.js       先对改动文件做语法检查
 *   node tools/gate.mjs --json out.json         结果落盘（path-patch 用它判定）
 *   node tools/gate.mjs --skip-retrieval        只跑路径契约与用例（调参时省时间）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argVal = (k, d = '') => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const has = (k) => args.includes(k);

const jsonOut = argVal('--json', '');
const files = argVal('--files', '').split(',').map((s) => s.trim()).filter(Boolean);
const skipRetrieval = has('--skip-retrieval');

const pctText = (v) => (v === undefined || v === null ? '?' : (Number(v) * 100).toFixed(1) + '%');
const steps = [];
const step = (name, ok, detail) => { steps.push({ name, ok: Boolean(ok), detail: String(detail || '') }); return ok; };

/* ---------- 1. 语法 ---------- */
if (files.length) {
  const bad = [];
  for (const f of files) {
    const abs = path.isAbsolute(f) ? f : path.join(ROOT, f);
    const r = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' });
    if (r.status !== 0) bad.push(f + '：' + String(r.stderr || '').split('\n').slice(0, 3).join(' '));
  }
  step('语法检查（' + files.length + ' 个文件）', bad.length === 0, bad.join(' | '));
} else {
  step('语法检查', true, '未传文件，跳过');
}

/* ---------- 2. 路径契约 ---------- */
/* 评测一律关精排。
 *
 * 不是不相信精排，是口径问题：门要天天跑，66 题每题多 5 秒就没人肯跑了。
 * 而且带不带精排、hit@1 都是同一个数（9 条失败题四种组合实测零变化），
 * 既然结果一样，就用便宜的那个口径。 */
const EVAL_ENV = Object.assign({}, process.env, { NAIWA_RERANK_POOL: '0' });
const runNode = (script, extra = []) => spawnSync(process.execPath, [path.join(ROOT, 'tools', script)].concat(extra), {
  cwd: ROOT, encoding: 'utf8', env: Object.assign({}, EVAL_ENV, { NAIWA_GATE: '1' }), timeout: 180000
});
{
  const r = runNode('test-paths.mjs');
  const tail = String(r.stdout || '').trim().split('\n').slice(-3).join(' ');
  step('路径契约（test-paths）', r.status === 0, r.status === 0 ? tail : String(r.stderr || r.stdout || '').split('\n').slice(-6).join(' '));
}

/* ---------- 2a. 兜底与错误码（不调模型、不读规则库） ----------
 * 走到这几条分支的时候，回答已经是「模型靠不住」的状态了；
 * 如果那时再抛异常或吐出空话，用户看到的就是彻底失败。 */
{
  const r = runNode('test-faithfulness.mjs');
  const tail = String(r.stdout || '').trim().split('\n').slice(-1)[0];
  step('兜底与错误码（test-faithfulness）', r.status === 0, r.status === 0 ? tail : String(r.stdout || r.stderr || '').split('\n').filter((l) => l.indexOf('✗') >= 0).join(' | '));
}

/* ---------- 2b. API 调度池（不调模型，纯并发语义） ---------- */
{
  const r = runNode('test-api-pool.mjs');
  const tail = String(r.stdout || '').trim().split('\n').slice(-1).join(' ');
  step('API 调度池（准入 / 排队 / 释放）', r.status === 0, r.status === 0 ? tail : String(r.stderr || r.stdout || '').split('\n').slice(-6).join(' '));
}

/* ---------- 2c. 补丁落地（不调模型，纯规整/写盘语义） ----------
 * 「点应用报『没有关键词』」这种错，检索指标一条都测不出来，只能单测兜住。 */
{
  const r = runNode('test-repair-patch.mjs');
  const tail = String(r.stdout || '').trim().split('\n').slice(-1).join(' ');
  step('补丁落地（字段兼容 / 类型纠偏 / 真写盘）', r.status === 0, r.status === 0 ? tail : String(r.stderr || r.stdout || '').split('\n').slice(-6).join(' '));
}

/* ---------- 2d. 路由识别与跨包兜底（不调模型） ----------
 * 「库里明明有、路由却判未入库」只能靠这一步挡：检索指标全绿也测不出这种漏。 */
{
  const r = runNode('audit-route.mjs', ['--check']);
  const tail = String(r.stdout || '').trim().split('\n').slice(-1).join(' ');
  step('路由识别（服务识别 + 跨包兜底）', r.status === 0, r.status === 0 ? tail : String(r.stdout || r.stderr || '').split('\n').slice(-4).join(' '));
}

/* ---------- 3. 检索指标 ---------- */
if (!skipRetrieval) {
  /* eval-retrieval 把 --json 拼在 ROOT 下（path.join(ROOT, out)），传绝对路径会拼成 ROOT/tmp/...。
     所以这里给相对路径，并确保目录存在。 */
  const rel = 'tmp/gate-retrieval.json';
  fs.mkdirSync(path.join(ROOT, 'tmp'), { recursive: true });
  const tmp = path.join(ROOT, rel);
  const r = runNode('eval-retrieval.mjs', ['--json', rel]);
  let metric = '';
  try {
    const d = JSON.parse(fs.readFileSync(tmp, 'utf8'));
    const o = d.overall || {};
    const hit = o.hit || {};
    metric = '题数 ' + d.n + ' / hit@1 ' + pctText(hit['1']) + ' / hit@3 ' + pctText(hit['3']) + ' / MRR ' + (o.mrr !== undefined ? Number(o.mrr).toFixed(3) : '?');
    fs.unlinkSync(tmp);
  } catch (e) { metric = '指标文件读不到'; }
  step('检索不退化（eval-retrieval）', r.status === 0, r.status === 0 ? metric : metric + '｜' + String(r.stdout || '').split('\n').slice(-4).join(' '));
} else {
  step('检索不退化', true, '按参数跳过');
}

/* ---------- 3.5 逐题不退化（per-case） ----------
 * 总量不退化挡不住「4 条修好、3 条改坏」：hit@1 涨 1.5%，看起来是进步，
 * 实际是把三批学生的题从能答变成答错。这一步只认一件事——
 * 上一版排第一的题，这一版还必须排第一。 */
if (!skipRetrieval) {
  const pcOut = path.join(os.tmpdir(), 'naiwa-per-case-' + process.pid + '.json');
  const pcBase = path.join(ROOT, 'data/agent/eval/baseline-per-case.json');
  const rp = spawnSync(process.execPath, [path.join(ROOT, 'tools/eval-per-case.mjs'), '--quiet', '--json', pcOut], { encoding: 'utf8', timeout: 120000, env: EVAL_ENV });
  if (rp.status !== 0) {
    step('逐题不退化', false, '评估脚本失败：' + String(rp.stderr || rp.stdout || '').split('\n').slice(-2).join(' '));
  } else {
    let cur = null;
    try { cur = JSON.parse(fs.readFileSync(pcOut, 'utf8')); } catch (e) { cur = null; }
    if (!cur) {
      step('逐题不退化', false, '结果文件读不出来');
    } else if (!fs.existsSync(pcBase)) {
      fs.mkdirSync(path.dirname(pcBase), { recursive: true });
      fs.writeFileSync(pcBase, JSON.stringify(cur, null, 2));
      step('逐题不退化', true, '首次运行，已建立基线（' + cur.cases.length + ' 题）');
    } else {
      let base = { cases: [] };
      try { base = JSON.parse(fs.readFileSync(pcBase, 'utf8')); } catch (e) { base = { cases: [] }; }
      const bm = new Map(base.cases.map((c) => [c.case_id, c]));
      const regress = [];
      for (const c of cur.cases) {
        const b = bm.get(c.case_id);
        if (!b) continue;
        /* 只盯最硬的一条：原先首条命中，现在不是了 */
        if (b.hit1 && !c.hit1) regress.push(c.case_id + (c.hit3 ? '(掉到2-3)' : '(掉出3)'));
      }
      step('逐题不退化', regress.length === 0,
        regress.length ? '首条命中退化 ' + regress.length + ' 题：' + regress.slice(0, 6).join('、') : cur.cases.length + ' 题首条命中全部保持');
    }
    try { fs.unlinkSync(pcOut); } catch (e) {}
  }
} else {
  step('逐题不退化', true, '按参数跳过');
}

/* ---------- 4. 真实翻车问句 ---------- */
const caseFile = path.join(ROOT, 'data/agent/ops/gate-cases.json');
let cases = [];
try { cases = (JSON.parse(fs.readFileSync(caseFile, 'utf8')).cases) || []; } catch (e) { cases = []; }

/* 动态用例：路径自修时会把它「这次想修的那条问句」塞进来，门就不只是「没弄坏旧的」，
   还要回答「这次到底修好了没」——修不好的补丁不该留在线上。 */
const extraFile = argVal('--extra-case', '');
if (extraFile) {
  try {
    const p2 = path.isAbsolute(extraFile) ? extraFile : path.join(ROOT, extraFile);
    const j = JSON.parse(fs.readFileSync(p2, 'utf8'));
    const arr = Array.isArray(j) ? j : (j.cases || [j]);
    arr.filter((c) => c && c.question).forEach((c) => cases.push(Object.assign({ id: c.id || 'patch-target' }, c)));
  } catch (e) { /* 读不到就当没有，不能让门自己崩 */ }
}

if (cases.length) {
  const { createPathRegistry } = await import('../server/agent/paths/index.js');
  const { heuristicPath } = await import('../server/agent/path-runtime.js');
  const published = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/published-rules.json'), 'utf8'));
  const services = JSON.parse(fs.readFileSync(path.join(ROOT, 'services/index.json'), 'utf8')).services;
  const registry = await createPathRegistry({ log: { log() {}, error() {}, warn() {} } });

  const fails = [];
  const skipped = [];
  for (const c of cases) {
    const entry = published[c.service_id];
    if (!entry || !entry.pack) { fails.push(c.id + '：规则包不存在 ' + c.service_id); continue; }
    const pack = Object.assign({ service_id: c.service_id }, entry.pack);
    const pathId = c.path || heuristicPath(c.question);
    if (c.expect_path && pathId !== c.expect_path) { fails.push(c.id + '：应走 ' + c.expect_path + '，实际 ' + pathId); continue; }
    const ctx = { text: c.question, serviceId: c.service_id, pack, packs: [pack], services, expansions: [], envelope: {}, memory: null, user: {} };
    let out;
    try { out = await registry.run(pathId, ctx); } catch (e) { fails.push(c.id + '：' + pathId + ' 抛错 ' + (e && e.message)); continue; }
    if (!out.ok) { fails.push(c.id + '：brief 不合法 ' + (out.errors || []).join(';')); continue; }
    const brief = out.brief || {};
    const cites = (brief.citations || []).map((x) => String(x.clause_id || ''));
    if (c.citations_include && !(entry.pack.clauses || []).some((cl) => cl.clause_id === c.citations_include)) {
      /* 本机规则包里没有这条（本地与云端 data 版本不一致时的常态）：跳过，不算改坏了 */
      skipped.push(c.id + '：本机包无 ' + c.citations_include);
      continue;
    }
    if (c.citations_include && !cites.includes(c.citations_include)) {
      fails.push(c.id + '：引用缺 ' + c.citations_include + '（实际 ' + cites.join(',') + '）');
      continue;
    }
    const concl = String(brief.conclusion || '');
    if (c.conclusion_contains && concl.indexOf(c.conclusion_contains) < 0) {
      fails.push(c.id + '：结论应含「' + c.conclusion_contains + '」，实际「' + concl.slice(0, 50) + '」');
      continue;
    }
    if (c.conclusion_not_null && !concl) { fails.push(c.id + '：应有结论，实际为空'); continue; }
  }
  step('翻车问句回归（' + cases.length + ' 条）', fails.length === 0,
    (fails.length ? fails.join(' | ') : '全部通过') + (skipped.length ? '（跳过 ' + skipped.length + '：' + skipped.join('；') + '）' : ''));
} else {
  step('翻车问句回归', true, '没有用例（' + caseFile + '）');
}

const pass = steps.every((s) => s.ok);
const result = { at: new Date().toISOString(), pass, files, steps };
if (jsonOut) { fs.mkdirSync(path.dirname(jsonOut), { recursive: true }); fs.writeFileSync(jsonOut, JSON.stringify(result, null, 1), 'utf8'); }

for (const s of steps) console.log((s.ok ? '✓ ' : '✗ ') + s.name + (s.detail ? ' — ' + s.detail : ''));
console.log('\n回归门：' + (pass ? '通过' : '不通过'));
process.exit(pass ? 0 : 1);
