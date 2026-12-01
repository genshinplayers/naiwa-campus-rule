import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

process.env.PORT = '8791';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 600));

const base = 'http://127.0.0.1:8791';
const out = {};

try {
  const health = await fetch(base + '/api/health').then((r) => r.json());
  out.health = health;
} catch (e) { out.healthError = e.message; }

try {
  const buf = fs.readFileSync('C:/milk folk/refs/notice.docx');
  const res = await fetch(base + '/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'notice.docx' },
    body: buf
  });
  out.ingestStatus = res.status;
  out.ingest = await res.json();
} catch (e) { out.ingestError = e.message; }

try {
  out.rules = await fetch(base + '/api/rules').then((r) => r.json());
} catch (e) { out.rulesError = e.message; }

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
function edgeShot(name, budget) {
  return new Promise((resolve) => {
    const file = 'C:/milk folk/spike-out/' + name;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const child = spawn(edge, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
      '--hide-scrollbars', '--window-size=1280,1800', '--virtual-time-budget=' + budget,
      '--screenshot=' + file,
      '--user-data-dir=C:/milk folk/spike-out/profile-app-' + name,
      base + '/'
    ], { windowsHide: true });
    child.on('close', (code) => { console.log('shot', name, 'exit', code); resolve(); });
  });
}
await edgeShot('app.png', 6000);

console.log(JSON.stringify(out, null, 2));
process.exit(0);