/* 站外搜索通道的熔断测试。
 *
 * 为什么值得单独测：熔断失效的症状是「回答变慢」而不是「报错」，
 * 没有断言的话，任何人把重试改回三次、把超时改回 8 秒，都不会被发现。
 *
 * 用全局 fetch 打桩，不发真实网络请求。
 * 跑法：NAIWA_SEARX_RETRY_GAP_MS=10 node tools/test-websearch-breaker.mjs
 */
process.env.NAIWA_SEARX_RETRY_GAP_MS = process.env.NAIWA_SEARX_RETRY_GAP_MS || '10';

import assert from 'node:assert';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const { webSearch, breakerState, resetBreaker } = await import('../server/agent/websearch.js');

let pass = 0, fail = 0;
async function ok(name, fn) {
  try { await fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

/* 临时根目录：没有 authority-index.json，因而必然走到站外通道 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naiwa-web-'));
fs.mkdirSync(path.join(root, 'data/agent'), { recursive: true });

let calls = 0;
let mode = 'throw';   // throw | 500 | ok

globalThis.fetch = async () => {
  calls += 1;
  if (mode === 'throw') throw new Error('ECONNREFUSED');
  if (mode === '500') return { ok: false, status: 500, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => ({ results: [{ title: '厦门大学国家奖学金通知', url: 'https://xmu.edu.cn/a', content: '国家奖学金评审工作通知' }] }) };
};

const q = '厦门大学国家奖学金';

console.log('\n[1] 失败计数与熔断');

await ok('第一次失败不熔断', async () => {
  resetBreaker(); calls = 0; mode = 'throw';
  const r = await webSearch(root, q, { k: 3 });
  assert.strictEqual(r.degraded, true);
  assert.strictEqual(r.breaker.state, 'closed');
  assert.strictEqual(r.breaker.consecutive_failures, 1);
  assert.strictEqual(calls, 2, '一次调用应尝试两次，实际 ' + calls);
});

await ok('第三次失败后熔断打开', async () => {
  resetBreaker(); calls = 0; mode = 'throw';
  await webSearch(root, q);
  await webSearch(root, q);
  const r = await webSearch(root, q);
  assert.strictEqual(r.breaker.state, 'open');
  assert.ok(r.breaker.retry_in_ms > 0);
});

await ok('熔断期间不再发起请求', async () => {
  const before = calls;
  const r = await webSearch(root, q);
  assert.strictEqual(calls, before, '熔断期不应再打网络，实际多打 ' + (calls - before) + ' 次');
  assert.strictEqual(r.breaker.state, 'open');
  assert.strictEqual(r.degraded, true);
});

await ok('非 2xx 也计入失败（改前会被当成空结果）', async () => {
  resetBreaker(); calls = 0; mode = '500';
  const r = await webSearch(root, q);
  assert.strictEqual(r.breaker.consecutive_failures, 1, 'HTTP 500 应计入失败');
  assert.strictEqual(r.degraded, true);
});

console.log('\n[2] 恢复');

await ok('成功一次后计数归零', async () => {
  resetBreaker(); calls = 0; mode = 'throw';
  await webSearch(root, q);
  assert.strictEqual(breakerState().consecutive_failures, 1);
  mode = 'ok';
  await webSearch(root, q);
  assert.strictEqual(breakerState().consecutive_failures, 0);
  assert.strictEqual(breakerState().state, 'closed');
});

await ok('复位后立刻可再次熔断', async () => {
  resetBreaker(); mode = 'throw';
  await webSearch(root, q); await webSearch(root, q); await webSearch(root, q);
  assert.strictEqual(breakerState().state, 'open');
  resetBreaker();
  assert.strictEqual(breakerState().state, 'closed');
});

console.log('\n[3] 降级表述');

await ok('降级时 note 提示「不要据此说查不到」', async () => {
  resetBreaker(); mode = 'throw';
  await webSearch(root, q); await webSearch(root, q); await webSearch(root, q);
  const r = await webSearch(root, q);
  assert.ok(/不要据此说「查不到」/.test(r.note), '实际 note：' + r.note);
});

try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
console.log('\n' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
