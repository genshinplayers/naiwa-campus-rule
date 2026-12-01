import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const usersFile = path.join(root, 'data', 'users.json');
const envFile = path.join(root, '.env');
const username = String(process.argv[2] || process.env.ADMIN_USERNAME || 'admin').trim();
const password = String(process.argv[3] || '');

if (!password) {
  console.error('用法：node scripts/set-password.mjs <用户名> <新密码>');
  process.exit(1);
}

const db = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
const user = (db.users || []).find((x) => x.username === username);
if (!user) {
  console.error('用户不存在：' + username);
  process.exit(1);
}

const salt = crypto.randomBytes(16).toString('hex');
user.salt = salt;
user.password_hash = crypto.scryptSync(password, salt, 64).toString('hex');
fs.writeFileSync(usersFile, JSON.stringify(db, null, 2), 'utf8');

let env = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
const lines = env.split(/\r?\n/).filter((line) => !line.startsWith('ADMIN_PASSWORD='));
while (lines.length && lines[lines.length - 1] === '') lines.pop();
lines.push('ADMIN_PASSWORD=' + password);
fs.writeFileSync(envFile, lines.join('\n') + '\n', 'utf8');

console.log('PASSWORD_UPDATED username=' + username);
