/* Agent 前端呈现：执行进度、追问、条款依据与回答反馈。 */
(function () {
  var NW = window.NW = window.NW || {};
  var SUBJECT_LABEL = {
    grade_year: '年级', academic_rank_percentile: '专业排名', failed_courses_count: '挂科门数',
    other_scholarship: '其他奖学金', has_exceptional_evidence: '突出表现证明',
    family_financial_hardship: '困难认定', is_transfer_student: '转专业', target_award: '预检奖项', college: '学院'
  };
  var ACTIVITY = {
    route_service: '识别事项', read_attachment: '读取附件', search_regulation: '检索规则',
    load_rule_pack: '读取规则包', extract_facts: '提取事实', evaluate_conditions: '核对条件',
    search_verified_case: '匹配已核验案例', audit_verdict: '复核结论', get_checklist: '整理材料清单',
    get_deadline: '核对办理时限', ask_user: '准备追问', legacy_chat: '按规则查询',
    path_route: '识别事项', path_delegate: '分派执行', path_exec: '推进步骤', compose_answer: '生成回答', web_search: '联网核对',
    cross_pack: '跨办法查找', path_rescue: '纠正问题类型',
    deep_check: '复查回答', deep_rewrite: '换词重查'
  };
  var ACTIVITY_STATUS = { running: '进行中', ok: '完成', skipped: '跳过', error: '失败', warn: '需核对' };
  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function displayableStep(step) { return step && Object.hasOwn(ACTIVITY, step.tool); }

  NW.trackAgentActivity = function (steps, event) {
    var step = event?.type === 'step' ? event.step : null;
    if (event?.type === 'route') step = { tool: 'route_service', status: 'ok' };
    if (event?.type === 'fallback') step = { tool: 'legacy_chat', status: 'running' };
    if (!displayableStep(step)) return false;
    var index = steps.findLastIndex(function (item) { return item.tool === step.tool; });
    var previous = steps[index];
    var current = { tool: step.tool, status: step.status ? step.status : 'ok', latency_ms: step.latency_ms };
    if (previous && previous.status === current.status && previous.latency_ms === current.latency_ms) return false;
    if (previous && (previous.status === 'running' || current.status !== 'running')) steps[index] = current;
    else steps.push(current);
    return true;
  };

  NW.renderAgentActivity = function (bubble, steps, live) {
    var records = Array.isArray(steps) ? steps.filter(displayableStep) : [];
    if (!records.length) return;
    var list = h('ol', 'agent-activity');
    records.forEach(function (step) {
      var status = step.status ? step.status : 'ok';
      var state = Object.hasOwn(ACTIVITY_STATUS, status) ? ACTIVITY_STATUS[status] : '已记录';
      if (status === 'running' && !live) state = '未记录结果';
      var label = ACTIVITY[step.tool];
      var row = h('li', 'agent-activity-step');
      row.dataset.state = status === 'running' && !live ? 'ended' : status;
      row.appendChild(h('span', 'agent-activity-label', label));
      var elapsed = typeof step.latency_ms === 'number' && step.latency_ms > 0 ? ' · ' + step.latency_ms + ' ms' : '';
      row.appendChild(h('span', 'agent-activity-state', state + elapsed));
      list.appendChild(row);
    });
    if (live) {
      var previous = bubble.querySelector('.agent-activity');
      if (previous) previous.replaceWith(list);
      else bubble.appendChild(list);
      return;
    }
    var details = h('details', 'chat-basis agent-process');
    details.appendChild(h('summary', null, '查看执行记录 · ' + records.length + ' 个步骤'));
    details.appendChild(list);
    bubble.appendChild(details);
  };

  NW.agentQuestion = function (agent) {
    if (agent.ask?.question) return agent.ask;
    var missing = Array.isArray(agent.missing_facts) ? agent.missing_facts : [];
    for (var field of [agent.ask, ...missing]) {
      if (!field) continue;
      var subject = typeof field === 'string' ? field : field.subject;
      var known = NW.questions?.[subject];
      var label = field.label ? field.label : SUBJECT_LABEL[subject];
      if (!label && typeof field === 'string' && /[\u3400-\u9fff]/.test(field)) label = field;
      var question = field.question ? field.question : known?.question;
      if (!question && label) question = '请补充' + label + '。';
      if (question) return { subject: subject, question: question, options: field.options ? field.options : known?.options };
    }
    return agent.ask;
  };

  /* 存入浏览器前精简：只保留展示所需字段 */
  NW.compactAgent = function (agent) {
    if (!agent) return null;
    return {
      conclusion: agent.conclusion || null,
      rule: agent.rule || null,
      exception_applied: Boolean(agent.exception_applied),
      citations: (agent.citations || []).slice(0,12).map(function (c) { return { clause_id: c.clause_id, article: c.article, heading: c.heading, quote: c.quote,rule_id:c.rule_id,version:c.version,title:c.title,page:c.page,url:c.url }; }),
      evidence_map:agent.evidence_map || null,
      missing_facts: agent.missing_facts || [],
      steps: Array.isArray(agent.steps) ? agent.steps.map(function (s) { return { tool: s.tool, label: s.label, stage: s.stage, status: s.status, summary: s.summary, latency_ms: s.latency_ms || 0 }; }) : [],
      ask: agent.ask || null,
      verifier: agent.verifier || null,
      trace_id: agent.trace_id || '',
      /* 反馈工单要靠这两个字段归因：少了它们，工单只能看到「有人不满意」 */
      path_id: agent.path_id || '',
      path_label: agent.path_label || '',
      service_id: agent.service_id || '',
      /* 耗时分解：路由 / 检索 / 工具 / 写话，答辩时直接念这行就够 */
      metrics: agent.metrics || null,
      /* 深度搜索的复查记录：气泡底部要标「复查几轮、有没有换答案」 */
      deep: agent.deep || null
    };
  };

  NW.appendChatOptions = function (bubble, options, onChoose, selected) {
    var suggestions = options.some(function (option) { return option.action; });
    var box = h('div', suggestions ? 'agent-next' : 'agent-ask');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', suggestions ? '下一步建议' : '可选回答');
    options.forEach(function (opt) {
      var b = h('button', 'agent-ask-option', opt.label);
      b.type = 'button';
      b.disabled = typeof onChoose !== 'function';
      if (!opt.action && opt.label === selected) {
        b.classList.add('is-selected');
        b.setAttribute('aria-label', opt.label + '（已选）');
      }
      if (!b.disabled) b.addEventListener('click', function () { onChoose(opt, bubble); });
      box.appendChild(b);
    });
    bubble.insertBefore(box, bubble.querySelector(':scope > details, :scope > .agent-feedback-bar'));
  };

  /* SSE 解析：输入文本块，输出完整事件；半包留在缓冲区 */
  NW.createSSEParser = function () {
    var buf = '';
    return {
      push: function (text) {
        buf += text;
        var out = [];
        var idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          var raw = buf.slice(0, idx); buf = buf.slice(idx + 2);
          var event = 'message', data = [];
          raw.split('\n').forEach(function (line) {
            if (line.indexOf('event:') === 0) event = line.slice(6).trim();
            else if (line.indexOf('data:') === 0) data.push(line.slice(5).trim());
          });
          if (!data.length) continue;
          var parsed = null;
          try { parsed = JSON.parse(data.join('\n')); } catch (e) { parsed = { raw: data.join('\n') }; }
          out.push({ event: event, data: parsed });
        }
        return out;
      }
    };
  };

  NW.appendAgentAnswer = function (bubble, agent) {
    if (!bubble || !agent) return;
    appendEvidence(bubble, agent);
    /* 有可展示的工具步骤就挂执行过程折叠栏（一行摘要 + 状态点，点开重播）；
       只有活动记录、没有可识别工具时退回旧列表，避免出现空按钮 */
    var steps = Array.isArray(agent.steps) ? agent.steps : [];
    if (NW.appendAgentTrace && steps.some(displayableStep)) NW.appendAgentTrace(bubble, agent);
    else NW.renderAgentActivity(bubble, steps, false);
    if (!agent.activity_only) appendFeedbackBar(bubble, agent);
  };

  /* 回答反馈：学生选择原因后，将这一轮问答送进后台工单库。
     存的是问题 + 回答 + 判定轨迹摘要，管理员据此复现，不需要学生描述发生了什么。 */
  function appendFeedbackBar(bubble, agent) {
    var msg = bubble.__message || {};
    var bar = h('div', 'agent-feedback-bar');
    var btn = h('button', 'agent-feedback-btn', '反馈这条回答');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    bar.appendChild(btn);

    var panel = h('div', 'agent-feedback-panel');
    panel.hidden = true;
    var tip = h('p', 'agent-feedback-tip', '哪里不对？选一项，可再补一句。');
    var chips = h('div', 'agent-feedback-chips');
    var picked = '';
    [['wrong', '答错了'], ['not_found', '没查到'], ['off_topic', '答非所问'], ['outdated', '信息过时'], ['other', '其他']].forEach(function (r) {
      var c = h('button', 'agent-feedback-chip', r[1]);
      c.type = 'button';
      c.dataset.reason = r[0];
      c.addEventListener('click', function () {
        picked = r[0];
        Array.prototype.forEach.call(chips.children, function (x) { x.classList.remove('is-on'); });
        c.classList.add('is-on');
      });
      chips.appendChild(c);
    });
    var note = h('input', 'agent-feedback-note');
    note.type = 'text';
    note.maxLength = 200;
    note.placeholder = '补充说明，例如「这个分值应该是 3 分」（可选）';
    var send = h('button', 'agent-feedback-send', '提交给后台');
    send.type = 'button';
    var hint = h('p', 'agent-feedback-msg', '');
    panel.appendChild(tip);
    panel.appendChild(chips);
    panel.appendChild(note);
    panel.appendChild(send);
    panel.appendChild(hint);
    bar.appendChild(panel);
    bubble.appendChild(bar);

    btn.addEventListener('click', function () {
      panel.hidden = !panel.hidden;
      btn.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
      btn.classList.toggle('is-open', !panel.hidden);
    });

    send.addEventListener('click', function () {
      if (!picked) { hint.textContent = '请先选一项原因'; return; }
      send.disabled = true;
      hint.textContent = '提交中…';
      fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trace_id: (agent && agent.trace_id) || '',
          service_id: (agent && agent.service_id) || '',
          question: msg.question || '',
          reply: msg.content || '',
          reason: picked,
          note: note.value || '',
          agent: { path_id: agent && agent.path_id, route: agent && agent.route, conclusion: agent && agent.conclusion, citations: (agent && agent.citations) || [] }
        })
      }).then(function (r) { return r.json(); }).then(function (d) {
        if (d && d.ok) {
          hint.textContent = '已收到，会进工单库排查。';
          btn.textContent = '已反馈';
          btn.disabled = true;
          send.disabled = true;
          panel.hidden = true;
        } else {
          hint.textContent = (d && d.message) || '提交失败，稍后再试';
          send.disabled = false;
        }
      }).catch(function () {
        hint.textContent = '网络异常，稍后再试';
        send.disabled = false;
      });
    });
  }

  function appendEvidence(bubble, agent) {
    var map = agent.evidence_map;
    var citations = Array.isArray(agent.citations) ? agent.citations : [];
    var folds = bubble.querySelectorAll('.verdict-fold');
    if (!map && !agent.rule && !citations.length && !folds.length) return;

    var box = h('details', 'chat-basis agent-evidence-map');
    box.appendChild(h('summary', null, '查看规则依据'));
    folds.forEach(function (fold) {
      var title = fold.firstElementChild;
      var section = h('div', 'chat-markdown');
      section.appendChild(h('strong', null, title.textContent.replace('（点开查看）', '')));
      title.remove();
      section.append(...fold.childNodes);
      box.appendChild(section);
      fold.remove();
    });
    if (map && map.scope) {
      var scope = map.scope;
      var labels = [scope.college, scope.cohort, scope.period].filter(Boolean);
      if (labels.length) box.appendChild(h('p', null, '适用范围：' + labels.join('、')));
    }
    var rules = map && Array.isArray(map.rules) ? map.rules : [];
    if (!rules.length && agent.rule) rules = [agent.rule];
    rules.forEach(function (rule) {
      var name = rule.title ? rule.title : rule.rule_id;
      box.appendChild(h('p', null, [name, rule.version].filter(Boolean).join(' · ')));
    });
    if (map && Array.isArray(map.calculations)) {
      map.calculations.forEach(function (c) {
        box.appendChild(h('p', 'agent-evidence-calculation', (c.label ? c.label : '计算') + '：' + (c.formula ? c.formula : String(c.score))));
      });
    }
    citations.forEach(function (c) {
      var page = c.page ? 'PDF 第 ' + c.page + ' 页' : '';
      var label = c.clause_id ? '[' + c.clause_id + ']' : '';
      box.appendChild(h('p', 'agent-trace-quote', [label, c.article, c.heading, c.version, page, c.quote].filter(Boolean).join(' · ')));
      if (typeof c.url === 'string' && /^(https?:\/\/|\/assets\/)/i.test(c.url)) {
        var link = h('a', null, '打开原文');
        link.href = c.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        box.appendChild(link);
      }
    });
    if (map) {
      if (Array.isArray(map.gaps) && map.gaps.length) {
        box.appendChild(h('p', null, '待补信息：' + map.gaps.map(function (g) { return Object.hasOwn(SUBJECT_LABEL, g) ? SUBJECT_LABEL[g] : g; }).join('、')));
      }
      if (map.reference_note) box.appendChild(h('p', null, map.reference_note));
      if (map.next_step) box.appendChild(h('p', null, '下一步：' + map.next_step));
    }
    bubble.appendChild(box);
  }

  /* ================= 执行演示：阶段条 + 实时执行树 + 播完自动收起 =================
     与前面的 trackAgentActivity 并存：那套负责攒出最终 steps，
     这套负责"看起来在干活"——六段阶段逐段点亮、每个工具一个节点转圈，
     跑完后整块收成一行摘要挂在答案下面，点开再按真实顺序重播一遍。
     重播不自动滚到底（autoScroll:false），否则用户往上翻历史会被拽回去。 */
  var STAGES = [
    { id: 'route', label: '识别事项' },
    { id: 'retrieve', label: '检索规则' },
    { id: 'load', label: '读取条件' },
    { id: 'facts', label: '核对事实' },
    { id: 'verify', label: '复核依据' },
    { id: 'answer', label: '生成回答' }
  ];
  var CONCLUSION_TEXT = {
    eligible: '符合预检条件', ineligible: '存在阻断项', need_info: '待补充信息', manual_review: '需人工确认'
  };

  /* ---------- 执行树：每个工具调用一个节点，运行中转圈、完成后点亮并显示摘要与耗时 ---------- */
  var TOOL_TEXT = {
    route_service: '识别事项', read_attachment: '读取附件', search_regulation: '检索规则', load_rule_pack: '读取规则包', extract_facts: '提取事实',
    evaluate_conditions: '引擎判定', search_verified_case: '匹配黄金案例', get_checklist: '生成材料清单', get_deadline: '核对时限',
    ask_user: '追问', audit_verdict: '第二路复核', save_trace: '保存记录', legacy_chat: '规则问答（旧链路）',
    path_route: '识别事项', path_delegate: '分派执行', path_exec: '推进步骤', compose_answer: '生成回答', web_search: '联网核对',
    cross_pack: '跨办法查找', path_rescue: '纠正问题类型'
  };
  var TOOL_HINT = {
    route_service: '判断你在问哪个服务、是不是个人资格预检', read_attachment: '读取你上传的文件正文，用于提取事实', search_regulation: '在已发布规则里找候选条款', load_rule_pack: '加载当前发布的规则包版本',
    extract_facts: '只提取你明确说过的事实', evaluate_conditions: '五态引擎逐条比对，模型不参与判定', search_verified_case: '查找事实完全匹配的已核验案例',
    get_checklist: '按结论生成材料清单', get_deadline: '核对申请窗口', ask_user: '缺一项事实，先追问一项', audit_verdict: '高风险结论交第二路模型核对', save_trace: '脱敏后落盘执行记录',
    path_route: '先判断这句该走哪条链路、是哪个服务', path_delegate: '按链路把请求交给对应的执行方',
    path_exec: '按计划的顺序逐个跑服务步骤', compose_answer: '把判定结果写成你能直接用的回答', web_search: '规则库没有时去官网核一遍'
  };
  function fmtMs(ms) { ms = Number(ms) || 0; return ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms'; }

  function createTree(container) {
    var list = h('ol', 'agent-tree');
    list.setAttribute('aria-label', '执行树');
    container.appendChild(list);
    var nodes = [];
    function findNode(tool) {
      for (var i = 0; i < nodes.length; i++) if (nodes[i].tool === tool && nodes[i].state === 'pending') return nodes[i];
      return null;
    }
    function addNode(tool, why) {
      var item = h('li', 'agent-node is-pending');
      item.setAttribute('data-tool', tool);
      var head = h('div', 'agent-node-head');
      head.appendChild(h('i', 'agent-node-icon'));
      head.appendChild(h('b', 'agent-node-title', TOOL_TEXT[tool] || tool));
      var ms = h('span', 'agent-node-ms', '');
      head.appendChild(ms);
      item.appendChild(head);
      var whyEl = h('div', 'agent-node-why', why || TOOL_HINT[tool] || '');
      item.appendChild(whyEl);
      var sum = h('div', 'agent-node-summary', '');
      item.appendChild(sum);
      list.appendChild(item);
      var node = { tool: tool, el: item, ms: ms, sum: sum, why: whyEl, state: 'pending', at: 0, whyBase: why || TOOL_HINT[tool] || '', waited: false };
      nodes.push(node);
      return node;
    }
    /* 运行中的秒表：路由一次模型判类要 1–5 秒，这段时间屏幕上只有一个转圈，
       用户分不清「在干活」和「卡死了」。把已过秒数直接打在节点右侧，
       超过 2.5 秒再补一句「在等什么、通常多久」——这是最能消解等待焦虑的一行。 */
    var WAIT_HINT = {
      path_route: '模型正在判类，通常 1–5 秒',
      route_service: '模型正在判断问的是哪个服务，通常 1–5 秒',
      compose_answer: '模型正在写话，通常 1–3 秒',
      search_regulation: '正在比对条款，通常几十毫秒',
      path_exec: '正在按计划跑步骤',
      audit_verdict: '第二路模型逐条核对，通常十几秒',
      web_search: '正在翻官网，通常 3–10 秒'
    };
    var ticker = 0;
    function tick() {
      var running = nodes.filter(function (n) { return n.state === 'running'; });
      if (!running.length) { clearInterval(ticker); ticker = 0; return; }
      running.forEach(function (n) {
        if (!n.at) return;
        var sec = (Date.now() - n.at) / 1000;
        n.ms.textContent = sec.toFixed(1) + ' s';
        if (sec >= 2.5 && !n.waited) {
          n.waited = true;
          n.why.textContent = (n.whyBase ? n.whyBase + ' · ' : '') + '已等 ' + Math.round(sec) + ' 秒，' + (WAIT_HINT[n.tool] || '仍在进行');
        }
      });
    }
    function setState(node, state) {
      node.state = state;
      node.el.className = 'agent-node is-' + state;
      if (state === 'running') { node.at = Date.now(); if (!ticker) ticker = setInterval(tick, 100); }
      if (state === 'done' || state === 'skipped' || state === 'error' || state === 'warn') {
        if (node.at && !node.ms.textContent) node.ms.textContent = fmtMs(Date.now() - node.at);
        node.at = 0;
        if (!nodes.some(function (n) { return n.state === 'running'; }) && ticker) { clearInterval(ticker); ticker = 0; }
      }
    }
    return {
      plan: function (steps) { steps.forEach(function (s) { if (s.tool === 'save_trace') return; addNode(s.tool, s.why); }); var n = null; for (var i = 0; i < nodes.length; i++) if (nodes[i].state === 'pending') { n = nodes[i]; break; } if (n) setState(n, 'running'); },
      next: function () { var n = null; for (var i = 0; i < nodes.length; i++) if (nodes[i].state === 'pending') { n = nodes[i]; break; } if (n) setState(n, 'running'); return n; },
      update: function (step) {
        var n = null;
        for (var i = nodes.length - 1; i >= 0; i--) if (nodes[i].tool === step.tool && nodes[i].state !== 'done' && nodes[i].state !== 'skipped' && nodes[i].state !== 'error' && nodes[i].state !== 'warn') { n = nodes[i]; break; }
        if (!n) n = addNode(step.tool, step.why || '');
        var status = step.status || 'ok';
        if (status === 'running') {
          setState(n, 'running');
          n.whyBase = step.why || n.whyBase || TOOL_HINT[step.tool] || '';
          n.waited = false;
          n.why.textContent = n.whyBase;
          if (step.summary) n.sum.textContent = step.summary;
          return;
        }
        setState(n, status === 'ok' ? 'done' : status === 'skipped' ? 'skipped' : status === 'error' ? 'error' : 'warn');
        if (step.summary) n.sum.textContent = step.summary;
        if (step.latency_ms) n.ms.textContent = fmtMs(step.latency_ms);
        if (status === 'skipped') n.why.textContent = n.sum.textContent || n.why.textContent;
      },
      running: function () { return nodes.filter(function (n) { return n.state === 'running'; }); },
      settle: function (state) { nodes.forEach(function (n) { if (n.state === 'running' || n.state === 'pending') setState(n, state || 'skipped'); }); },
      nodes: function () { return nodes; }
    };
  }

  /* 执行树套一层可折叠栏。
     动画在「正在思考」气泡里播完，消息落定后默认收起成一行摘要——
     头部一排状态点 + 用时，一眼看出全绿还是哪步降级；点开才展开并按真实顺序重播。
     重播不再自动把对话滚到最底（autoScroll:false），否则用户往上翻历史会被拽回来。 */
  function appendTree(bubble, agent) {
    var steps = (agent.steps || []).filter(function (s) { return s.tool !== 'save_trace'; });
    if (!steps.length) return;
    var hasError = steps.some(function (s) { return s.status === 'error'; });

    var wrap = h('div', 'agent-log is-collapsed');
    var head = h('button', 'agent-log-head');
    head.type = 'button';
    head.setAttribute('aria-expanded', 'false');
    var caret = h('span', 'agent-log-caret', '▸');
    head.appendChild(h('b', 'agent-log-title', '执行过程 · ' + steps.length + ' 个动作'));

    var dots = h('span', 'agent-log-dots');
    dots.setAttribute('aria-hidden', 'true');
    steps.forEach(function (s) {
      var st = s.status || 'ok';
      var cls = st === 'ok' ? 'done' : st === 'running' ? 'running' : st === 'skipped' ? 'skipped' : 'warn';
      dots.appendChild(h('i', 'agent-log-dot is-' + cls));
    });
    head.appendChild(dots);

    var mt = agent.metrics || null;
    var brief = hasError ? '有步骤失败' : '已完成';
    if (mt && mt.total_ms) brief += ' · ' + fmtMs(mt.total_ms) + (mt.retrieval_ms ? '（检索 ' + fmtMs(mt.retrieval_ms) + '）' : '');
    /* 最慢一步写进摘要：答辩时被问「为什么慢」，不用点开，一行就指到瓶颈上 */
    var slow = null;
    steps.forEach(function (x) { if (x.latency_ms && (!slow || x.latency_ms > slow.latency_ms)) slow = x; });
    if (slow && slow.latency_ms >= 1000) brief += ' · 最慢 ' + (TOOL_TEXT[slow.tool] || slow.tool) + ' ' + fmtMs(slow.latency_ms);
    head.appendChild(h('span', 'agent-log-hint', brief + ' · 点开重播'));
    head.appendChild(caret);

    var body = h('div', 'agent-log-body');
    body.hidden = true;
    wrap.appendChild(head);
    wrap.appendChild(body);
    bubble.appendChild(wrap);

    /* 耗时条：不解释「为什么慢」，只把四段时间摊开。学生看总时长，
       自己调代码时看「检索 40ms 却总耗时 3s」就知道瓶颈不在检索。 */
    function timingRow() {
      if (!mt) return null;
      var parts = [];
      [['route_ms', '路由'], ['retrieval_ms', '检索'], ['tool_ms', '工具'], ['compose_ms', '写话']].forEach(function (it) {
        if (mt[it[0]]) parts.push(it[1] + ' ' + fmtMs(mt[it[0]]));
      });
      if (!parts.length) return null;
      var row = h('div', 'agent-log-timing', parts.join(' · ') + (mt.total_ms ? '　合计 ' + fmtMs(mt.total_ms) : ''));
      if (mt.notes && mt.notes.fallback) row.appendChild(h('span', 'agent-log-fallback', '　降级：' + mt.notes.fallback));
      return row;
    }

    function paint() {
      body.textContent = '';
      var tr = timingRow();
      if (tr && !body.querySelector('.agent-log-timing')) body.appendChild(tr);
      var tree = createTree(body);
      steps.forEach(function (s) { tree.update(s); });
      tree.settle('skipped');
    }

    var played = false;
    function replay() {
      body.textContent = '';
      if (!NW.mountAgentLive) { paint(); return; }
      var live = NW.mountAgentLive(body, { autoScroll: false, hideBar: true });
      /* mountAgentLive 会清空 body 自己搭结构，耗时条必须插在它之后，
         否则刚 append 就被它清掉——第一版就是这么丢的。 */
      var tr2 = timingRow();
      if (tr2) body.insertBefore(tr2, body.firstChild);
      var evs = [{ type: 'route' }, { type: 'plan', steps: steps }];
      steps.forEach(function (s) {
        /* 第二路复核真实要等十几秒，重播时至少转 1.2 秒，否则看不出它在跑 */
        if (s.tool === 'audit_verdict') evs.push({ type: 'step', step: { tool: s.tool, status: 'running', why: TOOL_HINT[s.tool], summary: '第二路模型正在逐条核对引用与事实…', __hold: 1200 } });
        evs.push({ type: 'step', step: { tool: s.tool, status: s.status || 'ok', summary: s.summary, latency_ms: s.latency_ms, stage: s.stage } });
      });
      evs.push({ type: 'done', conclusion: agent.conclusion });
      evs.forEach(function (ev) { live.handle(ev); });
      played = true;
    }

    var open = false;
    head.addEventListener('click', function () {
      open = !open;
      body.hidden = !open;
      wrap.className = 'agent-log' + (open ? ' is-open' : ' is-collapsed');
      caret.textContent = open ? '▾' : '▸';
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      /* 第一次点开才真正建树并播放；收起再展开不重播，避免每次误触都从头转一遍 */
      if (open) {
        if (!played) replay(); else if (!body.childElementCount) paint();
        /* 展开会让气泡内文本重新换行、整块下移，所以滚动位置上算一次不够，
           下一帧再校正一次，才有「点开就看到完整执行记录」的效果 */
        var align = function () {
          var scroller = wrap.closest ? wrap.closest('.agent-thread') : null;
          if (!scroller) return;
          var r = wrap.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
          var delta = (r.top - sr.top) - 6;
          if (Math.abs(delta) > 4) scroller.scrollTop += delta;
        };
        align();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(align);
      }
    });
  }

  NW.appendAgentTrace = appendTree;

  /* 实时视图：挂在「正在思考」气泡里，接收 SSE 事件。
     引擎本地判定只有十几毫秒，事件会一次性到达；为了演示看得清，按 LIVE_PACE_MS 逐条回放（0 = 不节流） */
  NW.LIVE_PACE_MS = 450;
  NW.mountAgentLive = function (bubble, opts) {
    opts = opts || {};
    /* autoScroll：实时对话要跟着往下滚；重播历史记录时不能滚，否则把用户正在看的位置拽走 */
    var autoScroll = opts.autoScroll !== false;
    var hideBar = opts.hideBar === true;
    bubble.textContent = '';
    bubble.classList.remove('is-typing');
    var bar = h('div', 'agent-steps is-live');
    bar.setAttribute('aria-label', '执行步骤');
    var stageEls = {};
    STAGES.forEach(function (st) { var it = h('span', 'agent-step is-pending'); it.appendChild(h('i', 'agent-step-dot')); it.appendChild(h('span', null, st.label)); bar.appendChild(it); stageEls[st.id] = it; });
    var status = h('b', 'agent-step-conclusion is-live', '准备中');
    bar.appendChild(status);
    if (!hideBar) bubble.appendChild(bar);
    var tree = createTree(bubble);
    var curStage = null;
    var doneSteps = {};
    status.textContent = '连接中…'; if (stageEls.route) stageEls.route.className = 'agent-step is-active';
    function setStage(id, state) {
      if (!stageEls[id]) return;
      var el = stageEls[id];
      var cls = 'agent-step is-' + state;
      if (doneSteps[id] === 'done' && state !== 'warn') cls = 'agent-step is-done';
      el.className = cls;
    }
    function activateStage(id) { if (curStage === id) return; if (curStage && doneSteps[curStage] !== 'warn') setStage(curStage, 'done'); curStage = id; setStage(id, 'active'); }
    var pace = Math.max(0, Number(NW.LIVE_PACE_MS) || 0), queue = [], waiters = [], timer = 0, started = false;
    /* 流式 token 先攒在内存里，不回显。原文逐字往外蹦，读的人只能干等它一个个字打完；
       完整正文（answer 帧）到了再一次写入，看到的是一整段，不是半段。 */
    var streamBuf = '';
    function liveTextEl() {
      var el = bubble.querySelector(':scope > .agent-live-text');
      if (!el) {
        el = document.createElement('div');
        el.className = 'agent-live-text';
        el.style.whiteSpace = 'pre-wrap';
        el.style.marginTop = '8px';
        el.style.lineHeight = '1.65';
        bubble.appendChild(el);
      }
      return el;
    }
    function pump() {
      timer = 0;
      if (!queue.length) { var w = waiters; waiters = []; w.forEach(function (fn) { fn(); }); return; }
      var ev = queue.shift();
      apply(ev);
      /* 事件自带 __hold（毫秒）时，处理完多停一会再放下一条，用于重播时模拟模型复核的真实等待 */
      var gap = pace;
      var hold = ev && ev.step && Number(ev.step.__hold);
      if (hold > 0) gap = Math.max(gap, hold);
      if (queue.length) timer = setTimeout(pump, gap); else pump();
    }
    function apply(ev) {
        if (!ev || !ev.type) return;
        /* 五段事件里的 node：判成了哪条链路、谁判的。原来只有 step，看不出结论。 */
        if (ev.type === 'node') {
          if (ev.node === 'route' && ev.intent) {
            var how = String(ev.strategy || '');
            var tag = how.indexOf('overlay:') === 0 ? '规则纠偏' : (how === 'cache' ? '缓存' : (how === 'rule' || how === 'heuristic' ? '规则' : '模型'));
            status.textContent = '判为 ' + ev.intent + '（' + tag + '，' + Math.round(Number(ev.latency_ms) || 0) + ' ms）';
            activateStage('route');
          }
          return;
        }
        /* token_reset：新一轮要写话，先把上一条预览清掉（同一个气泡可能被复用） */
        if (ev.type === 'token_reset') {
          var rEl = bubble.querySelector(':scope > .agent-live-text');
          if (rEl) rEl.textContent = '';
          return;
        }
        /* answer_replace：校验没过后重写或改成摘原文，已显示的字必须整体换掉。
           只追加不替换的话，学生会看到「错的在前、对的后」两段拼在一起。 */
        if (ev.type === 'answer_replace') {
          var pEl = bubble.querySelector(':scope > .agent-live-text');
          if (!pEl) {
            pEl = document.createElement('div');
            pEl.className = 'agent-live-text';
            pEl.style.whiteSpace = 'pre-wrap';
            pEl.style.marginTop = '8px';
            pEl.style.lineHeight = '1.65';
            bubble.appendChild(pEl);
          }
          pEl.textContent = String(ev.reply || '');
          if (autoScroll) { var pb = bubble.parentElement; if (pb && pb.scrollHeight) pb.scrollTop = pb.scrollHeight; }
          return;
        }
        /* token：只攒不显示（正文等 answer 帧一次性落） */
        if (ev.type === 'token') {
          streamBuf += String(ev.delta || '');
          if (status.textContent === '准备中' || status.textContent === '连接中…') status.textContent = '正在写回答…';
          return;
        }
        /* answer 是完整正文：整段一次写入，不再逐字回放 */
        if (ev.type === 'answer') {
          streamBuf = String(ev.reply || streamBuf || '');
          if (streamBuf) {
            liveTextEl().textContent = streamBuf;
            if (autoScroll) { var ab = bubble.parentElement; if (ab && ab.scrollHeight) ab.scrollTop = ab.scrollHeight; }
          }
          return;
        }
        if (ev.type === 'route') {
          status.textContent = ev.kind === 'legacy' ? '这是规则问答，走资料检索' : '事项：' + (ev.service_id || '-');
          activateStage('route');
        } else if (ev.type === 'plan') {
          status.textContent = ev.rule ? '依据 v' + ev.rule.version : '已生成执行计划';
          tree.plan(ev.steps || []);
          var n = tree.running()[0];
          if (n) activateStage(n.tool === 'route_service' ? 'route' : 'retrieve');
        } else if (ev.type === 'step') {
          var st = ev.step || {};
          tree.update(st);
          if (st.status === 'running') {
            /* 计划外插入的步骤（如第二路复核）：先让对应阶段转圈 + 状态栏提示「正在…」，别让用户干等 */
            activateStage(st.stage || stageOfTool(st.tool));
            status.textContent = st.summary || ((TOOL_TEXT[st.tool] || st.tool) + '中…');
            if (autoScroll) { var rb = bubble.parentElement; if (rb && rb.scrollHeight) rb.scrollTop = rb.scrollHeight; }
          } else {
          if (st.stage) { doneSteps[st.stage] = st.status === 'error' ? 'warn' : 'done'; setStage(st.stage, st.status === 'error' ? 'warn' : 'done'); }
          var next = tree.next();
          if (next) { var stage = (ev.step && ev.step.stage) || null; activateStage(stageOfTool(next.tool)); }
          if (st.tool === 'evaluate_conditions' && st.summary) status.textContent = st.summary;
          if (st.tool === 'audit_verdict') status.textContent = st.summary || '第二路复核';
          if (autoScroll) { var bottom = bubble.parentElement; if (bottom && bottom.scrollHeight) bottom.scrollTop = bottom.scrollHeight; }
          }
        } else if (ev.type === 'verify') {
          activateStage('verify');
          var audit = ev.audit;
          if (audit && audit.agree === false) { doneSteps.verify = 'warn'; setStage('verify', 'warn'); status.textContent = '第二路复核有异议，转人工'; }
          else { doneSteps.verify = ev.ok ? 'done' : 'warn'; setStage('verify', ev.ok ? 'done' : 'warn'); if (!audit) status.textContent = ev.ok ? '自动复核通过' : '自动复核未通过，转人工'; else status.textContent = audit.agree ? '复核通过（第二路模型同意）' : '复核：第二路模型跳过（' + audit.skipped + '）'; }
          activateStage('answer');
        } else if (ev.type === 'fallback') {
          tree.settle('skipped'); status.textContent = (ev.reason === 'rule_question' ? '按规则检索原文并作答（约 10–20 秒）' : '转规则问答（约 10–20 秒）');
        } else if (ev.type === 'done') {
          tree.settle('skipped');
          ['route', 'retrieve', 'load', 'facts', 'verify', 'answer'].forEach(function (id) { if (doneSteps[id] !== 'warn') setStage(id, doneSteps[id] === 'done' ? 'done' : 'skipped'); });
          if (curStage && doneSteps[curStage] !== 'warn') setStage(curStage, doneSteps[curStage] === 'done' ? 'done' : 'skipped');
          /* 兜底：only-token 的链路（answer 帧缺失）也要把攒下的正文落下来 */
          var liveEl = bubble.querySelector(':scope > .agent-live-text');
          var finalText = (ev.body && ev.body.reply) || streamBuf;
          if (finalText && (!liveEl || !liveEl.textContent)) { liveTextEl().textContent = String(finalText); }
          var c = ev.conclusion && CONCLUSION_TEXT[ev.conclusion];
          if (c) { status.textContent = c; status.className = 'agent-step-conclusion' + (ev.conclusion === 'eligible' ? ' is-ok' : ev.conclusion === 'ineligible' ? ' is-bad' : ''); }
          /* 封口：所有阶段落定、树上的转圈全停，留一个干净完成态给上层收走 */
          bar.classList.add('is-settled');
          bubble.classList.add('is-live-settled');
          if (typeof opts.onDone === 'function') { try { opts.onDone(ev); } catch (error) { /* 回调失败不能影响主流程 */ } }
        }
    }
    return {
      handle: function (ev) {
        if (!ev || !ev.type) return;
        /* token 不进回放队列：几十上百片会让队列积压，done 反而被推后 */
        if (ev.type === 'token') { streamBuf += String(ev.delta || ''); return; }
        if (!pace) { apply(ev); return; }
        queue.push(ev);
        if (!timer && !started) { started = true; pump(); } else if (!timer) timer = setTimeout(pump, pace);
      },
      /* 等回放结束（流已拿到 done 时调用，避免最终替换截断动画） */
      wait: function () { if (!timer && !queue.length) return Promise.resolve(); return new Promise(function (r) { waiters.push(r); }); },
      fail: function (msg) { if (timer) clearTimeout(timer); timer = 0; queue.length = 0; tree.settle('error'); status.textContent = msg || '进度流中断'; var w = waiters; waiters = []; w.forEach(function (fn) { fn(); }); }
    };
  };
  function stageOfTool(tool) {
    var map = { route_service: 'route', read_attachment: 'retrieve', search_regulation: 'retrieve', load_rule_pack: 'load', extract_facts: 'facts', evaluate_conditions: 'facts', search_verified_case: 'facts', audit_verdict: 'verify', get_checklist: 'answer', get_deadline: 'answer', ask_user: 'answer', save_trace: 'answer', legacy_chat: 'answer' };
    return map[tool] || 'answer';
  }

})();
