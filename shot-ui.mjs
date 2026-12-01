import { spawn } from 'node:child_process';
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const base = 'file:///C:/milk%20folk/index.html';
const shots = [
  ['home', '#/', 5200],
  ['service', '#/service/national-scholarship', 5200],
  ['sources', '#/sources', 5200]
];
function shot(name, hash, budget) {
  return new Promise((resolve) => {
    const child = spawn(edge, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
      '--hide-scrollbars', '--window-size=1400,1700', '--virtual-time-budget=' + budget,
      '--screenshot=C:/milk folk/spike-out/ui-' + name + '.png',
      '--user-data-dir=C:/milk folk/spike-out/profile-uishot-' + name,
      base + hash
    ], { windowsHide: true });
    child.on('close', (code) => { console.log(name, code); resolve(); });
  });
}
for (const [n, h, b] of shots) await shot(n, h, b);
console.log('DONE');