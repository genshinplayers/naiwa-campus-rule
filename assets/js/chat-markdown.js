(function () {
  'use strict';

  var NW = window.NW;
  var parser = window.markdownit && window.markdownit({ html: false, breaks: true });
  var tags = new Set([
    'a', 'blockquote', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'li', 'ol', 'p', 's', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'
  ]);

  var mathDelimiters = [
    { open: '\\[', close: '\\]', display: true },
    { open: '$$', close: '$$', display: true },
    { open: '\\(', close: '\\)', display: false },
    { open: '$', close: '$', display: false }
  ];

  function findMathEnd(text, start, limit, close) {
    for (var pos = start; pos < limit; pos++) {
      if (text.startsWith(close, pos) && pos + close.length <= limit) return pos;
      if (text[pos] === '\\') pos++;
    }
    return -1;
  }

  function addMathToken(state, content, delimiter) {
    var token = state.push('chat_math', 'span', 0);
    token.content = content;
    token.meta = delimiter;
  }

  function inlineMath(state, silent) {
    var pos = state.pos;
    var text = state.src;
    var delimiter = mathDelimiters.find(function (pair) { return text.startsWith(pair.open, pos); });
    if (!delimiter) return false;

    var start = pos + delimiter.open.length;
    var end = findMathEnd(text, start, state.posMax, delimiter.close);
    if (end <= start) return false;
    var content = text.slice(start, end);
    if (!content.trim() || (!delimiter.display && content.includes('\n'))) return false;
    if (delimiter.open === '$' && (/^\s|\s$/.test(content) || /\d/.test(text[end + 1] || ''))) return false;
    if (!silent) addMathToken(state, content, delimiter);
    state.pos = end + delimiter.close.length;
    return true;
  }

  function blockMath(state, startLine, endLine, silent) {
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    var firstLine = state.src.slice(state.bMarks[startLine] + state.tShift[startLine], state.eMarks[startLine]);
    var delimiter = mathDelimiters.find(function (pair) { return pair.display && firstLine.startsWith(pair.open); });
    if (!delimiter) return false;

    var lines = [];
    for (var line = startLine; line < endLine; line++) {
      if (!state.isEmpty(line) && state.sCount[line] < state.blkIndent) return false;
      var text = line === startLine ? firstLine.slice(delimiter.open.length) :
        state.getLines(line, line + 1, state.blkIndent, false);
      var end = findMathEnd(text, 0, text.length, delimiter.close);
      if (end < 0) {
        lines.push(text);
        continue;
      }
      if (text.slice(end + delimiter.close.length).trim()) return false;
      lines.push(text.slice(0, end));
      var content = lines.join('\n').trim();
      if (!content) return false;
      if (!silent) {
        addMathToken(state, content, delimiter);
        state.line = line + 1;
      }
      return true;
    }
    return false;
  }

  if (parser && window.katex) {
    parser.inline.ruler.before('escape', 'chat_math', inlineMath);
    parser.block.ruler.before('fence', 'chat_math', blockMath, { alt: ['paragraph'] });
  }

  function appendMath(parent, token) {
    var formula = document.createElement('span');
    var display = token.meta.display;
    if (display) formula.className = 'chat-math-display';
    try {
      window.katex.render(token.content.trim(), formula, {
        displayMode: display, trust: false, strict: 'ignore', maxExpand: 250, maxSize: 20
      });
    } catch (error) {
      formula.textContent = token.meta.open + token.content + token.meta.close;
    }
    parent.appendChild(formula);
  }

  function setLink(element, href) {
    var url;
    try { url = new URL(href, window.location.href); } catch (error) { return; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
    element.href = url.href;
    if (url.origin !== window.location.origin) {
      element.target = '_blank';
      element.rel = 'noopener noreferrer';
    }
  }

  function appendTokens(root, tokens) {
    var stack = [root];
    tokens.forEach(function (token) {
      if (token.hidden) return;
      var parent = stack[stack.length - 1];
      if (token.nesting === -1) {
        stack.pop();
        return;
      }
      if (token.nesting === 1) {
        var element = document.createElement(tags.has(token.tag) ? token.tag : 'span');
        if (token.tag === 'a') {
          setLink(element, token.attrGet('href'));
          var title = token.attrGet('title');
          if (title) element.title = title;
        }
        if (token.tag === 'ol') {
          var start = token.attrGet('start');
          if (start !== null) element.start = Number(start);
        }
        if (token.tag === 'table') {
          var scroll = document.createElement('div');
          scroll.className = 'chat-markdown-table';
          scroll.tabIndex = 0;
          scroll.setAttribute('role', 'region');
          scroll.setAttribute('aria-label', '答案表格');
          parent.appendChild(scroll);
          parent = scroll;
        }
        parent.appendChild(element);
        stack.push(element);
        return;
      }
      switch (token.type) {
        case 'chat_math':
          appendMath(parent, token);
          break;
        case 'inline':
          appendTokens(parent, token.children);
          break;
        case 'softbreak':
        case 'hardbreak':
          parent.appendChild(document.createElement('br'));
          break;
        case 'hr':
          parent.appendChild(document.createElement('hr'));
          break;
        case 'code_inline':
        case 'code_block':
        case 'fence':
          var code = document.createElement('code');
          code.textContent = token.content;
          if (token.type === 'code_inline') {
            parent.appendChild(code);
          } else {
            var block = document.createElement('pre');
            block.appendChild(code);
            parent.appendChild(block);
          }
          break;
        case 'image':
          var imageLink = document.createElement('a');
          setLink(imageLink, token.attrGet('src'));
          imageLink.textContent = token.content || '查看图片';
          parent.appendChild(imageLink);
          break;
        default:
          if (token.content) parent.appendChild(document.createTextNode(token.content));
      }
    });
  }

  /* 判定依据 / 依据原文 默认收起：结论先给，依据按需展开，长条款不再把结论挤到屏幕外 */
  var FOLD_HEADS = ['判定依据：', '依据原文：'];
  var FOLD_STOP = /^(判定依据：|依据原文：|依据[:：]|还需要确认|还缺：|申请材料：|替代事项：|放宽条款|申请状态：|本结果仅为|执行记录|官网有相关通知|先确认一项)/;
  /* 标题与正文常在同一段落（服务端单换行拼接），把段落里那段标题文字摘掉，
     否则展开后会看到「依据原文（点开查看）」下面又跟一行「依据原文：」。 */
  function stripHeadText(p, head) {
    var walker = document.createTreeWalker(p, 4);
    var node;
    while ((node = walker.nextNode())) {
      var v = node.nodeValue || '';
      var i = v.indexOf(head);
      if (i < 0) continue;
      node.nodeValue = (v.slice(0, i) + v.slice(i + head.length)).replace(/^[\s:：]+/, '');
      return;
    }
  }

  function foldSections(root) {
    var heads = Array.prototype.slice.call(root.querySelectorAll('p')).filter(function (p) {
      var t = (p.textContent || '').trim();
      return FOLD_HEADS.some(function (h) { return t.indexOf(h) === 0; });
    });
    heads.forEach(function (p) {
      if (p.parentNode && p.parentNode.tagName === 'DETAILS') return;
      var hit = FOLD_HEADS.filter(function (h) { return (p.textContent || '').trim().indexOf(h) === 0; })[0];
      if (!hit) return;
      var nodes = [];
      var n = p.nextElementSibling;
      while (n && !FOLD_STOP.test((n.textContent || '').trim())) { nodes.push(n); n = n.nextElementSibling; }
      /* 内容可能就在标题这一段里（条目之间只有换行、没有空行），此时也要折叠，不能因为「没有兄弟节点」就跳过 */
      var d = document.createElement('details');
      d.className = 'verdict-fold';
      var sum = document.createElement('summary');
      sum.textContent = hit.replace(/：$/, '') + '（点开查看）';
      d.appendChild(sum);
      p.parentNode.insertBefore(d, p);
      /* 标题独占一段时整段就是标题，摘掉后段落为空就直接删；标题后面还挂着正文时只摘标题文字 */
      stripHeadText(p, hit);
      if ((p.textContent || '').trim()) d.appendChild(p);
      else if (p.parentNode) p.parentNode.removeChild(p);
      nodes.forEach(function (x) { d.appendChild(x); });
    });
  }

  /* 模型与兜底渲染对冒号并不统一，实测线上是半角「依据原文:」(U+003A)，
     而折叠标题用的是全角「依据原文：」(U+FF1A)，两者永远匹配不上 —— 折叠失效的真因。
     这里先把标题后的冒号统一成全角，再补空行让标题独占一段。 */
  function normalizeFoldHeads(content) {
    var s = String(content == null ? '' : content);
    s = s.replace(/(判定依据|依据原文)[ \t]*[:：]/g, '$1：');
    return s.replace(/([^\n])\n(判定依据：|依据原文：)/g, '$1\n\n$2');
  }

  NW.renderChatMarkdown = function (content) {
    var body = document.createElement('div');
    body.className = 'chat-markdown';
    if (parser) appendTokens(body, parser.parse(normalizeFoldHeads(content), {}));
    else body.textContent = content;
    foldSections(body);
    return body;
  };
})();
