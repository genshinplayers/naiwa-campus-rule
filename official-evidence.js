/**
 * 兼容出口（v0.12.8）。
 *
 * 实现只保留一份：server/official-evidence.js。
 * 本文件此前是完整副本，且读的是根目录那份较旧的 official-sources.json，容易与线上数据不一致；
 * 现在改为转发，根目录旧入口（index.js 等）的 import 路径不变。
 */
export * from './server/official-evidence.js';
