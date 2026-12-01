import { spawn } from 'node:child_process';
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const child = spawn(edge, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
  '--virtual-time-budget=5000', '--dump-dom', '--user-data-dir=C:/milk folk/spike-out/profile-auth-ui',
  'file:///C:/milk%20folk/index.html'
], { windowsHide: true });
let out = '';
child.stdout.on('data', (d) => { out += d.toString(); });
child.on('close', () => {
  console.log(JSON.stringify({
    loginTab: out.includes('登录'),
    registerTab: out.includes('注册学生账号'),
    authScreenVisible: !/id="authScreen"[^>]*hidden/.test(out),
    appShellHidden: /id="appShell"[^>]*hidden/.test(out),
    localModeHint: out.includes('本地模式无法登录'),
    bytes: out.length
  }, null, 2));
  process.exit(0);
});