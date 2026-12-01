/* 在 Node 中加载与浏览器完全相同的 NW 运行时：
 *   shared/engine-core.js      五态判定内核（与前端共用）
 *   assets/js/data.js          NW.questions / NW.cases（NW.pack 仅为前端副本，服务端判定只用已发布绑定）
 *   assets/js/scholarship.js   明示事实的正则抽取（与前端预检同一套）
 */
globalThis.window = globalThis;
await import('../../assets/js/data.js');
await import('../../shared/engine-core.js');
await import('../../assets/js/scholarship.js');

export const NW = globalThis.NW;
