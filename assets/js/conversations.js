/* 会话列表（对话栏）：新建 / 切换 / 重命名 / 置顶 / 删除，数据在服务端，换设备不丢。
 * 约定：只用 document.createElement + textContent（不写 innerHTML），便于无浏览器环境测试。
 */
(function () {
  var NW = globalThis.NW || (globalThis.NW = {});

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function timeLabel(ts, now) {
    var t = Number(ts) || 0; var nowMs = Number(now) || Date.now();
    if (!t) return '';
    var diff = Math.max(0, nowMs - t);
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    var d = new Date(t); var today = new Date(nowMs);
    var sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
    if (sameDay) return Math.floor(diff / 3600000) + ' 小时前';
    var y = new Date(nowMs - 86400000);
    if (d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate()) return '昨天';
    return (d.getFullYear() === today.getFullYear() ? '' : d.getFullYear() + ' 年') + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
  }

  /* 分组：置顶在前，其余按活跃时间 */
  function convGroups(items) {
    var list = (items || []).slice();
    var pinned = list.filter(function (c) { return c.pinned; });
    var recent = list.filter(function (c) { return !c.pinned; });
    return { pinned: pinned, recent: recent, total: list.length };
  }

  function createConvStore(opts) {
    var request = opts.request;              /* request(method, path, body) -> Promise<object> */
    var serviceLabel = opts.serviceLabel || function () { return '对话'; };
    var now = opts.now || function () { return Date.now(); };
    var store = { items: [], activeId: '', loading: false, error: '' };

    function refresh() {
      store.loading = true;
      return request('GET', '/api/chat/conversations').then(function (res) {
        store.items = (res && res.items) || [];
        store.error = '';
        if (store.activeId && !store.items.some(function (c) { return c.id === store.activeId; })) store.activeId = '';
        return store.items;
      }, function (err) {
        store.error = (err && err.message) || '会话列表读取失败';
        return [];
      }).then(function (x) { store.loading = false; return x; });
    }

    /* 打开：返回该会话的消息，供对话区灌回 */
    function open(id) {
      return request('GET', '/api/chat/conversations/' + encodeURIComponent(id)).then(function (res) {
        var conv = res && res.conversation;
        if (!conv) return null;
        store.activeId = conv.id;
        return conv;
      });
    }

    function persist(serviceId, messages) {
      var body = { service_id: serviceId || '', messages: messages || [] };
      if (store.activeId) return request('PUT', '/api/chat/conversations/' + encodeURIComponent(store.activeId), body).then(function (r) { return r && r.conversation; });
      return request('POST', '/api/chat/conversations', { service_id: body.service_id }).then(function (r) {
        store.activeId = r && r.conversation && r.conversation.id;
        return request('PUT', '/api/chat/conversations/' + encodeURIComponent(store.activeId), body).then(function (r2) { return r2 && r2.conversation; });
      });
    }

    function startNew() { store.activeId = ''; return Promise.resolve(null); }
    function rename(id, title) { return request('PATCH', '/api/chat/conversations/' + encodeURIComponent(id), { title: title }).then(refresh); }
    function pin(id, on) { return request('PATCH', '/api/chat/conversations/' + encodeURIComponent(id), { pinned: !!on }).then(refresh); }
    function drop(id) {
      return request('DELETE', '/api/chat/conversations/' + encodeURIComponent(id)).then(refresh).then(function (x) {
        if (store.activeId === id) store.activeId = '';
        return x;
      });
    }

    store.refresh = refresh; store.open = open; store.persist = persist; store.startNew = startNew;
    store.rename = rename; store.pin = pin; store.remove = drop;
    store.timeLabel = function (ts) { return timeLabel(ts, now()); };
    store.labelOf = serviceLabel;
    return store;
  }

  /* 渲染会话栏：hooks = { onNew, onOpen(conv), onDeleted(id) } */
  function mountConvPane(root, store, hooks) {
    hooks = hooks || {};

    var openMenuEl = null;

    function render() {
      root.textContent = '';                     /* 桩环境无 removeChild，用 textContent 清空 */
      var head = document.createElement('div');
      head.className = 'conv-head';
      var newBtn = document.createElement('button');
      newBtn.className = 'conv-new';
      newBtn.type = 'button';
      newBtn.appendChild(document.createElement('span')).textContent = '＋';
      var newLabel = document.createElement('span');
      newLabel.textContent = '新建对话';
      newBtn.appendChild(newLabel);
      newBtn.addEventListener('click', function () { if (hooks.onNew) hooks.onNew(); });
      head.appendChild(newBtn);
      root.appendChild(head);

      var groups = convGroups(store.items);
      var box = document.createElement('div');
      box.className = 'conv-list';
      root.appendChild(box);

      if (store.error) {
        var err = document.createElement('p');
        err.className = 'conv-empty';
        err.textContent = '对话列表读取失败（' + store.error + '），稍后重试或刷新页面';
        box.appendChild(err);
        return;
      }
      if (!store.items.length) {
        var empty = document.createElement('p');
        empty.className = 'conv-empty';
        empty.textContent = '还没有对话。新建一个，或直接提问，会自动记在这里。';
        box.appendChild(empty);
        return;
      }

      [['置顶', groups.pinned], ['最近', groups.recent]].forEach(function (pair) {
        var name = pair[0]; var items = pair[1];
        if (!items.length) return;
        var title = document.createElement('div');
        title.className = 'conv-group';
        title.textContent = name;
        box.appendChild(title);
        items.forEach(function (c) { box.appendChild(row(c)); });
      });
    }

    function row(c) {
      var item = document.createElement('div');
      item.className = 'conv-item' + (c.id === store.activeId ? ' active' : '');
      item.setAttribute('data-id', c.id);

      var badge = document.createElement('span');
      badge.className = 'conv-badge';
      badge.textContent = store.labelOf(c.service_id).slice(0, 4);
      item.appendChild(badge);

      var main = document.createElement('div');
      main.className = 'conv-main';
      var titleEl = document.createElement('div');
      titleEl.className = 'conv-title';
      titleEl.textContent = c.title || '新对话';
      var meta = document.createElement('div');
      meta.className = 'conv-meta';
      meta.textContent = store.timeLabel(c.updated_at) + ' · ' + (c.message_count || 0) + ' 条';
      main.appendChild(titleEl);
      main.appendChild(meta);
      item.appendChild(main);

      var more = document.createElement('button');
      more.className = 'conv-more';
      more.type = 'button';
      more.textContent = '⋯';
      more.setAttribute('aria-label', '会话操作');
      item.appendChild(more);

      item.addEventListener('click', function () { if (hooks.onOpen) hooks.onOpen(c); });

      more.addEventListener('click', function (ev) {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        openMenu(item, c, titleEl);
      });
      return item;
    }

    function closeMenus() {
      if (openMenuEl) openMenuEl.hidden = true;   /* 桩环境无 removeChild：隐藏即可，整栏重绘时自然清掉 */
      openMenuEl = null;
    }

    function openMenu(item, c, titleEl) {
      closeMenus();
      var menu = document.createElement('div');
      menu.className = 'conv-menu';
      [
        ['重命名', function () { editTitle(c, titleEl); }],
        [c.pinned ? '取消置顶' : '置顶', function () { store.pin(c.id, !c.pinned).then(render); }],
        ['删除', function () { store.remove(c.id).then(function () { if (hooks.onDeleted) hooks.onDeleted(c.id); }); }]
      ].forEach(function (pair) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'conv-menu-item' + (pair[0] === '删除' ? ' danger' : '');
        b.textContent = pair[0];
        b.addEventListener('click', function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          closeMenus();
          pair[1]();
        });
        menu.appendChild(b);
      });
      item.appendChild(menu);
      openMenuEl = menu;
    }

    /* 行内改名，不用浏览器 prompt */
    function editTitle(c, target) {
      if (!target) return;
      var input = document.createElement('input');
      input.className = 'conv-rename';
      input.type = 'text';
      input.value = c.title || '';
      input.maxLength = 60;
      target.textContent = '';
      target.appendChild(input);
      var done = false;
      function commit() {
        if (done) return;
        done = true;
        var value = (input.value || '').trim();
        if (value && value !== c.title) store.rename(c.id, value).then(render);
        else render();
      }
      input.addEventListener('keydown', function (ev) {
        var k = ev && ev.key;
        if (k === 'Enter') commit();
        if (k === 'Escape') { done = true; render(); }
      });
      input.addEventListener('blur', commit);
    }

    store.render = render;
    render();
    return { render: render };
  }

  NW.convGroups = convGroups;
  NW.convTimeLabel = timeLabel;
  NW.createConvStore = createConvStore;
  NW.mountConvPane = mountConvPane;
})();
