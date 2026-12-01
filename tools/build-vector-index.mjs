#!/usr/bin/env node
/* 一次建库：把已发布规则包里每条条款编码成向量，落盘到 data/agent/vector-index.json
 *
 * 做法与检索时保持一致——条款正文前面拼上 pack 级上下文（细则名/版本/学院），
 * 否则「国奖」这类只出现在标题里的词，条款向量里根本没有。
 *
 * 用法（需 sidecar 已在 127.0.0.1:9188 跑）：
 *   node tools/build-vector-index.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { embedSync, writeIndex, indexStats } from '../server/rag/client.js';

const root = process.cwd();
const BATCH = 8;   // 批次小一点：长条款单条编码可能几十毫秒，批量越大越容易撞超时

const pub = JSON.parse(fs.readFileSync(path.join(root, 'data/published-rules.json'), 'utf8'));

/* 增量模式：规则包正文没变就复用旧向量。
 * 为什么要它：全量重建要逐条调 sidecar 编码，12 个包几百条条款在 2 核机器上要跑几分钟，
 * 而实际改动通常只涉及一个包的一条 keywords——为了一个词重编几百条是纯浪费，
 * 且重建期间索引文件处于半成品状态，检索质量会短暂塌陷。
 * 判据是内容哈希而非 version：version 会被「只补别名」这类改动推动，
 * 而向量只依赖文本，文本没变就必须复用。 */
const incremental = process.argv.includes('--incremental');
/* dry-run 只报计划不落盘、不调 sidecar：用来核对增量判定是否符合预期，
 * 也方便在没有 RAG sidecar 的机器上检查规则包变更范围 */
const dryRun = process.argv.includes('--dry-run');
const INDEX_FILE = path.join(root, 'data/agent/vector-index.json');
let oldPacks = {};
if (incremental && fs.existsSync(INDEX_FILE)) {
  try { oldPacks = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')).packs || {}; }
  catch { oldPacks = {}; }
}
const hashOf = (texts) => crypto.createHash('sha1').update(texts.join('\u0000')).digest('hex').slice(0, 16);

/* 同一个 rule_id 可能被多个 service_id 绑定（国奖/国励/奖学金 共用一份），按 rule_id 去重 */
const byRule = new Map();
for (const [serviceId, entry] of Object.entries(pub)) {
  const pack = entry.pack || entry;
  if (!pack || !pack.rule_id || !Array.isArray(pack.clauses)) continue;
  if (!byRule.has(pack.rule_id)) byRule.set(pack.rule_id, { pack, services: [] });
  byRule.get(pack.rule_id).services.push(serviceId);
}

if (!byRule.size) {
  console.error('published-rules.json 里没有可用规则包');
  process.exit(1);
}

const packs = {};
let totalClauses = 0;
let dim = 0;
let reused = 0;
let rebuilt = 0;

for (const [ruleId, { pack, services }] of byRule) {
  const head = [pack.title, pack.version && 'v' + pack.version, pack.college].filter(Boolean).join(' ');
  const clauses = pack.clauses;
  const texts = clauses.map((c) =>
    [head, c.article, c.heading, c.text].filter(Boolean).join(' ').slice(0, 1200)
  );

  const contentHash = hashOf(texts);
  const before = oldPacks[ruleId];
  if (dryRun) {
    const willReuse = !!(incremental && before && before.content_hash === contentHash && Array.isArray(before.vectors) && before.vectors.length === clauses.length);
    console.log((willReuse ? ' = ' : ' + ') + ruleId + '  ' + clauses.length + ' 条' + (willReuse ? '（复用）' : '（需重建）') + '  ' + contentHash);
    totalClauses += clauses.length;
    continue;
  }
  if (incremental && before && before.content_hash === contentHash && Array.isArray(before.vectors) && before.vectors.length === clauses.length) {
    packs[ruleId] = Object.assign({}, before, { services });
    dim = dim || (before.vectors[0] ? before.vectors[0].length : 0);
    totalClauses += clauses.length;
    reused++;
    console.log(' = ' + ruleId + '  ' + clauses.length + ' 条（未变，复用）');
    continue;
  }

  const vectors = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const chunk = texts.slice(i, i + BATCH);
    const vecs = embedSync(chunk, 30, true);
    if (!vecs) {
      console.error('sidecar 不可用，建库中止（已完成 ' + totalClauses + ' 条）');
      process.exit(1);
    }
    vectors.push(...vecs);
    process.stdout.write('.');
  }

  dim = vectors[0] ? vectors[0].length : dim;
  packs[ruleId] = {
    title: pack.title,
    version: pack.version,
    services,
    clause_ids: clauses.map((c) => c.clause_id || c.article),
    vectors,
    content_hash: contentHash
  };
  totalClauses += clauses.length;
  rebuilt++;
  console.log(' + ' + ruleId + '  ' + clauses.length + ' 条' + (incremental ? '（重建）' : ''));
}

if (dryRun) {
  console.log('\n[dry-run] 不写索引文件；条款合计 ' + totalClauses + ' 条');
  process.exit(0);
}

writeIndex({
  generated_at: new Date().toISOString(),
  model: process.env.NAIWA_RAG_MODEL || 'BAAI/bge-small-zh-v1.5',
  dim,
  packs
});

const file = path.join(root, 'data/agent/vector-index.json');
const size = fs.statSync(file).size;
console.log('\n完成：' + Object.keys(packs).length + ' 个规则包 / ' + totalClauses + ' 条条款 / ' + dim + ' 维');
if (incremental) console.log('增量：复用 ' + reused + ' 个 / 重建 ' + rebuilt + ' 个');
console.log('索引 ' + file + '  ' + (size / 1024).toFixed(0) + ' KB');
console.log(JSON.stringify(indexStats()));
