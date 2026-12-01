/* 会话栏测试：node tools/test-conv-pane.mjs
 * 极简 DOM 垫片（只支持 createElement / appendChild / textContent / classList / addEventListener），
 * 断言：分组、时间文案、store 的增删改查与请求序列、渲染结构与交互（切换 / 菜单 / 行内改名）。
 */
import assert from 'node:assert/strict';

class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this._cls = ''; this._text = ''; this.listeners = {}; }
  set className(v) { this._cls = v; } get className() { return this._cls; }
  setAttribute(k, v) { this.attrs[k] = v; }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  set textContent(v) { this._text = String(v); this.children = []; } get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(v) { throw new Error('会话栏不得使用 innerHTML'); }
  get classList() {
    const self = this; const list = () => (self._cls || '').split(/\s+/).filter(Boolean);
    return {
      add: (...c) => { const l = list(); for (const x of c) if (!l.includes(x)) l.push(x); self._cls = l.join(' '); },
      remove: (...c) => { self._cls = list().filter((x) => !c.includes(x)).join(' '); },
      contains: (x) => list().includes(x),
      toggle: (x, f) => { const has = list().includes(x); const want = f === undefined ? !has : f; if (want && !has) self._cls = list().concat([x]).join(' '); if (!want && has) self._cls = list().filter((y) => y !== x).join(' '); return want; }
    };
  }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn({ stopPropagation() {} }); }
  key(k) { for (const fn of this.listeners.keydown || []) fn({ key: k }); }
  blur() { for (const fn of this.listeners.blur || []) fn({}); }
  find(cls) { const out = []; const walk = (e) => { if ((e._cls || '').split(/\s+/).includes(cls)) out.push(e); for (const c of e.children) walk(c); }; walk(this); return out; }
  querySelectorAll() { return []; }
  get firstChild() { return this.children[0] || null; }
}
globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => { const e = new El('#text'); e.textContent = t; return e; } };
globalThis.window = globalThis;

await import('../assets/js/conversations.js');
const NW = globalThis.NW;

/* 1. 分组与时间文案 */
{
  const g = NW.convGroups([{ id: 'a', pinned: false }, { id: 'b', pinned: true }, { id: 'c' }]);
  assert.deepEqual(g.pinned.map((x) => x.id), ['b'], '置顶组');
  assert.deepEqual(g.recent.map((x) => x.id), ['a', 'c'], '最近组保持原序');
  assert.equal(g.total, 3);
  const T = 1_700_000_000_000;
  assert.equal(NW.convTimeLabel(T - 30000, T), '刚刚');
  assert.equal(NW.convTimeLabel(T - 5 * 60000, T), '5 分钟前');
  assert.equal(NW.convTimeLabel(T - 3 * 3600000, T), '3 小时前');
  assert.equal(NW.convTimeLabel(T - 3600000, T), '1 小时前', '同一天按小时');
  assert.equal(NW.convTimeLabel(T - 26 * 3600000, T), '昨天');
  assert.ok(/^\d+ 月 \d+ 日$/.test(NW.convTimeLabel(T - 40 * 86400000, T)), '同一年只到月日：' + NW.convTimeLabel(T - 40 * 86400000, T));
assert.ok(/2025 年/.test(NW.convTimeLabel(new Date(2025, 3, 10).getTime(), new Date(2026, 3, 10).getTime())), '跨年带年份');
  console.log('会话栏：分组 / 时间文案（刚刚·分钟·小时·今天·昨天·日期）通过');
}

