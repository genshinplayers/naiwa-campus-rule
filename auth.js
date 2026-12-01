import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');
const usersFile = path.join(dataDir, 'users.json');
const auditFile = path.join(dataDir, 'audit.json');
const sessionFile = path.join(dataDir, 'sessions.json');
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const SESSION_MAX = 2000;
const RENEW_AFTER = 3 * 24 * 60 * 60 * 1000; /* 剩余不足 3 天时滑动续期，避免每请求写盘 */

fs.mkdirSync(dataDir, { recursive: true });

/* 登录态落盘：以前只在内存 Map 里，服务一重启（发版、systemd 拉起、OOM）所有在线用户被踢，
   外部批量测试也会因此出现「会话失效不计通过」。 */
function loadSessions() {
  const db = readJson(sessionFile, { sessions: {} });
  const now = Date.now();
  const map = new Map();
  for (const [token, s] of Object.entries((db && db.sessions) || {})) {
    if (s && s.userId && Number(s.expiresAt) > now) map.set(token, { userId: String(s.userId), expiresAt: Number(s.expiresAt), created_at: s.created_at || new Date(now).toISOString() });
  }
  return map;
}
/* 同步落盘：登录 / 登出频率极低，节流写会在「刚登录就重启」时丢令牌，反而不如直接写 */
function persistSessions() {
  try {
    const obj = {};
    for (const [token, s] of sessions) obj[token] = s;
    writeJson(sessionFile, { sessions: obj });
  } catch (e) { /* 写盘失败不影响本次在线，下次登录再试 */ }
}
export const sessions = loadSessions();
const renewFlag = new Map(); /* 同一令牌每进程只续期写盘一次 */

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  /* users.json / sessions.json 含密码哈希与会话令牌，权限收紧到 0600 */
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
  if (/(sessions|users)\.json$/.test(file)) { try { fs.chmodSync(file, 0o600); } catch (e) { /* 权限收紧失败不阻塞 */ } }
}

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  return { salt: s, hash: crypto.scryptSync(password, s, 64).toString('hex') };
}
function verifyPassword(password, user) {
  const h = crypto.scryptSync(password, user.salt, 64);
  const saved = Buffer.from(user.password_hash, 'hex');
  return h.length === saved.length && crypto.timingSafeEqual(h, saved);
}

export function seedUsers() {
  const db = readJson(usersFile, { users: [] });
  const now = new Date().toISOString();
  let changed = false;
  const has = (u) => db.users.some((x) => x.username === u);

  const adminUser = (process.env.ADMIN_USERNAME || 'admin').trim();
  const adminPass = (process.env.ADMIN_PASSWORD || 'admin123').trim();
  if (!has(adminUser)) {
    const p = hashPassword(adminPass);
    db.users.push({ id: 'u_' + crypto.randomBytes(6).toString('hex'), username: adminUser, name: '管理员', college: '', role: 'admin', password_hash: p.hash, salt: p.salt, created_at: now });
    changed = true;
  }
  const stuUser = (process.env.STUDENT_USERNAME || 'student').trim();
  const stuPass = (process.env.STUDENT_PASSWORD || 'student123').trim();
  if (!has(stuUser)) {
    const p = hashPassword(stuPass);
    db.users.push({ id: 'u_' + crypto.randomBytes(6).toString('hex'), username: stuUser, name: '演示学生', college: '航空航天学院', role: 'user', password_hash: p.hash, salt: p.salt, created_at: now });
    changed = true;
  }
  if (changed) writeJson(usersFile, db);
  return db;
}

function publicUser(u) {
  return { id: u.id, username: u.username, name: u.name, college: u.college, role: u.role };
}

export function register({ username, password, name, college }) {
  username = String(username || '').trim();
  password = String(password || '');
  name = String(name || '').trim();
  if (username.length < 4 || username.length > 32) throw new Error('用户名长度需为 4–32 位');
  if (password.length < 8) throw new Error('密码至少 8 位');
  if (!name) throw new Error('请填写姓名');
  const db = readJson(usersFile, { users: [] });
  if (db.users.some((u) => u.username === username)) throw new Error('用户名已存在');
  const p = hashPassword(password);
  const user = { id: 'u_' + crypto.randomBytes(6).toString('hex'), username, name, college: String(college || ''), role: 'user', password_hash: p.hash, salt: p.salt, created_at: new Date().toISOString() };
  db.users.push(user);
  writeJson(usersFile, db);
  return publicUser(user);
}

export function login({ username, password }) {
  const db = readJson(usersFile, { users: [] });
  const user = db.users.find((u) => u.username === String(username || '').trim());
  if (!user || !verifyPassword(String(password || ''), user)) throw new Error('用户名或密码错误');
  return publicUser(user);
}

export function getUserById(id) {
  const db = readJson(usersFile, { users: [] });
  const u = db.users.find((x) => x.id === id);
  return u ? publicUser(u) : null;
}

export function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  for (const [t, s] of sessions) if (s.expiresAt < now) sessions.delete(t);
  while (sessions.size >= SESSION_MAX) {
    const oldest = [...sessions.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
    if (!oldest) break;
    sessions.delete(oldest[0]);
  }
  sessions.set(token, { userId: user.id, expiresAt: now + SESSION_TTL, created_at: new Date(now).toISOString() });
  persistSessions();
  return token;
}
export function destroySession(token) { if (token && sessions.delete(token)) persistSessions(); }
export function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}
export function getSessionUser(req) {
  const token = parseCookies(req).nw_session;
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.expiresAt < Date.now()) { sessions.delete(token); persistSessions(); return null; }
  const user = getUserById(s.userId);
  if (!user) { sessions.delete(token); persistSessions(); return null; }
  if (s.expiresAt - Date.now() < RENEW_AFTER) { s.expiresAt = Date.now() + SESSION_TTL; if (!renewFlag.get(token)) { renewFlag.set(token, true); persistSessions(); } }
  return user;
}
export function sessionCookie(token) {
  return `nw_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}`;
}
export function clearSessionCookie() { return 'nw_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'; }
export function requireUser(req) { return getSessionUser(req); }
export function requireAdmin(req) {
  const u = getSessionUser(req);
  return u && u.role === 'admin' ? u : null;
}
export function audit(actor, action, target, detail) {
  const db = readJson(auditFile, { items: [] });
  db.items.unshift({ id: 'a_' + crypto.randomBytes(6).toString('hex'), actor_id: actor && actor.id, actor_name: actor && actor.name, action, target, detail: detail || '', at: new Date().toISOString() });
  db.items = db.items.slice(0, 2000);
  writeJson(auditFile, db);
}
export function listAudit() { return readJson(auditFile, { items: [] }).items; }