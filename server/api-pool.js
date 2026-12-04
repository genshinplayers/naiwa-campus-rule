/* 模型 API 调度池：同一路 API，同一时刻只允许一个调用在跑。

为什么要有这一层：
  1. 后台修复、巡检、学生问答是三条独立的活，本来可以并行；但它们的模型调用落在同一个 key 上。
     同一个 key 并发打过去，平台侧就是 429 和「忽然变慢」，而日志里只看到一堆超时——
     分不清是模型慢还是自己把自己限流了。
  2. 诊断一次要 6 轮模型调用，串起来 20 秒。多个工单同时诊断时，
     现在是一把全局锁（一次只能一条），等于把「可并行」硬做成「排队」。
  3. 排错时需要知道「那一刻 API 被谁占着」，而不是猜。

所以规则就三条：
  - 按「平台」（provider，一个 provider = 一个 key）分道，每道默认并发 1，可用 env 调；
  - 拿不到就进 FIFO 队列，等够时间（默认 20 秒）还没轮到就抛错，让上层换下一个通道；
  - 每次占用都记账：谁在用、用了多久、排队几个、成功失败各几次、最后一条错误。

这一层只做「准入」，不重试、不熔断（熔断在 model-catalog 的冷却里），职责单一。
 */

const DEFAULT_WAIT_MS = Number(process.env.NAIWA_API_QUEUE_WAIT_MS || 20000) || 20000;
const DEFAULT_LIMIT = Math.max(1, Number(process.env.NAIWA_API_LANE_LIMIT || 1) || 1);

const lanes = new Map();

function laneOf(id, label = '') {
  const key = String(id || '').trim() || 'default';
  let lane = lanes.get(key);
  if (!lane) {
    lane = {
      id: key,
      label: label || key,
      limit: DEFAULT_LIMIT,
      active: 0,
      holders: [],     /* {owner, since, token} */
      queue: [],       /* {owner, at, resolve, reject, timer} */
      total: 0, ok: 0, fail: 0,
      lastError: '', lastAt: 0, lastMs: 0,
      maxQueue: 0, maxActive: 0
    };
    lanes.set(key, lane);
  } else if (label) {
    lane.label = label;
  }
  return lane;
}

/* 登记一个通道（启动时按 provider 调一次，便于面板上先看到「空闲」） */
export function registerLane(id, { label = '', limit = 0 } = {}) {
  const lane = laneOf(id, label);
  if (limit > 0) lane.limit = Math.max(1, Math.floor(limit));
  return lane;
}

export function setLaneLimit(id, limit) {
  const lane = laneOf(id);
  lane.limit = Math.max(1, Math.floor(Number(limit) || 1));
  pump(lane);
  return lane.limit;
}

function pump(lane) {
  while (lane.active < lane.limit && lane.queue.length) {
    const waiter = lane.queue.shift();
    clearTimeout(waiter.timer);
    start(lane, waiter.owner, waiter.resolve, waiter.reject);
  }
}

function start(lane, owner, resolve, reject) {
  const token = { owner, since: Date.now() };
  lane.active += 1;
  lane.holders.push(token);
  lane.total += 1;
  lane.lastAt = Date.now();
  lane.maxActive = Math.max(lane.maxActive, lane.active);
  let released = false;
  const release = (info = {}) => {
    if (released) return;
    released = true;
    lane.active = Math.max(0, lane.active - 1);
    lane.holders = lane.holders.filter((h) => h !== token);
    const ms = Date.now() - token.since;
    lane.lastMs = ms;
    if (info.ok === false) {
      lane.fail += 1;
      lane.lastError = String(info.error || '').slice(0, 160);
    } else if (info.ok === true) {
      lane.ok += 1;
    }
    pump(lane);
  };
  resolve(release);
}

/* 申请一次调用权。返回 release({ok:true|false, error})。
 * 拿到之后一定要在 finally 里 release，否则这道会被永久占死。 */
export function acquireLane(id, { owner = 'chat', waitMs = DEFAULT_WAIT_MS, label = '' } = {}) {
  const lane = laneOf(id, label);
  if (lane.active < lane.limit) {
    return new Promise((resolve, reject) => start(lane, owner, resolve, reject));
  }
  if (!(waitMs > 0)) {
    return Promise.reject(new Error('API_BUSY：' + lane.label + ' 正被 ' + (lane.holders[0] ? lane.holders[0].owner : '其他任务') + ' 占用'));
  }
  return new Promise((resolve, reject) => {
    const waiter = { owner, at: Date.now(), resolve, reject, timer: null };
    waiter.timer = setTimeout(() => {
      const i = lane.queue.indexOf(waiter);
      if (i >= 0) lane.queue.splice(i, 1);
      reject(new Error('API_BUSY：' + lane.label + ' 排队 ' + Math.round((Date.now() - waiter.at) / 1000) + ' 秒仍未空出'));
    }, waitMs);
    lane.queue.push(waiter);
    lane.maxQueue = Math.max(lane.maxQueue, lane.queue.length);
  });
}

/* 一行式包装：不关心 release 细节的调用点用它 */
export async function withLane(id, owner, fn, { waitMs = DEFAULT_WAIT_MS, label = '' } = {}) {
  const release = await acquireLane(id, { owner, waitMs, label });
  try {
    const out = await fn();
    release({ ok: true });
    return out;
  } catch (e) {
    release({ ok: false, error: (e && e.message) || String(e) });
    throw e;
  }
}

/* 面板与排错用：每道当前状态。冷却信息由调用方（model-catalog）自行合并。 */
export function poolSnapshot() {
  const now = Date.now();
  return [...lanes.values()].map((lane) => ({
    id: lane.id,
    label: lane.label,
    limit: lane.limit,
    active: lane.active,
    queued: lane.queue.length,
    holders: lane.holders.map((h) => ({ owner: h.owner, running_ms: now - h.since })),
    waiting: lane.queue.map((w) => ({ owner: w.owner, waited_ms: now - w.at })),
    total: lane.total,
    ok: lane.ok,
    fail: lane.fail,
    last_error: lane.lastError,
    last_at: lane.lastAt ? new Date(lane.lastAt).toISOString() : '',
    last_ms: lane.lastMs,
    max_active: lane.maxActive,
    max_queue: lane.maxQueue
  }));
}

/* 测试用：清空所有道的计数（不动 active，避免把正在跑的调用搞坏） */
export function resetPoolStats() {
  for (const lane of lanes.values()) {
    lane.total = 0; lane.ok = 0; lane.fail = 0;
    lane.lastError = ''; lane.lastAt = 0; lane.lastMs = 0;
    lane.maxActive = lane.active; lane.maxQueue = lane.queue.length;
  }
}
