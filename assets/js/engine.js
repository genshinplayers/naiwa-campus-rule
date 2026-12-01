/* 五态判定引擎（浏览器薄包装）。
 * 判定逻辑已抽到 shared/engine-core.js，由 index.html 先于本文件加载；
 * 这里只做存在性检查，保持 NW.evaluate 等接口不变。
 */
(function () {
  var NW = window.NW = window.NW || {};
  if (!NW.engineCore) {
    console.error('engine-core.js 未加载：请在 index.html 中先引入 shared/engine-core.js');
  }
})();
