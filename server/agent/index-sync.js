/* 索引同步：发布新规则包后，向量索引必须重建，否则新条款只能靠 BM25 召回。
 *
 * 为什么不在发布请求里同步重建：一次全量建库约 26 秒，同步跑会把管理员点「发布」
 * 的请求卡住，还可能触发网关超时。这里改成「打标记 + 后台异步重建」：
 *   · publish 成功 → 写 data/agent/vector-index.stale
 *   · 后台每分钟检查一次，有标记就跑一次建库，跑完删标记
 *   · 重建期间查询继续用旧索引，不影响回答，只是新条款暂时走 BM25
 *
 * 重建失败不阻塞任何事：标记保留，下一轮再试；sidecar 长期不可用时索引不更新，
 * 但主链路一直可答（纯 BM25 降级）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

let root = '';
let running = false;
let timer = null;
let lastResult = { at: null, ok: null, message: '' };

const flagPath = () => path.join(root, 'data/agent/vector-index.stale');

export function initIndexSync(projectRoot) {
  root = projectRoot;
  if (timer) return;
  /* 启动时立即补一次：进程重启期间发生的发布不会有第二次机会 */
  runIfNeeded();
  timer = setInterval(() => runIfNeeded(), 30000);
}

export function markIndexStale(reason = 'publish') {
  if (!root) return;
  try {
    fs.mkdirSync(path.join(root, 'data/agent'), { recursive: true });
    fs.writeFileSync(flagPath(), JSON.stringify({ at: new Date().toISOString(), reason }));
  } catch {
    /* 标记写不进去也不影响发布，只是索引会滞后到下次启动 */
  }
}

export function indexSyncState() {
  return {
    stale: root ? fs.existsSync(flagPath()) : false,
    running,
    last: lastResult
  };
}

function runIfNeeded() {
  if (running || !root || !fs.existsSync(flagPath())) return;
  running = true;
  const child = spawn('node', ['tools/build-vector-index.mjs'], {
    cwd: root,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });

  const finish = (ok, message) => {
    running = false;
    lastResult = { at: new Date().toISOString(), ok, message: message.slice(0, 300) };
    if (ok) {
      try { fs.unlinkSync(flagPath()); } catch { /* 已删过 */ }
    }
  };

  child.on('error', (e) => finish(false, 'spawn 失败：' + e.message));
  child.on('close', (code) => finish(code === 0, code === 0 ? '重建完成' : '退出码 ' + code + ' ' + out.slice(-200)));
}
