/* 五态判定引擎内核：纯函数，无 DOM / window 依赖。
 * 浏览器：<script src="shared/engine-core.js"> 后挂到 window.NW；
 * Node：await import('./shared/engine-core.js') 后读 globalThis.NW。
 * 前后端共用这一份判定逻辑，保证同一案例结论一致。
 */
(function (root) {
  var NW = root.NW = root.NW || {};

  var OPS = {
    eq: function (a, b) { return a === b; },
    neq: function (a, b) { return a !== b; },
    lt: function (a, b) { return Number(a) < Number(b); },
    lte: function (a, b) { return Number(a) <= Number(b); },
    gt: function (a, b) { return Number(a) > Number(b); },
    gte: function (a, b) { return Number(a) >= Number(b); },
    in: function (a, b) { return Array.isArray(b) && b.indexOf(a) !== -1; },
    not_in: function (a, b) { return Array.isArray(b) && b.indexOf(a) === -1; },
    exists: function (a) { return a !== null && a !== undefined && a !== ''; },
    between: function (a, b) { return Array.isArray(b) && Number(a) >= Number(b[0]) && Number(a) <= Number(b[1]); }
  };

  var OP_LABEL = {
    eq: '等于', neq: '不等于', lt: '小于', lte: '小于等于', gt: '大于',
    gte: '大于等于', in: '属于', not_in: '不属于', exists: '存在', between: '介于'
  };
  var VALUE_LABEL = {
    none: '无', wenqing: '文庆/本栋/亚南三大奖', other: '其他校级奖学金',
    national: '国家奖学金', inspirational: '国家励志奖学金',
    true: '是', false: '否'
  };
  function formatValue(v) {
    if (Array.isArray(v)) return v.map(formatValue).join('、');
    if (v === null || v === undefined) return '未填写';
    return VALUE_LABEL[v] || String(v);
  }

  function isMissing(v) {
    return v === null || v === undefined || v === '';
  }

  function applies(cond, facts) {
    if (!cond.applies_to || cond.applies_to === 'both') return true;
    return cond.applies_to === facts.target_award;
  }

  function evalCondition(cond, facts) {
    if (!applies(cond, facts)) return { state: 'SKIP' };
    if (cond.discretion) return { state: 'MANUAL', reason: '条款含裁量表述，需人工确认' };
    var fact = facts[cond.subject];
    if (isMissing(fact)) {
      return { state: 'UNKNOWN', subject: cond.subject, impact: cond.impact || 1 };
    }
    var fn = OPS[cond.op];
    if (!fn) return { state: 'MANUAL', reason: '未知运算符：' + cond.op };
    var ok = false;
    try { ok = fn(fact, cond.value); } catch (e) { ok = false; }
    var valueText = formatValue(cond.value);
    return {
      state: ok ? 'MATCH' : 'MISMATCH',
      reason: (cond.label || cond.subject || '未命名条件') + '：当前值 ' + formatValue(fact) + (cond.unit ? ' ' + cond.unit : '') +
        '，要求' + (OP_LABEL[cond.op] || cond.op) + ' ' + valueText
    };
  }

  function evalException(ex, facts) {
    var details = [];
    for (var i = 0; i < (ex.when || []).length; i++) {
      var r = evalCondition(ex.when[i], facts);
      details.push(r);
      if (r.state === 'UNKNOWN') return { state: 'UNKNOWN', details: details };
      if (r.state === 'MISMATCH' || r.state === 'SKIP') return { state: 'NO', details: details };
    }
    return { state: 'MATCH', details: details };
  }

  function evalClause(clause, facts) {
    var conditionResults = [];
    var clauseState = 'MATCH';
    var quote = clause.text;

    if (!applies(clause, facts)) return { clause: clause, state: 'SKIP', conditions: [] };
    if (clause.exceptions && clause.exceptions.length) {
      var anyUnknown = false;
      var matchedException = null;
      for (var e = 0; e < clause.exceptions.length; e++) {
        var er = evalException(clause.exceptions[e], facts);
        if (er.state === 'MATCH') {
          clauseState = 'EXCEPTION';
          matchedException = clause.exceptions[e];
          break;
        }
        if (er.state === 'UNKNOWN') anyUnknown = true;
      }
      if (clauseState === 'EXCEPTION') {
        return {
          clause: clause, state: 'EXCEPTION', quote: quote,
          note: matchedException.then, conditions: []
        };
      }
      if (anyUnknown && !(clause.conditions || []).length) clauseState = 'UNKNOWN';
    }

    var hasMismatch = false, hasUnknown = false, hasManual = false;
    (clause.conditions || []).forEach(function (cond) {
      var r = evalCondition(cond, facts);
      if (r.state === 'SKIP') return;
      conditionResults.push({ cond: cond, result: r });
      if (r.state === 'MISMATCH') hasMismatch = true;
      if (r.state === 'UNKNOWN') hasUnknown = true;
      if (r.state === 'MANUAL') hasManual = true;
    });

    if (hasManual) clauseState = 'MANUAL';
    else if (hasUnknown) clauseState = 'UNKNOWN';
    else if (hasMismatch) {
      /* 主条件不满足，但例外分支存在未知事实：仍应追问，不能直接判不符合 */
      var rescueUnknown = false;
      (clause.exceptions || []).forEach(function (ex) {
        var er = evalException(ex, facts);
        if (er.state === 'UNKNOWN') rescueUnknown = true;
      });
      clauseState = rescueUnknown ? 'UNKNOWN' : 'MISMATCH';
    } else if (conditionResults.length === 0) clauseState = 'INFO';
    else clauseState = 'MATCH';

    if (clauseState === 'UNKNOWN' && !conditionResults.some(function (x) { return x.result.state === 'UNKNOWN'; })) {
      (clause.exceptions || []).forEach(function (ex) {
        var er = evalException(ex, facts);
        if (er.state === 'UNKNOWN') {
          (ex.when || []).forEach(function (wc) {
            var wr = evalCondition(wc, facts);
            if (wr.state === 'UNKNOWN') conditionResults.push({ cond: wc, result: wr, fromException: true });
          });
        }
      });
    }

    return { clause: clause, state: clauseState, quote: quote, conditions: conditionResults };
  }

  function questionFor(subject, clauses) {
    var q = (NW.questions || {})[subject];
    if (q) return q;
    var label = subject;
    clauses.forEach(function (c) {
      (c.conditions || []).forEach(function (cond) {
        if (cond.subject === subject && cond.label) label = cond.label;
      });
    });
    return { subject: subject, question: '请补充：' + label, options: [{ label: '已填写', value: null }] };
  }

  NW.evaluate = function (pack, facts) {
    var clauses = (pack.clauses || []).map(function (c) { return evalClause(c, facts); });
    var relevant = clauses.filter(function (c) { return c.state !== 'SKIP'; });

    var hasManual = relevant.some(function (c) { return c.state === 'MANUAL'; });
    var hasUnknown = relevant.some(function (c) { return c.state === 'UNKNOWN'; });
    var hasMismatch = relevant.some(function (c) { return c.state === 'MISMATCH'; });

    /* 校级文件 scope 里没有 college（存 null）：这种情况不做学院范围判定。
       原先只判断 facts 里有没有 college，用户填了学院、包又以 null 表示校级时，
       下面 cv.indexOf(scope.college) 会直接抛 TypeError，整页条款渲染中断（空白）。 */
    var scope = pack.scope && pack.scope.college && Object.prototype.hasOwnProperty.call(facts, 'college') ? pack.scope : null;
    var cv = (facts.college || '').trim();
    /* AERO 是内部缩写，与 scope.college 的中文名互认，否则答「是」会被误判成范围不符 */
    var scopeMismatch = scope && facts.college && !([scope.college, 'AERO'].includes(cv) || cv.indexOf(scope.college) >= 0 || scope.college.indexOf(cv) >= 0);
    var scopeUnknown = scope && !facts.college;
    var conclusion = 'eligible';
    if (hasManual) conclusion = 'manual_review';
    else if (hasUnknown) conclusion = 'need_info';
    else if (hasMismatch) conclusion = 'ineligible';
    if (scopeMismatch) conclusion = 'manual_review';
    else if (scopeUnknown) conclusion = 'need_info';

    var missingMap = {};
    relevant.forEach(function (c) {
      c.conditions.forEach(function (x) {
        if (x.result.state === 'UNKNOWN') {
          var s = x.cond.subject;
          if (!missingMap[s]) {
            var q = questionFor(s, pack.clauses);
            missingMap[s] = {
              subject: s,
              question: q.question,
              options: q.options || [],
              impact: (x.fromException ? 0.6 : 0.95),
              label: x.cond.label || s
            };
          } else if (!x.fromException) {
            missingMap[s].impact = 0.95;
          }
        }
      });
    });
    var missing = Object.keys(missingMap).map(function (k) { return missingMap[k]; })
      .sort(function (a, b) { return b.impact - a.impact; });

    if (scopeUnknown) missing.unshift({ subject: 'college', question: '你是' + scope.college + '本科生吗？', impact: 1, options: [] });
    if (scopeMismatch) missing = [];
    /* 引用只留「有判定意义或带材料/时限」的条款：
     * 原先把整包非 SKIP 条款全部当引用倒进答案（勤工助学 51 条全出），
     * 既淹没重点，也让「保证」这类原文用词触发越权表述检查。 */
    var citeWorthy = relevant.filter(function (c) {
      return !scopeMismatch && c.clause.text && (c.state !== 'INFO' ||
        (c.clause.checklist && c.clause.checklist.length) || c.clause.deadline);
    }).slice(0, 6);
    var citations = citeWorthy.map(function (c) {
      return { clause_id: c.clause.clause_id, article: c.clause.article, heading: c.clause.heading, quote: c.quote };
    });

    var checklist = [], seen = Object.create(null);
    relevant.forEach(function (c) {
      (c.clause.checklist || []).forEach(function (it) {
        if (!applies(it, facts) || (it.only_on_exception && c.state !== 'EXCEPTION') || seen[it.item]) return;
        seen[it.item] = true;
        checklist.push(Object.assign({ clause_id: c.clause.clause_id }, it));
      });
    });

    var deadline = null;
    relevant.forEach(function (c) { if (!deadline && c.clause.deadline) deadline = Object.assign({}, c.clause.deadline, { clause_id: c.clause.clause_id }); });

    var summaryMap = {
      eligible: '已提供的信息符合本规则列明的必备条件。',
      ineligible: '根据已提供的信息，部分必备条件未满足。请查看具体条件和对应条款。',
      need_info: '请补充下列信息，继续完成资格预检。',
      manual_review: '请由学校主管部门核对需要人工确认的条件。'
    };
    var summary = summaryMap[conclusion];
    var exception = relevant.filter(function (c) { return c.state === 'EXCEPTION'; })[0];
    if (exception && conclusion === 'eligible') summary = '符合放宽条件。' + exception.note;
    if (scopeMismatch) summary = '本批次规则面向' + scope.college + '本科生。请查看你所在学院发布的同批次通知。';
    else if (scopeUnknown) summary = '请确认学院。本批次通知的对象为' + scope.college + '本科生。';

    var alternatives = conclusion === 'ineligible' ? (pack.alternatives || []) : [];

    return {
      verdict_id: 'v-' + Date.now().toString(36),
      rule_id: pack.rule_id,
      rule_version: pack.version,
      conclusion: conclusion,
      summary: summary,
      conditions: (scopeMismatch ? [] : relevant).map(function (c) {
        return {
          clause_id: c.clause.clause_id,
          article: c.clause.article,
          heading: c.clause.heading,
          state: c.state,
          note: c.note || '',
          quote: c.quote,
          items: c.conditions.map(function (x) {
            return {
              cond_id: x.cond.cond_id,
              label: x.cond.label,
              state: x.result.state,
              reason: x.result.reason || '',
              fact: facts[x.cond.subject],
              expected: (OP_LABEL[x.cond.op] || x.cond.op) + ' ' + formatValue(x.cond.value),
              clause_ref: c.clause.clause_id
            };
          })
        };
      }),
      missing_facts: missing,
      checklist: scopeMismatch || scopeUnknown ? [] : checklist,
      scope_state: scopeMismatch ? 'outside' : scopeUnknown ? 'unknown' : 'applicable',
      exception_applied: Boolean(exception && conclusion === 'eligible'),
      deadline: scopeMismatch ? null : deadline,
      citations: citations,
      alternatives: alternatives,
      disclaimer: '本报告记录资格预检结果。办理和资格认定以学校正式发布的文件为准。'
    };
  };

  NW.opLabel = OP_LABEL;
  NW.formatValue = formatValue;
  NW.stateLabel = {
    MATCH: '符合', MISMATCH: '不符合', UNKNOWN: '信息缺失',
    EXCEPTION: '适用例外', MANUAL: '需人工判断', INFO: '说明', SKIP: '不适用'
  };
  NW.conclusionMeta = {
    eligible: { label: '符合预检条件', color: 'ok' },
    ineligible: { label: '部分条件未满足', color: 'bad' },
    need_info: { label: '待补充信息', color: 'warn' },
    manual_review: { label: '需人工确认', color: 'manual' }
  };
  NW.engineCore = true;
})(typeof globalThis !== 'undefined' ? globalThis : this);
