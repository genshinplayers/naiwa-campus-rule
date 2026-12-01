/* DeepSeek 双通道自测：随机分发 + 单通道失败自动切换。
 * 用 mock fetch，不真的打网络。跑 node tools/test-multi-provider.mjs
 */
import { endpointsFor, providerConfig, modelById } from '../server/model-catalog.js';
import { chatCompletion } from '../server/llm.js';

let pass = 0; const fails = [];
const ok = (c, name, detail = '') => { if (c) pass++; else fails.push(name + (detail ? ' → ' + detail : '')); };

/* ---------- 1. 通道定义 ---------- */
const ds = modelById('deepseek-ai/DeepSeek-V4.1-Flash');
ok(Boolean(ds), 'DeepSeek 模型存在');
ok(Array.isArray(ds.providers) && ds.providers.length === 2, 'DeepSeek 挂了两个通道', JSON.stringify(ds.providers));
const names = (ds.providers || []).map((p) => p.provider).sort().join(',');
ok(names === 'siliconflow,tokenrhythm', '通道为硅基流动 + 基元律动', names);

/* ---------- 2. 随机顺序 ---------- */
const seen = new Set();
for (let i = 0; i < 60; i++) seen.add(endpointsFor(ds).map((e) => e.provider).join('>'));
ok(seen.size === 2, '通道顺序是随机的（两种顺序都出现过）', [...seen].join(' / '));
ok(endpointsFor(ds).length === 2, '每次调用都拿到两条通道');

/* 单通道模型不受影响 */
const glm = modelById('glm-4-flash');
ok(endpointsFor(glm).length === 1 && endpointsFor(glm)[0].provider === 'zhipu', '单通道模型保持原样');

/* ---------- 3. 基元律动配置 ---------- */
process.env.DEEPSEEK_ALT_API_KEY = 'sk_tr_test';
process.env.DEEPSEEK_ALT_BASE_URL = 'https://tokenrhythm.studio/v1';
const vc = providerConfig('tokenrhythm');
ok(vc.base === 'https://tokenrhythm.studio/v1' && vc.key === 'sk_tr_test', '基元律动 base/key 读到环境变量', vc.base);
ok(!providerConfig('tokenrhythm').label.includes('undefined'), '基元律动有中文标签', vc.label);

/* ---------- 4. mock fetch：403 自动切换 ---------- */
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body || '{}');
  calls.push({ url: String(url), model: body.model, provider: String(url).includes('tokenrhythm') ? 'tokenrhythm' : 'siliconflow' });
  if (String(url).includes('tokenrhythm')) {
    return new Response(JSON.stringify({ request_id: 'x', ResponseMeta: { ErrorCode: 'Forbidden', ErrorMessage: 'AccessKey IS UNAVAILABLE' } }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

process.env.LLM_PRIMARY_API_KEY = 'sk-silicon-test';
process.env.LLM_PRIMARY_BASE_URL = 'https://api.siliconflow.cn/v1';

/* 顺序是随机的：随机到硅基流动先时不会碰基元律动，所以要跑多轮才能同时验证两种情况 */
let anyErr = null;
let sawFallback = false;
let sawVanchinModel = false;
let sawSiliconModel = false;
for (let i = 0; i < 25; i++) {
  calls.length = 0;
  let got = null;
  try {
    got = await chatCompletion({ messages: [{ role: 'user', content: 'hi' }], model: 'deepseek-ai/DeepSeek-V4.1-Flash', max_tokens: 8 });
  } catch (e) { anyErr = e; }
  if (!got || got.content !== 'OK') anyErr = anyErr || new Error('没有拿到 OK');
  const v = calls.find((c) => c.provider === 'tokenrhythm');
  const sf = calls.find((c) => c.provider === 'siliconflow');
  if (v) { sawFallback = true; if (v.model === 'deepseek-v4.1-flash-1017') sawVanchinModel = true; }
  if (sf && sf.model === 'deepseek-ai/DeepSeek-V4.1-Flash') sawSiliconModel = true;
}
ok(!anyErr, '基元律动 403 时请求仍然成功（自动切换）', anyErr && anyErr.message);
ok(sawFallback, '随机到基元律动时会真的去调它');
ok(sawVanchinModel || !sawFallback, '基元律动用它自己的模型名 deepseek-v4.1-flash-1017', String(sawVanchinModel));
ok(sawSiliconModel, '硅基流动用它自己的模型名');

/* ---------- 5. 两边都挂时错误要说得清楚 ---------- */
globalThis.fetch = async (url) => new Response(JSON.stringify({ error: { message: 'down' } }), { status: 503 });
let err2 = null;
try { await chatCompletion({ messages: [{ role: 'user', content: 'hi' }], model: 'deepseek-ai/DeepSeek-V4.1-Flash' }); } catch (e) { err2 = e; }
ok(err2 && /基元律动|硅基流动/.test(err2.message), '双通道都失败时报错点名通道', err2 && err2.message.slice(0, 80));

globalThis.fetch = realFetch;

console.log('\n双通道自测：' + pass + ' 通过，' + fails.length + ' 失败');
if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); process.exit(1); }
