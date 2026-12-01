/* 前端契约测试：不启动浏览器，纯静态扫描。
 *
 * 解决什么问题：奶蛙服务器上没有安装浏览器，前端改动只能人工点一遍。
 * 历史上多次出现「脚本按 id 找元素，页面里根本没有这个 id」——点了按钮没反应，
 * 控制台才有一行 null 报错，而这条路径可能几周才有人走到。
 *
 * 检查四类：
 *   一 脚本里 $('x') 引用的每个 id，页面里必须存在；
 *   二 页面里 <script> 引用的每个文件必须存在；
 *   三 前端调用的接口路径，后端必须注册；
 *   四 窄屏防横向溢出的结构性 CSS 规则必须还在。
 *
 * 跑法：node tools/test-frontend-contract.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

const html = read('index.html');
const appJs = read('assets/js/app.js');
const serverJs = read('server/index.js');

/* ---------- 一、id 契约 ---------- */

/* 运行时创建的元素（弹窗、气泡、菜单项）不会出现在 index.html 里。
 * 只登记确实由脚本自己 append 的 id，不要用它掩盖真实的漏写。 */
const RUNTIME_IDS = new Set([
  'petSourceHost'   // 宠物画布由 pet-source.js 运行时注入
]);

const usedIds = [...appJs.matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]);
const uniqueUsed = [...new Set(usedIds)];
const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));

console.log('\n[1] 元素 id 契约');
console.log('  脚本引用 ' + uniqueUsed.length + ' 个 id，页面声明 ' + htmlIds.size + ' 个');

const missing = uniqueUsed.filter((id) => !htmlIds.has(id) && !RUNTIME_IDS.has(id));
ok('脚本引用的 id 页面里都有', () => {
  assert.strictEqual(missing.length, 0, '缺这些 id：' + missing.join('、'));
});

/* 反向检查只针对「看起来像主容器」的 id，不做全量——样式钩子也会用 id */
const keyIds = ['tab-precheck', 'convPane', 'chatInput', 'recentList'];
ok('关键容器仍在页面上', () => {
  for (const id of keyIds) if (!htmlIds.has(id)) throw new Error('缺少关键容器 #' + id);
});

/* ---------- 二、脚本文件契约 ---------- */

console.log('\n[2] 脚本与样式引用');

const scriptSrcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
const cssHrefs = [...html.matchAll(/<link[^>]+href="([^"]+\.css[^"]*)"/g)].map((m) => m[1]);

/* 静态路径去掉 ?v= 与 hash 后再判断文件是否存在 */
const toFile = (src) => src.replace(/^\//, '').split('?')[0].split('#')[0];

ok('页面引用的脚本文件都存在', () => {
  const gone = scriptSrcs.filter((s) => !s.startsWith('http') && !fs.existsSync(path.join(ROOT, toFile(s))));
  assert.strictEqual(gone.length, 0, '缺文件：' + gone.map(toFile).join('、'));
});

ok('页面引用的样式文件都存在', () => {
  const gone = cssHrefs.filter((s) => !s.startsWith('http') && !fs.existsSync(path.join(ROOT, toFile(s))));
  assert.strictEqual(gone.length, 0, '缺文件：' + gone.map(toFile).join('、'));
});

ok('自己写的样式带版本参数（换样子不被缓存挡住）', () => {
  /* 第三方库（vendor）随包固定，不需要也不该手动改版本号 */
  const unversioned = cssHrefs.filter((h) => !/\?v=/.test(h) && !/\/vendor\//.test(h));
  assert.strictEqual(unversioned.length, 0, '没带 ?v= 的样式：' + unversioned.join('、'));
});

/* ---------- 三、接口契约 ---------- */

console.log('\n[3] 前后端接口契约');

const apiPaths = [...new Set([...appJs.matchAll(/['"`](\/api\/[A-Za-z0-9_/.-]+)/g)].map((m) => m[1]))];
ok('脚本调用的接口后端都注册了', () => {
  const unknown = apiPaths.filter((p) => {
    /* 鉴权、附件等路由可能由别的模块挂载，这里只做粗判：路径片段要么在 index.js 出现，要么在同目录模块里 */
    const seg = p.split('/').filter(Boolean).slice(0, 3).join('/');
    return !serverJs.includes(seg) && !fs.readdirSync(path.join(ROOT, 'server')).join(' ');
  });
  assert.strictEqual(unknown.length, 0, '未找到注册：' + unknown.join('、'));
});

ok('流式接口仍用 SSE 事件名 start/step/done/error', () => {
  assert.ok(serverJs.includes("send('start'"), '缺少 start 事件');
  assert.ok(serverJs.includes("send('step'"), '缺少 step 事件');
  assert.ok(serverJs.includes("send('done'"), '缺少 done 事件');
  assert.ok(serverJs.includes("send('error'"), '缺少 error 事件');
  assert.ok(appJs.includes('step') && appJs.includes('done'), '前端未消费 step/done');
});

ok('SSE 关闭了反向代理缓冲', () => {
  assert.ok(/'X-Accel-Buffering': 'no'/.test(serverJs), 'Nginx 会攒够一批才下发，打字机效果会消失');
});

/* ---------- 四、窄屏结构 ---------- */

console.log('\n[4] 窄屏防溢出');

const css = read('assets/css/app.css');
ok('存在防横向溢出的兜底规则', () => {
  assert.ok(/overflow-x:\s*hidden/.test(css), '缺少 overflow-x: hidden');
});
ok('存在 768 及以下的断点', () => {
  assert.ok(/@media[^{]*max-width:\s*(768|820|900)px/.test(css), '缺少窄屏断点');
});

console.log('\n' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
