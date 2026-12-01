/* 最小 SMTP 客户端：零依赖，只用 node:net / node:tls。
   支持 465 隐式 TLS、587 STARTTLS、AUTH LOGIN / PLAIN。
   未配置 SMTP_HOST 时 isConfigured() 为 false，调用方应降级而不是抛错。
   开发/测试可设 SMTP_DRY_RUN=1，把邮件写到 data/mail-outbox.jsonl，不真的发。 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');

function env(name, fallback = '') {
  const v = process.env[name];
  return (v === undefined || v === null ? fallback : String(v)).trim();
}

export function mailConfig() {
  const host = env('SMTP_HOST');
  const port = Number(env('SMTP_PORT', '465')) || 465;
  /* 465 默认隐式 TLS；587 默认明文 + STARTTLS */
  const secure = env('SMTP_SECURE', port === 465 ? '1' : '0') === '1';
  return {
    host,
    port,
    secure,
    user: env('SMTP_USER'),
    pass: env('SMTP_PASS'),
    from: env('SMTP_FROM', env('SMTP_USER')),
    fromName: env('SMTP_FROM_NAME', '奶蛙 · 校园事务规则助手'),
    dryRun: env('SMTP_DRY_RUN') === '1',
    timeout: Number(env('SMTP_TIMEOUT_MS', '20000')) || 20000,
  };
}

export function isConfigured() {
  const c = mailConfig();
  return Boolean(c.dryRun || (c.host && c.from));
}

/* 读一行 SMTP 应答，支持多行（"250-xxx" 续行，最后一行 "250 xxx"） */
function makeReader(socket) {
  let buf = '';
  const waiters = [];
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buf += chunk;
    flush();
  });
  function takeReply() {
    const lines = buf.split('\r\n');
    /* 保留最后一段（可能不完整） */
    for (let i = 0; i < lines.length - 1; i += 1) {
      const line = lines[i];
      if (/^\d{3} /.test(line)) {
        const consumed = lines.slice(0, i + 1).join('\r\n').length + 2;
        buf = buf.slice(consumed);
        return line;
      }
    }
    return null;
  }
  function flush() {
    while (waiters.length) {
      const line = takeReply();
      if (!line) return;
      waiters.shift()(line);
    }
  }
  return {
    reply() {
      const line = takeReply();
      if (line) return Promise.resolve(line);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SMTP 应答超时')), mailConfig().timeout);
        waiters.push((l) => { clearTimeout(timer); resolve(l); });
      });
    },
    reset() { buf = ''; },
  };
}

function connect(cfg) {
  return new Promise((resolve, reject) => {
    const opts = { host: cfg.host, port: cfg.port };
    const socket = cfg.secure
      ? tls.connect({ ...opts, servername: cfg.host, rejectUnauthorized: false })
      : net.connect(opts);
    const fail = (e) => { socket.destroy(); reject(e); };
    socket.setTimeout(cfg.timeout, () => fail(new Error('SMTP 连接超时')));
    socket.once(cfg.secure ? 'secureConnect' : 'connect', () => resolve(socket));
    socket.once('error', fail);
  });
}

function upgradeTls(socket, cfg) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket, servername: cfg.host, rejectUnauthorized: false }, () => resolve(s));
    s.once('error', reject);
    s.setTimeout(cfg.timeout, () => reject(new Error('STARTTLS 超时')));
  });
}

function b64(s) { return Buffer.from(s, 'utf8').toString('base64'); }

