import { spawn } from 'node:child_process';
import fs from 'node:fs';

process.env.PORT = '8798';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 600));

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const root = 'C:/milk folk';
const profile = root + '/spike-out/profile-new-ui';

function run(url, budget, extra) {
  return new Promise((resolve) => {
    const args = [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
      '--hide-scrollbars', '--virtual-time-budget=' + budget,
      '--user-data-dir=' + profile
    ].concat(extra || []).concat([url]);
    const child = spawn(edge, args, { windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('close', () => resolve(out));
  });
}

await run('http://127.0.0.1:8798/_auth-test.html', 4500);
const home = await run('http://127.0.0.1:8798/#/', 5500, ['--dump-dom']);
fs.writeFileSync(root + '/spike-out/new-home.html', home, 'utf8');
await run('http://127.0.0.1:8798/#/', 5500, ['--window-size=1440,1900', '--screenshot=' + root + '/spike-out/new-home.png']);
await run('http://127.0.0.1:8798/#/service/national-scholarship', 5500, ['--window-size=1440,1900', '--screenshot=' + root + '/spike-out/new-service.png']);
console.log(JSON.stringify({
  title: /<title>([^<]*)<\/title>/.exec(home)?.[1] || null,
  navItems: (home.match(/class="nav-service/g) || []).length,
  domainCards: (home.match(/class="domain-card/g) || []).length,
  promptChips: (home.match(/class="prompt-chip/g) || []).length,
  heroStats: (home.match(/class="hero-stat"/g) || []).length,
  appVisible: !/id="appShell"[^>]*hidden/.test(home),
  authHidden: /id="authScreen"[^>]*hidden/.test(home),
  bytes: home.length
}, null, 2));
process.exit(0);
