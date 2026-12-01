import { spawn } from 'node:child_process';

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const url = 'file:///C:/milk%20folk/index.html';
const child = spawn(edge, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
  '--virtual-time-budget=5000', '--dump-dom', '--user-data-dir=C:/milk folk/spike-out/profile-lite',
  url
], { windowsHide: true });
let out = '';
child.stdout.on('data', (d) => { out += d.toString(); });
child.on('close', () => {
  console.log(JSON.stringify({
    title: /<title>([^<]*)<\/title>/.test(out) ? out.match(/<title>([^<]*)<\/title>/)[1] : null,
    fiveZones: ['事项输入', '规则库', '判定工作区', '自测', '导出'].every((x) => out.includes(x)),
    verdictRendered: out.includes('待补充信息') || out.includes('符合预检条件') || out.includes('存在阻断项'),
    hasQuestion: out.includes('突出表现证明'),
    modeLite: out.includes('本地模式'),
    bytes: out.length
  }, null, 2));
  process.exit(0);
});