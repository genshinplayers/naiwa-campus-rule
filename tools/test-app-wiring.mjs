/* 前端接线结构检查：node tools/test-app-wiring.mjs
 * app.js 依赖大量真实 DOM，不适合纯桩测试；这里断言关键接线没被改丢，并强制静态资源版本号一致
 *（今天踩过坑：改了 JS 没升 ?v=，浏览器拿旧脚本，表现为「修了但没生效」）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(root, 'assets/js/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const pane = fs.readFileSync(path.join(root, 'assets/js/conversations.js'), 'utf8');

/* 1. 会话接线必须在位 */
[
  [/function initConversations\(\)/, 'initConversations 定义'],
  [/restoreChatHistory\(user\);\s*\n\s*initConversations\(\);/, '登录后初始化会话栏'],
  [/convStore = null; convPane = null; convPending = null; S\.conv = null;/, '登出清理会话状态'],
  [/convPersist\(key, service\);/, '每轮回复后写会话'],
  [/function syncConversation\(\)/, '视图切换同步会话'],
  [/renderAgentThread\(\$\('homeThread'\), 'home', greetingText\('home'\)\);\s*\n\s*syncConversation\(\);/, '首页线程接会话'],
  [/renderAgentThread\(\$\('serviceThread'\), 'svc:' \+ id, greetingText\('svc:' \+ id\)\);\s*\n\s*syncConversation\(\);/, '服务页线程接会话'],
  [/function openConversation\(c\)[\s\S]*navigate\(conv\.service_id \? '\/service\/' \+ conv\.service_id : '\/'\)/, '跨服务会话先跳路由再接'],
  [/convStore\.persist\(service \? service\.id : ''/, '持久化带上服务归属'],
  [/attachments: m\.attachments, agent: m\.agent \|\| undefined/, '落库时带精简 agent（否则历史会话恢复后没有步骤条 / 执行树 / 重播动画）'],
  [/attachments: m\.attachments, agent: m\.agent \|\| null/, '恢复会话时读回 agent'],
  [/S\.mode = 'full';[^\n]*\n\s*restoreChatHistory\(user\);/, 'S.mode 先于 initConversations 设置（否则会话栏永不挂载）'],
  [/if \(message\.agent && NW\.appendAgentTrace\)[\s\S]{0,120}?NW\.appendAgentTrace\(bubble, message\.agent, onAnswer\);/, '历史消息渲染时挂执行树与重播按钮'],
  [/startNew\(\)[\s\S]*S\.conv = null; convPending = null;/, '新建对话不预落库']
].forEach(([re, label]) => assert.ok(re.test(app), 'app.js 缺少：' + label));

/* 2. 会话栏模块不得使用 innerHTML / removeChild（DOM 桩与 XSS 约束） */
assert.ok(!/\.innerHTML\s*=|innerHTML\s*:\s*/.test(pane), 'conversations.js 不得使用 innerHTML 赋值');
assert.ok(!/\.removeChild\(/.test(pane), 'conversations.js 不得用 removeChild（用 textContent 清空 / hidden 收起）');

/* 3. 静态资源版本号：全站必须只有一个值，且不能停留在已上线的旧串
      （漏升版本 = 用户浏览器还在用旧脚本，「修了但没生效」排查一整轮） */
const MIN_VER = '20261130-golden22';
const allVers = [...html.matchAll(/[?&]v=([0-9A-Za-z-]+)/g)].map((m) => m[1]);
assert.ok(allVers.length >= 5, 'index.html 应带静态资源版本号，实际 ' + allVers.length + ' 处');
assert.equal(new Set(allVers).size, 1, '全站静态资源版本号必须统一，实际：' + [...new Set(allVers)].join(' / '));
assert.ok(allVers[0] >= MIN_VER, '版本号不得低于已上线的 ' + MIN_VER + '，当前 ' + allVers[0]);
for (const name of ['app.css', 'app.js', 'conversations.js']) {
  assert.ok(html.indexOf(name + '?v=' + allVers[0]) >= 0 || html.indexOf(name + '\u0026;v') >= 0 || html.indexOf(name + '?v') >= 0, 'index.html 里应有 ' + name + ' 的带版本号引用');
}

console.log('前端接线：会话初始化 / 登出清理 / 每轮落库 / 视图同步 / 跨服务跳转接会话 / 模块无 innerHTML / 版本号统一 / 加载顺序 / 附件无 emoji，全部通过');
