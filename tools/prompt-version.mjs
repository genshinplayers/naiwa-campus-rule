#!/usr/bin/env node
/* 提示词版本管理：存档、列出、激活回滚。
 *
 * 用法：
 *   node tools/prompt-version.mjs list
 *   node tools/prompt-version.mjs save [备注]       把当前提示词存档一份
 *   node tools/prompt-version.mjs activate <存档名>  回滚到某份存档
 *   node tools/prompt-version.mjs show              打印当前生效文本与来源
 *
 * 为什么要有：提示词改动表现为「回答变差」而不是「报错」，没有存档就无法回滚，
 * 于是没人敢改。存档是让改动能被撤销的前提。
 *
 * 存档不参与运行：只有 prompts/composer/answer.system.md 生效，改完 5 秒内自动重载。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'prompts/composer');
const CURRENT = path.join(DIR, 'answer.system.md');
const VERSIONS = path.join(DIR, 'versions');

function listVersions() {
  if (!fs.existsSync(VERSIONS)) return [];
  return fs.readdirSync(VERSIONS).filter((f) => f.endsWith('.md')).sort().reverse();
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

const [cmd, arg] = process.argv.slice(2);

if (cmd === 'list') {
  const vs = listVersions();
  console.log('存档目录：' + path.relative(ROOT, VERSIONS));
  if (!vs.length) { console.log('  （还没有存档）'); process.exit(0); }
  for (const v of vs) {
    const st = fs.statSync(path.join(VERSIONS, v));
    console.log('  ' + v.padEnd(34) + String(st.size).padStart(6) + ' 字节   ' + st.mtime.toISOString());
  }
  process.exit(0);
}

if (cmd === 'save') {
  if (!fs.existsSync(CURRENT)) { console.error('当前提示词不存在：' + CURRENT); process.exit(1); }
  fs.mkdirSync(VERSIONS, { recursive: true });
  const name = stamp() + (arg ? '-' + String(arg).replace(/[^\w\u4e00-\u9fa5-]/g, '') : '') + '.md';
  const dst = path.join(VERSIONS, name);
  fs.copyFileSync(CURRENT, dst);
  console.log('已存档：' + path.relative(ROOT, dst));
  process.exit(0);
}

if (cmd === 'activate') {
  if (!arg) { console.error('用法: node tools/prompt-version.mjs activate <存档名>'); process.exit(2); }
  const src = path.join(VERSIONS, arg.endsWith('.md') ? arg : arg + '.md');
  if (!fs.existsSync(src)) {
    console.error('找不到存档：' + arg);
    console.error('现有：' + (listVersions().join('、') || '无'));
    process.exit(1);
  }
  /* 覆盖前先给当前状态留一份，避免「回滚本身把当前版本弄丢」 */
  if (fs.existsSync(CURRENT)) {
    fs.mkdirSync(VERSIONS, { recursive: true });
    fs.copyFileSync(CURRENT, path.join(VERSIONS, stamp() + '-before-rollback.md'));
  }
  fs.copyFileSync(src, CURRENT);
  console.log('已回滚到：' + arg + '（原状态已自动存档）');
  process.exit(0);
}

if (cmd === 'show') {
  const { promptState } = await import('../server/agent/composer.js');
  const st = promptState();
  console.log('生效文件：' + path.relative(ROOT, st.file));
  console.log('来源：' + (st.external ? '外置文件' : '内置兜底常量'));
  console.log('长度：' + st.chars + ' 字');
  console.log('\n--- 文件原文（含顶部备注区，实际注入时会剥掉） ---\n');
  console.log(fs.existsSync(CURRENT) ? fs.readFileSync(CURRENT, 'utf8') : '（文件不存在，正在用内置常量）');
  process.exit(0);
}

console.log('用法:');
console.log('  node tools/prompt-version.mjs list');
console.log('  node tools/prompt-version.mjs save [备注]');
console.log('  node tools/prompt-version.mjs activate <存档名>');
console.log('  node tools/prompt-version.mjs show');
process.exit(2);
