/* 路径命中统计：回答完一个问题就记一笔，落盘节流到每分钟一次。
 *
 * 用途不是好看，是回答「17 条路径里哪几条其实没人走」——
 * 连续一周统计下来，命中 0 次的路径可以直接合并或下线，
 * 命中率极低的可以并进相似路径，减少路由分支。
 */
import fs from 'node:fs';
import path from 'node:path';

let file = '';
let dirty = false;
let timer = null;

let data = {
  since: new Date().toISOString().slice(0, 10),
  total: 0,
  hits: {},
  last_at: null
};

export function initStats(root) {
  file = path.join(root, 'data/agent/path-stats.json');
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (d && d.hits && typeof d.hits === 'object') data = Object.assign(data, d);
  } catch {
    /* 首次运行没有文件，从零开始 */
  }
  if (!timer) {
    timer = setInterval(flush, 60000);
    if (timer.unref) timer.unref();   // 不阻止进程退出
  }
}

export function hitPath(id) {
  const key = String(id || 'unknown');
  data.hits[key] = (data.hits[key] || 0) + 1;
  data.total = (data.total || 0) + 1;
  data.last_at = new Date().toISOString();
  dirty = true;
}

export function flush() {
  if (!dirty || !file) return;
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 1));
    dirty = false;
  } catch {
    /* 写盘失败不影响主流程，下一分钟再试 */
  }
}

export function statsSnapshot() {
  const rows = Object.entries(data.hits)
    .map(([id, n]) => ({ path_id: id, n, share: data.total ? +(n / data.total * 100).toFixed(1) : 0 }))
    .sort((a, b) => b.n - a.n);
  return { since: data.since, total: data.total, last_at: data.last_at, zero_hit_hint: '命中 0 次的路径不在此表，需对照 paths/ 目录清单核对', rows };
}
