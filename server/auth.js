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
  return { id: u.id, username: u.username, email: u.email || '', name: u.name, college: u.college, role: u.role };
}

/* 邮箱是登录标识，统一小写并去掉首尾空白；不做 DNS 校验，只校验形状 */
export function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!email) throw new Error('请填写邮箱');
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('邮箱格式不正确，请检查后重试');
  return email;
}

/* 邮箱注册不强制用户再想一个用户名：取 @ 前的部分，冲突时加短后缀 */
function usernameFromEmail(email, users) {
  const taken = new Set(users.map((u) => String(u.username || '').toLowerCase()));
  const base = email.split('@')[0].replace(/[^a-z0-9._-]/g, '').slice(0, 24) || 'user';
  if (!taken.has(base)) return base;
  for (let i = 0; i < 1000; i += 1) {
    const candidate = (base + '.' + crypto.randomBytes(2).toString('hex')).slice(0, 32);
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('用户名生成失败，请稍后重试');
}

export function register({ username, email, password, name, college }) {
  let mail = '';
  if (String(email || '').trim()) mail = normalizeEmail(email);
  username = String(username || '').trim();
  password = String(password || '');
  name = String(name || '').trim();
  if (password.length < 6) throw new Error('密码至少 6 位');
  const db = readJson(usersFile, { users: [] });
  if (!mail && !username) throw new Error('请填写邮箱');
  if (!username) username = usernameFromEmail(mail, db.users);
  /* 昵称非必填：没填就用邮箱前缀，避免注册被一个可有可无的字段卡住 */
  if (!name) name = (mail ? mail.split('@')[0] : username).slice(0, 20);
  if (username.length < 4 || username.length > 32) throw new Error('用户名长度需为 4–32 位');
  if (db.users.some((u) => u.username === username)) throw new Error('用户名已存在');
  if (mail && db.users.some((u) => String(u.email || '').toLowerCase() === mail)) throw new Error('该邮箱已注册，请直接登录');
  const p = hashPassword(password);
  const user = { id: 'u_' + crypto.randomBytes(6).toString('hex'), username, email: mail, name, college: String(college || ''), role: 'user', password_hash: p.hash, salt: p.salt, created_at: new Date().toISOString() };
  db.users.push(user);
  writeJson(usersFile, db);
  return publicUser(user);
}

export function login({ username, email, password }) {
  const identifier = String(username || email || '').trim();
  const key = identifier.toLowerCase();
  const db = readJson(usersFile, { users: [] });
  const user = db.users.find((u) => String(u.username || '').toLowerCase() === key || (u.email && String(u.email).toLowerCase() === key));
  if (!user || !verifyPassword(String(password || ''), user)) throw new Error('邮箱或密码错误');
  if (user.disabled) throw new Error('账号已被停用，请联系管理员');
  return publicUser(user);
}

export function getUserById(id) {
  const db = readJson(usersFile, { users: [] });
  const u = db.users.find((x) => x.id === id);
  if (!u) return null;
  return { ...publicUser(u), disabled: !!u.disabled };
}

/* ---------------- 管理员：账号管理 ---------------- */

/* 列出全部账号（含邮箱、角色、状态、注册时间），供后台表格使用 */
export function listUsers() {
  const db = readJson(usersFile, { users: [] });
  return db.users
    .map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email || '',
      name: u.name || '',
      college: u.college || '',
      role: u.role === 'admin' ? 'admin' : 'user',
      disabled: !!u.disabled,
      created_at: u.created_at || '',
    }))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}

function adminCount(db) { return db.users.filter((u) => u.role === 'admin' && !u.disabled).length; }

export function updateUser({ id, role, disabled, password, name, college }, actor) {
  const db = readJson(usersFile, { users: [] });
  const user = db.users.find((u) => u.id === String(id || ''));
  if (!user) throw new Error('账号不存在');
  const self = actor && actor.id === user.id;

  let changed = false;
  if (typeof role === 'string' && role) {
    if (!['admin', 'user'].includes(role)) throw new Error('角色只能是 admin 或 user');
    if (role !== user.role) {
      if (self && role !== 'admin') throw new Error('不能取消自己的管理员权限');
      if (user.role === 'admin' && adminCount(db) <= 1) throw new Error('至少要保留一个可用的管理员');
      user.role = role;
      changed = true;
    }
  }
  if (typeof disabled === 'boolean' && disabled !== !!user.disabled) {
    if (self && disabled) throw new Error('不能停用自己');
    if (user.role === 'admin' && disabled && adminCount(db) <= 1) throw new Error('至少要保留一个可用的管理员');
    user.disabled = disabled;
    changed = true;
  }
  if (typeof password === 'string' && password) {
    if (password.length < 8) throw new Error('密码至少 8 位');
    const p = hashPassword(password);
    user.password_hash = p.hash;
    user.salt = p.salt;
    changed = true;
  }
  if (typeof name === 'string' && name.trim()) { user.name = name.trim().slice(0, 40); changed = true; }
  if (typeof college === 'string') { user.college = college.trim().slice(0, 60); changed = true; }
  if (!changed) throw new Error('没有需要修改的内容');

  writeJson(usersFile, db);
  /* 改密码或停用后立即踢掉该账号的在线会话 */
  if (disabled === true || (typeof password === 'string' && password)) {
    for (const [token, s] of [...sessions.entries()]) {
      if (s.userId === user.id) sessions.delete(token);
    }
    persistSessions();
  }
  return listUsers().find((u) => u.id === user.id) || null;
}

export function deleteUser({ id }, actor) {
  const db = readJson(usersFile, { users: [] });
  const idx = db.users.findIndex((u) => u.id === String(id || ''));
  if (idx < 0) throw new Error('账号不存在');
  const user = db.users[idx];
  if (actor && actor.id === user.id) throw new Error('不能删除自己');
  if (user.role === 'admin' && adminCount(db) <= 1) throw new Error('至少要保留一个可用的管理员');
  db.users.splice(idx, 1);
  writeJson(usersFile, db);
  for (const [token, s] of [...sessions.entries()]) {
    if (s.userId === user.id) sessions.delete(token);
  }
  persistSessions();
  return { id: user.id, username: user.username };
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
  if (user.disabled) { sessions.delete(token); persistSessions(); return null; }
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