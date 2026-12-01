/* Agent 2.0 前端呈现：步骤条、「查看依据与执行记录」、追问选项。
 * 只用 DOM API / textContent，不拼 innerHTML；不展示模型思维链，只展示可审计的动作日志与依据。
 */
(function () {
  var NW = window.NW = window.NW || {};
  var STAGES = [
    { id: 'route', label: '识别事项' },
    { id: 'retrieve', label: '检索规则' },
    { id: 'load', label: '读取条件' },
    { id: 'facts', label: '核对事实' },
    { id: 'verify', label: '复核依据' },
    { id: 'answer', label: '生成回答' }
  ];
  var STATUS_TEXT = { ok: '完成', skipped: '跳过', error: '失败' };
  var SUBJECT_LABEL = {
    grade_year: '年级', academic_rank_percentile: '专业排名', failed_courses_count: '挂科门数',
    other_scholarship: '其他奖学金', has_exceptional_evidence: '突出表现证明',
    family_financial_hardship: '困难认定', is_transfer_student: '转专业', target_award: '预检奖项', college: '学院'
  };
  var CONCLUSION_TEXT = {
    eligible: '符合预检条件', ineligible: '存在阻断项', need_info: '待补充信息', manual_review: '需人工确认'
  };

  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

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
      steps: (agent.steps || []).map(function (s) { return { tool: s.tool, label: s.label, stage: s.stage, status: s.status, summary: s.summary, latency_ms: s.latency_ms || 0 }; }),
      ask: agent.ask || null,
      verifier: agent.verifier || null,
      trace_id: agent.trace_id || '',
      /* 反馈工单要靠这两个字段归因：少了它们，工单只能看到「有人不满意」 */
      path_id: agent.path_id || '',
      path_label: agent.path_label || '',
      service_id: agent.service_id || ''
    };
  };

  function stageStates(agent) {
    var steps = agent.steps || [];
    return STAGES.map(function (stage) {
      var mine = steps.filter(function (s) { return s.stage === stage.id; });
      var state = 'pending';
      if (stage.id === 'verify') state = agent.verifier ? (agent.verifier.ok ? 'done' : 'warn') : 'pending';
      else if (stage.id === 'answer') state = agent.ask ? 'ask' : 'done';
      else if (mine.some(function (s) { return s.status === 'ok'; })) state = 'done';
      else if (mine.some(function (s) { return s.status === 'error'; })) state = 'warn';
      else if (mine.length) state = 'skipped';
      return { label: stage.label, state: state };
    });
  }

  function appendStepBar(bubble, agent) {
    var bar = h('div', 'agent-steps');
    bar.setAttribute('aria-label', '执行步骤');
    stageStates(agent).forEach(function (s) {
      var item = h('span', 'agent-step is-' + s.state);
      item.appendChild(h('i', 'agent-step-dot'));
      item.appendChild(h('span', null, s.label));
      bar.appendChild(item);
    });
    var conclusion = agent.conclusion && CONCLUSION_TEXT[agent.conclusion];
    if (conclusion) bar.appendChild(h('b', 'agent-step-conclusion' + (agent.conclusion === 'eligible' ? ' is-ok' : agent.conclusion === 'ineligible' ? ' is-bad' : ''),
      (agent.exception_applied ? '适用例外 · ' : '') + conclusion));
    bubble.appendChild(bar);
  }

  function appendTraceDetails(bubble, agent) {
    var box = h('details', 'chat-basis agent-trace');
    box.appendChild(h('summary', null, '查看依据与执行记录（' + (agent.trace_id || 'trace') + '）'));
    if (agent.rule) box.appendChild(h('p', 'agent-trace-rule', '规则：' + (agent.rule.title || '') + ' · v' + (agent.rule.version || '') + ' · ' + (agent.rule.rule_id || '') + '（已发布绑定）'));

    var steps = (agent.steps || []).filter(function (s) { return s.tool !== 'save_trace'; });
    if (steps.length) {
      box.appendChild(h('p', 'agent-trace-head', '执行步骤'));
      steps.forEach(function (s) {
        var line = h('p', 'agent-trace-step');
        line.appendChild(h('b', null, s.label || s.tool));
        line.appendChild(document.createTextNode(' · ' + (STATUS_TEXT[s.status] || s.status) + (s.summary ? ' · ' + s.summary : '')));
        box.appendChild(line);
      });
    }
    if ((agent.citations || []).length) {
      box.appendChild(h('p', 'agent-trace-head', '引用条款'));
      agent.citations.forEach(function (c) {
        box.appendChild(h('p', 'agent-trace-quote', '[' + c.clause_id + '] ' + (c.article || '') + ' ' + (c.heading || '') + '：' + c.quote));
      });
    }
    if ((agent.missing_facts || []).length) {
      box.appendChild(h('p', 'agent-trace-head', '缺失事实'));
      box.appendChild(h('p', null, agent.missing_facts.map(function (s) { return SUBJECT_LABEL[s] || s; }).join('、')));
    }
    if (agent.verifier) {
      box.appendChild(h('p', 'agent-trace-head', '自动复核'));
      box.appendChild(h('p', null, agent.verifier.ok ? '本次自动检查通过；检查范围取决于执行路径，不代表已人工确认规则适用性。' : '本次自动检查存在问题：' + (agent.verifier.issues || []).join('、') + '；请查看最终答复及回退结果。'));
    }
    bubble.appendChild(box);
  }

  function appendAskOptions(bubble, ask, onAnswer) {
    if (!ask || !ask.options || !ask.options.length) return;
    var box = h('div', 'agent-ask');
    box.appendChild(h('div', 'agent-ask-head', '点选回答，或直接输入：'));
    ask.options.forEach(function (opt) {
      var b = h('button', 'agent-ask-option', opt.label);
      b.type = 'button';
      b.addEventListener('click', function () {
        if (typeof onAnswer !== 'function') return;
        box.querySelectorAll('button').forEach(function (x) { x.disabled = true; });
        onAnswer(opt.label);
      });
      box.appendChild(b);
    });
    bubble.appendChild(box);
  }

  /* ---------- 执行树：每个工具调用一个节点，运行中转圈、完成后点亮并显示摘要与耗时 ---------- */
  var TOOL_TEXT = {
    route_service: '识别事项', read_attachment: '读取附件', search_regulation: '检索规则', load_rule_pack: '读取规则包', extract_facts: '提取事实',
    evaluate_conditions: '引擎判定', search_verified_case: '匹配黄金案例', get_checklist: '生成材料清单', get_deadline: '核对时限',
    ask_user: '追问', audit_verdict: '第二路复核', save_trace: '保存记录', legacy_chat: '规则问答（旧链路）'
  };
  var TOOL_HINT = {
    route_service: '判断你在问哪个服务、是不是个人资格预检', read_attachment: '读取你上传的文件正文，用于提取事实', search_regulation: '在已发布规则里找候选条款', load_rule_pack: '加载当前发布的规则包版本',
    extract_facts: '只提取你明确说过的事实', evaluate_conditions: '五态引擎逐条比对，模型不参与判定', search_verified_case: '查找事实完全匹配的已核验案例',
    get_checklist: '按结论生成材料清单', get_deadline: '核对申请窗口', ask_user: '缺一项事实，先追问一项', audit_verdict: '高风险结论交第二路模型核对', save_trace: '脱敏后落盘执行记录'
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
      var node = { tool: tool, el: item, ms: ms, sum: sum, why: whyEl, state: 'pending' };
      nodes.push(node);
      return node;
    }
    function setState(node, state) {
      node.state = state;
      node.el.className = 'agent-node is-' + state;
    }
    return {
      plan: function (steps) { steps.forEach(function (s) { if (s.tool === 'save_trace') return; addNode(s.tool, s.why); }); var n = null; for (var i = 0; i < nodes.length; i++) if (nodes[i].state === 'pending') { n = nodes[i]; break; } if (n) setState(n, 'running'); },
      next: function () { var n = null; for (var i = 0; i < nodes.length; i++) if (nodes[i].state === 'pending') { n = nodes[i]; break; } if (n) setState(n, 'running'); return n; },
      update: function (step) {
        var n = null;
        for (var i = nodes.length - 1; i >= 0; i--) if (nodes[i].tool === step.tool && nodes[i].state !== 'done' && nodes[i].state !== 'skipped' && nodes[i].state !== 'error' && nodes[i].state !== 'warn') { n = nodes[i]; break; }
        if (!n) n = addNode(step.tool, step.why || '');
        var status = step.status || 'ok';
        if (status === 'running') { setState(n, 'running'); n.why.textContent = step.why || n.why.textContent || TOOL_HINT[step.tool] || ''; if (step.summary) n.sum.textContent = step.summary; return; }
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

  /* 执行树套一层可折叠栏：点顶部收起全部绿点，再点展开并按真实顺序重播一遍点亮过程 */
  function appendTree(bubble, agent) {
    var steps = (agent.steps || []).filter(function (s) { return s.tool !== 'save_trace'; });
    if (!steps.length) return;
    var wrap = h('div', 'agent-log');
    var head = h('button', 'agent-log-head');
    head.type = 'button';
    head.setAttribute('aria-expanded', 'true');
    var caret = h('span', 'agent-log-caret', '▾');
    head.appendChild(h('b', 'agent-log-title', '执行记录 · ' + steps.length + ' 个动作'));
    head.appendChild(h('span', 'agent-log-hint', '点一下收起，再点重播'));
    head.appendChild(caret);
    var body = h('div', 'agent-log-body');
    wrap.appendChild(head);
    wrap.appendChild(body);
    bubble.appendChild(wrap);

    function paint() {
      body.textContent = '';
      var tree = createTree(body);
      steps.forEach(function (s) { tree.update(s); });
      tree.settle('skipped');
    }
    function replay() {
      body.textContent = '';
      if (!NW.mountAgentLive) { paint(); return; }
      var live = NW.mountAgentLive(body);
      var evs = [{ type: 'route' }, { type: 'plan', steps: steps }];
      steps.forEach(function (s) {
        /* 第二路复核真实要等十几秒，重播时至少转 1.2 秒，否则看不出它在跑 */
        if (s.tool === 'audit_verdict') evs.push({ type: 'step', step: { tool: s.tool, status: 'running', why: TOOL_HINT[s.tool], summary: '第二路模型正在逐条核对引用与事实…', __hold: 1200 } });
        evs.push({ type: 'step', step: { tool: s.tool, status: s.status || 'ok', summary: s.summary, latency_ms: s.latency_ms, stage: s.stage } });
      });
      evs.push({ type: 'done', conclusion: agent.conclusion });
      evs.forEach(function (ev) { live.handle(ev); });
    }
    paint();
    var open = true;
    head.addEventListener('click', function () {
      open = !open;
      body.hidden = !open;
      wrap.className = 'agent-log' + (open ? '' : ' is-collapsed');
      caret.textContent = open ? '▾' : '▸';
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) replay();
    });
  }

  /* 实时视图：挂在「正在思考」气泡里，接收 SSE 事件。
     引擎本地判定只有十几毫秒，事件会一次性到达；为了演示看得清，按 LIVE_PACE_MS 逐条回放（0 = 不节流） */
  NW.LIVE_PACE_MS = 450;
  NW.mountAgentLive = function (bubble) {
    bubble.textContent = '';
    bubble.classList.remove('is-typing');
    var bar = h('div', 'agent-steps is-live');
    bar.setAttribute('aria-label', '执行步骤');
    var stageEls = {};
    STAGES.forEach(function (st) { var it = h('span', 'agent-step is-pending'); it.appendChild(h('i', 'agent-step-dot')); it.appendChild(h('span', null, st.label)); bar.appendChild(it); stageEls[st.id] = it; });
    var status = h('b', 'agent-step-conclusion is-live', '准备中');
    bar.appendChild(status);
    bubble.appendChild(bar);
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
            var rb = bubble.parentElement; if (rb && rb.scrollHeight) rb.scrollTop = rb.scrollHeight;
          } else {
          if (st.stage) { doneSteps[st.stage] = st.status === 'error' ? 'warn' : 'done'; setStage(st.stage, st.status === 'error' ? 'warn' : 'done'); }
          var next = tree.next();
          if (next) { var stage = (ev.step && ev.step.stage) || null; activateStage(stageOfTool(next.tool)); }
          if (st.tool === 'evaluate_conditions' && st.summary) status.textContent = st.summary;
          if (st.tool === 'audit_verdict') status.textContent = st.summary || '第二路复核';
          var bottom = bubble.parentElement; if (bottom && bottom.scrollHeight) bottom.scrollTop = bottom.scrollHeight;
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
          var c = ev.conclusion && CONCLUSION_TEXT[ev.conclusion];
          if (c) { status.textContent = c; status.className = 'agent-step-conclusion' + (ev.conclusion === 'eligible' ? ' is-ok' : ev.conclusion === 'ineligible' ? ' is-bad' : ''); }
        }
    }
    return {
      handle: function (ev) {
        if (!ev || !ev.type) return;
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

  NW.appendAgentTrace = function (bubble, agent, onAnswer) {
    if (!bubble || !agent) return;
    appendStepBar(bubble, agent);
    appendEvidenceMap(bubble,agent);
    appendTree(bubble, agent);
    appendTraceDetails(bubble, agent);
    appendAskOptions(bubble, agent.ask, onAnswer);
    appendFeedbackBar(bubble, agent);
  };

  /* 回答反馈：学生点「点踩回答」，选一个原因就能把这一轮问答送进后台工单库。
     存的是问题 + 回答 + 判定轨迹摘要，管理员据此复现，不需要学生描述发生了什么。 */
  function appendFeedbackBar(bubble, agent) {
    var msg = bubble.__message || {};
    var bar = h('div', 'agent-feedback-bar');
    var btn = h('button', 'agent-feedback-btn', '点踩回答');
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

  function appendEvidenceMap(bubble,agent){
    var map=agent.evidence_map;if(!map)return;
    var box=h('details','chat-basis agent-evidence-map');
    box.appendChild(h('summary',null,'回答依据与下一步'));
    var scope=map.scope || {};
    box.appendChild(h('p',null,'适用范围：'+(scope.college || '学院未标明')+'；'+(scope.cohort || '年级未标明')+'；'+(scope.period || '年度/批次未标明')));
    (map.rules || []).forEach(function(r){box.appendChild(h('p',null,'文件：'+(r.title || r.rule_id)+' · '+(r.version || '版本未标明')));});
    (map.calculations || []).forEach(function(c){box.appendChild(h('p','agent-evidence-calculation',(c.label || '计算')+'：'+(c.formula || String(c.score))));});
    (agent.citations || []).forEach(function(c){
      box.appendChild(h('p','agent-trace-quote','['+(c.clause_id || '条款未标明')+'] '+(c.version?'版本 '+c.version+'；':'')+(c.page?'PDF第'+c.page+'页':'页码未提供')+'：'+(c.quote || '原文未提供')));
      if(typeof c.url==='string' && /^(https?:\/\/|\/assets\/)/i.test(c.url)){
        var link=h('a',null,'打开原文');link.href=c.url;link.target='_blank';link.rel='noopener noreferrer';box.appendChild(link);
      }
    });
    box.appendChild(h('p',null,'待补信息：'+((map.gaps || []).length?map.gaps.map(function(g){return SUBJECT_LABEL[g] || g;}).join('、'):'没有列出的缺项；仍需核对适用范围。')));
    if(map.reference_note)box.appendChild(h('p',null,map.reference_note));
    box.appendChild(h('p',null,'下一步：'+(map.next_step || '请核对原文和对应年度通知。')));
    bubble.appendChild(box);
  }

  /* 重播动画：答案落定后进度流已消失，用保存的 steps 重建事件序列，
     点按钮在独立容器里重放一遍执行树点亮过程，不重新请求后端 */
  function addReplayButton(bubble, agent) {
    var steps = (agent.steps || []).filter(function (s) { return s.tool !== 'save_trace'; });
    if (!steps.length || !NW.mountAgentLive) return;
    var bar = h('div', 'agent-replay-bar');
    var btn = h('button', 'agent-replay-btn', '▶ 重播动画');
    btn.type = 'button';
    var replayBox = h('div', 'agent-replay-box');
    replayBox.hidden = true;
    bar.appendChild(btn);
    bar.appendChild(replayBox);
    bubble.appendChild(bar);
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      btn.disabled = true;
      replayBox.hidden = false;
      var live = NW.mountAgentLive(replayBox);
      var evs = [{ type: 'route' }, { type: 'plan', steps: steps }];
      steps.forEach(function (s) {
        /* 真实执行时第二路复核要等模型十几秒，重播时至少让它转 1.2 秒，否则一闪而过看不出「在跑」 */
        if (s.tool === 'audit_verdict') evs.push({ type: 'step', step: { tool: s.tool, status: 'running', why: TOOL_HINT[s.tool], summary: '第二路模型正在逐条核对引用与事实…', __hold: 1200 } });
        evs.push({ type: 'step', step: { tool: s.tool, status: s.status || 'ok', summary: s.summary, latency_ms: s.latency_ms, stage: s.stage } });
      });
      evs.push({ type: 'done', conclusion: agent.conclusion });
      evs.forEach(function (ev) { live.handle(ev); });
      live.wait().then(function () {
        replayBox.hidden = true;
        replayBox.textContent = '';
        btn.disabled = false;
      });
    });
  }
})();
