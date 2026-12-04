/* 邮箱验证码：签发、校验、限流。
   存储 data/verify-codes.json，内存里保留一份，落盘用于重启后不丢（重启不该让用户白等 10 分钟）。
   验证码只存哈希，明文只在邮件里出现一次。 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isConfigured, sendMail, verifyCodeMail } from './mailer.js';
import { normalizeEmail } from './auth.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');
const storeFile = path.join(dataDir, 'verify-codes.json');

const TTL_MS = Number(process.env.EMAIL_CODE_TTL_MIN || 10) * 60 * 1000;
const COOLDOWN_MS = Number(process.env.EMAIL_CODE_COOLDOWN_SEC || 60) * 1000;
const PER_EMAIL_HOUR = Number(process.env.EMAIL_CODE_PER_EMAIL_HOUR || 5);
const PER_IP_HOUR = Number(process.env.EMAIL_CODE_PER_IP_HOUR || 20);
const MAX_TRIES = 5;
const PEPPER = process.env.EMAIL_CODE_PEPPER || 'naiwa-code-v1';

/* auto：配好 SMTP 才要求验证码；on：强制要求；off：不要求（维持邮箱+密码） */
export function codeMode() {
  const mode = String(process.env.EMAIL_CODE_MODE || 'auto').trim().toLowerCase();
  if (mode === 'on' || mode === 'off') return mode;
  return isConfigured() ? 'on' : 'off';
}
export function codeRequired() { return codeMode() === 'on'; }

let store = load();
const ipHits = new Map(); /* ip -> number[] 时间戳，进程内即可，重启清零无伤大雅 */

function load() {
  try { return JSON.parse(fs.readFileSync(storeFile, 'utf8')) || { items: {} }; } catch (e) { return { items: {} }; }
}
function persist() {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(storeFile, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch (e) { /* 落盘失败不阻断本次流程 */ }
}
function hashCode(email, code) {
  return crypto.createHash('sha256').update(`${email}|${code}|${PEPPER}`).digest('hex');
}
function nowMs() { return Date.now(); }

function prune() {
  const now = nowMs();
  for (const [email, rec] of Object.entries(store.items)) {
    /* 已用掉的码 expiresAt 为 0，按 sentAt 判断保留期 */
    const keepFrom = Math.max(Number(rec && rec.expiresAt) || 0, Number(rec && rec.sentAt) || 0);
    if (!rec || keepFrom + 24 * 3600 * 1000 < now) delete store.items[email];
  }
}
function countRecent(list, windowMs) {
  const now = nowMs();
  return (Array.isArray(list) ? list : []).filter((t) => now - Number(t) < windowMs).length;
}

export function checkIpLimit(ip) {
  const list = (ipHits.get(ip) || []).filter((t) => nowMs() - t < 3600 * 1000);
  ipHits.set(ip, list);
  if (list.length >= PER_IP_HOUR) throw new Error('该网络请求过于频繁，请稍后再试');
}

export async function issueCode({ email, ip }) {
  const mail = normalizeEmail(email);
  if (!isConfigured()) throw new Error('邮件服务尚未配置，暂时无法发送验证码');
  checkIpLimit(ip);

  prune();
  const rec = store.items[mail];
  if (rec) {
    if (nowMs() - Number(rec.sentAt || 0) < COOLDOWN_MS) {
      const wait = Math.ceil((COOLDOWN_MS - (nowMs() - rec.sentAt)) / 1000);
      throw new Error(`验证码已发送，请 ${wait} 秒后再试`);
    }
    if (countRecent(rec.sends, 3600 * 1000) >= PER_EMAIL_HOUR) {
      throw new Error('该邮箱今天请求次数过多，请一小时后再试');
    }
  }

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const sends = [...((rec && rec.sends) || []), nowMs()].slice(-20);
  store.items[mail] = {
    hash: hashCode(mail, code),
    expiresAt: nowMs() + TTL_MS,
    tries: 0,
    sentAt: nowMs(),
    sends,
  };
  persist();

  const mailBody = verifyCodeMail({ code, minutes: Math.round(TTL_MS / 60000) });
  await sendMail({ to: mail, subject: mailBody.subject, text: mailBody.text, html: mailBody.html });
  ipHits.set(ip, [...(ipHits.get(ip) || []), nowMs()]);
  return { email: mail, ttlSeconds: Math.floor(TTL_MS / 1000) };
}

export function withVerifiedCode({ email, code }, complete) {
  const mail = normalizeEmail(email);
  const input = String(code || '').trim();
  if (!/^\d{6}$/.test(input)) throw new Error('请输入 6 位数字验证码');
  const rec = store.items[mail];
  if (!rec || !rec.hash) throw new Error('请先获取验证码');
  if (nowMs() > Number(rec.expiresAt)) { delete store.items[mail]; persist(); throw new Error('验证码已过期，请重新获取'); }
  if (Number(rec.tries) >= MAX_TRIES) { delete store.items[mail]; persist(); throw new Error('验证码错误次数过多，请重新获取'); }
  const ok = crypto.timingSafeEqual(Buffer.from(rec.hash, 'hex'), Buffer.from(hashCode(mail, input), 'hex'));
  if (!ok) {
    rec.tries = Number(rec.tries || 0) + 1;
    persist();
    const left = MAX_TRIES - rec.tries;
    throw new Error(left > 0 ? `验证码不正确，还可尝试 ${left} 次` : '验证码错误次数过多，请重新获取');
  }
  // complete 必须同步执行。注册成功后才将验证码标记为已用。
  const result = complete();
  /* 用掉后不再保留可校验的码，但保留 sentAt/sends，让 60 秒冷却与每小时配额继续生效 */
  store.items[mail] = { hash: '', expiresAt: 0, tries: 0, sentAt: rec.sentAt, sends: rec.sends || [] };
  persist();
  return result;
}

export function consumeCode(input) {
  return withVerifiedCode(input, () => true);
}

/* 测试与排查用 */
export function _reset() { store = { items: {} }; persist(); ipHits.clear(); }
export function _size() { return Object.keys(store.items).length; }
