process.env.PORT = '8797';
await import('../server/index.js');
await new Promise((r) => setTimeout(r, 700));
const res = await fetch('http://127.0.0.1:8797/api/health');
console.log(await res.text());
const rules = await fetch('http://127.0.0.1:8797/rule-files/README.md');
console.log('RULE_FILES_HTTP=' + rules.status);
process.exit(0);