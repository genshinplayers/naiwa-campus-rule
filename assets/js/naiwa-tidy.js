/* naiwa-tidy.js — 只做小修小补的 DOM 整理，不改业务逻辑。
 * 目前只处理一件事：服务页面包屑里「服务大厅 / 奖学金 / 奖学金」这种重复层级。
 * 由 nginx 注入，因此别人重写 index.html 也不会丢；脚本自带防重复执行。
 */
(function () {
  if (window.NaiwaTidy) return;
  window.NaiwaTidy = true;

  function tidy() {
    var el = document.getElementById('breadcrumb');
    if (!el) return;
    var raw = el.textContent || '';
    var parts = raw.split('/').map(function (s) { return s.trim(); }).filter(Boolean);
    var out = parts.filter(function (p, i) { return i === 0 || p !== parts[i - 1]; });
    if (out.length !== parts.length) el.textContent = out.join(' / ');
  }

  function watch() {
    tidy();
    var el = document.getElementById('breadcrumb');
    if (!el || !window.MutationObserver) return;
    var mo = new MutationObserver(function () { mo.disconnect(); tidy(); mo.observe(el, { childList: true, characterData: true, subtree: true }); });
    mo.observe(el, { childList: true, characterData: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
  else watch();
})();
