/**
 * 兼容出口（v0.12.8）。
 *
 * 实现只保留一份：server/recommendation-evidence.js。
 * 本文件此前是完整副本，且用 `../assets/data/...` 取竞赛目录，从根目录导入会直接 ENOENT
 * （server/ 下那份才是 `../assets` → 项目根/assets，路径正确）；现在改为转发。
 */
export * from './server/recommendation-evidence.js';
