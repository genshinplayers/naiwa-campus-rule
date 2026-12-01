import assert from 'node:assert/strict';

process.env.LLM_FALLBACK_BASE_URL = 'https://zhipu.example/v1';
process.env.LLM_FALLBACK_API_KEY = 'test-zhipu-key';
process.env.LLM_PRIMARY_BASE_URL = 'https://siliconflow.example/v1';
process.env.LLM_PRIMARY_API_KEY = 'test-siliconflow-key';

const { chatCompletion, llmProviderStatus } = await import('../server/llm.js');

const reply = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
  status: 200,
  headers: { 'Content-Type': 'application/json' }
});
const fail = (status, message) => new Response(JSON.stringify({ message }), {
  status,
  headers: { 'Content-Type': 'application/json' }
});

assert.equal(llmProviderStatus().models.length >= 4, true);
assert.equal(llmProviderStatus().models[0].id, 'glm-4.7-flash');

/* 1. 默认顺序：GLM-4.7-Flash 先成功 */
let calls = [];
globalThis.fetch = async (url) => {
  calls.push(String(url));
  return reply('GLM 回复');
};
let r = await chatCompletion({ messages: [{ role: 'user', content: 'hi' }] });
assert.equal(r.provider, 'zhipu');
assert.equal(r.model, 'glm-4.7-flash');
assert.equal(r.fallback, false);
assert.equal(r.content, 'GLM 回复');
assert.equal(calls.length, 1);

/* 2. 指定模型优先：选 GLM-4.5-Flash 时先调它 */
calls = [];
globalThis.fetch = async (url) => {
  calls.push(String(url));
  return reply('指定模型回复');
};
r = await chatCompletion({ messages: [{ role: 'user', content: 'hi' }], model: 'glm-4.5-flash' });
assert.equal(r.model, 'glm-4.5-flash');
assert.equal(calls.length, 1);

/* 3. GLM-4.7 503：自动切下一个可用模型 */
calls = [];
globalThis.fetch = async (url) => {
  calls.push(String(url));
  return String(url).includes('zhipu.example') && calls.length === 1
    ? fail(503, 'busy')
    : reply('备用模型回复');
};
r = await chatCompletion({ messages: [{ role: 'user', content: 'hi' }] });
assert.equal(r.fallback, true);
assert.equal(r.content, '备用模型回复');
assert.equal(calls.length, 2);

/* 4. 空响应也切下一个 */
calls = [];
globalThis.fetch = async (url) => {
  calls.push(String(url));
  return calls.length === 1
    ? new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 })
    : reply('兜底回复');
};
r = await chatCompletion({ messages: [{ role: 'user', content: 'hi' }] });
assert.equal(r.fallback, true);
assert.equal(r.content, '兜底回复');

/* 5. 全部失败：报错且包含多个模型尝试 */
globalThis.fetch = async (url) => {
  return String(url).includes('zhipu.example') ? fail(503, 'zhipu busy') : fail(500, 'siliconflow down');
};
await assert.rejects(() => chatCompletion({ messages: [{ role: 'user', content: 'hi' }] }), /所有模型均不可用/);

console.log('模型选择：默认 GLM-4.7 优先 / 指定模型优先 / 失败切下一个 / 空响应切下一个 / 全失败报错，全部通过');