function encodeHeader(value) {
  /* 非 ASCII 主题用 RFC 2047，避免被当成乱码 */
  const v = String(value || '');
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${b64(v)}?=`;
}

function wrap76(b64str) {
  return (b64str.match(/.{1,76}/g) || []).join('\r\n');
}

export async function sendMail({ to, subject, text, html }) {
  const cfg = mailConfig();
  if (cfg.dryRun) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(path.join(dataDir, 'mail-outbox.jsonl'), JSON.stringify({ at: new Date().toISOString(), to, subject, text, html: html || '' }) + '\n');
    return { ok: true, dryRun: true };
  }
  if (!cfg.host) throw new Error('未配置邮件服务（SMTP_HOST）');

  let socket = await connect(cfg);
  let reader = makeReader(socket);
  const step = async (cmd, expect) => {
    if (cmd) socket.write(cmd + '\r\n');
    const line = await reader.reply();
    const code = Number(line.slice(0, 3));
    if (expect && !expect.includes(code)) throw new Error(`SMTP ${cmd ? cmd.split(' ')[0] : 'greeting'} 失败：${line}`);
    return line;
  };

  try {
    const greet = await step(null);
    if (Number(greet.slice(0, 3)) !== 220) throw new Error('SMTP 未就绪：' + greet);
    let ehlo = await step('EHLO naiwa.local', [250]);
    if (!cfg.secure && /STARTTLS/i.test(ehlo)) {
      await step('STARTTLS', [220]);
      socket = await upgradeTls(socket, cfg);
      reader = makeReader(socket);
      ehlo = await step('EHLO naiwa.local', [250]);
    }
    if (cfg.user && cfg.pass) {
      const authLine = /AUTH[^\n]*PLAIN/i.test(ehlo) && !/LOGIN/i.test(ehlo)
        ? `AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.pass}`)}`
        : null;
      if (authLine) {
        await step(authLine, [235]);
      } else {
        await step('AUTH LOGIN', [334]);
        await step(b64(cfg.user), [334]);
        await step(b64(cfg.pass), [235]);
      }
    }
    await step(`MAIL FROM:<${cfg.from}>`, [250]);
    await step(`RCPT TO:<${to}>`, [250, 251]);
    await step('DATA', [354]);

    const boundary = 'naiwa-' + Date.now().toString(36);
    const bodyText = String(text || '');
    const bodyHtml = html ? `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(html))}\r\n` : '';
    const headers = [
      `From: ${encodeHeader(cfg.fromName)} <${cfg.from}>`,
      `To: <${to}>`,
      `Subject: ${encodeHeader(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@naiwa.local>`,
      'MIME-Version: 1.0',
      bodyHtml
        ? `Content-Type: multipart/alternative; boundary="${boundary}"`
        : 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64',
    ].join('\r\n');

    const payload = bodyHtml
      ? `${headers}\r\n\r\n--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(bodyText))}\r\n${bodyHtml}--${boundary}--\r\n`
      : `${headers}\r\n\r\n${wrap76(b64(bodyText))}\r\n`;

    /* DATA 内容里以 . 开头的行要转义 */
    const safe = payload.split('\r\n').map((l) => (l.startsWith('.') ? '.' + l : l)).join('\r\n');
    socket.write(safe + '\r\n.\r\n');
    await reader.reply().then((line) => {
      if (Number(line.slice(0, 3)) !== 250) throw new Error('SMTP 发送失败：' + line);
    });
    socket.write('QUIT\r\n');
    socket.end();
    return { ok: true };
  } finally {
    try { socket.destroy(); } catch (e) { /* ignore */ }
  }
}

export function verifyCodeMail({ code, minutes }) {
  const subject = `【奶蛙】注册验证码 ${code}`;
  const text = [
    '你正在注册奶蛙（厦门大学航空航天学院校园事务规则助手）。',
    '',
    `验证码：${code}`,
    `${minutes} 分钟内有效，仅可使用一次。`,
    '',
    '如果不是你本人操作，请忽略这封邮件，你的邮箱不会被注册。',
  ].join('\n');
  const html = `<div style="font-family:system-ui,-apple-system,'PingFang SC',sans-serif;max-width:520px;padding:24px;border:1px solid #e5e7eb;border-radius:12px">
  <h2 style="margin:0 0 8px;font-size:18px;color:#111827">奶蛙 · 校园事务规则助手</h2>
  <p style="margin:0 0 16px;color:#4b5563;font-size:14px">你正在注册账号，验证码 ${minutes} 分钟内有效：</p>
  <p style="margin:0 0 16px;font-size:32px;letter-spacing:8px;font-weight:700;color:#0f172a">${code}</p>
  <p style="margin:0;color:#6b7280;font-size:12px">如果不是你本人操作，请忽略这封邮件。请勿把验证码告诉任何人。</p>
</div>`;
  return { subject, text, html };
}
