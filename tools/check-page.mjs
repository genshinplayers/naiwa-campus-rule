import { spawn } from 'node:child_process';

process.env.PORT = '8792';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 500));

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const child = spawn(edge, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
  '--virtual-time-budget=5000', '--dump-dom', '--user-data-dir=C:/milk folk/spike-out/profile-dom',
  'http://127.0.0.1:8792/'
], { windowsHide: true });
let out = '', err = '';
child.stdout.on('data', (d) => { out += d.toString(); });
child.stderr.on('data', (d) => { err += d.toString(); });
child.on('close', () => {
  const checks = {
    title: /<title>([^<]*)<\/title>/.test(out) ? out.match(/<title>([^<]*)<\/title>/)[1] : null,
    hasInputZone: out.includes('事项输入'),
    hasRulesZone: out.includes('规则库'),
    hasVerdictZone: out.includes('判定工作区'),
    hasQuizZone: out.includes('自测'),
    hasExportZone: out.includes('导出'),
    verdictRendered: out.includes('待补充信息') || out.includes('符合预检条件') || out.includes('存在阻断项'),
    hasQuestion: out.includes('突出表现证明'),
    hasCitations: out.includes('条款依据'),
    mode: out.includes('全量模式') ? 'full' : (out.includes('本地模式') ? 'lite' : 'unknown'),
    bytes: out.length,
    errors: err.slice(-300)
  };
  console.log(JSON.stringify(checks, null, 2));
  process.exit(0);
});