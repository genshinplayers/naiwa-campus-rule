/* 四类记忆：
 *   Session  最近对话中的事实与待回答问题（落盘 data/agent/sessions.json，24 小时；重启不丢追问状态）
 *   Profile  用户明确说过的事实，按用户 ID 分桶落盘，可查看/修正/清除
 *   Rule     当前发布绑定（data/published-rules.json），规则更新即失效
 *   Case     已核验黄金案例（由 cases.js 提供，按规则版本与有效期失效）
 * 每条 Profile 事实必须带 source / confidence / updated_at；只写用户明确说过的事实，不做推断。
 */
import fs from 'node:fs';
import path from 'node:path';
import { hashId, redactText } from './trace.js';
import { bump } from './metrics.js';

const SESSION_TTL_MS = 24 * 3600 * 1000;

export function createMemory({ dataDir, publishedFile, readJson }) {
  const sessionsFile = path.join(dataDir, 'agent', 'sessions.json');
  /* 重启后追问状态还在：加载未过期的 session */
  const sessions = new Map(Object.entries(readJson(sessionsFile, {})).filter(([, v]) => v && Date.now() - (v.updated_at || 0) <= SESSION_TTL_MS));
  function persistSessions() {
    const tmp = sessionsFile + '.' + process.pid + '.tmp';
    try { fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(sessions), null, 0), 'utf8'); fs.renameSync(tmp, sessionsFile); } catch (e) { /* 落盘失败不影响对话 */ }
  }
  const profileDir = path.join(dataDir, 'agent', 'profiles');
  fs.mkdirSync(profileDir, { recursive: true });
  const profileFile = (userId) => path.join(profileDir, hashId(userId) + '.json');

  function readProfile(userId) {
    const obj = readJson(profileFile(userId), { facts: {} });
    return obj && typeof obj.facts === 'object' && obj.facts ? obj : { facts: {} };
  }

  function writeProfile(userId, profile) {
    const tmp = profileFile(userId) + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(profile, null, 2), 'utf8');
    fs.renameSync(tmp, profileFile(userId));
  }

  const Profile = {
    get(userId) { return readProfile(userId); },
    /* 产品决定：不做账号级档案，只在单段对话内记忆（见 transcript.js）。
       历史文件保留供审计，但不再参与判定——否则会出现「你没说，它却知道」。 */
    facts() { return {}; },
    merge() { return { facts: {} }; },
    clear(userId) {
      try { fs.rmSync(profileFile(userId), { force: true }); } catch (e) { /* ignore */ }
    }
  };

  const Session = {
    key(userId, serviceId) { return hashId(userId) + ':' + (serviceId || ''); },
    get(userId, serviceId) {
      const s = sessions.get(Session.key(userId, serviceId));
      if (!s) return null;
      if (Date.now() - s.updated_at > SESSION_TTL_MS) { sessions.delete(Session.key(userId, serviceId)); return null; }
      return s;
    },
    set(userId, serviceId, data) {
      sessions.set(Session.key(userId, serviceId), { ...data, updated_at: Date.now() });
      persistSessions();
    },
    /* 追问状态找回：先按服务精确取，取不到再取该用户最近一次待答问题
       （首页对话不带 serviceId，服务页带，键口径不一致时靠这里兜住） */
    pendingFor(userId, serviceId) {
      const direct = Session.get(userId, serviceId);
      if (direct && direct.pending_question) return direct;
      const prefix = hashId(userId) + ':';
      let best = null;
      for (const [k, v] of sessions) {
        if (!k.startsWith(prefix) || !v || !v.pending_question) continue;
        if (Date.now() - (v.updated_at || 0) > SESSION_TTL_MS) continue;
        if (!best || v.updated_at > best.updated_at) best = v;
      }
      return best;
    },
    /* 最近一次实际跑过的路径，不管有没有留下追问。
     *
     * pendingFor 只认 pending_question 非空的记录，用于「用户正在回答追问」；
     * 但「那大一呢」这类改条件的追问，上一轮通常已经答完，pending_question 是空的，
     * pendingFor 拿不到任何东西，于是只能重新路由、重新检索。
     * 这里按 path_id 取最近一条，专门服务这种「同一套规则换个值再算一次」。 */
    recentFor(userId, serviceId) {
      const direct = Session.get(userId, serviceId);
      if (direct && direct.path_id) return direct;
      const prefix = hashId(userId) + ':';
      let best = null;
      for (const [k, v] of sessions) {
        if (!k.startsWith(prefix) || !v || !v.path_id) continue;
        if (Date.now() - (v.updated_at || 0) > SESSION_TTL_MS) continue;
        if (!best || (v.updated_at || 0) > (best.updated_at || 0)) best = v;
      }
      return best;
    },
    clearUser(userId) {
      const prefix = hashId(userId) + ':';
      for (const k of Array.from(sessions.keys())) if (k.startsWith(prefix)) sessions.delete(k);
    },
    get size() { return sessions.size; }
  };

  /* 规则包按 mtime 缓存：原来每次 /api/chat 都 readFileSync + JSON.parse 整份
     published-rules.json（27 个服务、几十万字符），一个问句里还会被读好几遍。
     缓存后只有「文件真的改了」才重读，那一次就是一次热加载，计入 config_reload_total。 */
  let ruleCache = { mtime: -1, data: {} };
  function readPublished() {
    try {
      const st = fs.statSync(publishedFile);
      if (st.mtimeMs === ruleCache.mtime) return ruleCache.data;
      ruleCache = { mtime: st.mtimeMs, data: readJson(publishedFile, {}) };
      bump('config_reload_total');
      return ruleCache.data;
    } catch (e) {
      return ruleCache.data || {};
    }
  }
  const Rule = {
    bindings() { return readPublished(); },
    get(serviceId) {
      const all = readPublished();
      const entry = all[serviceId];
      return entry && entry.pack ? entry : null;
    },
    serviceIds() {
      return Object.entries(readPublished()).filter(([, e]) => e && e.pack).map(([id]) => id);
    }
  };

  return { Profile, Session, Rule };
}
