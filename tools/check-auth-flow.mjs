import { spawn } from 'node:child_process';
process.env.PORT = '8796';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 500));

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
function run(url, profile, budget) {
  return new Promise((resolve) => {
    const child = spawn(edge, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
      '--virtual-time-budget=' + budget, '--dump-dom', '--user-data-dir=' + profile, url
    ], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('close', () => resolve(out));
  });
}

const profile = 'C:/milk folk/spike-out/profile-auth-admin';
await run('http://127.0.0.1:8796/_auth-test.html', profile, 6000);
let dom = await run('http://127.0.0.1:8796/#/', profile, 5000);
console.log(JSON.stringify({
  home: dom.includes('服务大厅'),
  adminLinkVisible: !/id="adminLink"[^>]*hidden/.test(dom),
  adminLinkText: dom.includes('审核工作台'),
  adminName: dom.includes('管理员'),
  authHidden: /id="authScreen"[^>]*hidden/.test(dom),
  appVisible: !/id="appShell"[^>]*hidden/.test(dom)
}, null, 2));

dom = await run('http://127.0.0.1:8796/#/admin', profile, 5000);
console.log(JSON.stringify({
  adminView: dom.includes('规则文件审核'),
  queueText: dom.includes('待审核'),
  adminList: dom.includes('adminList')
}, null, 2));
process.exit(0);