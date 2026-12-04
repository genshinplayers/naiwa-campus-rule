/* naiwa-loader.js — 反代层兜底加载器。
 *
 * 背景：线上 index.html 会被不同 agent 整包重写，页面里手写的 <link>/<script> 容易被抹掉。
 * 这个脚本由 nginx 注入到每个 HTML 的 </head> 前，负责补齐缺失的资源：
 *   - 页面里已经有同名资源 → 直接跳过，不重复加载
 *   - 页面里被抹掉了 → 补上，粒子和服务页紧凑样式照常生效
 * 自身也用 window.NaiwaLoader 防重复执行。
 */
(function () {
  if (window.NaiwaLoader) return;
  window.NaiwaLoader = true;

  var head = document.head || document.getElementsByTagName('head')[0];
  if (!head) return;

  var V = 'v=inj2';

  function hasLink(name) {
    var links = document.querySelectorAll('link[rel="stylesheet"]');
    for (var i = 0; i < links.length; i++) {
      if (links[i].getAttribute('href') && links[i].getAttribute('href').indexOf(name) > -1) return true;
    }
    return false;
  }

  function hasScript(name) {
    var list = document.querySelectorAll('script[src]');
    for (var i = 0; i < list.length; i++) {
      if (list[i].getAttribute('src').indexOf(name) > -1) return true;
    }
    return false;
  }

  function addLink(href, name) {
    if (hasLink(name)) return;
    var el = document.createElement('link');
    el.rel = 'stylesheet';
    el.href = href;
    head.appendChild(el);
  }

  function addScript(src, name) {
    if (hasScript(name)) return;
    var el = document.createElement('script');
    el.src = src;
    el.defer = true;
    head.appendChild(el);
  }

  addLink('/assets/css/naiwa-fx.css?' + V, 'naiwa-fx.css');
  addLink('/assets/css/naiwa-compact.css?' + V, 'naiwa-compact.css');
  addScript('/assets/js/naiwa-fx.js?' + V, 'naiwa-fx.js');
  addScript('/assets/js/naiwa-tidy.js?' + V, 'naiwa-tidy.js');
})();
