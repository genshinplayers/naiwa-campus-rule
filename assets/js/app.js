(function () {
  var NW = window.NW;
  var S = {
    conv: null, /* 当前视图绑定的会话 {id, service_id, title} */
    mode: 'lite',
    services: (NW.Services && NW.Services.services) || [],
    groups: (NW.Services && NW.Services.groups) || [],
    serviceId: null,
    service: null,
    tab: 'precheck',
    facts: Object.assign({}, NW.defaultFacts),
    pack: null,
    verdict: null,
    rules: [],
    uploads: [],
    user: null,
    adminFilter: 'pending',
    threads: {},
    publishedPacks: {},
    chatChecks: {},
    models: [],
    modelId: '',
    modelTesting: false
  };

  /* ---------------- 可选模型：后端逐个实测，只返回可用模型 ---------------- */
  function selectedModel() {
    return S.models.filter(function (m) { return m.id === S.modelId; })[0] || null;
  }
  function renderModelSelectors() {
    var label = S.modelTesting ? '检测可用模型…' : (selectedModel() ? selectedModel().label : '自动选择');
    ['homeModelLabel', 'serviceModelLabel'].forEach(function (id) { var el = $(id); if (el) el.textContent = label; });
    ['homeModelBtn', 'serviceModelBtn'].forEach(function (id) {
      var btn = $(id); if (!btn) return;
      var dot = btn.querySelector('.model-dot');
      if (dot) dot.className = 'model-dot' + (S.modelTesting ? ' is-loading' : '');
      btn.setAttribute('aria-expanded', 'false');
    });
    ['homeModelMenu', 'serviceModelMenu'].forEach(function (id) { if ($(id)) $(id).hidden = true; });
  }
  function renderModelMenu(menu) {
    if (!menu) return;
    clear(menu);
    var head = h('div', 'model-menu-head');
    head.appendChild(h('span', null, S.modelTesting ? '正在逐个测试可用性…' : '实测可用模型'));
    var refresh = h('button', 'model-refresh', '重新测试');
    refresh.type = 'button';
    refresh.addEventListener('click', function (e) { e.stopPropagation(); loadModels(true); });
    head.appendChild(refresh);
    menu.appendChild(head);
    if (!S.models.length && !S.modelTesting) {
      menu.appendChild(h('div', 'model-menu-head', '暂无可用模型；服务端仍会按优先级自动回退'));
      return;
    }
    S.models.forEach(function (m) {
      var btn = h('button', 'model-item' + (m.id === S.modelId ? ' is-selected' : ''));
      btn.type = 'button'; btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', m.id === S.modelId ? 'true' : 'false');
      var main = h('span', 'model-item-main');
      main.appendChild(h('span', 'model-item-name', m.label || m.id));
      var sub = h('span', 'model-item-sub', (m.providerLabel || (m.provider === 'zhipu' ? 'GLM' : '硅基流动')) + (m.note ? ' · ' + m.note : ''));
      main.appendChild(sub);
      btn.appendChild(main);
      btn.appendChild(h('span', 'model-badge', m.badge || '免费'));
      btn.appendChild(h('span', 'model-meta', m.latency_ms != null ? (m.latency_ms + 'ms') : ''));
      if (m.id === S.modelId) btn.appendChild(h('span', 'model-check', '✓'));
      btn.addEventListener('click', function () { selectModel(m.id); });
      menu.appendChild(btn);
    });
  }
  function closeModelMenus() {
    ['homeModelMenu', 'serviceModelMenu'].forEach(function (id) { if ($(id)) $(id).hidden = true; });
    ['homeModelBtn', 'serviceModelBtn'].forEach(function (id) { if ($(id)) $(id).setAttribute('aria-expanded', 'false'); });
  }
  function toggleModelMenu(btnId, menuId) {
    var btn = $(btnId), menu = $(menuId);
    if (!btn || !menu) return;
    var open = menu.hidden;
    closeModelMenus();
    if (!open) return;
    renderModelMenu(menu);
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
  }
  function selectModel(id) {
    if (!id) return;
    S.modelId = id;
    try { localStorage.setItem('nw_model_id', id); } catch (e) { /* ignore */ }
    closeModelMenus();
    renderModelSelectors();
  }

  function bindModelPicker(btnId, menuId) {
    var btn = $(btnId);
    if (btn) btn.addEventListener('click', function (e) { e.stopPropagation(); toggleModelMenu(btnId, menuId); });
  }
  async function loadModels(force) {
    if (S.mode !== 'full') return;
    S.modelTesting = true; renderModelSelectors();
    try {
      var res = await api('/api/models' + (force ? '?refresh=1' : ''));
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || ('HTTP ' + res.status));
      S.models = Array.isArray(d.models) ? d.models : [];
      if (!S.modelId || !S.models.some(function (m) { return m.id === S.modelId; })) {
        S.modelId = S.models.length ? S.models[0].id : '';
      }
      if (S.modelId) { try { localStorage.setItem('nw_model_id', S.modelId); } catch (e) { /* ignore */ } }
    } catch (e) {
      S.models = [];
    }
    S.modelTesting = false;
    renderModelSelectors();
  }

  function $(id) { return document.getElementById(id); }
  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function download(name, text, type) {    var blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  }
  function serviceById(id) { return S.services.filter(function (s) { return s.id === id; })[0] || null; }
  function api(url, opts) { return fetch(url, Object.assign({ credentials: 'same-origin' }, opts || {})); }

  /* ---------------- 对话附件：上传 → 服务端抽正文 → 随下一条消息一起发送 ---------------- */
  var pendingAttachments = {}; /* 线程 key → [{id,name,size,chars}] */
  function sizeText(chars) {
    if (!chars) return '';
    return chars > 10000 ? (chars / 10000).toFixed(1) + ' 万字' : chars.toLocaleString() + ' 字';
  }
  /* 文件标签统一用「名称 + 状态」两段，不用 emoji，宽度自适应省略号 */
  function attachChip(file, status) {
    var chip = h('span', 'attach-chip' + (status && status.fail ? ' is-fail' : status && status.loading ? ' is-loading' : ''));
    chip.appendChild(h('span', 'attach-name', file.name || '文件'));
    chip.appendChild(h('span', 'attach-size', status ? status.text : sizeText(file.chars)));
    return chip;
  }
  function uploadChatFile(key, listEl, file) {
    if (!file) return;
    if (!/\.(docx|md|txt|html?)$/i.test(file.name)) { alert('暂只支持 .docx / .md / .txt / .html；PDF、图片请先转成文字'); return; }
    if (file.size > 8 * 1024 * 1024) { alert('文件请小于 8MB'); return; }
    var chip = attachChip({ name: file.name }, { loading: true, text: '上传中…' });
    listEl.hidden = false; listEl.appendChild(chip);
    var headers = { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) };
    fetch('/api/chat/files', { method: 'POST', credentials: 'same-origin', headers, body: file }).then(function (res) { return res.json().then(function (d) { if (!res.ok || !d.ok) throw new Error(d.message || ('HTTP ' + res.status)); return d; }); }).then(function (d) {
      chip.textContent = ''; chip.className = 'attach-chip';
      chip.appendChild(h('span', 'attach-name', d.file.name));
      chip.appendChild(h('span', 'attach-size', sizeText(d.file.chars)));
      var x = h('button', null, '×'); x.type = 'button'; x.title = '移除'; x.setAttribute('aria-label', '移除附件');
      chip.appendChild(x);
      (pendingAttachments[key] = pendingAttachments[key] || []).push(d.file);
      x.addEventListener('click', function () { chip.remove(); pendingAttachments[key] = (pendingAttachments[key] || []).filter(function (f) { return f.id !== d.file.id; }); if (!pendingAttachments[key].length) listEl.hidden = true; });
    }).catch(function (err) {
      chip.className = 'attach-chip is-fail';
      chip.textContent = '';
      chip.appendChild(h('span', 'attach-name', file.name));
      chip.appendChild(h('span', 'attach-size', err.message || '上传失败'));
    });
  }
  function bindAttachmentButton(btnId, inputId, listId, keyFn) {
    var btn = $(btnId), input = $(inputId), list = $(listId);
    if (!btn || !input || !list) return;
    btn.addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () { uploadChatFile(keyFn(), list, input.files && input.files[0]); input.value = ''; });
  }
  function appendAttachmentChips(bubble, files) {
    if (!bubble || !files || !files.length) return;
    files.forEach(function (f) {
      var chip = h('span', 'attach-chip');
      chip.appendChild(h('span', 'attach-name', f.name || '文件'));
      if (f.chars) chip.appendChild(h('span', 'attach-size', sizeText(f.chars)));
      bubble.appendChild(chip);
    });
  }
  function groupById(id) { return S.groups.filter(function (g) { return g.id === id; })[0] || null; }

  /* ---------------- 路由 ---------------- */
  function navigate(path) { if (location.hash !== '#' + path) location.hash = path; else renderRoute(); }
  function renderRoute() {
    var hash = (location.hash || '#/').replace(/^#/, '');
    var parts = hash.split('/').filter(Boolean);
    ['view-home', 'view-service', 'view-rules', 'view-sources', 'view-export', 'view-admin'].forEach(function (id) { $(id).hidden = true; });

    if (!parts.length) { $('view-home').hidden = false; S.service = null; S.serviceId = null; S.tab = 'precheck'; renderHome(); setActiveNav(null); return; }
    if (parts[0] === 'service' && parts[1]) {
      $('view-service').hidden = false;
      S.tab = parts[2] || (parts[1] === 'graduate-recommendation' ? 'rules' : 'precheck');
      renderService(parts[1]);
      setActiveNav(parts[1]);
      return;
    }
    if (parts[0] === 'rules') { $('view-rules').hidden = false; renderRulesView(); setActiveNav('rules'); return; }
    if (parts[0] === 'admin') {
      $('view-admin').hidden = false;
      if (parts[1] === 'imports') S.adminFilter = 'imports';
      var importRule;
      try { importRule = decodeURIComponent(parts[2] || ''); } catch (error) { /* Ignore invalid route. */ }
      renderAdminView(importRule);
      setActiveNav('admin');
      return;
    }
    if (parts[0] === 'sources') { $('view-sources').hidden = false; renderSources(); setActiveNav('sources'); return; }
    if (parts[0] === 'export') { $('view-export').hidden = false; updatePreview(); setActiveNav('export'); return; }
    $('view-home').hidden = false; renderHome(); setActiveNav(null);
  }
  function setActiveNav(id) {
    document.querySelectorAll('.nav-service, .side-tools a, .top-nav a').forEach(function (a) {
      var isHome = id === null && a.getAttribute('href') === '#/';
      a.classList.toggle('active', isHome || a.dataset.route === id || a.getAttribute('href') === '#/service/' + id);
    });
  }

  function rulePackForService(id) {
    return (id === 'national-scholarship' || id === 'inspirational-scholarship') ? (S.publishedPacks[id] || NW.pack) : null;
  }

  function applicationWindowLabel(deadline) {
    return NW.applicationWindowLabel(deadline, Date.now());
  }

  function serviceWindowLabel(service) {
    var pack = rulePackForService(service.id);
    var clause = pack && pack.clauses.find(function (item) { return item.deadline; });
    return applicationWindowLabel(clause && clause.deadline);
  }

  /* ---------------- 侧栏 ---------------- */
  function renderSidebar() {
    var nav = $('serviceNav'); clear(nav);
    var count = $('sideCount'); if (count) count.textContent = S.services.length + ' 项';
    var q = ($('serviceSearch').value || '').trim().toLowerCase();
    S.groups.slice().sort(function (a, b) { return a.order - b.order; }).forEach(function (g) {
      var services = S.services.filter(function (s) { return s.group === g.id; }).filter(function (s) {
        if (!q) return true;
        return (s.name + ' ' + (s.keywords || []).join(' ')).toLowerCase().indexOf(q) !== -1;
      });
      if (!services.length) return;
      var group = h('div', 'nav-group');
      group.appendChild(h('div', 'nav-group-title', g.name));
      services.forEach(function (s) {
        var a = h('a', 'nav-service');
        a.href = '#/service/' + s.id;
        a.dataset.route = s.id;
        var windowLabel = serviceWindowLabel(s);
        var outsideWindow = windowLabel && windowLabel !== '本期开放';
        a.appendChild(h('span', 'nav-dot ' + (outsideWindow || s.status === 'review' ? 'warn' : s.status === 'active' ? 'ok' : 'idle')));
        a.appendChild(h('span', 'nav-name', s.name));
        if (outsideWindow) a.appendChild(h('span', 'nav-tag', windowLabel));
        if (s.status === 'planned') {
          var hasOfficial = sourcesForService(s).some(function (source) { return Boolean(source.date); });
          a.appendChild(h('span', 'nav-tag', hasOfficial ? '可查资料' : '筹备'));
        }
        group.appendChild(a);
      });
      nav.appendChild(group);
    });
    if (!nav.firstChild) nav.appendChild(h('div', 'side-empty', '没有匹配的服务'));
  }

  /* ---------------- 首页 ---------------- */
  function renderHome() {
    renderSidebar();
    renderHeroStats();
    renderAgentThread($('homeThread'), 'home', greetingText('home'));
    syncConversation();
    var cards = $('domainCards'); clear(cards);
    S.groups.slice().sort(function (a, b) { return a.order - b.order; }).forEach(function (g) {
      var services = S.services.filter(function (s) { return s.group === g.id; });
      var card = h('div', 'domain-card');
      card.dataset.group = g.id;
      var top = h('div', 'domain-top');
      top.appendChild(h('span', 'domain-mark', g.name.slice(0, 1)));
      var titles = h('div', 'domain-titles');
      titles.appendChild(h('div', 'domain-title', g.name));
      titles.appendChild(h('div', 'domain-sub', services.length + ' 个服务 · ' + services.filter(function (s) { return s.status === 'active'; }).length + ' 项已接入'));
      top.appendChild(titles);
      card.appendChild(top);
      var ul = h('div', 'domain-services');
      services.slice(0, 4).forEach(function (s) {
        var a = h('a', null, s.name);
        a.href = '#/service/' + s.id;
        if (s.status === 'planned') {
          var hasOfficial = sourcesForService(s).some(function (source) { return Boolean(source.date); });
          a.appendChild(h('span', 'mini-tag', hasOfficial ? '可查资料' : '筹备'));
        }
        ul.appendChild(a);
      });
      card.appendChild(ul);
      cards.appendChild(card);
    });
    renderPromptBar($('promptBar'));
    var recent = $('recentList'); clear(recent);
    var ids = [];
    try { ids = JSON.parse(localStorage.getItem('recent.services') || '[]'); } catch (e) { ids = []; }
    if (!ids.length) recent.appendChild(h('div', 'hint', '还没有使用记录。先从一个服务开始。'));
    ids.slice(0, 6).forEach(function (id) {
      var s = serviceById(id); if (!s) return;
      var a = h('a', 'recent-item', s.name); a.href = '#/service/' + s.id; recent.appendChild(a);
    });
  }

  function renderHeroStats() {
    var host = $('heroStats'); if (!host) return; clear(host);
    var active = S.services.filter(function (s) { return s.status === 'active'; }).length;
    var rows = [
      [S.services.length, '项服务'],
      [S.groups.length, '大领域'],
      [active, '项已接入'],
      [5, '态判定']
    ];
    rows.forEach(function (r) {
      var d = h('div', 'hero-stat');
      d.appendChild(h('b', null, String(r[0])));
      d.appendChild(h('span', null, r[1]));
      host.appendChild(d);
    });
  }

  var lastChatWrite = 0;

  function chatStoragePrefix(user) {
    return 'naiwa.chat.v1.' + encodeURIComponent(user.id) + '.';
  }

  function showChatStorageStatus(failed) {
    $('homeChatStorageStatus').hidden = !failed;
    $('serviceChatStorageStatus').hidden = !failed;
  }

  function restoreChatHistory(user) {
    S.threads = {};
    S.chatChecks = {};
    showChatStorageStatus(false);
    if (!user.id) { showChatStorageStatus(true); return; }

    var prefix = chatStoragePrefix(user);
    var failed = false;
    try {
      Object.keys(localStorage).filter(function (key) {
        return key.startsWith(prefix);
      }).sort().forEach(function (key) {
        try {
          var record = JSON.parse(localStorage.getItem(key));
          if (!record || typeof record.thread !== 'string' || !record.message ||
              !['assistant', 'user'].includes(record.message.role) || typeof record.message.content !== 'string') return;
          if (record.thread !== 'home' && !record.thread.startsWith('svc:')) return;
          var thread = S.threads[record.thread] || (S.threads[record.thread] = []);
          thread.push(record.message);
          if (record.message.role === 'user') {
            if (record.checkState) S.chatChecks[record.thread] = record.checkState;
            else delete S.chatChecks[record.thread];
          }
          lastChatWrite = Math.max(lastChatWrite, Number(key.slice(prefix.length).split('-')[0]) || 0);
        } catch (error) {
          failed = true;
        }
      });
    } catch (error) {
      failed = true;
    }
    if (failed) showChatStorageStatus(true);
  }

  function recordChatMessage(user, key, message, checkState) {
    // Separate records let tabs append without overwriting each other's messages.
    var isCurrentAccount = S.user && S.user.id === user.id;
    try {
      if (user.id) {
        lastChatWrite = Math.max(Date.now(), lastChatWrite + 1);
        var storageKey = chatStoragePrefix(user) + String(lastChatWrite).padStart(13, '0') + '-' + crypto.randomUUID();
        localStorage.setItem(storageKey, JSON.stringify({ thread: key, message: message, checkState: checkState }));
      }
    } catch (error) {
      if (isCurrentAccount) showChatStorageStatus(true);
    }

    if (isCurrentAccount) {
      var thread = S.threads[key] || (S.threads[key] = []);
      thread.push(message);
    }
    return isCurrentAccount;
  }

  function appendChatMessage(host, message, onAnswer) {
    if (message.check) { appendScholarshipCheck(host, message); return; }
    /* 带 agent 的回复一律按 markdown 渲染：判定依据/依据原文才能折叠（历史消息也适用）。
       历史会话从后端恢复时可能丢了 agent 标记，所以正文里出现依据标题也强制走 markdown，
       否则会退化成纯文本、折叠直接失效。 */
    var bodyText = String(message.content || '');
    var asMd = Boolean(message.markdown || message.agent || /(依据原文：|判定依据：)/.test(bodyText));
    var row = appendAgentMessage(host, message.role, asMd ? null : message.content);
    var bubble = row.querySelector('.msg-bubble');
    if (message.attachments) appendAttachmentChips(bubble, message.attachments);
    if (asMd) bubble.appendChild(NW.renderChatMarkdown(message.content));
    if (message.sources) appendOfficialEvidence(bubble, message.sources);
    if (message.agent && NW.appendAgentTrace) { bubble.__message = message; NW.appendAgentTrace(bubble, message.agent, onAnswer); }
  }

  /* 追问选项回传：把选项文案作为下一条用户消息发送到同一线程 */
  function threadAnswer(key, host) {
    return function (label) {
      var home = key === 'home';
      var input = $(home ? 'chatInput' : 'serviceChatInput');
      if (!input) return;
      input.value = label;
      sendAgentMessage(key, host, input, home ? null : serviceById(key.slice(4)));
    };
  }


  /* ---------------- 会话（对话列表）---------------- */
  var convStore = null, convPane = null, convPending = null;

  function greetingText(key) {
    if (key === 'home') return '你好，我是奶蛙。你可以直接问我奖学金、综测、困难认定、转专业或学分认定，也可以从左侧选一个服务。';
    var srv = serviceById(key.slice(4));
    return '我是奶蛙。关于「' + (srv ? srv.name : '本服务') + '」，你可以直接描述情况，我会按规则逐条核对；信息不足时会追问。';
  }
  function viewThreadKey() { return S.serviceId ? 'svc:' + S.serviceId : 'home'; }
  function threadHost(key) { return $(key === 'home' ? 'homeThread' : 'serviceThread'); }

  /* 打开一个历史会话：把消息灌回对应线程；服务不同就先跳路由，路由渲染完再接 */
  function applyConversation(conv) {
    var key = conv.service_id ? 'svc:' + conv.service_id : 'home';
    S.conv = { id: conv.id, service_id: conv.service_id || '', title: conv.title || '' };
    S.threads[key] = (conv.messages || []).filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant') && m.content; })
      .map(function (m) { return { role: m.role, content: m.content, attachments: m.attachments, agent: m.agent || null }; });
    var host = threadHost(key);
    if (host) renderAgentThread(host, key, greetingText(key));
    if (convPane) convPane.render();
  }

  function openConversation(c) {
    if (!convStore) return;
    convStore.open(c.id).then(function (conv) {
      if (!conv) { if (convPane) convPane.render(); return; }
      var want = conv.service_id ? 'svc:' + conv.service_id : 'home';
      if (want !== viewThreadKey()) { convPending = conv; navigate(conv.service_id ? '/service/' + conv.service_id : '/'); return; }
      applyConversation(conv);
    }, function () { if (convStore) convStore.error = '会话打不开'; if (convPane) convPane.render(); });
  }

  /* 新建对话：清空当前视图，第一条消息发出时才真正落库，避免攒一堆空会话 */
  function newConversation() {
    var key = viewThreadKey();
    if (convStore) convStore.startNew();
    S.conv = null; convPending = null;
    S.threads[key] = [];
    delete S.chatChecks[key];
    var host = threadHost(key);
    if (host) renderAgentThread(host, key, greetingText(key));
    if (convPane) convPane.render();
    var input = $(key === 'home' ? 'chatInput' : 'serviceChatInput');
    if (input) input.focus();
  }

  /* 视图切换后同步：绑定的会话不属于当前视图就当作新对话；有待接会话先接上 */
  function syncConversation() {
    if (!convStore) return;
    var key = viewThreadKey();
    if (convPending && ((convPending.service_id ? 'svc:' + convPending.service_id : 'home') === key)) {
      var pending = convPending; convPending = null; applyConversation(pending); return;
    }
    if (S.conv && ((S.conv.service_id ? 'svc:' + S.conv.service_id : 'home') !== key)) { S.conv = null; convStore.startNew(); }
    if (convPane) convPane.render();
  }

  function convPersist(key, service) {
    if (!convStore || !S.user || S.mode !== 'full') return;
    var msgs = (S.threads[key] || []).filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant') && m.content; })
      .map(function (m) { return { role: m.role, content: m.content, attachments: m.attachments, agent: m.agent || undefined }; });
    convStore.persist(service ? service.id : '', msgs).then(function (conv) {
      if (conv) S.conv = { id: conv.id, service_id: conv.service_id || '', title: conv.title || '' };
      return convStore.refresh();
    }).then(function () { if (convPane) convPane.render(); }).catch(function () { if (convPane) convPane.render(); });
  }

  function initConversations() {
    if (!S.user || S.mode !== 'full' || !NW.createConvStore || !$('convPane')) return;
    convStore = NW.createConvStore({
      request: function (method, path, body) {
        return api(path, { method: method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
          .then(function (res) { return res.json().then(function (x) { if (!res.ok || !x.ok) throw new Error(x.message || ('HTTP ' + res.status)); return x; }); });
      },
      serviceLabel: function (id) {
        var srv = serviceById(id);
        if (!srv) return '通用';
        var short = srv.short || srv.abbr || '';
        return short || String(srv.name || '对话').slice(0, 4);
      },
      now: function () { return Date.now(); }
    });
    convPane = NW.mountConvPane($('convPane'), convStore, {
      onNew: newConversation,
      onOpen: openConversation,
      onDeleted: function (id) { if (S.conv && S.conv.id === id) newConversation(); }
    });
    convStore.refresh().then(function () { convPane.render(); syncConversation(); });
  }

  function renderAgentThread(host, key, greeting) {
    if (!host) return;
    host.dataset.threadKey = key;
    host.dataset.greeting = greeting;
    clear(host);
    appendAgentMessage(host, 'assistant', greeting);
    var onAnswer = threadAnswer(key, host);
    (S.threads[key] || []).forEach(function (message) { appendChatMessage(host, message, onAnswer); });
    host.scrollTop = host.scrollHeight;
  }

  function appendAgentMessage(host, role, text, typing) {
    var row = h('div', 'agent-msg ' + role);
    var avatar = h('div', 'msg-avatar' + (role === 'user' ? '' : ' msg-avatar-agent'), role === 'user' ? '我' : '奶');
    if (role !== 'user') avatar.setAttribute('aria-hidden', 'true');
    row.appendChild(avatar);
    var bubble = h('div', 'msg-bubble' + (typing ? ' is-typing' : ''), text);
    if (typing) bubble.setAttribute('role', 'status');
    row.appendChild(bubble);
    host.appendChild(row);
    host.scrollTop = host.scrollHeight;
    return row;
  }

  function appendScholarshipCheck(host, message) {
    var row = appendAgentMessage(host, 'assistant', message.content);
    var bubble = row.querySelector('.msg-bubble');
    var result = message.check;
    if (!result.verdict) return;
    var verdict = result.verdict;
    if (verdict.scope_state === 'applicable') {
      var link = h('a', 'source-link', '打开预检与完整材料');
      link.href = '#/service/' + result.serviceId;
      link.addEventListener('click', function (event) {
        event.preventDefault();
        S.pendingPrecheck = result;
        navigate('/service/' + result.serviceId);
      });
      bubble.appendChild(h('br'));
      bubble.appendChild(link);
      if (verdict.citations.length) {
        var details = h('details', 'chat-basis');
        details.appendChild(h('summary', null, '核对通知原文摘录'));
        verdict.citations.forEach(function (citation) {
          details.appendChild(h('p', null, '[' + citation.clause_id + '] ' + citation.article + ' · ' + citation.quote));
        });
        bubble.appendChild(details);
      }
    }
  }

  function asksScholarshipRule(message) {
    var text = message.normalize('NFKC').trim();
    if (/志愿|义工|工时/.test(text)) return true;
    if (/(?:我|本人).{0,12}(?:能|可|符合|有资格|申请|参评|申报|评上|拿到)|(?:还能|还可以|是否可以|能否|可以|能不能|可不可以).{0,6}(?:申请|申报|参评|评上)|预检|帮我判断|帮我看看|帮我核对|我符合|我有资格|我够不够|够不够格/.test(text)) return false;
    var asksQuestion = /[?？]|吗[。！!]?$|么[。！!]?$|什么|哪些|多少|几|怎么|如何|是否|有无|有没有/.test(text);
    return asksQuestion && /要求|条件|门槛|标准|排名|绩点|挂科|不及格|年级|截止|时间|材料|流程|怎么申请|如何申请|兼得|冲突|金额|多少钱|比例|加分|计分|构成|名额|怎么算|如何算|计算方法|评审对象|对象|范围|资格|谁能|哪些人|覆盖/.test(text) &&
      !/(?:我有|我没有|我已|我是|本人|我目前)|(?:前|排名)\s*\d+(?:\.\d+)?\s*%/.test(text);
  }

  function scholarshipCheck(key, service, text) {
    if (service && !NW.scholarshipIds.includes(service.id)) return null;
    if (/原文|附件|下载|文件|查找.{0,5}通知|综测怎么|综测如何|保研|推免|竞赛库|人工智能挑战赛/.test(text)) {
      delete S.chatChecks[key];
      return null;
    }
    if (!service && /综测|学分认定|报销|缓考|重修|免修|转专业条件/.test(text) &&
        !/国家奖学金|国奖|国家励志奖学金|国励/.test(text)) {
      delete S.chatChecks[key];
      return null;
    }
    if (asksScholarshipRule(text)) return null;
    var check = NW.scholarshipIntent(text, service ? service.id : '', S.user && S.user.college, S.chatChecks[key]);
    if (!check) {
      delete S.chatChecks[key];
      return null;
    }
    if (check.clarification) {
      delete S.chatChecks[key];
      return { role: 'assistant', content: check.clarification };
    }
    S.chatChecks[key] = check;
    var pack = rulePackForService(check.serviceId);
    if (pack.scope && ((check.batchYear && check.batchYear !== pack.scope.batch_year) ||
        (check.batchHalf && !pack.scope.batch.includes(check.batchHalf)))) {
      delete S.chatChecks[key];
      return null;
    }
    var verdict = NW.evaluate(pack, check.facts);
    var lines = [serviceById(check.serviceId).name + ' · ' + pack.title,
      (verdict.exception_applied ? '适用例外' : NW.conclusionMeta[verdict.conclusion].label) + '。' + verdict.summary];
    if (verdict.scope_state !== 'outside' && verdict.deadline) {
      var label = applicationWindowLabel(verdict.deadline);
      if (label) lines.push('申请状态：' + label + '。通知时间：' + verdict.deadline.window + '（北京时间）[' + verdict.deadline.clause_id + ']');
    }
    if (verdict.missing_facts.length) {
      lines.push(verdict.missing_facts.map(function (item) { return item.question; }).join('\n'));
    }
    if (verdict.scope_state === 'applicable') {
      var decisions = verdict.conditions.filter(function (clause) { return clause.state !== 'INFO'; });
      if (decisions.length) lines.push('判定依据：' + decisions.map(function (clause) { return '[' + clause.clause_id + '] ' + clause.heading + ' · ' + NW.stateLabel[clause.state]; }).join('；'));
    }
    return { role: 'assistant', content: lines.join('\n'), check: { serviceId: check.serviceId, facts: check.facts, verdict: verdict } };
  }

  function appendOfficialEvidence(bubble, sources) {
    if (!sources.length) return;
    var group = h('details', 'chat-basis');
    group.appendChild(h('summary', null, '查看官网依据与摘录（' + sources.length + ' 项）'));
    sources.forEach(function (source) {
      var entry = h('div', 'chat-source');
      entry.appendChild(officialSourceLink('[' + source.label + '] ' + source.title, source.url));
      entry.appendChild(h('p', 'source-meta', source.level + ' · ' + source.audience + ' · ' + source.date));
      if (source.attachmentUrl) entry.appendChild(officialSourceLink('打开来源附件', source.attachmentUrl));
      (source.excerpts || []).forEach(function (excerpt) {
        entry.appendChild(h('p', 'chat-source-quote', (excerpt.page ? 'PDF 第 ' + excerpt.page + ' 页 · ' : '') + excerpt.text.slice(0, 1050)));
      });
      group.appendChild(entry);
    });
    bubble.appendChild(group);
  }

  function buildAgentContext(service) {
    var lines = [];
    if (service) {
      lines.push('服务：' + service.name);
      if (service.summary) lines.push('服务说明：' + service.summary);
      if (service.audience) lines.push('适用范围：' + service.audience);
    }
    if (service && S.pack) {
      lines.push('规则：' + S.pack.title + ' · v' + S.pack.version);
      S.pack.clauses.forEach(function (c) {
        lines.push('[' + c.clause_id + '] ' + (c.article || '') + ' ' + (c.heading || '') + '：' + c.text);
      });
    }
    return lines.join('\n').slice(0, 12000);
  }

  /* 进度流：解析 SSE，done 事件带完整响应；任何异常都抛给调用方回退 */
  function streamChat(payload, onEvent) {
    if (typeof fetch !== 'function' || typeof ReadableStream === 'undefined' || !NW.createSSEParser) return Promise.reject(new Error('no-stream'));
    return fetch('/api/chat/stream', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: payload }).then(function (res) {
      if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
      if (!/event-stream/.test(res.headers.get('content-type') || '')) throw new Error('no-stream');
      var reader = res.body.getReader(); var dec = new TextDecoder(); var parser = NW.createSSEParser(); var done = null;
      function pump() {
        return reader.read().then(function (r) {
          if (r.value) {
            parser.push(dec.decode(r.value, { stream: true })).forEach(function (ev) {
              if (ev.event === 'done') done = ev.data;
              else if (ev.event === 'error') throw new Error(ev.data && ev.data.message ? ev.data.message : 'stream error');
              else if (onEvent && ev.event === 'step') onEvent(ev.data);
            });
          }
          if (r.done) { if (!done) throw new Error('stream ended'); return done; }
          return pump();
        });
      }
      return pump();
    });
  }

  /* 奶蛙联动：结论出来后做一次动作 + 气泡；宠物未启动时静默跳过 */
  /* 奶蛙台词库：每次回答完都说一句，按结果换语气。连续两次不重复。 */
  var PET_LINES = {
    done: [
      '查完啦，还有别的要问吗？',
      '搞定，记得以原文为准哦',
      '这题我帮你翻过细则了',
      '答案在上面，慢慢看',
      '哈哈，又办完一件',
      '有我在，不用自己啃文件',
      '弄好了，下一件呢？',
      '这条我核对过，放心看',
      '翻到依据了，自己再扫一眼',
      '收工，随时喊我'
    ],
    pass: [
      '过了过了，恭喜！',
      '条件都够，稳了',
      '这一关没问题，冲',
      '全达标，放心往下走'
    ],
    more: [
      '还差几项，接着答就行',
      '再补两点就能算',
      '信息不全，先补齐',
      '差一点，别急'
    ],
    fail: [
      '这次没过，看下面的依据',
      '有一项不符合，照条款补',
      '别灰心，问题在依据里'
    ]
  };
  var petLastLine = '';
  function petPickLine(group) {
    var pool = PET_LINES[group] || PET_LINES.done;
    var line = pool[Math.floor(Math.random() * pool.length)];
    if (line === petLastLine && pool.length > 1) {
      line = pool[(pool.indexOf(line) + 1) % pool.length];
    }
    petLastLine = line;
    return line;
  }
  function petReact(agent) {
    var api = window.__nwPetSource;
    if (!api || typeof api.react !== 'function') return;
    var host = document.getElementById('petSourceHost');
    if (!host || host.hidden) return;   /* 宠物没开就不打扰 */
    var group = 'done';
    if (agent && agent.conclusion) {
      if (agent.conclusion === 'eligible') group = 'pass';
      else if (agent.conclusion === 'ineligible') group = 'fail';
      else if (agent.conclusion === 'need_info' || agent.conclusion === 'manual_review') group = 'more';
    }
    try { api.react('laugh', petPickLine(group), 2800); } catch (e) { /* 宠物动作失败不影响主流程 */ }
  }

  function sendAgentMessage(key, host, input, service) {
    var text = (input.value || '').trim();
    var user = S.user;
    if (!text || !user) return;
    /* 服务端模式：资格预检交给 Agent 编排（服务端五态内核 + Trace）；本地模式才用前端预检 */
    var checked = S.mode === 'full' ? null : scholarshipCheck(key, service, text);
    var files = (pendingAttachments[key] || []).slice();
    recordChatMessage(user, key, { role: 'user', content: text, attachments: files.map(function (f) { return { name: f.name }; }) }, S.chatChecks[key]);
    var userRow = appendAgentMessage(host, 'user', text);
    appendAttachmentChips(userRow.querySelector('.msg-bubble'), files);
    input.value = '';
    input.focus();

    if (checked) {
      recordChatMessage(user, key, checked);
      appendChatMessage(host, checked, threadAnswer(key, host));
      host.scrollTop = host.scrollHeight;
      return;
    }

    var row = appendAgentMessage(host, 'assistant', '正在思考…', true);
    var live = null;
    if (NW.mountAgentLive && typeof ReadableStream !== 'undefined') live = NW.mountAgentLive(row.querySelector('.msg-bubble'));
    function finish(message) {
      /* 反馈工单需要原始提问：挂到消息上，再随气泡一起交给反馈条 */
      message.question = text;
      pendingAttachments[key] = [];
      var attachList = $(key === 'home' ? 'chatAttachList' : 'serviceChatAttachList'); if (attachList) { attachList.hidden = true; clear(attachList); }
      if (!recordChatMessage(user, key, message) || host.dataset.threadKey !== key) return;
      row.remove();
      appendChatMessage(host, message, threadAnswer(key, host));
      host.scrollTop = host.scrollHeight;
      petReact(message.agent);
      convPersist(key, service);
    }
    function handleBody(d) {
      if (d.agent) {
        finish({ role: 'assistant', content: d.reply, markdown: true, agent: NW.compactAgent ? NW.compactAgent(d.agent) : null });
        return;
      }
      finish({ role: 'assistant', content: d.reply, markdown: true, sources: Array.isArray(d.sources) ? d.sources : [] });
    }

    var messages = [{ role: 'assistant', content: host.dataset.greeting }].concat(S.threads[key])
      .filter(function (m) { return m.content; })
      .slice(-12)
      .map(function (m) { return { role: m.role, content: m.content.slice(0, 4000) }; });

    if (S.mode !== 'full') {
      finish({ role: 'assistant', content: '当前是本地模式，聊天 AI 需要服务端支持。请通过 node server/index.js 启动后使用。' });
      return;
    }

    var payload = JSON.stringify({ messages: messages, context: buildAgentContext(service), serviceId: service ? service.id : '', model: S.modelId || undefined, attachments: files.map(function (f) { return f.id; }) });
    /* 优先走进度流（SSE）：执行树实时点亮；不支持或中断时回退到一次性接口 */
    streamChat(payload, live ? function (ev) { live.handle(ev); } : null).then(function (d) {
      if (!d || !d.body) throw new Error('stream-empty');
      if (d.body.ok === false) throw new Error(d.body.message || ('HTTP ' + d.status));
      return d.body;
    }, function () { return null; }).then(function (d) {
      if (!d) return d;
      /* 等执行树回放完再落最终回复，避免动画被截断 */
      return (live && live.wait ? live.wait() : Promise.resolve()).then(function () { return d; });
    }).then(function (d) {
      if (d) return d;
      if (live) live.fail('');
      return api('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload })
        .then(function (res) { return res.json().then(function (x) { if (!res.ok || !x.ok) throw new Error(x.message || ('HTTP ' + res.status)); return x; }); });
    }).then(handleBody, function (err) {
      /* 服务端失败时显式提示，不再用本地预检冒充：否则看起来在运行，实际没走服务端与档案 */
      if (live) live.fail('');
      finish({ role: 'assistant', content: '服务端暂时没有响应（' + ((err && err.message) || '未知错误') + '），本条没有记录到档案。请再发一次。' });
    });
  }

  function renderPromptBar(box) {
    clear(box);
    var seen = {};
    if (S.service && S.service.prompt) {
      addPrompt(box, S.service, S.service.prompt);
      seen[S.service.id] = 1;
      ((S.service.page && S.service.page.related) || []).forEach(function (id) {
        var s = serviceById(id); if (!s || !s.prompt || seen[id]) return; seen[id] = 1;
        addPrompt(box, s, s.prompt);
      });
    } else {
      var defaults = (NW.Services.prompt_bar && NW.Services.prompt_bar.defaults) || [];
      defaults.forEach(function (id) {
        var s = serviceById(id); if (!s || !s.prompt || seen[id]) return; seen[id] = 1;
        addPrompt(box, s, s.prompt);
      });
    }
    var more = h('button', 'prompt-more', '查看全部服务');
    more.addEventListener('click', function () { $('serviceSearch').focus(); });
    box.appendChild(more);
  }
  function addPrompt(box, service, prompt) {
    var b = h('button', 'prompt-chip');
    b.appendChild(h('strong', null, prompt.title));
    b.appendChild(h('span', null, prompt.sub));
    b.addEventListener('click', function () {
      if (box && box.id === 'svcPromptBar') {
        var serviceInput = $('serviceChatInput');
        if (serviceInput) { serviceInput.value = prompt.title; serviceInput.focus(); }
        return;
      }
      navigate('/service/' + service.id);
      setTimeout(function () {
        var input = $('serviceChatInput');
        if (input) { input.value = prompt.title; input.focus(); }
      }, 40);
    });
    box.appendChild(b);
  }

  /* ---------------- 服务页 ---------------- */
  function renderService(id) {
    var s = serviceById(id);
    if (!s) { navigate('/'); return; }
    S.serviceId = id; S.service = s;
    S.verdict = null;
    var prefill = S.pendingPrecheck && S.pendingPrecheck.serviceId === id ? S.pendingPrecheck : null;
    S.pendingPrecheck = null;
    if (prefill) S.facts = Object.assign({}, prefill.facts);
    S.pack = rulePackForService(id);
    if (S.pack) S.facts.target_award = id === 'inspirational-scholarship' ? 'inspirational' : 'national';
    var g = groupById(s.group);
    $('breadcrumb').textContent = '服务大厅 / ' + (g ? g.name : '') + ' / ' + s.name;
    $('svcTitle').textContent = s.name;
    $('svcSummary').textContent = s.summary || '';
    renderServiceStatus(s);
    $('svcAudience').textContent = (S.pack && S.pack.scope ? S.pack.scope.college + '本科生 · ' + S.pack.scope.batch : s.audience) || '适用范围待确认';
    var grad = id === 'graduate-recommendation';
    $('svcAgentSub').textContent = s.name + (grad ? ' · 资料咨询' : ' · 资格预检');
    document.querySelectorAll('#svcTabs button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === S.tab);
      if (b.dataset.tab === 'precheck') b.textContent = grad ? '问答' : '资格预检';
      if (b.dataset.tab === 'rules') b.textContent = grad ? '竞赛库与文件' : '规则与依据';
      b.hidden = grad && b.dataset.tab === 'materials';
    });
    ['precheck', 'rules', 'materials'].forEach(function (t) { $('tab-' + t).hidden = t !== S.tab; });

    renderPromptBar($('svcPromptBar'));
    renderAgentThread($('serviceThread'), 'svc:' + id, greetingText('svc:' + id));
    syncConversation();
    renderServiceRules(s);
    renderServiceMaterials(s);
    remember(id);
  }

  function renderServiceStatus(service) {
    var windowLabel = serviceWindowLabel(service);
    var badge = $('svcStatus');
    if (service.status === 'active') {
      badge.textContent = windowLabel || '可办理';
      badge.className = 'badge ' + (windowLabel && windowLabel !== '本期开放' ? 'lite' : 'full');
    } else {
      var hasOfficial = sourcesForService(service).some(function (source) { return Boolean(source.date); });
      badge.textContent = service.status === 'review' ? '规则待核验' : hasOfficial ? '资料可查' : '筹备中';
      badge.className = service.status === 'review' || hasOfficial ? 'badge lite' : 'badge';
    }
  }

  function remember(id) {
    var ids = [];
    try { ids = JSON.parse(localStorage.getItem('recent.services') || '[]'); } catch (e) { ids = []; }
    ids = [id].concat(ids.filter(function (x) { return x !== id; })).slice(0, 8);
    try { localStorage.setItem('recent.services', JSON.stringify(ids)); } catch (error) { /* Storage is optional. */ }
  }

  function renderServiceRules(s) {
    var box = $('svcRuleList'); clear(box);
    if (s.id === 'graduate-recommendation') {
      renderCompetitionDirectory(box);
      var documents = h('section', 'source-list');
      documents.appendChild(h('h3', null, '推免与活动文件'));
      sourcesForService(s).forEach(function (source) { documents.appendChild(sourceItem(source)); });
      box.appendChild(documents);
      return;
    }
    if (!S.pack) {
      box.appendChild(h('div', 'empty', '该服务的规则尚未结构化。请先在「规则库」上传相关文件并完成核验。'));
      var related = sourcesForService(s);
      if (related.length) {
        box.appendChild(h('div', 'panel-title', '可参考的公开依据'));
        appendServiceSources(box, related);
      }
      return;
    }
    var v = NW.evaluate(S.pack, S.facts);
    S.pack.clauses.filter(function (clause) { return !clause.applies_to || clause.applies_to === 'both' || clause.applies_to === S.facts.target_award; }).forEach(function (c) {
      var card = h('div', 'clause-card');
      card.appendChild(h('div', 'clause-head', c.article + ' ' + (c.heading || '')));
      card.appendChild(h('blockquote', null, c.text));
      if (c.conditions && c.conditions.length) {
        var ul = h('ul');
        c.conditions.forEach(function (cond) { ul.appendChild(h('li', null, (cond.label || cond.subject || '未命名条件') + '：' + (NW.opLabel[cond.op] || cond.op) + ' ' + NW.formatValue(cond.value))); });
        card.appendChild(ul);
      }
      box.appendChild(card);
    });
  }

  function renderServiceMaterials(s) {
    var box = $('svcMaterials'); clear(box);
    if (!S.pack) {
      box.appendChild(h('div', 'empty', '该服务的材料与时限尚未接入。'));
      appendServiceSources(box, sourcesForService(s));
      return;
    }
    var previewFacts = Object.assign({}, S.facts, { college: S.pack.scope ? S.pack.scope.college : S.facts.college });
    var v = NW.evaluate(S.pack, previewFacts);
    var panel = h('div', 'panel');
    panel.appendChild(h('h3', null, '材料清单'));
    var ul = h('ul');
    v.checklist.forEach(function (it) { ul.appendChild(h('li', null, it.item + '（' + it.format + '，' + it.channel + '）' + (it.required === false ? ' · 可选' : ''))); });
    panel.appendChild(ul); box.appendChild(panel);
    var p2 = h('div', 'panel');
    p2.appendChild(h('h3', null, '时限与地点'));
    renderDeadline(p2, v.deadline);
    box.appendChild(p2);
  }

  function renderDeadline(container, deadline) {
    if (!deadline) {
      container.appendChild(h('div', null, '本规则包未提供时限信息。'));
      return;
    }
    var label = applicationWindowLabel(deadline);
    if (label) container.appendChild(h('strong', null, label));
    container.appendChild(h('div', null, '时间：' + deadline.window));
    container.appendChild(h('div', null, '地点：' + deadline.place));
    if (deadline.note) container.appendChild(h('div', null, '备注：' + deadline.note));
  }

  /* ---------------- 规则库 ---------------- */
  function renderRulesView() { renderSidebar(); loadRules(); loadMySubmissions(); }

  async function loadMySubmissions() {
    if (S.mode !== 'full' || !S.user) return;
    try {
      var res = await api('/api/submissions');
      var d = await res.json();
      var log = $('uploadLog'); clear(log);
      log.appendChild(h('div', 'panel-title', '我的上传记录'));
      if (!d.items || !d.items.length) { log.appendChild(h('div', 'hint', '还没有上传记录。上传后进入待审核，管理员通过后才会吸收。')); return; }
      d.items.forEach(function (it) {
        var row = h('div', 'submission-row');
        row.appendChild(h('strong', null, it.title));
        row.appendChild(h('span', 'sub-status ' + it.status, statusLabel(it.status)));
        row.appendChild(h('span', 'hint', new Date(it.created_at).toLocaleString()));
        if (it.note) row.appendChild(h('span', 'hint', '备注：' + it.note));
        log.appendChild(row);
      });
    } catch (e) { /* ignore */ }
  }
  function statusLabel(s) {
    return { pending: '待审核', approved: '已通过', rejected: '已驳回', published: '已发布', ready: '条款待核验', processing: '吸收中' }[s] || s;
  }

  async function loadPublishedPacks() {
    try {
      var response = await api('/api/published-rules');
      if (!response.ok) return;
      var result = await response.json();
      S.publishedPacks = result.packs || {};
    } catch (error) { /* 已核验的内置通知仍可查询 */ }
  }

  async function loadRules() {
    var list = [{ rule_id: NW.pack.rule_id, title: NW.pack.title, version: NW.pack.version, status: 'active', clause_count: NW.pack.clauses.length, clauses: NW.pack.clauses }];
    Object.values(S.publishedPacks).forEach(function (pack) {
      if (!list.some(function (item) { return item.rule_id === pack.rule_id && item.version === pack.version; })) list.unshift(pack);
    });
    if (S.mode === 'full') {
      try { var res = await fetch('/api/rules'); var data = await res.json(); (data.rules || []).forEach(function (r) { if (r.rule_id !== NW.pack.rule_id) list.push(r); }); } catch (e) { /* ignore */ }
    }
    S.rules = list.concat(S.uploads);
    renderRuleList();
  }

  var importedStatus = { verified: '原文已核验', reference: '参考资料', partial: '待补核' };

  function ruleStatus(rule) {
    if (rule.status === 'active') return { label: '已发布', cls: 'active' };
    if (rule.import_review) {
      var status = rule.import_review.status;
      return { label: importedStatus[status], cls: status === 'partial' ? 'review' : 'reference' };
    }
    return { label: '待核验', cls: 'review' };
  }

  function renderRuleList() {
    var box = $('ruleList'); clear(box);
    S.rules.forEach(function (r) {
      var item = h('div', 'rule-item');
      var status = ruleStatus(r);
      item.appendChild(h('span', 'dot ' + status.cls));
      var meta = h('div', 'meta');
      meta.appendChild(h('strong', null, r.title));
      meta.appendChild(h('small', null, (r.rule_id || '') + ' · v' + (r.version || '-') + ' · ' + (r.clause_count ?? (r.clauses ? r.clauses.length : 0)) + ' 条'));
      item.appendChild(meta);
      if (r.import_review) meta.appendChild(h('div', 'hint', r.import_review.scope));
      item.appendChild(h('span', 'tag ' + status.cls, status.label));
      if (r.import_review && S.user && S.user.role === 'admin') {
        var review = h('button', null, '查看核验');
        review.addEventListener('click', function () { navigate('/admin/imports/' + encodeURIComponent(r.rule_id)); });
        item.appendChild(review);
      } else if (r.import_review) {
        item.appendChild(officialSourceLink('官网原文', r.import_review.url));
      } else {
        var view = h('button', null, '查看条款');
        view.addEventListener('click', function () { showClauses(r); });
        item.appendChild(view);
      }
      box.appendChild(item);
    });
  }

  function showClauses(r) {
    var log = $('uploadLog'); clear(log);
    log.appendChild(h('div', 'ok', r.title + '：共 ' + (r.clauses || []).length + ' 条'));
    (r.clauses || []).slice(0, 15).forEach(function (c) { log.appendChild(h('div', null, (c.article || '') + ' ' + (c.heading || '') + ' — ' + (c.text || '').slice(0, 90) + '…')); });
  }

  function log(msg, cls) { $('uploadLog').appendChild(h('div', cls || '', msg)); }

  async function handleFiles(files) {
    for (var i = 0; i < files.length; i++) {
      var f = files[i]; log('开始提交：' + f.name);
      if (S.mode !== 'full') { log('本地模式不支持上传审核；请启动 node server/index.js 后重试。', 'err'); continue; }
      try {
        var buf = await f.arrayBuffer();
        var res = await api('/api/submissions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) },
          body: buf
        });
        var data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.message || ('HTTP ' + res.status));
        log('已提交审核：' + data.item.title + '（状态：待审核）', 'ok');
        await loadMySubmissions();
      } catch (e) { log('提交失败：' + e.message, 'err'); }
    }
  }

  function splitClauses(text) {
    var clean = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var re = /第[一二三四五六七八九十百零〇]+条/g, marks = [], m;
    while ((m = re.exec(clean))) marks.push({ index: m.index, label: m[0] });
    if (marks.length < 2) {
      marks = []; var sre = /^[一二三四五六七八九十]+、/gm;
      while ((m = sre.exec(clean))) marks.push({ index: m.index, label: m[0] });
    }
    var out = [];
    if (marks.length) {
      marks.forEach(function (x, i) {
        var end = i + 1 < marks.length ? marks[i + 1].index : clean.length;
        var body = clean.slice(x.index, end).trim(); if (body.length < 8) return;
        out.push({ clause_id: 'C-' + String(out.length + 1).padStart(2, '0'), article: x.label, heading: '', text: body, conditions: [], exceptions: [], checklist: [], deadline: null });
      });
    } else {
      clean.split(/\n{2,}/).forEach(function (p, i) { if (p.trim().length < 15) return; out.push({ clause_id: 'P-' + (i + 1), article: '第 ' + (i + 1) + ' 段', heading: '', text: p.trim(), conditions: [], exceptions: [], checklist: [], deadline: null }); });
    }
    return out;
  }
  function localPack(name, clauses) { return { rule_id: 'local-' + Date.now().toString(36), title: name.replace(/\.(md|txt)$/i, ''), matter_type: 'unknown', version: '0.1', status: 'review', clauses: clauses, alternatives: [] }; }

  /* ---------------- 来源 / 导出 ---------------- */
  async function renderCompetitionDirectory(container) {
    var section = h('section', 'panel competition-directory');
    section.appendChild(h('h3', null, '浏览竞赛目录'));
    section.appendChild(h('p', 'hint', '学校竞赛库可核对赛事级别，年度名单可核对立项和负责学院。推免计分请查航院当届推荐细则。'));
    var label = h('label', 'field');
    label.appendChild(h('span', null, '竞赛名称或负责学院'));
    var query = h('input');
    query.id = 'competitionQuery';
    query.type = 'search';
    query.placeholder = '例如 厦门大学人工智能挑战赛、飞行器设计、航空航天学院';
    label.appendChild(query);
    var filter = h('label', 'field');
    filter.appendChild(h('span', null, '来源文件'));
    var select = h('select');
    select.id = 'competitionSource';
    filter.appendChild(select);
    var typeLabel = h('label', 'field');
    typeLabel.appendChild(h('span', null, '官方分类'));
    var typeSelect = h('select');
    typeSelect.id = 'competitionType';
    typeLabel.appendChild(typeSelect);
    var controls = h('div', 'competition-filters');
    controls.appendChild(label);
    controls.appendChild(filter);
    controls.appendChild(typeLabel);
    section.appendChild(controls);
    var status = h('p', 'hint', '正在读取竞赛名单…');
    status.id = 'competitionStatus';
    status.setAttribute('aria-live', 'polite');
    section.appendChild(status);
    var results = h('div', 'competition-results');
    results.id = 'competitionResults';
    section.appendChild(results);
    var more = h('button', 'ghost', '显示更多');
    more.type = 'button';
    more.hidden = true;
    section.appendChild(more);
    container.appendChild(section);
    try {
      if (!S.competitionDirectory) {
        S.competitionDirectory = api('/assets/data/recommendation-competitions.json?v=20261128').then(function (response) {
          if (!response.ok) throw new Error('无法读取竞赛名单');
          return response.json();
        }).catch(function (error) {
          S.competitionDirectory = null;
          throw error;
        });
      }
      var data = await S.competitionDirectory;
      select.appendChild(h('option', null, '全部来源'));
      select.firstChild.value = '';
      Object.keys(data.sources).forEach(function (key) {
        var source = data.sources[key];
        var option = h('option', null, source.versionYear + ' · ' + source.kind);
        option.value = key;
        select.appendChild(option);
      });
      var limit = 20;
      function updateTypes() {
        var selected = typeSelect.value;
        var counts = new Map();
        data.entries.forEach(function (entry) {
          if (select.value && entry.source !== select.value) return;
          counts.set(entry.category, (counts.get(entry.category) || 0) + 1);
        });
        clear(typeSelect);
        var all = h('option', null, '全部分类');
        all.value = '';
        typeSelect.appendChild(all);
        counts.forEach(function (count, category) {
          var option = h('option', null, category + '（' + count + ' 条）');
          option.value = category;
          typeSelect.appendChild(option);
        });
        typeSelect.value = counts.has(selected) ? selected : '';
      }
      function normalize(value) { return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]/g, ''); }
      function render() {
        var words = query.value.trim().split(/\s+/).map(normalize).filter(Boolean);
        var matches = data.entries.filter(function (entry) {
          if (select.value && entry.source !== select.value) return false;
          if (typeSelect.value && entry.category !== typeSelect.value) return false;
          var haystack = normalize([entry.name, entry.unit || '', entry.category, entry.change || '', data.sources[entry.source].versionYear].join(' '));
          return words.every(function (word) { return haystack.includes(word); });
        });
        clear(results);
        status.textContent = matches.length ? '找到 ' + matches.length + ' 条 · 显示 ' + Math.min(limit, matches.length) + ' 条' : '没有找到匹配的竞赛。可试试证书上的正式名称。';
        matches.slice(0, limit).forEach(function (entry) {
          var source = data.sources[entry.source];
          var row = h('article', 'competition-row');
          row.appendChild(h('strong', null, entry.name));
          row.appendChild(h('div', 'source-meta', [source.versionYear + ' · ' + source.kind, entry.category,
            entry.unit, entry.change, entry.page ? 'PDF 第 ' + entry.page + ' 页' : ''].filter(Boolean).join(' · ')));
          row.appendChild(officialSourceLink('官网来源', source.url));
          var file = source.attachments[0];
          if (file && file.mirrorUrl) {
            var isPdf = file.mirrorUrl.endsWith('.pdf');
            row.appendChild(officialSourceLink(isPdf ? '打开 PDF' : '下载表格',
              file.mirrorUrl + (isPdf && entry.page ? '#page=' + entry.page : '')));
          }
          results.appendChild(row);
        });
        more.hidden = matches.length <= limit;
      }
      function reset() { limit = 20; render(); }
      query.addEventListener('input', reset);
      select.addEventListener('change', function () { updateTypes(); reset(); });
      typeSelect.addEventListener('change', reset);
      updateTypes();
      more.addEventListener('click', function () { limit += 20; render(); });
      render();
    } catch (error) {
      status.textContent = '竞赛名单暂未加载。下方文件仍可直接查看。';
    }
  }

  function sourcesForService(service) {
    var tagNames = {
      'honor-title': ['荣誉称号'],
      'financial-aid': ['家庭经济困难认定'],
      'comprehensive-assessment': ['综合素质测评']
    };
    var names = tagNames[service.id] || [service.name].concat(service.keywords || []);
    var official = (NW.OfficialSources || []).filter(function (source) {
      return source.tags.some(function (tag) { return names.includes(tag); });
    });
    if (official.length) {
      return official.sort(function (a, b) {
        return Number(b.kind === '政策细则') - Number(a.kind === '政策细则') || b.date.localeCompare(a.date);
      });
    }
    return (NW.Sources || []).filter(function (source) {
      return (source.tags || []).some(function (tag) { return names.includes(tag); });
    });
  }

  function appendServiceSources(container, sources) {
    sources.slice(0, 5).forEach(function (source) { container.appendChild(sourceItem(source)); });
    if (sources.length > 5) {
      var more = h('a', 'source-link', '在资料目录查看全部');
      more.href = '#/sources';
      container.appendChild(more);
    }
  }

  function officialSourceLink(label, url) {
    var link = h('a', 'source-link', label);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  function sourceItem(src) {
    var item = h('div', 'source-item');
    var top = h('div', 'source-top');
    top.appendChild(h('strong', null, src.title));
    top.appendChild(h('span', 'source-level ' + (src.level === '校级' ? 'school' : src.level === '院级' ? 'college' : ''), src.level));
    item.appendChild(top);
    var meta = src.date ? [src.date, src.kind, src.audience] : [src.issuer, src.year, src.scope];
    item.appendChild(h('div', 'source-meta', meta.filter(Boolean).join(' · ')));
    if (src.tags && src.date) item.appendChild(h('div', 'source-meta', src.tags.join(' · ')));
    if (src.group_only) item.appendChild(h('div', 'source-note', '请以通知及班级发放的材料为准。'));
    if (src.note) item.appendChild(h('div', 'source-note', src.note));
    if (src.url) item.appendChild(officialSourceLink('查看官网原文', src.url));
    else if (src.local) item.appendChild(h('span', 'source-local', '本地材料：' + src.local));
    if (src.attachments && src.attachments.length) {
      var files = h('details', 'source-attachments');
      files.appendChild(h('summary', null, '官网附件（' + src.attachments.length + '）'));
      src.attachments.forEach(function (attachment) {
        files.appendChild(officialSourceLink(attachment.title, attachment.url));
        if (attachment.mirrorUrl) files.appendChild(officialSourceLink('下载原文件存档', attachment.mirrorUrl));
      });
      item.appendChild(files);
    }
    return item;
  }
  function renderSources() {
    renderSidebar();
    renderOfficialSources();
    var box = $('sourceLegacyList'); clear(box);
    var levels = ['校级', '院级', '其他'];
    levels.forEach(function (lv) {
      var list = (NW.Sources || []).filter(function (s) {
        var level = s.level || '其他';
        if (lv === '其他') return level !== '校级' && level !== '院级';
        return level === lv;
      });
      if (!list.length) return;
      var group = h('div', 'source-group');
      group.appendChild(h('h3', null, lv + '依据'));
      list.forEach(function (s) { group.appendChild(sourceItem(s)); });
      box.appendChild(group);
    });
  }

  function renderOfficialSources() {
    var list = NW.OfficialSources || [];
    var year = $('sourceYear').value;
    var topic = $('sourceTopic').value;
    var aliases = { '综测': '综合素质测评', '国奖': '国家奖学金', '国励': '国家励志奖学金', '校奖': '校级奖学金', '评先': '荣誉称号', '保研': '保研推免', '推免': '保研推免' };
    var words = $('sourceQuery').value.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
    var displayed = list.filter(function (source) {
      if (year && !source.date.startsWith(year)) return false;
      if (topic && !source.tags.includes(topic)) return false;
      var haystack = [source.title, source.date, source.level, source.audience, source.kind].concat(source.tags, source.attachments.map(function (item) { return item.title; })).join(' ').normalize('NFKC').toLowerCase();
      return words.every(function (word) { return haystack.includes(word) || (aliases[word] && haystack.includes(aliases[word])); });
    });
    $('sourceNote').textContent = '显示 ' + displayed.length + ' / ' + list.length + ' 项。请核对发布单位、适用范围和批次。';
    var box = $('sourceList');
    clear(box);
    if (!displayed.length) {
      box.appendChild(h('div', 'empty', '没有匹配的公开资料。'));
      return;
    }
    ['院级', '校级参考'].forEach(function (level) {
      var matches = displayed.filter(function (source) { return source.level === level; });
      if (!matches.length) return;
      var group = h('div', 'source-group');
      group.appendChild(h('h3', null, level === '院级' ? '航空航天学院' : '学校配套通知'));
      matches.forEach(function (source) { group.appendChild(sourceItem(source)); });
      box.appendChild(group);
    });
  }

  function buildReport() {
    var v = S.verdict; if (!v) return '当前服务还没有判定结果。';
    var lines = ['# 资格预检报告', '', '- 服务：' + (S.service ? S.service.name : ''), '- 规则：' + S.pack.title + '（v' + S.pack.version + '）',
      '- 结论：' + (v.exception_applied ? '适用例外' : NW.conclusionMeta[v.conclusion].label), '- 说明：' + v.summary, '', '## 条件判定'];
    v.conditions.forEach(function (c) {
      lines.push('### ' + c.article + ' ' + c.heading + '（' + c.clause_id + '，' + (NW.stateLabel[c.state] || c.state) + '）');
      (c.items || []).forEach(function (it) { lines.push('- ' + it.label + '：' + (NW.stateLabel[it.state] || it.state) + (it.reason ? '（' + it.reason + '）' : '')); });
      lines.push('> 依据：' + c.quote);
    });
    lines.push('', '## 材料清单'); v.checklist.forEach(function (it) { lines.push('- ' + it.item + '（' + it.format + '，' + it.channel + '）'); });
    lines.push('', '## 时限');
    if (v.deadline) {
      var label = applicationWindowLabel(v.deadline);
      if (label) lines.push('- 申请状态：' + label);
      lines.push('- ' + v.deadline.window + '｜' + v.deadline.place);
    }
    lines.push('', '## 待补充'); if (v.missing_facts.length) v.missing_facts.forEach(function (m) { lines.push('- ' + m.question); }); else lines.push('- 无');
    lines.push('', '---', v.disclaimer);
    return lines.join('\n');
  }
  function updatePreview() { $('exportPreview').textContent = buildReport(); }

  /* ---------------- 认证与管理员 ---------------- */
  function showAuth(msg) {
    $('authScreen').hidden = false;
    $('appShell').hidden = true;
    if (msg) $('authMsg').textContent = msg;
  }
  async function boot() {
    try {
      var res = await api('/api/auth/me');
      if (res.ok) { var d = await res.json(); enterApp(d.user); return; }
    } catch (e) { /* no server */ }
    showAuth(location.protocol === 'file:' ? '本地模式无法登录：请先运行 node server/index.js，再访问 http://127.0.0.1:8787/' : '');
  }
  async function enterApp(user) {
    S.user = user;
    S.mode = 'full';               /* 先定模式：initConversations 的挂载条件依赖 S.mode==='full' */
    restoreChatHistory(user);
    initConversations();          /* 会话栏：登录后再拉，未登录没有归属人 */
    $('authScreen').hidden = true;
    $('appShell').hidden = false;
    $('userBox').hidden = false;
    $('userName').textContent = user.name || user.username;
    $('userRole').textContent = user.role === 'admin' ? '管理员' : '学生';
    $('adminLink').hidden = user.role !== 'admin';
    S.mode = 'full';
    setMode('full', '全量模式');
    try { S.modelId = localStorage.getItem('nw_model_id') || ''; } catch (e) { S.modelId = ''; }
    S.facts.college = user.college || null;
    await loadPublishedPacks();
    if (S.user !== user) return;
    renderSidebar();
    loadRules();
    renderRoute();
    loadModels();
  }
  async function doLogin(e) {
    e.preventDefault();
    $('authMsg').textContent = '';
    try {
      var res = await api('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('loginUsername').value.trim(), password: $('loginPassword').value })
      });
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '登录失败');
      enterApp(d.user);
    } catch (err) { $('authMsg').textContent = err.message; }
  }
  async function doRegister(e) {
    e.preventDefault();
    $('regMsg').textContent = '';
    try {
      var email = $('regEmail').value.trim();
      if (!email) throw new Error('请填写邮箱');
      if (S.authCodeRequired) {
        var code = $('regCode').value.trim();
        if (!/^\d{6}$/.test(code)) throw new Error('请填写 6 位邮箱验证码');
      }
      var res = await api('/api/auth/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, code: $('regCode').value.trim(), password: $('regPassword').value, name: $('regName').value.trim(), college: $('regCollege').value.trim() })
      });
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '注册失败');
      enterApp(d.user);
    } catch (err) { $('regMsg').textContent = err.message; }
  }

  /* 邮箱验证码：后端未配好 SMTP 时自动隐藏这一行，保持原「邮箱+密码」流程 */
  var codeTimer = null;
  async function loadAuthConfig() {
    try {
      var res = await api('/api/auth/config');
      var d = await res.json();
      S.authCodeRequired = !!(d && d.ok && d.codeRequired);
      S.authCodeTtl = (d && d.codeTtlMinutes) || 10;
      S.authCodeCooldown = (d && d.codeCooldownSeconds) || 60;
    } catch (e) {
      S.authCodeRequired = false;
    }
    var field = $('regCodeField');
    if (field) field.hidden = !S.authCodeRequired;
    if (!S.authCodeRequired) { $('regMsg').textContent = ''; }
  }
  async function sendRegCode() {
    var btn = $('sendCodeBtn');
    var email = $('regEmail').value.trim();
    if (!email) { $('regMsg').textContent = '请先填写邮箱'; return; }
    btn.disabled = true;
    var old = btn.textContent;
    try {
      var res = await api('/api/auth/send-code', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email })
      });
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '发送失败');
      $('regMsg').textContent = '验证码已发送，' + Math.round(d.ttlSeconds / 60) + ' 分钟内有效';
      var left = S.authCodeCooldown || 60;
      btn.textContent = left + ' 秒后重发';
      clearInterval(codeTimer);
      codeTimer = setInterval(function () {
        left -= 1;
        if (left <= 0) { clearInterval(codeTimer); btn.disabled = false; btn.textContent = old; return; }
        btn.textContent = left + ' 秒后重发';
      }, 1000);
    } catch (err) {
      $('regMsg').textContent = err.message;
      btn.disabled = false;
      btn.textContent = old;
    }
  }
  async function doLogout() {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    convStore = null; convPane = null; convPending = null; S.conv = null;   /* 换人登录不能看到上一个人的会话列表 */
    S.user = null;
    S.threads = {};
    S.chatChecks = {};
    S.models = [];
    S.modelId = '';
    ['homeThread', 'serviceThread'].forEach(function (id) {
      clear($(id));
      delete $(id).dataset.threadKey;
    });
    $('chatInput').value = '';
    $('serviceChatInput').value = '';
    showChatStorageStatus(false);
    S.pendingPrecheck = null;
    S.publishedPacks = {};
    S.facts = Object.assign({}, NW.defaultFacts);
    S.verdict = null;
    $('userBox').hidden = true;
    $('appShell').hidden = true;
    showAuth('已退出登录');
  }
  function adminLog(msg, cls) {
    var el = $('adminLog'); if (!el) return;
    if (cls === 'clear') { el.textContent = msg; return; }
    el.textContent = (el.textContent === '操作日志会显示在这里。' ? '' : el.textContent + '\n') + msg;
  }
  var adminRequest = 0;

  function importReviewCard(item) {
    var card = h('article', 'admin-item');
    card.id = 'import-' + item.rule_id;
    var top = h('div', 'admin-top');
    top.appendChild(h('strong', null, item.title));
    top.appendChild(h('span', 'sub-status ' + (item.status === 'partial' ? 'ready' : ''), importedStatus[item.status]));
    card.appendChild(top);
    card.appendChild(h('p', 'hint', item.scope));
    card.appendChild(h('p', null, item.note));

    var links = h('div', 'actions');
    links.appendChild(officialSourceLink('打开官网原文', item.url));
    item.links.forEach(function (link) { links.appendChild(officialSourceLink(link.label, link.url)); });
    card.appendChild(links);

    var details = h('details', 'import-comparison');
    details.appendChild(h('summary', null, '对照原文与摘录'));
    var panel = h('div', 'import-comparison-panel');
    details.appendChild(panel);
    card.appendChild(details);
    details.addEventListener('toggle', async function () {
      if (!details.open || details.dataset.loaded) return;
      details.dataset.loaded = 'true';
      panel.textContent = '加载中…';
      try {
        var query = new URLSearchParams({ rule: item.rule_id, version: item.version });
        var response = await api('/api/admin/import-reviews?' + query);
        var result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.message || '读取失败');
        clear(panel);
        var columns = [
          ['官网原文提取文本', result.source],
          ['可查阅摘录', result.clauses.map(function (clause) { return clause.text; }).join('\n\n') || '这份资料没有可确认的规则条款。']
        ];
        columns.forEach(function (column) {
          var section = h('section');
          section.appendChild(h('h4', null, column[0]));
          section.appendChild(h('pre', null, column[1]));
          panel.appendChild(section);
        });
      } catch (error) {
        delete details.dataset.loaded;
        panel.textContent = '读取失败。合上后可重新打开。';
      }
    });
    return card;
  }

  /* 回答反馈工单：学生点「点踩回答」提交的内容在这里汇总。
     展示问、答、原因、路径与 trace，够管理员复现一次，不用再问学生发生了什么。 */
  var REPAIR_CAUSE = {
    rule_missing: '规则缺失（包里没有这条）',
    retrieval_miss: '检索没命中（包里有但没召回）',
    verdict_wrong: '判定错（条款对、结论反）',
    compose_drift: '写话跑偏（结论对、答非所问）',
    unknown: '无法判定'
  };
  var FEEDBACK_REASON = { wrong: '答错了', not_found: '没查到', off_topic: '答非所问', outdated: '信息过时', other: '其他' };
  async function renderFeedbackPanel() {
    var host = $('adminFeedback');
    if (!host) return;
    clear(host);
    /* 诊断结果落盘在 data/agent/repair，按工单号取最近一次，
       这样刷新页面后仍能看到「这条已经诊断过」，而不是一片空白。 */
    var lastByTicket = {};
    try {
      var pr = await api('/api/admin/repair/patches');
      var pd = await pr.json();
      if (pr.ok && pd.ok) {
        (pd.items || []).forEach(function (it) {
          if (it && it.ticket_id && !lastByTicket[it.ticket_id]) lastByTicket[it.ticket_id] = it;
        });
      }
    } catch (e) { /* 草稿列表读不到不影响工单本身 */ }
    try {
      var res = await api('/api/admin/feedback?limit=50');
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '读取失败');
      var head = h('div', 'service-head');
      head.appendChild(h('h3', null, '回答反馈（' + d.stats.total + ' 条）'));
      head.appendChild(h('p', 'hint', '学生点「点踩回答」后自动归档；点击展开原文与执行轨迹，据此判断是检索没命中、判定错、还是写话跑偏。'));
      host.appendChild(head);
      if (!d.items.length) { host.appendChild(h('p', 'hint', '还没有收到反馈。')); return; }
      var list = h('div', 'admin-list');
      d.items.forEach(function (t) {
        var card = h('article', 'admin-item');
        var top = h('div', 'admin-item-head');
        top.appendChild(h('b', null, FEEDBACK_REASON[t.reason] || t.reason));
        top.appendChild(h('span', 'badge', t.service_id || '未标服务'));
        top.appendChild(h('span', 'hint', new Date(t.at).toLocaleString()));
        card.appendChild(top);
        card.appendChild(h('p', 'agent-trace-quote', '问：' + (t.question || '（未记录问题）')));
        card.appendChild(h('p', null, '答：' + String(t.reply || '').slice(0, 260)));
        if (t.note) card.appendChild(h('p', 'hint', '学生补充：' + t.note));
        card.appendChild(h('p', 'hint', '路径 ' + (t.path_id || '—') + ' · trace ' + (t.trace_id || '—') + ((t.citations && t.citations.length) ? ' · 引用 ' + t.citations.join('、') : '')));

        /* 让后台 AI 诊断这一条：只出草稿，发布仍要人点 */
        var repairBox = h('div', 'repair-box');
        var prev = lastByTicket[t.id];
        if (prev) {
          repairBox.appendChild(h('p', 'repair-cause', '上次诊断：' + (REPAIR_CAUSE[prev.root_cause] || prev.root_cause) + ' · 置信 ' + Math.round((prev.confidence || 0) * 100) + '%'));
          repairBox.appendChild(h('p', 'hint', new Date(prev.at).toLocaleString() + ' · 草稿 ' + prev.id + (prev.patch_type ? ' · 补丁 ' + prev.patch_type : '')));
          if (prev.analysis) repairBox.appendChild(h('p', null, prev.analysis));
          var openBtn = h('button', 'btn-ghost', '查看草稿');
          openBtn.type = 'button';
          openBtn.addEventListener('click', async function () {
            openBtn.disabled = true;
            try {
              var rr = await api('/api/admin/repair/record?id=' + encodeURIComponent(prev.id));
              var rj = await rr.json();
              if (!rr.ok || !rj.ok) throw new Error(rj.message || '读取失败');
              var pre = document.createElement('pre');
              pre.className = 'repair-code';
              pre.textContent = JSON.stringify((rj.record && rj.record.patch) || {}, null, 1);
              repairBox.appendChild(pre);
            } catch (e) {
              repairBox.appendChild(h('p', 'hint', '草稿读取失败：' + e.message));
            } finally {
              openBtn.disabled = false;
            }
          });
          repairBox.appendChild(openBtn);
          /* 补丁落地：只有加别名 / 改正文 / 加条款能自动写，代码类退回人工 */
          var APPLYABLE = { add_alias: '加关键词', edit_clause: '改正文', add_clause: '加条款' };
          if (prev.patch_type && APPLYABLE[prev.patch_type] && !(prev.applied && prev.applied.ok)) {
            var applyBtn = h('button', 'btn-ghost', '应用补丁');
            applyBtn.type = 'button';
            applyBtn.addEventListener('click', async function () {
              if (!window.confirm('确定把这条草稿写进规则库？\n类型：' + APPLYABLE[prev.patch_type] + '\n目标：' + (prev.target || '（未标注）') + '\n\n写入前会自动备份，可回滚。')) return;
              applyBtn.disabled = true;
              applyBtn.textContent = '写入中…';
              try {
                var ar = await api('/api/admin/repair/apply', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ id: prev.id, confirm: true })
                });
                var aj = await ar.json();
                if (!aj.ok) throw new Error(aj.reason || aj.message || '应用失败');
                var box = h('div', 'repair-result');
                box.appendChild(h('p', 'repair-cause', '已写入 · ' + (aj.title || aj.rule_id) + ' @ ' + aj.version));
                (aj.changes || []).forEach(function (c) {
                  box.appendChild(h('p', 'hint', '条款 ' + c.clause + ' 的 ' + c.field + '：' + String(c.after || '').slice(0, 80)));
                });
                box.appendChild(h('p', 'hint', aj.production_note || ''));
                if (aj.backups && aj.backups.length) box.appendChild(h('p', 'hint', '备份：' + aj.backups.join('、')));
                repairBox.appendChild(box);
                applyBtn.textContent = '已应用';
              } catch (e) {
                repairBox.appendChild(h('p', 'hint', '应用失败：' + e.message));
                applyBtn.disabled = false;
                applyBtn.textContent = '应用补丁';
              }
            });
            repairBox.appendChild(applyBtn);
          } else if (prev.applied && prev.applied.ok) {
            repairBox.appendChild(h('p', 'hint', '该草稿已于 ' + new Date(prev.applied.at).toLocaleString() + ' 写入规则库'));
          }
        }
        var diagnoseBtn = h('button', 'btn-ghost', prev ? '重新诊断' : '让 AI 诊断');
        diagnoseBtn.type = 'button';
        diagnoseBtn.addEventListener('click', async function () {
          diagnoseBtn.disabled = true;
          diagnoseBtn.textContent = '诊断中…';
          clear(repairBox);
          var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
          try {
            /* 后台是异步任务：先拿 job_id，再轮询。诊断要跑 20~60 秒，
               同步接口会被网关 30 秒切断。 */
            var r = await api('/api/admin/repair/diagnose', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ticket_id: t.id })
            });
            var raw = await r.text();
            var j = null;
            try { j = JSON.parse(raw); } catch (e) {
              throw new Error('服务返回的不是 JSON（HTTP ' + r.status + '）：' + raw.slice(0, 80));
            }
            if (!r.ok || !j.ok) throw new Error(j.message || ('HTTP ' + r.status));

            var jobId = j.job_id;
            var rec = null;
            var deadline = Date.now() + 180000;
            while (Date.now() < deadline) {
              await sleep(2500);
              var rr = await api('/api/admin/repair/job?id=' + encodeURIComponent(jobId));
              var jj = await rr.json();
              if (!jj.ok) throw new Error(jj.message || '任务查询失败');
              diagnoseBtn.textContent = '诊断中… ' + Math.round((jj.elapsed_ms || 0) / 1000) + 's';
              if (jj.status === 'failed') throw new Error(jj.message || '诊断失败');
              if (jj.status === 'done') { rec = jj.repair || {}; break; }
            }
            if (!rec) throw new Error('诊断超时（超过 3 分钟）');

            var causeText = REPAIR_CAUSE[rec.root_cause] || rec.root_cause || '未知';
            repairBox.appendChild(h('p', 'repair-cause', '根因：' + causeText + ' · 置信 ' + Math.round((rec.confidence || 0) * 100) + '%'));
            repairBox.appendChild(h('p', null, rec.analysis || '（无分析）'));
            if (rec.patch && rec.patch.type && rec.patch.type !== 'none') {
              repairBox.appendChild(h('p', 'hint', '建议补丁：' + rec.patch.type + ' → ' + (rec.patch.target || '—')));
              var pre = document.createElement('pre');
              pre.className = 'repair-code';
              pre.textContent = JSON.stringify(rec.patch.content || rec.patch, null, 1);
              repairBox.appendChild(pre);
            } else {
              repairBox.appendChild(h('p', 'hint', '本次未给出可执行补丁，需要人工补充依据。'));
            }
            repairBox.appendChild(h('p', 'hint', '草稿已存后台（' + rec.id + '），不会自动生效。'));
          } catch (e) {
            repairBox.appendChild(h('p', 'hint', '诊断失败：' + e.message));
          } finally {
            diagnoseBtn.disabled = false;
            diagnoseBtn.textContent = '重新诊断';
          }
        });
        repairBox.appendChild(diagnoseBtn);
        card.appendChild(repairBox);
        list.appendChild(card);
      });
      host.appendChild(list);
    } catch (e) {
      host.appendChild(h('p', 'hint', '反馈读取失败：' + e.message));
    }
  }

  async function renderAdminView(importRule) {
    if (!S.user || S.user.role !== 'admin') { navigate('/'); return; }
    var request = ++adminRequest;
    var imports = S.adminFilter === 'imports';
    var users = S.adminFilter === 'users';
    document.querySelectorAll('[data-admin-filter]').forEach(function (button) {
      var selected = button.dataset.adminFilter === S.adminFilter;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    $('adminList').hidden = users;
    $('adminUsers').hidden = !users;
    if (users) { renderUsersView(request); return; }
    var box = $('adminList'); clear(box);
    $('adminCount').textContent = '加载中…';
    renderFeedbackPanel();
    $('adminImportNotice').hidden = !imports;
    $('adminLog').hidden = imports;
    try {
      var res = await api(imports ? '/api/admin/import-reviews' : '/api/admin/submissions?status=' + encodeURIComponent(S.adminFilter));
      var d = await res.json();
      if (request !== adminRequest || $('view-admin').hidden) return;
      if (!res.ok || !d.ok) throw new Error(d.message || '读取失败');
      $('adminCount').textContent = d.items.length + (imports ? ' 份导入文件' : ' 条上传记录');
      if (!d.items.length) {
        box.appendChild(h('div', 'empty', imports ? '暂无导入核验记录。' : '当前筛选下没有上传提交。官网导入文件请查看「导入资料核验」。'));
        return;
      }
      var focused;
      d.items.forEach(function (item) {
        var card = imports ? importReviewCard(item) : adminItem(item);
        box.appendChild(card);
        if (imports && item.rule_id === importRule) focused = card;
      });
      if (focused) {
        focused.querySelector('details').open = true;
        focused.scrollIntoView({ block: 'start' });
      }
    } catch (e) {
      if (request !== adminRequest) return;
      $('adminCount').textContent = '读取失败';
      box.appendChild(h('div', 'empty', '读取失败：' + e.message));
    }
  }

  /* ---------------- 账号管理 ---------------- */
  async function renderUsersView(request) {
    $('adminCount').textContent = '加载中…';
    $('adminLog').hidden = true;
    $('adminImportNotice').hidden = true;
    $('adminUserHint').textContent = '停用或改密会立即踢掉该账号的在线会话。';
    try {
      var res = await api('/api/admin/users');
      var d = await res.json();
      if (request !== adminRequest || $('view-admin').hidden) return;
      if (!res.ok || !d.ok) throw new Error(d.message || '读取失败');
      S.adminUsers = d.items;
      S.adminMe = d.me;
      $('adminCount').textContent = d.counts.total + ' 个账号 · ' + d.counts.admin + ' 管理员' + (d.counts.disabled ? ' · ' + d.counts.disabled + ' 已停用' : '');
      renderUserRows();
    } catch (e) {
      if (request !== adminRequest) return;
      $('adminCount').textContent = '读取失败';
      var box = $('adminUserList'); clear(box);
      box.appendChild(h('div', 'empty', '读取失败：' + e.message));
    }
  }

  function renderUserRows() {
    var box = $('adminUserList'); clear(box);
    var q = ($('adminUserSearch').value || '').trim().toLowerCase();
    var items = (S.adminUsers || []).filter(function (u) {
      if (!q) return true;
      return [u.username, u.email, u.name, u.college].join(' ').toLowerCase().indexOf(q) > -1;
    });
    if (!items.length) { box.appendChild(h('div', 'empty', q ? '没有匹配的账号。' : '还没有注册账号。')); return; }
    items.forEach(function (u) {
      var row = h('div', 'user-row' + (u.id === S.adminMe ? ' self' : ''));
      var head = h('div', 'user-head');
      head.appendChild(h('strong', null, u.name || u.username));
      head.appendChild(h('span', 'tag role' + (u.role === 'admin' ? ' admin' : ''), u.role === 'admin' ? '管理员' : '学生'));
      if (u.disabled) head.appendChild(h('span', 'tag off', '已停用'));
      if (u.id === S.adminMe) head.appendChild(h('span', 'tag me', '这是你'));
      row.appendChild(head);
      row.appendChild(h('div', 'user-sub', '用户名 ' + u.username + (u.email ? ' · 邮箱 ' + u.email : ' · 无邮箱') + (u.college ? ' · ' + u.college : '')));
      row.appendChild(h('div', 'user-sub', '注册于 ' + (u.created_at ? new Date(u.created_at).toLocaleString() : '未知')));

      var acts = h('div', 'user-actions');
      var isSelf = u.id === S.adminMe;
      var roleBtn = h('button', 'ghost', u.role === 'admin' ? '取消管理员' : '设为管理员');
      roleBtn.disabled = isSelf;
      if (isSelf) roleBtn.title = '不能取消自己的管理员权限';
      roleBtn.addEventListener('click', function () { patchUser(u.id, { role: u.role === 'admin' ? 'user' : 'admin' }, roleBtn); });
      acts.appendChild(roleBtn);

      var banBtn = h('button', 'ghost', u.disabled ? '恢复使用' : '停用账号');
      banBtn.disabled = isSelf;
      banBtn.addEventListener('click', function () {
        if (!u.disabled && !confirm('确定停用「' + (u.name || u.username) + '」？对方会被立即强制下线，且无法登录。')) return;
        patchUser(u.id, { disabled: !u.disabled }, banBtn);
      });
      acts.appendChild(banBtn);

      var pwdBtn = h('button', 'ghost', '重置密码');
      pwdBtn.addEventListener('click', function () {
        var pwd = prompt('给「' + (u.name || u.username) + '」设置新密码（至少 6 位）');
        if (pwd === null) return;
        if (pwd.length < 6) { alert('密码至少 6 位'); return; }
        patchUser(u.id, { password: pwd }, pwdBtn);
      });
      acts.appendChild(pwdBtn);

      var delBtn = h('button', 'ghost', '删除账号');
      delBtn.disabled = isSelf;
      delBtn.addEventListener('click', function () {
        if (!confirm('确定删除「' + (u.name || u.username) + '」？该账号的会话会一并清除，操作不可恢复。')) return;
        deleteAccount(u.id, delBtn);
      });
      acts.appendChild(delBtn);

      row.appendChild(acts);
      box.appendChild(row);
    });
  }

  async function patchUser(id, payload, btn) {
    if (btn) btn.disabled = true;
    try {
      var body = Object.assign({ id: id }, payload);
      var res = await api('/api/admin/users/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '修改失败');
      $('adminUserHint').textContent = '已保存：' + (d.user ? (d.user.name || d.user.username) : id);
      await renderUsersView(++adminRequest);
    } catch (e) {
      $('adminUserHint').textContent = '失败：' + e.message;
      if (btn) btn.disabled = false;
    }
  }

  async function deleteAccount(id, btn) {
    if (btn) btn.disabled = true;
    try {
      var res = await api('/api/admin/users/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id }) });
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '删除失败');
      $('adminUserHint').textContent = '已删除：' + (d.deleted ? d.deleted.username : id);
      await renderUsersView(++adminRequest);
    } catch (e) {
      $('adminUserHint').textContent = '失败：' + e.message;
      if (btn) btn.disabled = false;
    }
  }
  function adminItem(item) {
    var card = h('div', 'admin-item');
    var top = h('div', 'admin-top');
    top.appendChild(h('strong', null, item.title || item.filename));
    top.appendChild(h('span', 'sub-status ' + item.status, statusLabel(item.status)));
    card.appendChild(top);
    card.appendChild(h('div', 'admin-meta', '上传人：' + (item.uploader_name || '') + ' · ' + (item.college || '') + ' · ' + new Date(item.created_at).toLocaleString()));
    if (item.note) card.appendChild(h('div', 'admin-note', '备注：' + item.note));
    if (item.error) card.appendChild(h('div', 'admin-note err', '错误：' + item.error));
    if (item.rule_id) card.appendChild(h('div', 'admin-note ok', '已生成规则：' + item.rule_id + (item.rule_version ? ' · ' + item.rule_version : '')));
    var actions = h('div', 'actions');
    var inspect = h('button', 'ghost', ['ready', 'published'].includes(item.status) ? '核验条款与发布' : '查看上传原文');
    var reviewPanel = h('div', 'admin-rule-review');
    reviewPanel.hidden = true;
    inspect.addEventListener('click', function () {
      if (!reviewPanel.hidden) { reviewPanel.hidden = true; return; }
      loadRuleReview(item, reviewPanel);
    });
    actions.appendChild(inspect);
    if (item.status === 'pending') {
      var ok = h('button', 'primary', '通过审核');
      ok.addEventListener('click', function () { reviewItem(item.id, 'approve'); });
      var no = h('button', 'ghost', '驳回');
      no.addEventListener('click', function () { reviewItem(item.id, 'reject'); });
      actions.appendChild(ok); actions.appendChild(no);
    } else if (item.status === 'approved') {
      var ingest = h('button', 'primary', '启动 AI 吸收');
      ingest.addEventListener('click', function () { ingestItem(item.id); });
      actions.appendChild(ingest);
    } else if (item.status === 'published' && item.commit_url) {
      var link = h('a', 'source-link', '查看 AtomGit'); link.href = item.commit_url; link.target = '_blank'; actions.appendChild(link);
    }
    card.appendChild(actions);
    card.appendChild(reviewPanel);
    return card;
  }
  async function loadRuleReview(item, panel) {
    clear(panel);
    panel.hidden = false;
    var status = h('p', 'hint', '正在读取原文…');
    panel.appendChild(status);
    try {
      var url = '/api/admin/submissions/' + item.id + '/rule';
      var response = await api(url);
      var result = await response.json();
      if (!response.ok) throw new Error(result.message);
      status.textContent = result.serviceIds.length ? '当前绑定：' + result.serviceIds.map(function (id) { return serviceById(id).name; }).join('、') : '';
      var original = h('details');
      original.open = true;
      original.appendChild(h('summary', null, '上传原文（提取文本）'));
      original.appendChild(h('pre', 'review-original', result.originalText));
      panel.appendChild(original);
      if (!result.draft) return;

      var draftLabel = h('label', 'field');
      draftLabel.appendChild(h('span', null, '待核验规则（编辑 JSON）'));
      var editor = h('textarea');
      editor.rows = 12;
      editor.spellcheck = false;
      editor.value = JSON.stringify(result.draft, null, 2);
      draftLabel.appendChild(editor);
      panel.appendChild(draftLabel);
      var template = h('button', 'ghost', '载入现行规则作为编辑模板');
      template.addEventListener('click', function () {
        editor.value = JSON.stringify(NW.pack, null, 2);
        template.disabled = true;
        status.textContent = '已载入模板，请逐条对照本次上传的原文。';
      });
      panel.appendChild(template);
      var checks = h('fieldset');
      checks.appendChild(h('legend', null, '绑定学生端服务'));
      NW.scholarshipIds.forEach(function (id) {
        var label = h('label');
        var checkbox = h('input');
        checkbox.type = 'checkbox';
        checkbox.value = id;
        checkbox.checked = result.serviceIds.includes(id);
        label.appendChild(checkbox);
        label.appendChild(document.createTextNode(' ' + serviceById(id).name));
        checks.appendChild(label);
      });
      panel.appendChild(checks);
      var confirmation = h('label', 'admin-confirm');
      var confirmed = h('input');
      confirmed.type = 'checkbox';
      confirmation.appendChild(confirmed);
      confirmation.appendChild(document.createTextNode(' 我已核验原文、适用范围、申请日期和结构化条件'));
      panel.appendChild(confirmation);
      var publish = h('button', 'primary', '发布到学生端');
      publish.addEventListener('click', async function () {
        publish.disabled = true;
        try {
          var selected = Array.from(checks.querySelectorAll('input:checked'), function (input) { return input.value; });
          var pack;
          try { pack = JSON.parse(editor.value); } catch (error) { throw new Error('规则 JSON 格式有误，请检查后重试'); }
          var saved = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pack: pack, serviceIds: selected, confirmed: confirmed.checked }) });
          var data = await saved.json();
          if (!saved.ok) throw new Error(data.message);
          await loadPublishedPacks();
          renderSidebar();
          status.textContent = '已发布 · ' + data.version + ' · ' + selected.map(function (id) { return serviceById(id).name; }).join('、');
          adminLog(status.textContent);
        } catch (error) {
          status.textContent = error.message;
        } finally {
          publish.disabled = false;
        }
      });
      panel.appendChild(publish);
    } catch (error) {
      status.textContent = '读取失败：' + error.message;
    }
  }

  async function reviewItem(id, action) {
    var note = '';
    if (action === 'reject') note = prompt('驳回原因（会展示给上传者）') || '未通过审核';
    try {
      var res = await api('/api/admin/submissions/' + id + '/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: action, note: note })
      });
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '操作失败');
      adminLog('已' + (action === 'approve' ? '通过' : '驳回') + '：' + id);
      await renderAdminView();
    } catch (e) { adminLog('操作失败：' + e.message); }
  }
  async function ingestItem(id) {
    adminLog('开始吸收：' + id + '（抽取文本 → 切分条款 → 结构化 → 生成 Skill）');
    try {
      var res = await api('/api/admin/submissions/' + id + '/ingest', { method: 'POST' });
      var d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '吸收失败');
      S.adminFilter = 'ready';
      adminLog('已生成待核验条款：' + d.result.rule_id + '，条款 ' + d.result.clauses + ' 条' + (d.result.commit_url ? '，已提交 AtomGit' : '，已保存本地'));
      await renderAdminView();
    } catch (e) { adminLog('吸收失败：' + e.message); }
  }

  /* ---------------- 初始化 ---------------- */
  function detectMode() {
    if (location.protocol === 'file:') { setMode('lite', '本地模式'); return; }
    var ctrl = new AbortController(); var timer = setTimeout(function () { ctrl.abort(); }, 1200);
    fetch('/api/health', { signal: ctrl.signal }).then(function (r) { return r.json(); }).then(function (d) { clearTimeout(timer); setMode(d.ok ? 'full' : 'lite', d.ok ? '全量模式' : '本地模式'); }).catch(function () { clearTimeout(timer); setMode('lite', '本地模式'); });
  }
  function setMode(mode, label) { S.mode = mode; var b = $('modeBadge'); b.textContent = label; b.className = 'badge ' + (mode === 'full' ? 'full' : 'lite'); }

  function bind() {
    window.addEventListener('hashchange', renderRoute);
    document.querySelectorAll('[data-auth-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('[data-auth-tab]').forEach(function (x) { x.classList.toggle('active', x === b); });
        var isLogin = b.dataset.authTab === 'login';
        $('loginForm').hidden = !isLogin;
        $('registerForm').hidden = isLogin;
      });
    });
    $('loginForm').addEventListener('submit', doLogin);
    $('registerForm').addEventListener('submit', doRegister);
    if ($('sendCodeBtn')) $('sendCodeBtn').addEventListener('click', sendRegCode);
    $('logoutBtn').addEventListener('click', doLogout);
    document.querySelectorAll('[data-admin-filter]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.adminFilter = b.dataset.adminFilter;
        navigate(S.adminFilter === 'imports' ? '/admin/imports' : '/admin');
      });
    });
    if ($('adminUserSearch')) {
      $('adminUserSearch').addEventListener('input', function () { if (S.adminUsers) renderUserRows(); });
      $('adminUserRefresh').addEventListener('click', function () { renderUsersView(++adminRequest); });
    }
    $('serviceSearch').addEventListener('input', renderSidebar);
    $('sourceQuery').addEventListener('input', renderOfficialSources);
    ['sourceYear', 'sourceTopic'].forEach(function (id) { $(id).addEventListener('change', renderOfficialSources); });
    $('chatSend').addEventListener('click', function () {
      sendAgentMessage('home', $('homeThread'), $('chatInput'), null);
    });
    $('serviceChatSend').addEventListener('click', function () {
      sendAgentMessage('svc:' + S.serviceId, $('serviceThread'), $('serviceChatInput'), S.service);
    });
    bindAttachmentButton('chatAttach', 'chatFile', 'chatAttachList', function () { return 'home'; });
    bindAttachmentButton('serviceChatAttach', 'serviceChatFile', 'serviceChatAttachList', function () { return 'svc:' + S.serviceId; });
    bindModelPicker('homeModelBtn', 'homeModelMenu');
    bindModelPicker('serviceModelBtn', 'serviceModelMenu');
    document.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest || !e.target.closest('.model-select')) closeModelMenus();
    });
    $('chatInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('chatSend').click(); }
    });
    $('serviceChatInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('serviceChatSend').click(); }
    });
    document.querySelectorAll('#svcTabs button').forEach(function (b) {
      b.addEventListener('click', function () { var path = '/service/' + S.serviceId; if (b.dataset.tab !== 'precheck' || S.serviceId === 'graduate-recommendation') path += '/' + b.dataset.tab; navigate(path); });
    });
    $('exportMd').addEventListener('click', function () { download('资格预检报告.md', buildReport(), 'text/markdown;charset=utf-8'); });
    $('exportJson').addEventListener('click', function () { download('verdict.json', JSON.stringify(S.verdict, null, 2), 'application/json'); });
    $('exportPack').addEventListener('click', function () { download('rule_pack.json', JSON.stringify(S.pack || NW.pack, null, 2), 'application/json'); });

    var dz = $('dropzone');
    ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('dragover'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('dragover'); }); });
    dz.addEventListener('drop', function (e) { handleFiles(e.dataTransfer.files); });
    $('fileInput').addEventListener('change', function (e) { handleFiles(e.target.files); e.target.value = ''; });

    var saveAg = function () {
      try {
        localStorage.setItem('ag.owner', $('agOwner').value);
        localStorage.setItem('ag.repo', $('agRepo').value);
        localStorage.setItem('ag.branch', $('agBranch').value);
        sessionStorage.setItem('ag.token', $('agToken').value);
      } catch (error) { /* Storage is optional. */ }
    };
    ['agOwner', 'agRepo', 'agBranch', 'agToken'].forEach(function (id) { $(id).addEventListener('change', saveAg); });
    try {
      $('agOwner').value = localStorage.getItem('ag.owner') || 'xuhuaxiao';
      $('agRepo').value = localStorage.getItem('ag.repo') || 'milk_folk';
      $('agBranch').value = localStorage.getItem('ag.branch') || 'main';
      $('agToken').value = sessionStorage.getItem('ag.token') || '';
    } catch (error) { /* Use the form defaults. */ }
    $('checkAtomgit').addEventListener('click', async function () {
      if (S.mode !== 'full') { $('atomgitHint').textContent = '需要先启动 node server/index.js。'; return; }
      try {
        var res = await fetch('/api/atomgit/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: $('agOwner').value.trim(), repo: $('agRepo').value.trim(), token: $('agToken').value.trim() }) });
        var d = await res.json(); $('atomgitHint').textContent = d.ok ? ('连接成功：' + d.full_name) : ('连接失败：' + d.message); $('atomgitHint').style.color = d.ok ? 'var(--green)' : 'var(--red)';
      } catch (e) { $('atomgitHint').textContent = '连接失败：' + e.message; $('atomgitHint').style.color = 'var(--red)'; }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bind();
    loadAuthConfig();
    boot();
  });
})();