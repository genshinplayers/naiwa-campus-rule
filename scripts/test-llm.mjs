import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enrichPack } from '../server/llm.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
(function loadEnv() {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
})();

const pack = {
  rule_id: 'llm-test',
  title: '国家奖学金测试条款',
  clauses: [{
    clause_id: 'C-01',
    article: '第一条',
    heading: '评选条件',
    text: '申请国家奖学金须为二年级及以上本科生，且专业排名位于前百分之十。'
  }]
};

const r = await enrichPack(pack);
console.log(JSON.stringify({
  used: r.used,
  reason: r.reason || null,
  extracted_by: r.pack.extracted_by,
  conditions: r.pack.clauses[0].conditions,
  llm_error: r.pack.llm_error || null
}, null, 2));
