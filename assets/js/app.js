(function () {
  var NW = window.NW;
  var S = {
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
    adminUsers: [],
    threads: {},
    publishedPacks: {},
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
      menu.appendChild(h('div', 'model-menu-head', '手动选择列表为空。问答将按服务端顺序尝试可用模型。'));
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
  function renderChatAttachments(key, thread) {
    if (S.threads[key] !== thread || threadHost(key).dataset.threadKey !== key) return;
    var list = $(key === 'home' ? 'chatAttachList' : 'serviceChatAttachList');
    clear(list);
    list.hidden = !thread.files.length;
    thread.files.forEach(function (file) {
      var chip = attachChip(file, file.status);
      var remove = h('button', null, '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', '移除附件');
      remove.addEventListener('click', function () {
        thread.files = thread.files.filter(function (item) { return item !== file; });
        renderChatAttachments(key, thread);
      });
      chip.appendChild(remove);
      list.appendChild(chip);
    });
  }
  function uploadChatFile(key, file) {
    if (!file) return;
    if (!/\.(docx|md|txt|html?)$/i.test(file.name)) { alert('请上传 .docx、.md、.txt 或 .html 文件。PDF 和图片可先转成文本。'); return; }
    if (file.size > 8 * 1024 * 1024) { alert('文件请小于 8MB'); return; }
    var thread = chatThread(key);
    var attachment = { name: file.name, status: { loading: true, text: '上传中…' } };
    thread.files.push(attachment);
    renderChatAttachments(key, thread);
    var headers = { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) };
    fetch('/api/chat/files', { method: 'POST', credentials: 'same-origin', headers, body: file }).then(function (res) { return res.json().then(function (d) { if (!res.ok || !d.ok) throw new Error(d.message || ('HTTP ' + res.status)); return d; }); }).then(function (d) {
      Object.assign(attachment, d.file);
      delete attachment.status;
    }, function (err) {
      attachment.status = { fail: true, text: err.message ? err.message : '上传失败' };
    }).then(function () {
      renderChatAttachments(key, thread);
    });
  }
  function bindAttachmentButton(btnId, inputId, keyFn) {
    var btn = $(btnId), input = $(inputId);
    if (!btn || !input) return;
    btn.addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () { uploadChatFile(keyFn(), input.files && input.files[0]); input.value = ''; });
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
    ['view-home', 'view-service', 'view-rules', 'view-sources', 'view-export', 'view-admin', 'view-admin-users'].forEach(function (id) { $(id).hidden = true; });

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
      if (S.user?.role !== 'admin') { navigate('/'); return; }
      if (parts[1] === 'users') {
        $('view-admin-users').hidden = false;
        $('adminUserHint').textContent = '';
        renderUsersView();
        setActiveNav('admin-users');
        return;
      }
      $('view-admin').hidden = false;
      if (parts[1] === 'imports') S.adminFilter = 'imports';
      else if (S.adminFilter === 'imports') S.adminFilter = 'pending';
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

  /* 服务 → 规则包：按 rule_refs 里的 rule_id 在已发布包里找。
     以前只给国奖/国励写死两个 id，其余服务一律 null，导致点进去「没有规则可看」，
     目录里明明绑着包也用不上。 */
  function rulePackForService(id) {
    var s = serviceById(id);
    var ref = s && s.rule_refs && s.rule_refs[0];
    if (ref) {
      var hit = null;
      Object.keys(S.publishedPacks).forEach(function (key) {
        var pack = S.publishedPacks[key];
        if (!hit && pack && pack.rule_id === ref.rule_id) hit = pack;
      });
      if (hit) return hit;
    }
    if (S.publishedPacks[id]) return S.publishedPacks[id];
    if (id === 'national-scholarship' || id === 'inspirational-scholarship') return NW.pack;
    return null;
  }

  function applicationWindowLabel(deadline) {
    return NW.applicationWindowLabel(deadline, Date.now());
  }

  var stackedPanels = window.matchMedia('(max-width: 980px)');

  function bindPanels() {
    document.querySelectorAll('[data-panel-breakpoint]').forEach(function (button) {
      var panel = $(button.getAttribute('aria-controls'));
      var narrow = window.matchMedia('(max-width: ' + button.dataset.panelBreakpoint + 'px)');
      var key = 'nw.panel.' + panel.id;
      var preference;
      try { preference = localStorage.getItem(key); } catch (error) { /* Storage is optional. */ }
      function sync() {
        var visible = preference === 'shown' || (preference !== 'hidden' && !narrow.matches);
        panel.hidden = !visible;
        button.setAttribute('aria-expanded', String(visible));
      }
      button.addEventListener('click', function () {
        preference = panel.hidden ? 'shown' : 'hidden';
        sync();
        try { localStorage.setItem(key, preference); } catch (error) { /* Storage is optional. */ }
        if (stackedPanels.matches && !panel.hidden) panel.scrollIntoView({ block: 'nearest' });
      });
      narrow.addEventListener('change', sync);
      sync();
    });
    $('servicePanel').addEventListener('click', function (event) {
      if (stackedPanels.matches && event.target.closest('a[href^="#/"]')) {
        requestAnimationFrame(function () { $('main').scrollIntoView({ block: 'start' }); });
      }
    });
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
    if (!ids.length) recent.appendChild(h('div', 'hint', '打开一项服务后，可在这里快速返回。'));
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

  function createThread(id, messages) {
    return { id: id, messages: messages, files: [], busy: false };
  }

  function chatThread(key) {
    if (!S.threads[key]) S.threads[key] = createThread('', []);
    return S.threads[key];
  }

  function restoreChatHistory(user) {
    S.threads = {};
    threadsById.clear();
    showChatStorageStatus(false);
    if (!user.id) { showChatStorageStatus(true); return; }

    var prefix = chatStoragePrefix(user);
    var sessions = new Map();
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
          var session = typeof record.session === 'string' ? record.session : record.thread;
          var thread = sessions.get(session);
          if (!thread) {
            thread = createThread('', []);
            thread.session = session;
            sessions.set(session, thread);
          }
          if (record.conversationId && typeof record.conversationId === 'string') {
            thread.id = record.conversationId;
            threadsById.set(thread.id, thread);
          }
          thread.messages.push(record.message);
          if (record.message.role === 'user') thread.check = record.checkState;
          if (record.message.role === 'user' || !S.threads[record.thread]) S.threads[record.thread] = thread;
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

  function recordChatMessage(user, key, thread, message) {
    thread.messages.push(message);
    if (!user.id) return;
    lastChatWrite = Math.max(Date.now(), lastChatWrite + 1);
    var writeTime = lastChatWrite;
    var checkState = thread.check;
    var storageKey;
    function write() {
      try {
        if (!thread.session) thread.session = crypto.randomUUID();
        if (!storageKey) storageKey = chatStoragePrefix(user) + String(writeTime).padStart(13, '0') + '-' + crypto.randomUUID();
        localStorage.setItem(storageKey, JSON.stringify({ thread: key, session: thread.session, conversationId: thread.id, message: message, checkState: checkState }));
      } catch (error) {
        if (S.user === user) showChatStorageStatus(true);
      }
    }
    write();
    return write;
  }

  function replyWithQuestion(text, ask) {
    if (!ask?.question) return text;
    text = text.replace(/(?:\*\*)?存在阻断项(?:\*\*)?。\s*存在不满足的强制条件，建议先处理阻断项，或改走替代事项。/, '请补充信息，继续核对。');
    if (text.includes(ask.question)) return text;
    return text ? text + '\n\n' + ask.question : ask.question;
  }

  function appendChatMessage(host, key, message, onChoose, selected, previous) {
    /* 带 agent 的回复一律按 markdown 渲染：判定依据/依据原文才能折叠（历史消息也适用）。
       历史会话从后端恢复时可能丢了 agent 标记，所以正文里出现依据标题也强制走 markdown，
       否则会退化成纯文本、折叠直接失效。 */
    var bodyText = String(message.content || '');
    var ask = message.agent ? NW.agentQuestion(message.agent) : message.check?.ask;
    if (S.user?.localPreview && message.role === 'assistant' && message.agent) {
      bodyText = bodyText.replace(/\n\n本结果仅为资格预检，最终认定以学校主管部门为准。\s*$/, '');
    }
    bodyText = replyWithQuestion(bodyText, ask);
    var asMd = message.role === 'assistant' && !message.check && Boolean(message.markdown || message.agent || /(依据原文：|判定依据：)/.test(bodyText));
    var row = appendAgentMessage(host, message.role, asMd ? null : bodyText);
    var bubble = row.querySelector('.msg-bubble');
    if (message.attachments) appendAttachmentChips(bubble, message.attachments);
    if (asMd) bubble.appendChild(NW.renderChatMarkdown(bodyText));
    if (message.sources) appendOfficialEvidence(bubble, message.sources);
    if (message.check) appendScholarshipCheck(bubble, message.check);
    if (message.deepNote) bubble.appendChild(h('div', 'deep-note', message.deepNote));
    if (message.agent && NW.appendAgentAnswer) { bubble.__message = message; NW.appendAgentAnswer(bubble, message.agent); }
    if (message.role === 'assistant') {
      NW.appendChatOptions(bubble, chatSuggestions(bubble, key, message, previous, ask), onChoose, selected);
    }
  }

  function chatSuggestions(bubble, key, message, previous, ask) {
    var options = ask?.options;
    if (ask?.subject === 'grade_year' && !options?.length) options = NW.questions?.grade_year?.options;
    var answers = Array.isArray(options) ? options.filter(function (option) {
      return option && typeof option.label === 'string' && option.label.trim() && !(option.label === '已填写' && option.value === null);
    }).map(function (option) { return { label: option.label }; }) : [];
    if (answers.length > 1) return answers;

    var evidence = bubble.querySelector('details:not(.agent-process)')
      ? { label: '展开规则依据', action: 'evidence' }
      : { label: '查看依据来源', action: 'route', path: '/sources' };
    if (answers.length) return answers.concat({ label: '手动填写', action: 'draft' }, evidence);
    if (ask?.subject === 'academic_rank_percentile') return [
      { label: '填写实际排名', action: 'draft', text: '前 ' },
      { label: '示例 前 15%', action: 'draft', text: '前 15%' },
      { label: '示例 前 35%', action: 'draft', text: '前 35%' }
    ];
    if (ask?.subject === 'other_scholarship') return [
      { label: '没有其他奖学金' },
      { label: '填写已获奖项', action: 'draft', text: '我获得的其他奖学金是：' },
      evidence
    ];
    var previousText = previous?.role === 'user' ? previous.content : message.question;
    if (/^(问答请求未完成|服务端暂时没有响应)/.test(message.content)) return [
      { label: '重新填写上一条', action: 'draft', text: previousText },
      { label: '换个问法', action: 'draft', text: '' },
      evidence
    ];
    if (ask) return [
      { label: '输入回答', action: 'draft' },
      { label: '补充上一条', action: 'draft', text: previousText },
      evidence
    ];
    if (S.user?.localPreview && /^(本地预览支持国家奖学金|国家奖学金和国家励志奖学金已开通资格预检)/.test(message.content)) return [
      { label: '国家奖学金预检', action: 'route', path: '/service/national-scholarship' },
      { label: '国家励志奖学金预检', action: 'route', path: '/service/inspirational-scholarship' },
      evidence
    ];
    var serviceId = message.agent?.service_id;
    if (!serviceId && key !== 'home') serviceId = key.slice(4);
    if (key === 'home' && !serviceId) {
      if (/^国家奖学金 ·/.test(message.content)) serviceId = 'national-scholarship';
      if (/^国家励志奖学金 ·/.test(message.content)) serviceId = 'inspirational-scholarship';
    }
    var service = serviceById(serviceId);
    var next = { label: '浏览规则库', action: 'route', path: '/rules' };
    if (service) {
      var graduate = service.id === 'graduate-recommendation';
      next = { label: graduate ? '查看竞赛库与文件' : '查看材料与时限', action: 'route', path: '/service/' + service.id + (graduate ? '/rules' : '/materials') };
    }
    return [evidence, next, { label: '继续提问', action: 'draft' }];
  }

  function threadAnswer(key, host, thread, message) {
    return function (option, bubble) {
      if (S.threads[key] !== thread || host.dataset.threadKey !== key || thread.busy || thread.messages.at(-1) !== message) return;
      if (option.action === 'route') { navigate(option.path); return; }
      if (option.action === 'evidence') {
        var details = bubble.querySelector('details:not(.agent-process)');
        if (details) { details.open = true; details.querySelector('summary')?.focus(); }
        return;
      }
      var home = key === 'home';
      var input = $(home ? 'chatInput' : 'serviceChatInput');
      if (!input) return;
      if (option.action === 'draft') {
        if (typeof option.text === 'string') input.value = option.text;
        input.focus();
        return;
      }
      input.value = option.label;
      sendAgentMessage(key, host, input, home ? null : serviceById(key.slice(4)));
    };
  }


  /* ---------------- 会话（对话列表）---------------- */
  var convStore = null, convPane = null, convPending = null;
  var convSelection = 0;
  var threadsById = new Map();

  function greetingText(key) {
    if (key === 'home') return '你好，我是奶蛙。奖学金、综测、转专业……你想办哪一件？我们先从你最关心的地方查起。';
    var srv = serviceById(key.slice(4));
    return '你好，我是奶蛙。关于「' + (srv ? srv.name : '本服务') + '」，先说你已经知道的情况，缺的我们一项项补齐。';
  }
  function viewThreadKey() { return S.serviceId ? 'svc:' + S.serviceId : 'home'; }
  function threadHost(key) { return $(key === 'home' ? 'homeThread' : 'serviceThread'); }

  /* 打开一个历史会话：把消息灌回对应线程；服务不同就先跳路由，路由渲染完再接 */
  function applyConversation(conv, running) {
    var key = viewThreadKey();
    var thread = threadsById.get(conv.id);
    if (!thread) thread = createThread(conv.id, []);
    if (!running && !thread.busy) {
      thread.messages = (Array.isArray(conv.messages) ? conv.messages : []).filter(function (m) {
        return m && (m.role === 'user' || m.role === 'assistant') && m.content;
      }).map(function (m) { return { role: m.role, content: m.content, attachments: m.attachments, agent: m.agent }; });
    }
    threadsById.set(conv.id, thread);
    S.threads[key] = thread;
    renderAgentThread(threadHost(key), key, greetingText(key));
    if (stackedPanels.matches) $('main').scrollIntoView({ block: 'start' });
    syncConversation();
  }

  function openConversation(c) {
    if (!convStore) return;
    var store = convStore;
    var selection = ++convSelection;
    var route = location.hash;
    convPending = null;
    var thread = threadsById.get(c.id);
    var running = Boolean(thread && thread.busy);
    var data = running ? Promise.resolve(c) : store.open(c.id);
    data.then(function (conv) {
      if (store !== convStore || selection !== convSelection || route !== location.hash || !conv) return;
      var want = conv.service_id ? 'svc:' + conv.service_id : 'home';
      if (want !== viewThreadKey()) { convPending = { conv: conv, key: want, running: running }; navigate(conv.service_id ? '/service/' + conv.service_id : '/'); return; }
      applyConversation(conv, running);
    }, function () {
      if (store !== convStore || selection !== convSelection || route !== location.hash) return;
      store.error = '会话读取失败，请重选会话';
      convPane.render();
    });
  }

  /* 新建对话：清空当前视图，第一条消息发出时才真正落库，避免攒一堆空会话 */
  function newConversation() {
    var key = viewThreadKey();
    convSelection++;
    convPending = null;
    S.threads[key] = createThread('', []);
    renderAgentThread(threadHost(key), key, greetingText(key));
    syncConversation();
    var input = $(key === 'home' ? 'chatInput' : 'serviceChatInput');
    if (input) input.focus();
  }

  /* 视图切换后同步：绑定的会话不属于当前视图就当作新对话；有待接会话先接上 */
  function syncConversation() {
    if (!convStore) return;
    var key = viewThreadKey();
    if (convPending && convPending.key === key) {
      var pending = convPending;
      convPending = null;
      applyConversation(pending.conv, pending.running);
      return;
    }
    convStore.activeId = chatThread(key).id;
    if (convPane) convPane.render();
  }

  async function convPersist(store, key, thread, writeRecord) {
    if (!store || store !== convStore || S.mode !== 'full') return;
    var serviceId = key === 'home' ? '' : key.slice(4);
    if (!thread.id) {
      var conv = await store.create(serviceId);
      if (!conv || !conv.id) throw new Error('未收到会话编号');
      thread.id = conv.id;
      if (writeRecord) writeRecord();
      if (store !== convStore) return;
      threadsById.set(thread.id, thread);
    }
    var messages = thread.messages.filter(function (m) { return m.content; }).map(function (m) {
      return { role: m.role, content: m.content, attachments: m.attachments, agent: m.agent };
    });
    await store.save(thread.id, serviceId, messages);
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
      onDeleted: function (id) {
        threadsById.delete(id);
        Object.keys(S.threads).forEach(function (key) {
          if (S.threads[key].id !== id) return;
          if (key === viewThreadKey()) newConversation(); else delete S.threads[key];
        });
        convPane.render();
      }
    });
    var store = convStore;
    store.refresh().then(function () { if (store === convStore) syncConversation(); });
  }

  function renderAgentThread(host, key, greeting, forceBottom) {
    if (!host) return;
    var thread = chatThread(key);
    var messages = thread.messages;
    var same = host.__chat?.messages === messages;
    var scrollTop = host.scrollTop;
    var follow = forceBottom || !same || host.scrollHeight - host.clientHeight - scrollTop < 32;
    var first = same ? host.__chat.count : 0;
    host.dataset.threadKey = key;
    host.dataset.greeting = greeting;
    if (!same) {
      clear(host);
      appendAgentMessage(host, 'assistant', greeting);
    }
    // The previous answer's buttons change from actionable to historical on the next turn.
    if (first < messages.length && messages[first - 1]?.role === 'assistant') first--;
    while (host.children.length > first + 1) host.lastElementChild.remove();
    for (var i = first; i < messages.length; i++) {
      var message = messages[i];
      var next = messages[i + 1];
      var selected = next && next.role === 'user' ? next.content : undefined;
      appendChatMessage(host, key, message, next ? undefined : threadAnswer(key, host, thread, message), selected, messages[i - 1]);
    }
    host.__chat = { messages: messages, count: messages.length };
    if (thread.busy && messages.at(-1)?.role === 'user') {
      var waiting = appendAgentMessage(host, 'assistant', '正在处理', true);
      NW.renderAgentActivity(waiting.querySelector('.msg-bubble'), thread.activity, true);
    }
    updateChatControls(key, thread);
    renderChatAttachments(key, thread);
    host.scrollTop = follow ? host.scrollHeight : scrollTop;
  }

  function updateChatControls(key, thread) {
    var host = threadHost(key);
    if (S.threads[key] !== thread || host.dataset.threadKey !== key) return;
    $(key === 'home' ? 'chatSend' : 'serviceChatSend').disabled = thread.busy;
    host.querySelectorAll('.agent-msg:last-child .agent-ask-option').forEach(function (button) { button.disabled = thread.busy; });
  }

  function appendAgentMessage(host, role, text, typing) {
    var row = h('div', 'agent-msg ' + role);
    var avatar = h('div', 'msg-avatar' + (role === 'user' ? '' : ' msg-avatar-agent'), role === 'user' ? '我' : '奶');
    if (role !== 'user') avatar.setAttribute('aria-hidden', 'true');
    row.appendChild(avatar);
    var bubble = h('div', 'msg-bubble' + (typing ? ' is-typing' : ''), typing ? null : text);
    if (typing) {
      bubble.setAttribute('role', 'status');
      bubble.setAttribute('aria-atomic', 'false');
      bubble.appendChild(h('span', 'agent-wait-label', text));
    }
    row.appendChild(bubble);
    host.appendChild(row);
    return row;
  }

  function appendScholarshipCheck(bubble, result) {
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

  function scholarshipCheck(thread, service, text) {
    /* 资助类四项（国助 / 困难补助 / 助学贷款 / 勤工助学）走自己的域：
     * 它们的条件是 2026-12-03 新补的，字段同构，但事实键不同（学历层次、突发事件）。 */
    if (service && NW.aidIds && NW.aidIds.includes(service.id)) return aidCheck(thread, service, text);
    if (service && !NW.scholarshipIds.includes(service.id)) return null;
    if (/原文|附件|下载|文件|查找.{0,5}通知|综测怎么|综测如何|保研|推免|竞赛库|人工智能挑战赛/.test(text)) {
      delete thread.check;
      return null;
    }
    if (!service && /综测|学分认定|报销|缓考|重修|免修|转专业条件/.test(text) &&
        !/国家奖学金|国奖|国家励志奖学金|国励/.test(text)) {
      delete thread.check;
      return null;
    }
    if (NW.asksScholarshipRule(text)) return null;
    var priorPack = thread.check ? rulePackForService(thread.check.serviceId) : null;
    var next = priorPack ? NW.scholarshipQuestion(NW.evaluate(priorPack, thread.check.facts), priorPack) : null;
    var check = NW.scholarshipIntent(text, service ? service.id : '', S.user && S.user.college, thread.check, next);
    if (!check) {
      delete thread.check;
      return null;
    }
    if (check.clarification) {
      delete thread.check;
      return { role: 'assistant', content: check.clarification };
    }
    var pack = rulePackForService(check.serviceId);
    if (!pack || !check.engaged) return null;
    thread.check = check;
    if (pack.scope && ((check.batchYear && check.batchYear !== pack.scope.batch_year) ||
        (check.batchHalf && !pack.scope.batch.includes(check.batchHalf)))) {
      delete thread.check;
      return null;
    }
    var verdict = NW.evaluate(pack, check.facts);
    var ask = NW.scholarshipQuestion(verdict, pack);
    if (ask) return { role: 'assistant', content: ask.question, check: { serviceId: check.serviceId, facts: check.facts, verdict: verdict, ask: ask } };
    var lines = [serviceById(check.serviceId).name + ' · ' + pack.title,
      (verdict.exception_applied ? '适用例外' : NW.conclusionMeta[verdict.conclusion].label) + '。' + verdict.summary];
    if (verdict.scope_state !== 'outside' && verdict.deadline) {
      var label = applicationWindowLabel(verdict.deadline);
      if (label) lines.push('申请状态：' + label + '。通知时间：' + verdict.deadline.window + '（北京时间）[' + verdict.deadline.clause_id + ']');
    }
    if (verdict.scope_state === 'applicable') {
      var decisions = verdict.conditions.filter(function (clause) { return clause.state !== 'INFO'; });
      if (decisions.length) lines.push('判定依据：' + decisions.map(function (clause) { return '[' + clause.clause_id + '] ' + clause.heading + ' · ' + NW.stateLabel[clause.state]; }).join('；'));
    }
    return { role: 'assistant', content: lines.join('\n'), check: { serviceId: check.serviceId, facts: check.facts, verdict: verdict } };
  }

  function aidCheck(thread, service, text) {
    var priorPack = thread.check ? rulePackForService(thread.check.serviceId) : null;
    var priorVerdict = priorPack ? NW.evaluate(priorPack, thread.check.facts) : null;
    var next = priorVerdict ? NW.scholarshipQuestion(priorVerdict, priorPack) : null;
    var check = NW.aidIntent(text, service ? service.id : '', S.user && S.user.college, thread.check, next);
    if (!check) { delete thread.check; return null; }
    var pack = rulePackForService(check.serviceId);
    if (!pack) { delete thread.check; return null; }
    thread.check = check;
    var verdict = NW.evaluate(pack, check.facts);
    var ask = NW.scholarshipQuestion(verdict, pack);
    if (ask) {
      /* 追问时把已答事实一起存回去，下一轮接着判，不从头再问一遍 */
      return { role: 'assistant', content: ask.question, check: { serviceId: check.serviceId, facts: check.facts, verdict: verdict, ask: ask } };
    }
    var svc = serviceById(check.serviceId) || {};
    var meta = (NW.conclusionMeta || {})[verdict.conclusion] || {};
    var lines = [(svc.name || check.serviceId) + ' · ' + pack.title, (meta.label || verdict.conclusion) + '。' + verdict.summary];
    var decisions = (verdict.conditions || []).filter(function (c) { return c.state !== 'INFO' && c.items && c.items.length; });
    if (decisions.length) {
      lines.push('判定依据：' + decisions.map(function (c) {
        return '[' + c.clause_id + '] ' + (c.heading || '') + ' · ' + ((NW.stateLabel || {})[c.state] || c.state);
      }).join('；'));
    }
    if (verdict.checklist && verdict.checklist.length) lines.push('材料：' + verdict.checklist.slice(0, 4).map(function (i) { return i.item; }).join('、'));
    if (verdict.deadline && verdict.deadline.text) lines.push('时限：' + verdict.deadline.text);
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
    var lines = ['答复写作：先判断本轮是在补充先前问题，还是开启新问题。问候或新问题请直接回应本轮内容。完成判断所需的信息缺失时，先问一项具体信息，给出填写方式和可选答案，收到答复后继续核对。资料齐全时，首句给出已核实的结论或具体下一步。已确认不符合时，写清实际情况、对应条件和条款号，并提示如何更正或继续核对。将适用学院、批次和条件写在相关结论旁边，引用原文照录。AI 内容说明由站点页脚统一展示。'];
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
  /* onEvent 拿全部事件（route/plan/step/verify/fallback/done），给实时执行树用；
     onProgress 只收 step，保持原有调用方不变 */
  /* 深度搜索开关：答完再复查一遍，不过就换词重查。状态记在本地，下次进来还是上次的选择。 */
  try { S.deep = localStorage.getItem('nw.deep') === '1'; } catch (e) { S.deep = false; }
  function syncDeepBtn() {
    ['chatDeep', 'serviceChatDeep'].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.setAttribute('aria-pressed', S.deep ? 'true' : 'false');
      el.classList.toggle('on', S.deep === true);
      el.title = S.deep ? '深度搜索已开：答完再复查，不对就换词重查（慢 10-20 秒）' : '深度搜索：答完再复查一遍，不对就换词重查（会慢 10-20 秒）';
    });
  }
  function toggleDeep() {
    S.deep = !S.deep;
    try { localStorage.setItem('nw.deep', S.deep ? '1' : '0'); } catch (e) { /* 隐私模式下存不了，只影响记忆 */ }
    syncDeepBtn();
  }

  function streamChat(payload, onProgress, onEvent) {
    if (typeof fetch !== 'function' || typeof ReadableStream === 'undefined' || !NW.createSSEParser) return Promise.reject(new Error('no-stream'));
    return fetch('/api/chat/stream', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: payload }).then(function (res) {
      if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
      if (!/event-stream/.test(res.headers.get('content-type') || '')) throw new Error('no-stream');
      var reader = res.body.getReader(); var dec = new TextDecoder(); var parser = NW.createSSEParser(); var done = null;
      function pump() {
        return reader.read().then(function (r) {
          if (r.value) {
            parser.push(dec.decode(r.value, { stream: true })).forEach(function (ev) {
              if (ev.event === 'done') { done = ev.data; if (onEvent) onEvent('done', ev.data); }
              else if (ev.event === 'error') throw new Error(ev.data && ev.data.message ? ev.data.message : 'stream error');
              else { if (onEvent) onEvent(ev.event, ev.data); if (ev.event === 'step') onProgress(ev.data); }
            });
          }
          if (done) { reader.cancel().catch(function () {}); return done; }
          if (r.done) throw new Error('stream ended');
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
      '结果出来了，可以点开对应条款。',
      '这题我帮你翻过细则了',
      '答案在上面，慢慢看',
      '哈哈，又办完一件',
      '相关条款在下面，可以直接打开。',
      '弄好了，下一件呢？',
      '本轮答复已就绪，接着看规则依据吧。',
      '翻到依据了，自己再扫一眼',
      '收工，随时喊我'
    ],
    pass: [
      '资格条件核对完成啦。',
      '这轮符合规则条件，接着看看材料。',
      '条件已对上，记得查看办理时间。',
      '可以打开材料清单，准备下一步。'
    ],
    more: [
      '还差几项，接着答就行',
      '再补两点就能算',
      '接着补充这轮提示的信息。',
      '差一点，别急'
    ],
    fail: [
      '先看这轮标出的条件和条款。',
      '点开规则依据，看看相关条件怎么写。',
      '我们先看看涉及哪些条件。'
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
    var text = input.value.trim();
    var user = S.user;
    if (!text || !user || host.dataset.threadKey !== key) return;
    var thread = chatThread(key);
    if (thread.busy) return;
    var store = convStore;
    var files = thread.files.filter(function (file) { return file.id; });
    var greeting = files.length ? null : NW.chatGreeting(text);
    var checked = S.mode === 'full' || greeting ? null : scholarshipCheck(thread, service, text);
    thread.files = thread.files.filter(function (file) { return !file.id; });
    recordChatMessage(user, key, thread, { role: 'user', content: text, attachments: files.map(function (file) { return { name: file.name }; }) });
    input.value = '';
    input.focus();

    if (checked) {
      recordChatMessage(user, key, thread, checked);
      renderAgentThread(host, key, greetingText(key), true);
      return;
    }

    thread.activity = [];
    thread.busy = true;
    renderAgentThread(host, key, greetingText(key), true);
    /* 实时执行树挂在「正在思考」那条气泡里：阶段条逐段点亮 + 每步转圈。
       流不可用（老浏览器/接口缺失）时退回原来的文字列表 */
    var thinking = host.querySelector(':scope > .agent-msg:last-child .is-typing');
    var live = thinking && NW.mountAgentLive && typeof ReadableStream !== 'undefined' ? NW.mountAgentLive(thinking) : null;
    function finish(message) {
      if (S.user !== user) return;
      thread.activity = null;
      message.question = text;
      var writeRecord = recordChatMessage(user, key, thread, message);
      if (S.threads[key] === thread && host.dataset.threadKey === key) {
        renderAgentThread(host, key, greetingText(key));
        if (!host.closest('[hidden]')) petReact(message.agent);
      }
      convPersist(store, key, thread, writeRecord).then(function () {
        if (store && store === convStore) store.refresh().then(function () { if (store === convStore) syncConversation(); });
      }, function () {
        if (store && store === convStore) { store.error = '会话保存失败'; convPane.render(); }
      }).finally(function () {
        thread.busy = false;
        if (S.user === user) updateChatControls(key, thread);
      });
    }
    function handleBody(d) {
      var agent = d.agent ? NW.compactAgent(d.agent) : null;
      if (thread.activity.length && !agent?.steps.length) {
        if (agent) agent.steps = thread.activity;
        else agent = { steps: thread.activity, activity_only: true };
      }
      /* 深度搜索的痕迹：复查几轮、有没有换答案。没走到这一步就不显示，免得每条都挂一行 */
      var deepNote = '';
      if (agent && agent.deep) {
        var dp = agent.deep;
        var first = (dp.checks || [])[0] || null;
        if (dp.improved) deepNote = '深度搜索：复查未过，换词重查后改用' + (dp.picked || '更贴题的一份');
        else if (dp.error) deepNote = '深度搜索未完成：' + dp.error;
        else if (first && first.ok) deepNote = '深度搜索：复查通过（引用的数字与条款对得上）';
        else if (first) deepNote = '深度搜索：复查未过' + (first.score ? '（' + Math.round(first.score * 100) + ' 分）' : '') + '，但没有更贴题的条款，维持原答';
      }
      finish({ role: 'assistant', content: d.reply, markdown: true, agent: agent, deepNote: deepNote, sources: !d.agent && Array.isArray(d.sources) ? d.sources : [] });
    }

    if (greeting) {
      finish({ role: 'assistant', content: greeting });
      return;
    }

    var messages = [{ role: 'assistant', content: host.dataset.greeting }].concat(thread.messages)
      .filter(function (m) { return m.content; });
    if (user.localPreview !== true) messages = messages.slice(-12);
    messages = messages.map(function (m) {
      var content = m.agent ? replyWithQuestion(m.content, NW.agentQuestion(m.agent)) : m.content;
      return { role: m.role, content: content.slice(0, 4000) };
    });

    if (S.mode !== 'full') {
      finish({ role: 'assistant', content: '本地页面可以查阅规则。启动问答服务后，即可继续提问。' });
      return;
    }

    var payload = JSON.stringify({ messages: messages, context: buildAgentContext(service), serviceId: service ? service.id : '', model: S.modelId || undefined, attachments: files.map(function (f) { return f.id; }), deep: S.deep === true });
    streamChat(payload, function (event) {
      if (!NW.trackAgentActivity(thread.activity, event) || S.threads[key] !== thread || host.dataset.threadKey !== key) return;
      if (live) return;   /* 实时树在画，不再叠一遍文字列表 */
      var bubble = host.querySelector(':scope > .agent-msg:last-child .is-typing');
      if (!bubble) return;
      var follow = host.scrollHeight - host.clientHeight - host.scrollTop < 32;
      NW.renderAgentActivity(bubble, thread.activity, true);
      if (follow) host.scrollTop = host.scrollHeight;
    }, function (name, data) {
      if (!live) return;
      live.handle(Object.assign({ type: name }, data || {}));
    }).catch(function () {
      if (live) { live.fail(''); live = null; }
      return null;
    }).then(function (d) {
      if (d) {
        if (!d.body) throw new Error('stream-empty');
        if (d.body.ok === false) throw new Error(d.body.message ? d.body.message : ('HTTP ' + d.status));
        return d.body;
      }
      return api('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload })
        .then(function (res) { return res.json().then(function (x) { if (!res.ok || !x.ok) throw new Error(x.message || ('HTTP ' + res.status)); return x; }); });
    }).then(function (d) {
      /* 等执行树把最后几步点完再替换成最终消息，否则动画被截断 */
      if (!d || !live || !live.wait) return d;
      return live.wait().then(function () { return d; });
    }).then(handleBody, function (err) {
      /* 服务端失败时显式提示，不再用本地预检冒充：否则看起来在运行，实际没走服务端与档案 */
      if (live) { live.fail(''); live = null; }
      finish({ role: 'assistant', content: '问答请求未完成（' + (err && err.message ? err.message : '未知错误') + '），请再发一次。' });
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
    more.addEventListener('click', function () {
      if ($('servicePanel').hidden) $('servicePanelToggle').click();
      $('serviceSearch').focus();
    });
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
    /* 适用范围以目录里写的 audience 为准；只有老包带 college+batch 时才用包里的口径，
       否则未填批次的包会渲染出「undefined 本科生 · undefined」。 */
    var audienceText = s.audience || '适用范围见对应通知';
    if (S.pack && S.pack.scope && S.pack.scope.college && S.pack.scope.batch) {
      audienceText = S.pack.scope.college + ' · ' + S.pack.scope.batch;
    }
    $('svcAudience').textContent = audienceText;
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
      var related = sourcesForService(s);
      if (related.length) {
        box.appendChild(h('div', 'panel-title', '公开通知与依据'));
        appendServiceSources(box, related);
      } else {
        box.appendChild(h('div', 'empty', '请在「依据来源」查找学校通知。发布核验后的规则即可开启自动预检。'));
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
      var sources = sourcesForService(s);
      box.appendChild(h('div', 'empty', sources.length ? '办理材料与日期见下方通知。' : '请在「依据来源」查询该事项的材料与日期。'));
      appendServiceSources(box, sources);
      return;
    }
    var previewFacts = Object.assign({}, S.facts, { college: S.pack.scope ? S.pack.scope.college : S.facts.college });
    var v = NW.evaluate(S.pack, previewFacts);
    var panel = h('div', 'panel');
    panel.appendChild(h('h3', null, '材料清单'));
    var ul = h('ul');
    v.checklist.forEach(function (it) { ul.appendChild(h('li', null, it.item + '（' + it.format + '，' + it.channel + '）' + (it.required === false ? ' · 可选' : ''))); });
    if (!v.checklist.length) ul.appendChild(h('li', null, '材料以对应批次的正式通知为准；上方「规则与依据」列了每一条的原文。'));
    panel.appendChild(ul); box.appendChild(panel);
    var p2 = h('div', 'panel');
    p2.appendChild(h('h3', null, '时限与地点'));
    renderDeadline(p2, v.deadline);
    box.appendChild(p2);
  }

  function renderDeadline(container, deadline) {
    if (!deadline) {
      container.appendChild(h('div', null, '办理日期见该批次正式通知。'));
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

  /* ---------- 条款页（wiki 形态） ----------
   * 从「前 15 条摘要」升级成「单条可点开、能看全文、能跳到别的条、能看到改过什么」。
   * 为什么这一屏值得单独做：规则库是学生唯一能「自己查」的入口，
   * 摘要式的列表只够判断「有没有这条」，判断「这条到底怎么写的、改过没有」必须看全文。
   */
  async function showClauses(r) {
    var panel = $('clausePanel');
    var list = r.clauses || [];
    if (!list.length) { panel.hidden = false; panel.innerHTML = '<p class="hint">这条规则还没有可查看的条款。</p>'; return; }
    panel.hidden = false;
    /* 用 class 而不是 id 定位：面板内部是动态重建的，写死 id 会让
       「脚本引用的 id 页面里必须都有」那条契约测试变红（也确实该红——那是 DOM 契约）。 */
    /* 不需要重复 slug：规则 id 往往是标题的拼音缩写，跟标题并排只是噪音，只留版本与条数 */
    panel.innerHTML = '<div class="clause-head"><div><strong>' + esc(r.title || '') + '</strong><span class="hint"> v' + esc(r.version || '-') + ' · ' + list.length + ' 条</span></div><button class="ghost clause-close" type="button">收起</button></div><div class="clause-list"></div>';
    panel.querySelector('.clause-close').addEventListener('click', function () { panel.hidden = true; panel.innerHTML = ''; });
    var box = panel.querySelector('.clause-list');
    list.forEach(function (c) {
      var row = h('button', 'clause-row');
      row.type = 'button';
      row.appendChild(h('span', 'clause-id', c.clause_id || ''));
      /* 条款的 article 常常就是正文开头（「第一条 为了…」），照抄两遍会看成重复：
         正文里已经包含 article 前缀时，摘要从 article 之后开始切。 */
      var body = String(c.text || '');
      var art = String(c.article || '');
      var tail = (art && body.indexOf(art) === 0) ? body.slice(art.length).trim() : body;
      /* 这批 pack 的 article / heading 字段本身就装着正文首句，再单列一栏就是同一句话显两遍。
         列表一行只给「编号 + 正文摘要」，正文里本来就带「第 X 条」，信息不丢。 */
      var snip = body.replace(/\s+/g, ' ').trim();
      row.appendChild(h('span', 'clause-snip', snip.slice(0, 88) + (snip.length > 88 ? '…' : '')));
      row.addEventListener('click', function () { openClause(r.rule_id, r.version, c.clause_id); });
      box.appendChild(row);
    });
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, function (m) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]; }); }

  var clauseTrail = [];

  async function openClause(ruleId, version, clauseId) {
    var panel = $('clausePanel');
    panel.hidden = false;
    panel.innerHTML = '<p class="hint">正在打开条款 ' + esc(clauseId) + '…</p>';
    try {
      var res = await fetch('/api/clause?rule=' + encodeURIComponent(ruleId) + '&version=' + encodeURIComponent(version || '') + '&id=' + encodeURIComponent(clauseId));
      var d = await res.json();
      if (!d.ok) { panel.innerHTML = '<p class="hint">' + esc(d.message || '条款打不开') + '</p>'; return; }
      renderClause(d);
      clauseTrail.push({ rule: ruleId, version: version, id: clauseId });
    } catch (e) {
      panel.innerHTML = '<p class="hint">条款打不开：' + esc(e.message || '网络错误') + '</p>';
    }
  }

  function renderClause(d) {
    var panel = $('clausePanel');
    clear(panel);
    var c = d.clause || {};
    var p = d.pack || {};
    var meta = d.meta || {};
    var links = d.links || { out: [], in: [] };
    var hist = d.history || [];
    var talks = d.discussions || [];

    var head = h('div', 'clause-head');
    var titleBox = h('div');
    titleBox.appendChild(h('div', 'crumbs', esc(p.title || '') + (p.version ? ' · v' + p.version : '')));
    titleBox.appendChild(h('strong', null, (c.article ? c.article + ' · ' : '') + (c.heading || c.clause_id || '')));
    var sub = [c.clause_id, meta.section_path ? meta.section_path.join(' / ') : '', p.issuer || ''].filter(Boolean).join(' · ');
    if (sub) titleBox.appendChild(h('span', 'hint', ' ' + sub));
    head.appendChild(titleBox);
    var backBtn = h('button', 'ghost', '返回列表');
    backBtn.type = 'button';
    backBtn.addEventListener('click', function () {
      clauseTrail = [];
      var current = S.rules && S.rules[0];
      if (current) showClauses(current);
    });
    head.appendChild(backBtn);
    panel.appendChild(head);

    var body = h('div', 'clause-body');
    body.appendChild(h('p', 'clause-text', c.text || '（这条没有正文）'));
    if ((c.conditions || []).length) {
      var cond = h('div', 'clause-block');
      cond.appendChild(h('div', 'clause-block-title', '结构化条件（' + c.conditions.length + '）'));
      c.conditions.slice(0, 8).forEach(function (x) {
        cond.appendChild(h('div', 'clause-cond', '· ' + (x.label || x.subject) + '（' + (x.subject || '') + ' ' + (x.op || '') + ' ' + JSON.stringify(x.value) + '）'));
      });
      body.appendChild(cond);
    }
    if (meta.effective_from || meta.effective_to) {
      body.appendChild(h('div', 'hint', '生效区间：' + (meta.effective_from || '未标注') + ' → ' + (meta.effective_to || '长期有效')));
    }

    /* 双链：wiki 的形态就在这里——每条都能点开另一条，并从另一条走回来 */
    var linkBox = h('div', 'clause-block');
    linkBox.appendChild(h('div', 'clause-block-title', '关联条款（引用了谁 / 被谁引用）'));
    if (links.out.length) {
      linkBox.appendChild(h('div', 'clause-link-label', '本条引用了'));
      links.out.forEach(function (x) { linkBox.appendChild(clauseLink(x)); });
    }
    if (links.in.length) {
      linkBox.appendChild(h('div', 'clause-link-label', '被 ' + links.in.length + ' 处引用'));
      links.in.forEach(function (x) { linkBox.appendChild(clauseLink(x)); });
    }
    if (!links.out.length && !links.in.length) linkBox.appendChild(h('div', 'hint', '这条目前没有与其他条款互引。'));
    body.appendChild(linkBox);

    /* 修订历史：只展示「变过」的版本，没变的不占版面 */
    if (hist.length > 1) {
      var his = h('div', 'clause-block');
      his.appendChild(h('div', 'clause-block-title', '修订历史（' + hist.length + ' 个版本）'));
      hist.forEach(function (v) {
        var row = h('div', 'clause-ver' + (v.changed ? ' changed' : ''));
        row.appendChild(h('span', 'clause-ver-no', 'v' + v.version));
        row.appendChild(h('span', 'clause-ver-tag ' + (v.changed ? 'changed' : 'same'), v.is_first ? '首次收录' : v.changed ? '有修订' : '未改动'));
        if (v.effective_from) row.appendChild(h('span', 'hint', ' 自 ' + v.effective_from));
        his.appendChild(row);
        if (v.changed && (v.diff || []).length) {
          var diffBox = h('div', 'clause-diff');
          (v.diff || []).slice(0, 6).forEach(function (x) {
            if (x.op === 'same') return;
            if (x.op === 'added') diffBox.appendChild(h('div', 'diff-add', '＋ ' + x.text));
            else if (x.op === 'removed') diffBox.appendChild(h('div', 'diff-del', '－ ' + x.text));
            else {
              diffBox.appendChild(h('div', 'diff-del', '－ ' + x.before));
              diffBox.appendChild(h('div', 'diff-add', '＋ ' + x.after));
            }
          });
          his.appendChild(diffBox);
        }
      });
      body.appendChild(his);
    }

    /* 讨论：只显示已发布的；提交一律进待审，避免条款页变成留言板 */
    var talk = h('div', 'clause-block');
    talk.appendChild(h('div', 'clause-block-title', '条款讨论' + (talks.length ? '（' + talks.length + '）' : '')));
    talks.slice(0, 6).forEach(function (t) {
      var item = h('div', 'clause-talk');
      item.appendChild(h('div', 'clause-talk-meta', esc(t.user_name || '') + ' · ' + new Date(t.created_at).toLocaleDateString() + (t.kind === 'inconsistent' ? ' · 报告不一致' : ' · 提问')));
      item.appendChild(h('div', null, esc(t.text)));
      if (t.reply) item.appendChild(h('div', 'clause-talk-reply', '管理员答复：' + esc(t.reply)));
      talk.appendChild(item);
    });
    if (S.user) {
      var ta = h('textarea', 'clause-talk-input');
      ta.placeholder = '这条和你看到的通知不一致？或哪里没看懂？写清楚会更快处理（不少于 6 个字）';
      ta.rows = 3;
      var kindSel = h('select', 'clause-talk-kind');
      kindSel.innerHTML = '<option value="question">提问</option><option value="inconsistent">报告不一致</option>';
      var send = h('button', 'primary', '提交（审核后显示）');
      send.type = 'button';
      send.addEventListener('click', async function () {
        var text = ta.value.trim();
        if (text.length < 6) { appendToast('请写清楚一点（至少 6 个字）'); return; }
        send.disabled = true;
        try {
          var res = await api('/api/clause-discussions', { method: 'POST', body: JSON.stringify({ rule_id: p.rule_id, version: p.version, clause_id: c.clause_id, kind: kindSel.value, text: text }) });
          var r2 = await res.json();
          appendToast(r2.ok ? '已提交，管理员审核后显示在条款页' : (r2.message || '提交失败'));
          if (r2.ok) { ta.value = ''; }
        } catch (e) { appendToast('提交失败：' + (e.message || '网络错误')); }
        send.disabled = false;
      });
      talk.appendChild(kindSel);
      talk.appendChild(ta);
      talk.appendChild(send);
    } else {
      talk.appendChild(h('div', 'hint', '登录后可以在条款下提问或报告不一致。'));
    }
    body.appendChild(talk);
    panel.appendChild(body);
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function clauseLink(x) {
    var btn = h('button', 'clause-link', x.clause_id + ' ' + (x.heading || ''));
    btn.type = 'button';
    btn.addEventListener('click', function () { openClause(x.rule_id, x.version, x.clause_id); });
    return btn;
  }

  /* 轻提示：条款页提交反馈用，不打断当前上下文 */
  function appendToast(msg) {
    var t = h('div', 'toast', msg);
    document.body.appendChild(t);
    setTimeout(function () { t.classList.add('out'); }, 1800);
    setTimeout(function () { t.remove(); }, 2400);
  }

  function log(msg, cls) { $('uploadLog').appendChild(h('div', cls || '', msg)); }

  async function handleFiles(files) {
    for (var i = 0; i < files.length; i++) {
      var f = files[i]; log('开始提交：' + f.name);
      if (S.mode !== 'full') { log('启动审核服务后，即可上传材料。', 'err'); continue; }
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
    section.appendChild(h('p', 'hint', '在学校竞赛库核对赛事级别，在年度名单核对立项和负责学院。航空航天学院当届推荐细则列明推免计分规则。'));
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
      status.textContent = '竞赛名单读取失败。可打开下方原文件查询。';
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
    if (src.group_only) item.appendChild(h('div', 'source-note', '申请材料由班级按通知发放。'));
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
    $('sourceNote').textContent = '显示 ' + displayed.length + ' / ' + list.length + ' 项。每项列出已收录的发布信息和适用范围。';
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
    var v = S.verdict; if (!v) return '完成当前服务的资格预检后即可导出报告。';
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

  function openProfile() {
    var user = S.user;
    if (!user) return;
    $('profileAccount').textContent = user.email ? user.email : user.username;
    $('profileName').value = typeof user.name === 'string' ? user.name : '';
    $('profileCollege').value = typeof user.college === 'string' ? user.college : '';
    $('profileStatus').textContent = '';
    $('profileStatus').classList.remove('is-error');
    $('profileDialog').showModal();
  }

  async function saveProfile(event) {
    event.preventDefault();
    var user = S.user, button = $('profileSave'), status = $('profileStatus');
    if (!user || button.disabled) return;
    status.textContent = '正在保存…';
    status.classList.remove('is-error');
    button.disabled = true;
    try {
      var res = await api('/api/auth/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: $('profileName').value, college: $('profileCollege').value })
      });
      var data = await res.json();
      if (S.user !== user) return;
      if (!res.ok || !data.user) throw new Error(data.message ? data.message : '个人信息保存失败，请重试。');
      var previousCollege = user.college ? user.college : null;
      Object.assign(user, data.user);
      if (S.facts.college === previousCollege) S.facts.college = user.college ? user.college : null;
      $('userName').textContent = user.name ? user.name : user.username;
      $('profileName').value = user.name;
      $('profileCollege').value = user.college;
      status.textContent = '已保存个人信息。';
    } catch (error) {
      if (S.user !== user) return;
      status.classList.add('is-error');
      status.textContent = error instanceof SyntaxError ? '服务响应异常，请稍后重试。' : error.message;
    } finally {
      button.disabled = false;
    }
  }
  async function boot() {
    try {
      var res = await api('/api/auth/me');
      if (res.ok) { var d = await res.json(); enterApp(d.user); return; }
    } catch (e) { /* no server */ }
    showAuth(location.protocol === 'file:' ? '请通过奶蛙办事处的服务地址登录。' : '');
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
    $('adminUsersLink').hidden = user.role !== 'admin';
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
    convStore = null; convPane = null; convPending = null;
    S.user = null;
    S.adminUsers = [];
    clear($('adminUserList'));
    $('adminUserSearch').value = '';
    S.threads = {};
    threadsById.clear();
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
    $('profileDialog').close();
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
  var accountRequest = 0;
  var accountChanges = new Set();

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
          ['可查阅摘录', result.clauses.map(function (clause) { return clause.text; }).join('\n\n') || '该资料可查阅原文，规则条款待核验。']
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

  /* 回答反馈工单：学生提交的回答反馈在这里汇总。
     展示问、答、原因、路径与 trace，够管理员复现一次，不用再问学生发生了什么。 */
  var REPAIR_CAUSE = {
    rule_missing: '规则缺失（包里没有这条）',
    retrieval_miss: '检索没命中（包里有但没召回）',
    verdict_wrong: '判定错（条款对、结论反）',
    compose_drift: '写话跑偏（结论对、答非所问）',
    unknown: '无法判定'
  };
  var REPAIR_PATCH_LABEL = { add_alias: '添加关键词', edit_clause: '修改条款正文', add_clause: '新增条款' };
  /* 修复耗时：一次诊断 20~60 秒是常态，管理员要能一眼看出是「模型慢」还是「查库慢」 */
  function fmtDur(ms) {
    var n = Number(ms);
    if (!n || n < 0) return '';
    if (n < 1000) return '<1 秒';
    var sec = n / 1000;
    if (sec < 60) return sec.toFixed(1) + ' 秒';
    return Math.floor(sec / 60) + ' 分 ' + Math.round(sec % 60) + ' 秒';
  }
  /* API 调度条：每 4 秒刷一次。诊断进行中时这里能看到「GLM 正被 修复·华教杯 占着」，
     而不是只能盯着按钮上的秒数干等。 */
  async function renderApiPoolBar(host) {
    var bar = host.querySelector('.api-pool-bar');
    if (!bar) { bar = h('div', 'api-pool-bar'); host.appendChild(bar); }
    try {
      var res = await api('/api/admin/api-pool');
      var d = await res.json();
      if (!res.ok || !d.ok) return;
      clear(bar);
      var cooling = {};
      (d.cooling || []).forEach(function (c) { cooling[c.provider] = true; });
      (d.lanes || []).forEach(function (lane) {
        var cls = lane.active > 0 ? 'busy' : (cooling[lane.id] ? 'cool' : 'idle');
        var chip = h('span', 'api-chip ' + cls);
        chip.appendChild(h('i', 'dot'));
        chip.appendChild(h('b', null, lane.label || lane.id));
        var txt;
        if (lane.active > 0) {
          var who = (lane.holders || []).map(function (x) { return x.owner + ' ' + Math.round((x.running_ms || 0) / 1000) + 's'; }).join('、');
          txt = '使用中 · ' + who;
        } else if (cooling[lane.id]) {
          txt = '冷却中（刚失败过，暂时靠后）';
        } else {
          txt = '空闲';
        }
        if (lane.queued > 0) txt += ' · 排队 ' + lane.queued;
        chip.appendChild(document.createTextNode(txt));
        if (lane.total) chip.appendChild(h('span', 'api-pool-note', ' · 成功 ' + lane.ok + ' / 失败 ' + lane.fail));
        bar.appendChild(chip);
      });
      if (d.repair && d.repair.running && d.repair.running.length) {
        bar.appendChild(h('span', 'api-pool-note', '并行诊断 ' + d.repair.running.length + '/' + d.repair.max + '：' + d.repair.running.map(function (r) { return r.ticket_id; }).join('、')));
      }
    } catch (e) { /* 状态条读不到不影响工单本身 */ }
  }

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
      head.appendChild(h('p', 'hint', '学生提交的回答反馈会自动归档。展开可查看原文和执行记录。'));
      host.appendChild(head);
      if (host.__poolTimer) { clearInterval(host.__poolTimer); host.__poolTimer = null; }
      renderApiPoolBar(host);
      host.__poolTimer = setInterval(function () {
        /* 面板被切走（不在文档里）就别刷了，免得后台一直打接口 */
        if (!document.body.contains(host)) { clearInterval(host.__poolTimer); host.__poolTimer = null; return; }
        renderApiPoolBar(host);
      }, 4000);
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

        /* 审核备注：管理员给这条工单下的判断（官网确实没写 / 要人工补条款 / 下版处理）。
           和学生填的 note 分开存，学生看不到；空着保存等于删掉。 */
        var noteWrap = h('div', 'fb-note');
        var noteShow = null;
        if (t.admin_note) {
          noteShow = h('p', 'fb-note-show', '审核备注：' + t.admin_note + (t.admin_note_by ? '（' + t.admin_note_by + '）' : ''));
          noteWrap.appendChild(noteShow);
        }
        var noteInput = document.createElement('textarea');
        noteInput.className = 'fb-note-input';
        noteInput.rows = 2;
        noteInput.placeholder = '写点备注：官网确实没写 / 这条要人工补条款 / 下版再处理…';
        noteInput.value = t.admin_note || '';
        var noteBtn = h('button', 'btn-ghost', t.admin_note ? '更新备注' : '加备注');
        noteBtn.type = 'button';
        var noteTip = h('span', 'hint', '');
        noteBtn.addEventListener('click', async function () {
          noteBtn.disabled = true;
          try {
            var nr = await api('/api/admin/feedback/note', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: t.id, note: noteInput.value }) });
            var nd = await nr.json();
            if (!nr.ok || !nd.ok) throw new Error(nd.message || '保存失败');
            if (nd.note) {
              t.admin_note = nd.note.note; t.admin_note_by = nd.note.by;
              if (noteShow) noteShow.textContent = '审核备注：' + nd.note.note + (nd.note.by ? '（' + nd.note.by + '）' : '');
              else { noteShow = h('p', 'fb-note-show', '审核备注：' + nd.note.note + (nd.note.by ? '（' + nd.note.by + '）' : '')); noteWrap.insertBefore(noteShow, noteWrap.firstChild); }
              noteTip.textContent = '已保存';
            } else {
              t.admin_note = '';
              if (noteShow) { noteShow.remove(); noteShow = null; }
              noteTip.textContent = '已清空';
            }
            noteBtn.textContent = nd.note ? '更新备注' : '加备注';
            setTimeout(function () { noteTip.textContent = ''; }, 2500);
          } catch (e) {
            noteTip.textContent = '保存失败：' + (e.message || '网络错误');
          } finally {
            noteBtn.disabled = false;
          }
        });
        var noteBar = h('div', 'fb-note-bar');
        noteBar.appendChild(noteInput);
        noteBar.appendChild(noteBtn);
        noteBar.appendChild(noteTip);
        noteWrap.appendChild(noteBar);
        card.appendChild(noteWrap);

        /* 让后台 AI 诊断这一条：只出草稿，发布仍要人点 */
        var repairBox = h('div', 'repair-box');
        var prev = lastByTicket[t.id];
        if (prev) {
          var causeLine = h('p', 'repair-cause', '上次诊断：' + (REPAIR_CAUSE[prev.root_cause] || prev.root_cause) + ' · 置信 ' + Math.round((prev.confidence || 0) * 100) + '%' + (prev.ms ? ' · 耗时 ' + fmtDur(prev.ms) : ''));
          /* 一眼分清「AI 自己就能落地」还是「AI 只能出方案、必须人做」 */
          if (prev.patch_meta) {
            causeLine.appendChild(h('span', 'repair-type' + (prev.patch_meta.applicable ? ' is-auto' : ''), prev.patch_meta.applicable ? 'AI 可自动修' : '只能人工'));
          }
          repairBox.appendChild(causeLine);
          var tm = prev.timings || {};
          var tmText = (tm.model_ms || tm.tool_ms)
            ? ' · 模型 ' + fmtDur(tm.model_ms || 0) + ' / 查库 ' + fmtDur(tm.tool_ms || 0) + (tm.model_calls ? '（' + tm.model_calls + ' 轮）' : '')
            : '';
          var shownType = prev.patch_norm_type || prev.patch_type;
          var typeText = shownType ? ' · 补丁 ' + shownType + (prev.patch_type && prev.patch_type !== shownType ? '（原判 ' + prev.patch_type + '）' : '') : '';
          repairBox.appendChild(h('p', 'hint', new Date(prev.at).toLocaleString() + ' · 草稿 ' + prev.id + typeText + tmText));
          /* 每次修复都要说清「这是哪种修、影响什么、要人做什么」——
             以前只显示 prompt_fix 这种代码名，管理员得回头翻代码才知道要干嘛 */
          if (prev.fix && prev.fix.kind) repairBox.appendChild(renderFixNote(prev.fix));
          /* AI 自己写的模板：诊断完就已经入库（试用），这里只报告结果，不需要人点任何按钮 */
          if (prev.auto_template) {
            var at = prev.auto_template;
            var atBox = h('div', 'repair-fix');
            if (at.ok && at.applied) {
              atBox.appendChild(h('p', 'repair-kind', '已自动新建并落地模板：' + at.name));
              atBox.appendChild(h('p', 'repair-what', '模板已编译进检索路径、七道门全绿' + (at.need_restart ? '，约 1 分钟后服务自动重载生效' : '，已生效') + '。它只改条款排序与降权，不改原文、不改措辞。'));
              atBox.appendChild(h('p', 'repair-meta', '需要：看这类问题是否真的答对了；无效就到「修补模板库」停用（一条命令回滚，不用改代码）'));
            } else if (at.ok) {
              atBox.appendChild(h('p', 'repair-kind', '已自动写入模板：' + at.name + '（试用，未落地）'));
              atBox.appendChild(h('p', 'repair-what', '模板过了演练，但落地时门没过、已自动回滚：' + (at.apply_error || '见失败门') + ((at.failed_gates || []).length ? '（' + at.failed_gates.join('、') + '）' : '') + '。模板留在库里，可查看、可再试。'));
              atBox.appendChild(h('p', 'repair-meta', '需要：判断是模板写得不对，还是这类问题本来就该改提示词/补条款'));
              if (at.preview) {
                var pv = document.createElement('pre');
                pv.className = 'repair-code';
                pv.textContent = String(at.preview).slice(0, 300);
                atBox.appendChild(pv);
              }
              atBox.appendChild(h('p', 'repair-meta', '需要：观察这类问题是否真的变好；无效就到模板库停用它'));
            } else {
              atBox.appendChild(h('p', 'repair-kind', '这次没能写成模板'));
              atBox.appendChild(h('p', 'repair-what', (at.message || (at.problems || []).join('；') || at.error || '模型没给出可用模板').slice(0, 220)));
              atBox.appendChild(h('p', 'repair-meta', '需要：这类问题不在模板能改的范围（模板只改条款顺序/提示/分摊），按上面的方式人工处理'));
            }
            repairBox.appendChild(atBox);
          }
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
          /* 能不能落地由后端判定（patch_meta.applicable）说了算，前端不再按补丁类型硬猜：
             以前只有三种类型出按钮，其余十八条既不显示按钮也不说为什么，看着就像「没修」 */
          var pmeta = prev.patch_meta || {};
          if (prev.applied && !prev.applied.ok) {
            repairBox.appendChild(h('p', 'hint', '上次应用失败：' + (prev.applied.reason || '未知原因') + (pmeta.next_action ? ' · 下一步：' + pmeta.next_action : '')));
          }
          if (prev.applied?.ok) {
            repairBox.appendChild(h('p', 'hint', '已写入规则库 · ' + new Date(prev.applied.at).toLocaleString() + (prev.applied.ms ? ' · 写入耗时 ' + fmtDur(prev.applied.ms) : '')));
          } else if (pmeta.applicable) {
            var applyBtn = h('button', 'btn-ghost', '应用补丁');
            applyBtn.type = 'button';
            applyBtn.addEventListener('click', async function () {
              var target = prev.target ? prev.target : '以草稿为准';
              var confirmText = '将以下草稿写入规则库？\n' + (REPAIR_PATCH_LABEL[prev.patch_type] || prev.patch_type) + ' · ' + target + '\n写入前将创建备份。';
              if (!window.confirm(confirmText)) return;
              applyBtn.disabled = true;
              applyBtn.textContent = '写入中…';
              try {
                var res = await api('/api/admin/repair/apply', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ id: prev.id, confirm: true })
                });
                var result = await res.json();
                if (!res.ok || !result.ok) throw new Error(result.reason ? result.reason : '应用失败（HTTP ' + res.status + '）');
                var receipt = h('div', 'repair-result');
                receipt.appendChild(h('p', 'repair-cause', '已写入 · ' + (result.title ? result.title : result.rule_id) + ' · ' + result.version));
                if (result.fix && result.fix.kind) receipt.appendChild(renderFixNote(result.fix, '已生效：'));
                if (Array.isArray(result.changes)) result.changes.forEach(function (change) {
                  receipt.appendChild(h('p', 'hint', change.clause + ' · ' + change.field + '：' + String(change.after).slice(0, 80)));
                });
                if (result.production_note) receipt.appendChild(h('p', 'hint', result.production_note));
                if (Array.isArray(result.backups) && result.backups.length) receipt.appendChild(h('p', 'hint', '备份：' + result.backups.join('、')));
                repairBox.appendChild(receipt);
                applyBtn.textContent = '已应用';
              } catch (error) {
                repairBox.appendChild(h('p', 'hint', '应用失败：' + error.message));
                applyBtn.disabled = false;
                applyBtn.textContent = '应用补丁';
              }
            });
            /* 把「将写入什么」先摆出来：别名是泛词还是真问法，人一眼能判断该不该点 */
            if (Array.isArray(prev.patch_kw) && prev.patch_kw.length) {
              repairBox.appendChild(h('p', 'hint', '将写入关键词：' + prev.patch_kw.join('、') + (pmeta.auto_keywords ? '（按问句自动生成，请确认是否常用）' : '')));
            }
            repairBox.appendChild(applyBtn);
            if (pmeta.normalized) repairBox.appendChild(h('p', 'hint', '补丁字段已自动规整（原判 ' + (pmeta.raw_type || '—') + '），可直接应用'));
          } else if (prev.patch_meta) {
            repairBox.appendChild(h('p', 'hint', '这条不能自动写入：' + (pmeta.blocked || '没有可执行补丁') + (pmeta.next_action ? ' · 下一步：' + pmeta.next_action : '')));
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
            /* 诊断本身 20-60 秒；若属写话偏离，还会顺带让 AI 写一条修补模板（演练要跑一遍），
               所以总时长放宽到 5 分钟，别在模板那一步把结果等掉 */
            var deadline = Date.now() + 300000;
            while (Date.now() < deadline) {
              await sleep(2500);
              var rr = await api('/api/admin/repair/job?id=' + encodeURIComponent(jobId));
              var jj = await rr.json();
              if (!jj.ok) throw new Error(jj.message || '任务查询失败');
              diagnoseBtn.textContent = '诊断中… ' + Math.round((jj.elapsed_ms || 0) / 1000) + 's';
              if (jj.status === 'failed') throw new Error(jj.message || '诊断失败');
              if (jj.status === 'done') { rec = jj.repair || {}; break; }
            }
            if (!rec) throw new Error('诊断超时（超过 5 分钟）');

            var causeText = REPAIR_CAUSE[rec.root_cause] || rec.root_cause || '未知';
            repairBox.appendChild(h('p', 'repair-cause', '根因：' + causeText + ' · 置信 ' + Math.round((rec.confidence || 0) * 100) + '%' + (rec.ms ? ' · 耗时 ' + fmtDur(rec.ms) : '')));
            if (rec.timings && (rec.timings.model_ms || rec.timings.tool_ms)) {
              repairBox.appendChild(h('p', 'hint', '耗时构成：模型 ' + fmtDur(rec.timings.model_ms || 0) + '（' + (rec.timings.model_calls || 0) + ' 轮）· 查库 ' + fmtDur(rec.timings.tool_ms || 0) + '（' + (rec.timings.tool_calls || 0) + ' 次工具）'));
            }
            repairBox.appendChild(h('p', null, rec.analysis || '（无分析）'));
            if (rec.patch_meta && rec.patch_meta.fix && rec.patch_meta.fix.kind) repairBox.appendChild(renderFixNote(rec.patch_meta.fix));
            if (rec.patch && rec.patch.type && rec.patch.type !== 'none') {
              repairBox.appendChild(h('p', 'hint', '建议补丁：' + rec.patch.type + ' → ' + (rec.patch.target || '—')));
              var pre = document.createElement('pre');
              pre.className = 'repair-code';
              pre.textContent = JSON.stringify(rec.patch.content || rec.patch, null, 1);
              repairBox.appendChild(pre);
            } else {
              repairBox.appendChild(h('p', 'hint', '请补充原文依据后再拟定补丁。'));
            }
            repairBox.appendChild(h('p', 'hint', '草稿已存后台（' + rec.id + '）。审核并发布后生效。'));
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

  /* ---------------- 规则体检：静态扫描 + 勾选落地 ----------------
   * 这版是重写：v0.18.9 那套面板在「回退云端新设计」时被覆盖掉了，接口一直还在。
   * 与旧版的差别：只在被选中时渲染（旧版进后台就扫一遍，64 条渲染很卡）、
   * 应用前把「要改哪几条、改成什么」原样列出来，不让人凭记忆点确认。
   */

  /* 修复说明块：哪种修 / 做什么 / 影响哪 / 要人准备什么。
     所有补丁卡片共用，样式见 .repair-fix。 */
  function renderFixNote(fix, prefix) {
    var box = h('div', 'repair-fix');
    box.appendChild(h('p', 'repair-kind', (prefix || '修复方式：') + fix.kind));
    if (fix.what) box.appendChild(h('p', 'repair-what', fix.what));
    if (fix.impact) box.appendChild(h('p', 'repair-meta', '影响：' + fix.impact));
    if (Array.isArray(fix.need) && fix.need.length) {
      box.appendChild(h('p', 'repair-meta', '需要：'));
      var ul = document.createElement('ul');
      ul.className = 'repair-need';
      fix.need.forEach(function (t) { var li = document.createElement('li'); li.textContent = String(t); ul.appendChild(li); });
      box.appendChild(ul);
    }
    return box;
  }

  var repairSel = {};
  async function renderRepairScan() {
    var host = $('adminRepair');
    if (!host) return;
    clear(host);
    host.appendChild(h('p', 'hint', '正在扫描规则库…'));
    var data;
    try {
      var res = await api('/api/admin/repair/scan');
      data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.message || '扫描失败');
    } catch (e) {
      clear(host);
      host.appendChild(h('div', 'empty', '扫描失败：' + (e.message || '网络错误')));
      return;
    }
    clear(host);
    var s0 = data.summary || {};
    var head = h('div', 'service-head');
    head.appendChild(h('div', null, '规则体检'));
    head.appendChild(h('span', 'badge', (s0.proposals || 0) + ' 条可修'));
    host.appendChild(head);
    host.appendChild(h('p', 'hint',
      '扫了 ' + (s0.packs || 0) + ' 个规则包 / ' + (s0.clauses || 0) + ' 条条款：'
      + '可自动修 ' + (s0.applicable || 0) + ' 条，需人工 ' + (s0.manual || 0) + ' 条。'
      + '（别名缺失 ' + (s0.alias_missing || 0) + '、缺标题 ' + (s0.heading_missing || 0) + '、空正文 ' + (s0.empty_text || 0) + '）'));

    /* 运行时指标：规则体检看的是「库里对不对」，这一行看「线上跑得快不快」。
       分开摆，是因为库里一条不缺、线上照样可能是 8 秒一个回答。 */
    var runtime = h('p', 'hint', '运行时指标读取中…');
    host.appendChild(runtime);
    var fmtT = function (v) { return v >= 1000 ? (v / 1000).toFixed(1) + 's' : Math.round(v || 0) + 'ms'; };
    try {
      var mr = await api('/api/admin/metrics');
      var mm = await mr.json();
      var dd = (mm && mm.durations) || {};
      var cc = (mm && mm.counters) || {};
      var seg = function (k, label) { return dd[k] ? label + ' ' + fmtT(dd[k].p50) + '/' + fmtT(dd[k].p95) : ''; };
      var parts = ['运行 ' + ((mm && mm.uptime_s) || 0) + 's'];
      [['route_ms', '路由'], ['retrieval_ms', '检索'], ['compose_ms', '写话'], ['total_ms', '总耗时']].forEach(function (it) {
        var t = seg(it[0], it[1]); if (t) parts.push(t);
      });
      runtime.textContent = parts.join(' ｜ ') + '（p50 / p95）｜ 降级 ' + (cc.fallback_total || 0) + ' 次 · 登录失败 ' + (cc.auth_fail_total || 0) + ' 次 · 规则热加载 ' + (cc.config_reload_total || 0) + ' 次';
    } catch (e) { runtime.textContent = ''; }

    var bar = h('div', 'actions');
    var all = h('button', 'ghost', '全选可修');
    all.type = 'button';
    var apply = h('button', 'primary', '应用选中');
    apply.type = 'button';
    var status = h('span', 'hint', '');
    bar.appendChild(all); bar.appendChild(apply); bar.appendChild(status);
    host.appendChild(bar);

    var list = h('div', 'admin-list');
    host.appendChild(list);
    var items = data.proposals || [];

    function selected() { return Object.keys(repairSel).filter(function (k) { return repairSel[k]; }); }
    function refresh() {
      var n = selected().length;
      status.textContent = n ? ('已选 ' + n + ' 条') : '未选';
      apply.disabled = !n;
    }

    items.forEach(function (p) {
      var card = h('div', 'repair-card' + (p.applicable ? '' : ' is-manual'));
      var top = h('div', 'repair-top');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.disabled = !p.applicable;
      cb.checked = !!repairSel[p.id];
      cb.addEventListener('change', function () { repairSel[p.id] = cb.checked; refresh(); });
      top.appendChild(cb);
      top.appendChild(h('span', 'repair-clause', (p.clause || '') + ' ' + (p.heading || '')));
      top.appendChild(h('span', 'repair-type', p.applicable ? '可自动修' : '需人工'));
      if (p.confidence) top.appendChild(h('span', 'repair-conf', p.confidence === 'high' ? '高置信' : p.confidence === 'medium' ? '中置信' : '低置信'));
      card.appendChild(top);
      card.appendChild(h('div', 'repair-why', p.why || ''));
      var before = Array.isArray(p.before) ? p.before.join('、') : String(p.before || '');
      var after = Array.isArray(p.after) ? p.after.join('、') : String(p.after || '');
      if (before || after) {
        card.appendChild(h('div', 'repair-diff', '原：' + (before || '（空）') + '　→　改：' + (after || '（空）')));
      }
      if (p.note) card.appendChild(h('div', 'hint', p.note));
      if (p.services && p.services.length > 1) card.appendChild(h('div', 'hint', '同一条款被 ' + p.services.length + ' 个服务共用，改一次全生效'));
      list.appendChild(card);
    });

    all.addEventListener('click', function () {
      items.forEach(function (p) { if (p.applicable) repairSel[p.id] = true; });
      list.querySelectorAll('input[type=checkbox]').forEach(function (cb) { if (!cb.disabled) cb.checked = true; });
      refresh();
    });
    apply.addEventListener('click', async function () {
      var ids = selected();
      if (!ids.length) return;
      if (!confirm('要对规则库写入 ' + ids.length + ' 条改动（会自动备份、同步生产绑定）。确定？')) return;
      apply.disabled = true;
      status.textContent = '正在应用…';
      try {
        var r = await api('/api/admin/repair/scan/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids, confirm: true }) });
        var d = await r.json();
        status.textContent = (d.ok ? '成功 ' + (d.applied || 0) + ' 条' : '失败') + (d.failed ? '，失败 ' + d.failed + ' 条' : '');
        repairSel = {};
        setTimeout(renderRepairScan, 900);
      } catch (e) {
        status.textContent = '应用失败：' + (e.message || '网络错误');
        apply.disabled = false;
      }
    });
    refresh();
  }

  /* ---------------- 后台巡检：六项结论 + 待办 ----------------
   * 巡检要跑几分钟（召回修复要调模型），所以是 job + 轮询，不是同步等。
   */
  var opsTimer = null;

  /* 重启服务：路径自修改的是启动时加载的模块，必须重启才生效。
     面板上常驻一颗按钮——不用等「有 applied 待办」才出现，任何时候想重启都能点。 */
  async function restartService(btn, host) {
    if (!btn) return;
    var label0 = btn.textContent;
    var old = btn.disabled;
    btn.disabled = true;
    btn.textContent = '重启中…';
    try {
      var r = await api('/api/admin/ops/restart', { method: 'POST' });
      var rd = await r.json();
      if (!r.ok || !rd.ok) throw new Error(rd.message || '重启失败');
      var n = 0;
      var probe = setInterval(async function () {
        n += 1;
        try {
          var hr = await api('/api/health');
          if (hr.ok) {
            clearInterval(probe);
            btn.textContent = '已重启';
            setTimeout(function () { btn.textContent = label0; btn.disabled = false; if (host) renderOps(); }, 1500);
            return;
          }
        } catch (e) { /* 重启中连不上是正常的 */ }
        if (n > 20) { clearInterval(probe); btn.disabled = false; btn.textContent = label0; if (host) host.appendChild(h('div', 'empty', '没等到服务恢复，去命令行看 systemctl status naiwa-campus-rule')); }
      }, 1000);
    } catch (e) {
      btn.disabled = old;
      btn.textContent = label0;
      if (host) host.appendChild(h('div', 'empty', '重启失败：' + (e.message || '网络错误')));
    }
  }

  /* ---------------- 修补模板库 ----------------
   * 模板是声明式 JSON（reorder/demote），AI 可以自己写，但入库前要演练通过。
   * 面板上只做三件事：看清单、试着演练、让 AI 针对最近一条被拒的反馈写一个。
   */
  async function renderTemplates() {
    var host = $('adminTemplates');
    if (!host) return;
    clear(host);
    host.appendChild(h('p', 'hint', '正在读取模板库…'));
    var d;
    try {
      var res = await api('/api/admin/ops/template');
      d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '读取失败');
    } catch (e) {
      clear(host);
      host.appendChild(h('div', 'empty', '读取失败：' + (e.message || '网络错误')));
      return;
    }
    clear(host);
    var head = h('div', 'service-head');
    head.appendChild(h('div', null, '修补模板库'));
    host.appendChild(head);
    host.appendChild(h('p', 'hint', '模板由后台 AI 在诊断后自动生成（演练通过才入库，状态「试用」）。模板是声明式 JSON：重排/后压条款、补一句结论提示、按人数平摊；代码由系统编译，AI 只有建议权没有执行权。人负责看效果、启用或停用。'));

    var box = h('div', 'admin-list');
    var items = d.items || [];
    if (!items.length) box.appendChild(h('div', 'empty', '模板库是空的。'));
    items.forEach(function (t) {
      var card = h('div', 'repair-card');
      card.appendChild(h('div', 'repair-top', t.name + '　·　' + (t.status === 'blessed' ? '已启用' : t.status === 'disabled' ? '已停用' : '试用中') + '　·　' + (t.source === 'builtin' ? '内置' : 'AI 写')));
      card.appendChild(h('div', 'repair-why', String(t.describe || '').slice(0, 120)));
      var tgt = t.target || (/score-calculation/.test(String(t.file || '')) ? 'shape' : '—');
      card.appendChild(h('p', 'hint', t.file + ' · ' + tgt + (t.actions && t.actions.length ? ' · ' + t.actions.map(function (a) { return a.type; }).join('+') : '')));
      var row = h('div', 'row');
      /* 模板要可查看：点开就是库里那条 JSON 原文，actions / anchor / sample 都摆出来 */
      var vw = h('button', 'ghost', '查看');
      vw.type = 'button';
      vw.addEventListener('click', async function () {
        vw.disabled = true;
        try {
          var r = await api('/api/admin/ops/template?name=' + encodeURIComponent(t.name));
          var rd = await r.json();
          if (!rd.ok) throw new Error(rd.message || '读取失败');
          var pre = document.createElement('pre');
          pre.className = 'repair-code';
          pre.textContent = JSON.stringify(rd.template || t, null, 1);
          card.appendChild(pre);
          vw.disabled = false;
          vw.textContent = '收起';
          vw.addEventListener('click', function () { pre.remove(); vw.textContent = '查看'; }, { once: true });
        } catch (e) { vw.disabled = false; card.appendChild(h('div', 'empty', '读取失败：' + (e.message || '网络错误'))); }
      });
      row.appendChild(vw);
      var tb = h('button', 'ghost', '演练');
      tb.type = 'button';
      tb.addEventListener('click', async function () {
        tb.disabled = true;
        tb.textContent = '演练中…';
        try {
          var r = await api('/api/admin/ops/template', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'trial', name: t.name }) });
          var rd = await r.json();
          tb.disabled = false;
          tb.textContent = '演练';
          card.appendChild(h('div', rd.ok ? 'repair-why' : 'empty', rd.ok ? '演练通过，会插入：' + String(rd.preview || '').slice(0, 160) : '演练不过：' + ((rd.problems || []).join('；') || '未知')));
        } catch (e) { tb.disabled = false; tb.textContent = '演练'; card.appendChild(h('div', 'empty', '演练失败：' + (e.message || '网络错误'))); }
      });
      row.appendChild(tb);
      if (t.source !== 'builtin') {
        var tg = h('button', 'ghost', t.status === 'disabled' ? '启用' : '停用');
        tg.type = 'button';
        tg.addEventListener('click', async function () {
          tg.disabled = true;
          try {
            var r = await api('/api/admin/ops/template', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: t.status === 'disabled' ? 'enable' : 'disable', name: t.name }) });
            var rd = await r.json();
            if (!rd.ok) throw new Error(rd.message || '失败');
            renderTemplates();
          } catch (e) { tg.disabled = false; card.appendChild(h('div', 'empty', '操作失败：' + (e.message || '网络错误'))); }
        });
        row.appendChild(tg);
      }
      card.appendChild(row);
      box.appendChild(card);
    });
    host.appendChild(box);

  }

  async function renderOps() {
    var host = $('adminOps');
    if (!host) return;
    clear(host);
    host.appendChild(h('p', 'hint', '正在读取巡检报告…'));
    var d;
    try {
      var res = await api('/api/admin/ops/report');
      d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.message || '读取失败');
    } catch (e) {
      clear(host);
      host.appendChild(h('div', 'empty', '读取失败：' + (e.message || '网络错误')));
      return;
    }
    clear(host);
    var head = h('div', 'service-head');
    head.appendChild(h('div', null, '后台巡检'));
    var run = h('button', 'primary', '立即巡检');
    run.type = 'button';
    head.appendChild(run);
    var rs = h('button', 'ghost', '重启服务');
    rs.type = 'button';
    rs.title = '改了判定路径后要点一下才生效';
    rs.addEventListener('click', function () { restartService(rs, host); });
    head.appendChild(rs);
    host.appendChild(head);

    var rep = d.report;
    if (!rep) {
      host.appendChild(h('p', 'hint', '还没有巡检记录。每晚 03:10 自动跑一轮，也可以现在手动跑（约 3-8 分钟，会调用模型）。'));
    } else {
      host.appendChild(h('p', 'hint',
        '最近一轮：' + String(rep.at || '').replace('T', ' ').slice(0, 16) + '（' + (rep.mode === 'nightly' ? '夜间自动' : '手动') + '）'
        + '，耗时 ' + Math.round((rep.duration_ms || 0) / 1000) + ' 秒，模型调用 ' + ((rep.budget && rep.budget.used) || 0) + ' 次'));

      var todos = rep.todos || [];
      if (todos.length) {
        var tb = h('div', 'admin-list');
        todos.forEach(function (t) {
          var row = h('div', 'repair-card' + (t.priority === 'high' ? ' is-urgent' : ''));
          row.appendChild(h('div', 'repair-top', '待办 · ' + t.kind));
          row.appendChild(h('div', 'repair-why', t.text));
          /* 路径自修改的是启动时加载的模块，重启才生效——给一颗按钮，别让人去 SSH 敲命令 */
          if (t.kind === 'restart') {
            var rb = h('button', 'btn btn-sm', '重启生效');
            rb.type = 'button';
            rb.addEventListener('click', function () { restartService(rb, row); });
            row.appendChild(rb);
          }
          tb.appendChild(row);
        });
        host.appendChild(tb);
      } else {
        host.appendChild(h('p', 'hint', '这一轮没有待办。'));
      }

      var j = rep.jobs || {};
      var grid = h('div', 'admin-list');
      (d.jobs || []).forEach(function (k) {
        var v = j[k] || {};
        var card = h('div', 'repair-card');
        card.appendChild(h('div', 'repair-top', (d.labels && d.labels[k]) || k));
        var line = '';
        if (v.error) line = '出错：' + v.error;
        else if (k === 'recall') line = '检查 ' + (v.checked || 0) + ' 条，判为没召回 ' + ((v.retrieval_miss || []).length) + ' 条，库里没有 ' + ((v.rule_missing || []).length) + ' 条，已验证可修 ' + (v.verified || 0) + ' 条';
        else if (k === 'gap') line = (v.clusters || []).length + ' 个缺口簇（其中 ' + (v.clusters || []).filter(function (c) { return c.covered; }).length + ' 个库里其实有）';
        else if (k === 'doctor') line = '未处理工单 ' + (v.open || 0) + '，本轮处理 ' + ((v.known || []).length + (v.diagnosed || []).length) + ' 条';
        else if (k === 'audit') line = '样本 ' + (v.total || 0) + '，无引用 ' + ((v.no_cite && v.no_cite.pct) || 0) + '%，复核打过回 ' + ((v.repaired && v.repaired.pct) || 0) + '%，慢回答 ' + ((v.slow && v.slow.pct) || 0) + '%';
        else if (k === 'faq') line = '现有 ' + (v.existing || 0) + ' 条，可新增 ' + (v.candidates || 0) + ' 条';
        else if (k === 'context') line = '会话 ' + (v.sessions || 0) + '，短追问 ' + (v.short_followups || 0) + ' 次，其中被重问 ' + (v.reask_after_short || 0) + ' 次';
        else if (k === 'patch') {
          if (v.skipped) line = '本轮跳过：' + v.skipped;
          else if (v.error) line = '出错：' + v.error;
          else if (v.status === 'applied') line = '已改 ' + (v.files || []).join('、') + ' 并通过回归门，重启后生效：' + String(v.reason || '').slice(0, 30);
          else if (v.status === 'reverted') line = '改完没过门，已自动回滚（' + ((v.gate || []).filter(function (g) { return !g.ok; }).map(function (g) { return g.name; }).join('；') || '校验未过') + '）';
          else if (v.status === 'rejected') line = '安全校验拒绝：' + ((v.problems || [])[0] || '');
          else line = '未改动';
        }
        card.appendChild(h('div', 'repair-why', line));
        grid.appendChild(card);
      });
      host.appendChild(grid);
    }

    run.addEventListener('click', async function () {
      if (opsTimer) { clearInterval(opsTimer); opsTimer = null; }
      run.disabled = true;
      host.appendChild(h('p', 'hint', '巡检已启动，正在跑六项（召回修复要调模型，通常 3-8 分钟）…'));
      try {
        var r = await api('/api/admin/ops/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
        var rd = await r.json();
        if (!r.ok || !rd.ok) throw new Error(rd.message || '启动失败');
        var jobId = rd.job_id;
        var waited = 0;
        opsTimer = setInterval(async function () {
          waited += 3;
          try {
            var jr = await api('/api/admin/ops/job?id=' + encodeURIComponent(jobId));
            var jd = await jr.json();
            if (jd.status === 'done') { clearInterval(opsTimer); opsTimer = null; renderOps(); return; }
            if (jd.status === 'failed') { clearInterval(opsTimer); opsTimer = null; run.disabled = false; host.appendChild(h('div', 'empty', '巡检失败：' + (jd.message || ''))); return; }
            if (waited > 900) { clearInterval(opsTimer); opsTimer = null; run.disabled = false; host.appendChild(h('p', 'hint', '等太久了，先刷新看报告。')); }
          } catch (e) { /* 轮询失败继续等 */ }
        }, 3000);
      } catch (e) {
        run.disabled = false;
        host.appendChild(h('div', 'empty', '启动失败：' + (e.message || '网络错误')));
      }
    });
  }

  async function renderAdminView(importRule) {
    if (!S.user || S.user.role !== 'admin') { navigate('/'); return; }
    var request = ++adminRequest;
    var imports = S.adminFilter === 'imports';
    document.querySelectorAll('[data-admin-filter]').forEach(function (button) {
      var selected = button.dataset.adminFilter === S.adminFilter;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    /* 规则体检 / 后台巡检 / 修补模板 / 回答反馈 都不是 submissions 的状态，各自单独渲染，
       默认（待审核等列表页）一律不出现，免得把审核列表挤下去。 */
    var isRepair = S.adminFilter === 'repair';
    var isOps = S.adminFilter === 'ops';
    var isTemplates = S.adminFilter === 'templates';
    var isFeedback = S.adminFilter === 'feedback';
    if (isRepair || isOps || isTemplates || isFeedback) {
      var box0 = $('adminList'); clear(box0); box0.hidden = true;
      $('adminRepair').hidden = !isRepair;
      $('adminOps').hidden = !isOps;
      $('adminTemplates').hidden = !isTemplates;
      $('adminFeedback').hidden = !isFeedback;
      $('adminImportNotice').hidden = true;
      $('adminLog').hidden = true;
      $('adminCount').textContent = isRepair ? '规则库体检' : isOps ? '线上问题巡检' : isTemplates ? '修补模板' : '回答反馈';
      if (isRepair) renderRepairScan();
      else if (isOps) renderOps();
      else if (isTemplates) renderTemplates();
      else renderFeedbackPanel();
      return;
    }
    $('adminRepair').hidden = true;
    $('adminOps').hidden = true;
    $('adminTemplates').hidden = true;
    $('adminFeedback').hidden = true;
    $('adminList').hidden = false;
    var box = $('adminList'); clear(box);
    $('adminCount').textContent = '加载中…';
    $('adminImportNotice').hidden = !imports;
    $('adminLog').hidden = imports;
    try {
      var res = await api(imports ? '/api/admin/import-reviews' : '/api/admin/submissions?status=' + encodeURIComponent(S.adminFilter));
      var d = await res.json();
      if (request !== adminRequest || $('view-admin').hidden) return;
      if (!res.ok || !d.ok) throw new Error(d.message || '读取失败');
      $('adminCount').textContent = d.items.length + (imports ? ' 份导入文件' : ' 条上传记录');
      if (!d.items.length) {
        box.appendChild(h('div', 'empty', imports ? '暂无导入核验记录。' : '当前筛选下有 0 条上传提交。可切换筛选，或打开「导入资料核验」查看官网文件。'));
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
  async function renderUsersView() {
    var admin = S.user, view = $('view-admin-users');
    if (admin?.role !== 'admin' || view.hidden) return;
    var request = ++accountRequest, list = $('adminUserList'), count = $('adminUserCount');
    var refresh = $('adminUserRefresh');
    S.adminUsers = [];
    clear(list);
    count.textContent = '正在读取账号…';
    list.setAttribute('aria-busy', 'true');
    refresh.disabled = true;
    try {
      var res = await api('/api/admin/users');
      var d = await res.json();
      if (request !== accountRequest || S.user !== admin || view.hidden) return;
      if (!res.ok || !d.ok || !Array.isArray(d.items)) throw new Error(d.message ? d.message : '请刷新后重试。');
      S.adminUsers = d.items;
      count.textContent = d.items.length + ' 个账号 · ' + d.counts.admin + ' 位管理员 · ' + d.counts.disabled + ' 个已停用';
      renderUserRows();
    } catch (error) {
      if (request !== accountRequest || S.user !== admin || view.hidden) return;
      count.textContent = '账号列表读取失败。';
      list.appendChild(h('div', 'empty', error.message));
    } finally {
      if (request === accountRequest) {
        refresh.disabled = false;
        list.setAttribute('aria-busy', 'false');
      }
    }
  }

  function renderUserRows() {
    var box = $('adminUserList'); clear(box);
    var q = $('adminUserSearch').value.trim().toLowerCase();
    var lastAdmin = S.adminUsers.filter(function (u) { return u.role === 'admin' && !u.disabled; }).length <= 1;
    var items = S.adminUsers.filter(function (u) {
      if (!q) return true;
      return [u.username, u.email, u.name, u.college].join(' ').toLowerCase().indexOf(q) > -1;
    });
    if (!items.length) { box.appendChild(h('div', 'empty', q ? '没有匹配的账号。' : '还没有注册账号。')); return; }
    items.forEach(function (u) {
      var isSelf = u.id === S.user.id;
      var isAdmin = u.role === 'admin';
      var guarded = isSelf || (lastAdmin && isAdmin);
      var pending = accountChanges.has(u.id);
      var row = h('div', 'user-row' + (isSelf ? ' self' : ''));
      var head = h('div', 'user-head');
      head.appendChild(h('strong', null, u.name ? u.name : u.username));
      head.appendChild(h('span', 'tag role' + (isAdmin ? ' admin' : ''), isAdmin ? '管理员' : '学生'));
      if (u.disabled) head.appendChild(h('span', 'tag off', '已停用'));
      if (isSelf) head.appendChild(h('span', 'tag me', '当前账号'));
      row.appendChild(head);
      row.appendChild(h('div', 'user-sub', '用户名 ' + u.username + (u.email ? ' · 邮箱 ' + u.email : ' · 无邮箱') + (u.college ? ' · ' + u.college : '')));
      row.appendChild(h('div', 'user-sub', '注册于 ' + (u.created_at ? new Date(u.created_at).toLocaleString() : '未知')));

      var acts = h('div', 'user-actions');
      var label = u.email ? u.email : u.username;
      var roleBtn = h('button', 'ghost', isAdmin ? '取消管理员' : '设为管理员');
      roleBtn.disabled = guarded || pending;
      roleBtn.addEventListener('click', function () {
        if (!confirm((isAdmin ? '取消以下账号的管理员权限？' : '授予以下账号管理员权限？') + '\n' + label)) return;
        changeAccount('update', { id: u.id, role: isAdmin ? 'user' : 'admin' }, roleBtn);
      });
      acts.appendChild(roleBtn);

      var banBtn = h('button', 'ghost', u.disabled ? '恢复使用' : '停用账号');
      banBtn.disabled = pending || isSelf || (guarded && !u.disabled);
      banBtn.addEventListener('click', function () {
        if (!u.disabled && !confirm('停用「' + label + '」？该账号的登录会话将结束。')) return;
        changeAccount('update', { id: u.id, disabled: !u.disabled }, banBtn);
      });
      acts.appendChild(banBtn);

      var pwdBtn = h('button', 'ghost', '重置密码');
      pwdBtn.disabled = pending;
      pwdBtn.addEventListener('click', function () {
        var pwd = prompt('给「' + label + '」设置新密码（至少 8 位）');
        if (pwd === null) return;
        if (pwd.length < 8) { alert('密码至少 8 位'); return; }
        changeAccount('update', { id: u.id, password: pwd }, pwdBtn);
      });
      acts.appendChild(pwdBtn);

      var delBtn = h('button', 'ghost account-delete', '删除账号');
      delBtn.disabled = guarded || pending;
      delBtn.addEventListener('click', function () {
        if (!confirm('删除「' + label + '」？该账号的会话会一并清除。此操作不可恢复。')) return;
        changeAccount('delete', { id: u.id }, delBtn);
      });
      acts.appendChild(delBtn);

      row.appendChild(acts);
      box.appendChild(row);
    });
  }

  async function changeAccount(action, payload, button) {
    var admin = S.user, view = $('view-admin-users'), status = $('adminUserHint');
    if (admin?.role !== 'admin' || view.hidden || button.disabled || accountChanges.has(payload.id)) return;
    accountChanges.add(payload.id);
    button.closest('.user-row').querySelectorAll('button').forEach(function (control) { control.disabled = true; });
    var saved = false;
    status.classList.remove('is-error');
    status.textContent = '正在更新账号…';
    try {
      var res = await api('/api/admin/users/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      var d = await res.json();
      if (S.user !== admin || view.hidden) return;
      if (!res.ok || !d.ok) throw new Error(d.message ? d.message : '操作未完成，请重试。');
      saved = true;
      status.textContent = action === 'delete' ? '账号已删除。' : '账号已更新。';
    } catch (error) {
      if (S.user !== admin || view.hidden) return;
      status.classList.add('is-error');
      status.textContent = error.message;
    } finally {
      accountChanges.delete(payload.id);
      if (S.user === admin && !view.hidden) {
        if (saved) await renderUsersView();
        else if (!$('adminUserRefresh').disabled) renderUserRows();
      }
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
    bindPanels();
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
    $('profileBtn').addEventListener('click', openProfile);
    $('profileClose').addEventListener('click', function () { $('profileDialog').close(); });
    $('profileForm').addEventListener('submit', saveProfile);
    document.querySelectorAll('[data-admin-filter]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.adminFilter = b.dataset.adminFilter;
        navigate(S.adminFilter === 'imports' ? '/admin/imports' : '/admin');
      });
    });
    $('adminUserSearch').addEventListener('input', function () { if (!$('adminUserRefresh').disabled) renderUserRows(); });
    $('adminUserRefresh').addEventListener('click', renderUsersView);
    $('serviceSearch').addEventListener('input', renderSidebar);
    $('sourceQuery').addEventListener('input', renderOfficialSources);
    ['sourceYear', 'sourceTopic'].forEach(function (id) { $(id).addEventListener('change', renderOfficialSources); });
    ['chatDeep', 'serviceChatDeep'].forEach(function (id) { if ($(id)) $(id).addEventListener('click', toggleDeep); });
    syncDeepBtn();
    $('chatSend').addEventListener('click', function () {
      sendAgentMessage('home', $('homeThread'), $('chatInput'), null);
    });
    $('serviceChatSend').addEventListener('click', function () {
      sendAgentMessage('svc:' + S.serviceId, $('serviceThread'), $('serviceChatInput'), S.service);
    });
    bindAttachmentButton('chatAttach', 'chatFile', function () { return 'home'; });
    bindAttachmentButton('serviceChatAttach', 'serviceChatFile', function () { return 'svc:' + S.serviceId; });
    bindModelPicker('homeModelBtn', 'homeModelMenu');
    bindModelPicker('serviceModelBtn', 'serviceModelMenu');
    document.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest || !e.target.closest('.model-select')) closeModelMenus();
    });
    [['chatInput', 'chatSend'], ['serviceChatInput', 'serviceChatSend']].forEach(function (ids) {
      $(ids[0]).addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          $(ids[1]).click();
        }
      });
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
