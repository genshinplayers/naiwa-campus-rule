/* 邮箱验证码链路测试：mailer 干跑、验证码签发/校验/限流、注册接入。
   跑完会把 data/users.json、data/verify-codes.json、data/mail-outbox.jsonl 恢复原样。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');
const usersFile = path.join(dataDir, 'users.json');
const codesFile = path.join(dataDir, 'verify-codes.json');
const outboxFile = path.join(dataDir, 'mail-outbox.jsonl');

const backups = new Map();
for (const f of [usersFile, codesFile, outboxFile]) {
  backups.set(f, fs.existsSync(f) ? fs.readFileSync(f) : null);
}
function restore() {
  for (const [f, buf] of backups) {
    if (buf === null) { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } }
    else fs.writeFileSync(f, buf);
  }
}

process.env.SMTP_DRY_RUN = '1';
process.env.EMAIL_CODE_MODE = 'on';
process.env.EMAIL_CODE_TTL_MIN = '10';
process.env.EMAIL_CODE_COOLDOWN_SEC = '60';

const { isConfigured, sendMail, verifyCodeMail } = await import('../server/mailer.js');
const codes = await import('../server/verify-code.js');
const { register } = await import('../server/auth.js');

let pass = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  ok   ' + name); }
  else { fails.push(name + (extra ? ' -> ' + extra : '')); console.log('  FAIL ' + name + (extra ? ' -> ' + extra : '')); }
}
async function throws(fn, match, name) {
  try { await fn(); ok(false, name, '未抛错'); }
  catch (e) { ok(new RegExp(match).test(e.message), name, e.message); }
}
function readOutbox() {
  if (!fs.existsSync(outboxFile)) return [];
  return fs.readFileSync(outboxFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

try {
  codes._reset();
  try { fs.unlinkSync(outboxFile); } catch (e) { /* ignore */ }

  console.log('[1] 邮件通道');
  ok(isConfigured(), '干跑模式下 isConfigured() 为真');
  const m = verifyCodeMail({ code: '123456', minutes: 10 });
  ok(/123456/.test(m.subject) && /123456/.test(m.text), '邮件正文含验证码');
  await sendMail({ to: 'a@stu.xmu.edu.cn', subject: m.subject, text: m.text, html: m.html });
  ok(readOutbox().length === 1, '干跑写入 mail-outbox.jsonl');

  console.log('[2] 签发与校验');
  const email = 'code-test@stu.xmu.edu.cn';
  const issued = await codes.issueCode({ email, ip: '10.0.0.1' });
  ok(issued.ttlSeconds === 600, '默认 10 分钟有效', String(issued.ttlSeconds));
  const box = readOutbox();
  const code = (box[box.length - 1].text.match(/(\d{6})/) || [])[1];
  ok(/^\d{6}$/.test(code || ''), '邮件里能取到 6 位码', String(code));
  ok(codes._size() === 1, '验证码已落库');
  const stored = JSON.parse(fs.readFileSync(codesFile, 'utf8')).items[email];
  ok(stored && !JSON.stringify(stored).includes(code), '库里只存哈希，不含明文');

  await throws(() => codes.consumeCode({ email, code: '000000' === code ? '111111' : '000000' }), '验证码不正确', '错误验证码被拒');
  ok(codes.consumeCode({ email, code }) === true, '正确验证码通过');
  await throws(() => codes.consumeCode({ email, code }), '请先获取验证码', '一次性：用过即失效');

  console.log('[3] 频率限制');
  await codes.issueCode({ email: 'flood@stu.xmu.edu.cn', ip: '10.0.0.2' });
  await throws(() => codes.issueCode({ email: 'flood@stu.xmu.edu.cn', ip: '10.0.0.2' }), '秒后再试', '同邮箱 60 秒冷却');
  for (let i = 0; i < 4; i += 1) {
    try { codes.consumeCode({ email: 'flood@stu.xmu.edu.cn', code: '000000' }); } catch (e) { /* 期望失败 */ }
  }
  await throws(() => codes.issueCode({ email: 'bad-format' }), '邮箱格式不正确', '非法邮箱被拒');

  console.log('[4] 注册接入');
  let regErr = null;
  try { register({ email: 'no-code@stu.xmu.edu.cn', password: 'password123', name: '测试' }); } catch (e) { regErr = e.message; }
  ok(regErr === null, 'register() 本身不校验验证码（由路由层把关）', regErr || '');
  const regEmail = 'with-code@stu.xmu.edu.cn';
  await codes.issueCode({ email: regEmail, ip: '10.0.0.3' });
  const box2 = readOutbox();
  const regCode = (box2[box2.length - 1].text.match(/(\d{6})/) || [])[1];
  codes.consumeCode({ email: regEmail, code: regCode });
  const user = register({ email: regEmail, password: 'password123', name: '验证码用户' });
  ok(user && user.email === regEmail, '校验通过后可注册', JSON.stringify(user));
  ok(user.username && user.username.length >= 4, '用户名由邮箱自动生成', user.username);

  console.log('[5] 模式开关');
  process.env.EMAIL_CODE_MODE = 'off';
  ok((await import('../server/verify-code.js')).codeRequired() === false, 'EMAIL_CODE_MODE=off 时不要求验证码');
  process.env.EMAIL_CODE_MODE = 'on';
  ok(codes.codeRequired() === true, 'EMAIL_CODE_MODE=on 时要求验证码');
} finally {
  restore();
}

console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`);
if (fails.length) { fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
