/**
 * 兼容出口（v0.12.8）。
 *
 * 实现只保留一份：server/verified-answers.js（运行时由 server/index.js 加载）。
 * 本文件此前是完整副本，和 server/ 下的版本各自演化，容易改一处漏一处；
 * 现在改为转发，保持根目录旧入口（index.js 等）的 import 路径不变。
 */
export * from './server/verified-answers.js';
