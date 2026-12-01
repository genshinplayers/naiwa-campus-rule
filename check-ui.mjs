import { spawn } from 'node:child_process';

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const base = 'file:///C:/milk%20folk/index.html';
function check(name, url, extra) {
  return new Promise((resolve) => {
    const child = spawn(edge, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
      '--virtual-time-budget=5000', '--dump-dom', '--user-data-dir=C:/milk folk/spike-out/profile-ui-' + name,
      url
    ], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('close', () => {
      const r = {
        title: /<title>([^<]*)<\/title>/.test(out) ? out.match(/<title>([^<]*)<\/title>/)[1] : null,
        serviceNavItems: (out.match(/class="nav-service/g) || []).length,
        promptChips: (out.match(/class="prompt-chip/g) || []).length,
        domainCards: (out.match(/class="domain-card/g) || []).length,
        bytes: out.length
      };
      Object.assign(r, extra.reduce((a, k) => { a[k] = out.includes(k); return a; }, {}));
      console.log(name, JSON.stringify(r));
      resolve();
    });
  });
}

await check('home', base + '#/', ['服务大厅', '国家奖学金：我能申请吗？', '综合素质测评：加分怎么算？']);
await check('service', base + '#/service/national-scholarship', ['国家奖学金', '资格预检', '待补充信息', '条件判定', '材料清单']);
await check('planned', base + '#/service/comprehensive-assessment', ['综合素质测评', '该服务的结构化规则尚未接入', '规则与依据']);
await check('sources', base + '#/sources', ['规则依据与适用范围', '厦门大学校级奖学金', '航空航天学院本科生综合素质测评']);
await check('quiz', base + '#/quiz', ['五态引擎自测', '得分']);
console.log('DONE');