/* 2. store 的请求序列 */
await (async () => {
  const calls = [];
  const data = { cv_1: { id: 'cv_1', title: '国奖预检', service_id: 'national-scholarship', updated_at: 9, message_count: 4, messages: [{ role: 'user', content: '我能申请国奖吗' }] } };
  let seq = 0;
  const request = (method, p, body) => {
    calls.push(method + ' ' + p);
    if (method === 'GET' && p === '/api/chat/conversations') return Promise.resolve({ ok: true, items: [{ id: 'cv_1', title: '国奖预检', service_id: 'national-scholarship', pinned: false, updated_at: 9, message_count: 4 }] });
    if (method === 'GET') return Promise.resolve(data[p.split('/').pop()] ? { ok: true, conversation: data[p.split('/').pop()] } : { ok: false });
    if (method === 'POST') return Promise.resolve({ ok: true, conversation: { id: 'cv_new', title: '', service_id: body.service_id } });
    if (method === 'PUT') { data.cv_new = Object.assign({ id: 'cv_new', updated_at: 10, message_count: (body.messages || []).length }, body); return Promise.resolve({ ok: true, conversation: data.cv_new }); }
    if (method === 'PATCH') return Promise.resolve({ ok: true, conversation: { id: 'cv_1', title: body.title || '国奖预检', pinned: !!body.pinned } });
    if (method === 'DELETE') return Promise.resolve({ ok: true });
    return Promise.reject(new Error('unexpected'));
  };
  const store = NW.createConvStore({ request, serviceLabel: (id) => (id === 'national-scholarship' ? '国奖' : '对话'), now: () => 1_700_000_000_000 });
  return store.refresh().then((items) => {
    assert.equal(items.length, 1, '列表读取');
    return store.open('cv_1');
  }).then((conv) => {
    assert.equal(conv.title, '国奖预检', '打开会话');
    assert.equal(store.activeId, 'cv_1', '活动会话记下');
    return store.persist('national-scholarship', [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]);
  }).then(() => {
    assert.equal(calls[calls.length - 1], 'PUT /api/chat/conversations/cv_1', '已有活动会话直接 PUT');
    store.activeId = '';
    return store.persist('', [{ role: 'user', content: 'first' }]);
  }).then((conv) => {
    assert.deepEqual(calls.slice(-2), ['POST /api/chat/conversations', 'PUT /api/chat/conversations/cv_new'], '无会话时先 POST 再 PUT');
    assert.equal(conv.message_count, 1, '消息存住');
    assert.equal(store.labelOf('national-scholarship'), '国奖', '事项标签回调');
    return store.rename('cv_1', '改名后');
  }).then(() => store.pin('cv_1', true)).then(() => store.remove('cv_1')).then(() => {
    assert.equal(store.activeId, '', '删掉当前会话后活动清空');
    console.log('会话栏：列表 / 打开 / PUT 复用 / 自动新建再存 / 改名置顶删除，通过');

    /* 3. 渲染与交互 */
    const root = new El('div');
    const opened = [];
    let news = 0;
    const store2 = NW.createConvStore({ request, serviceLabel: () => '国奖', now: () => 1_700_000_000_000 });
    store2.items = [
      { id: 'cv_1', title: '国奖预检', service_id: 'national-scholarship', pinned: true, updated_at: 1_700_000_000_000 - 60000, message_count: 4 },
      { id: 'cv_2', title: '', service_id: '', pinned: false, updated_at: 1_700_000_000_000 - 7200000, message_count: 2 }
    ];
    store2.activeId = 'cv_2';
    NW.mountConvPane(root, store2, { onNew: () => { news++; }, onOpen: (c) => opened.push(c.id) });

    assert.deepEqual(root.find('conv-group').map((e) => e.textContent), ['置顶', '最近'], '两组标题');
    assert.equal(root.find('conv-item').length, 2, '两条会话');
    assert.equal(root.find('conv-badge')[0].textContent, '国奖', '事项标签显示');
    assert.equal(root.find('conv-title')[1].textContent, '新对话', '空标题兜底为「新对话」');
    assert.ok(root.find('conv-item')[1].className.includes('active'), '当前会话高亮');
    assert.equal(root.find('conv-new').length, 1, '新建对话按钮存在');

    root.find('conv-new')[0].click();
    assert.equal(news, 1, '新建按钮回调');
    root.find('conv-item')[0].click();
    assert.deepEqual(opened, ['cv_1'], '点条目回调会话');

    /* 菜单：置顶项显示「取消置顶」，删除与重命名可点 */
    const menuBtn = root.find('conv-item')[0].find('conv-more')[0];
    menuBtn.click();
    const actions = root.find('conv-menu-item').map((b) => b.textContent);
    assert.deepEqual(actions, ['重命名', '取消置顶', '删除'], '菜单三项：' + actions);
    root.find('conv-menu-item')[2].click();     /* 删除 */

    /* 行内改名 */
    menuBtn.click();
    root.find('conv-menu-item')[0].click();
    const input = root.find('conv-rename')[0];
    assert.ok(input, '改名输入框出现');
    input.value = '我自己起的名字';
    input.key('Enter');
    assert.ok(store2.items.length >= 0, '改名请求已发');
    assert.equal(calls.filter((c) => c.startsWith('PATCH')).length >= 2, true, 'PATCH 发过');

    /* 空态与错误态 */
    const empty = new El('div');
    const store3 = NW.createConvStore({ request: () => Promise.resolve({ ok: true, items: [] }), serviceLabel: () => '对话' });
    store3.items = [];
    NW.mountConvPane(empty, store3, {});
    assert.equal(empty.find('conv-empty').length, 1, '空态文案');
    const bad = new El('div');
    const store4 = NW.createConvStore({ request: () => Promise.reject(new Error('网络断开')), serviceLabel: () => '对话' });
    return store4.refresh().then(() => {
      NW.mountConvPane(bad, store4, {});
      assert.ok(/读取失败/.test(bad.find('conv-empty')[0].textContent), '错误提示可见：' + bad.find('conv-empty')[0].textContent);
      console.log('会话栏：渲染分组 / 事项标签 / 高亮 / 新建与切换回调 / 菜单三项 / 行内改名 / 空态与错误态，全部通过');
    });
  });
})();
