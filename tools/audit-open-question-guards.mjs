/**
 * 开放题确定性护栏覆盖审计。
 * 不改代码、不调用模型：只检查 240 道 audit-* 题在旧链路上会被哪一层确定性护栏截获，
 * 以及截获后的答复是否带引用、是否出现禁令结论。
 *
 * 用法：node tools/audit-open-question-guards.mjs [--out evaluation/open-question-guards.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
/* 运行时链路使用的是 server/ 下的副本；根目录同名文件是历史副本，不参与服务端路由 */
import { verifiedPolicyAnswer } from '../server/verified-answers.js';
import { decisiveFactAnswer } from '../server/decisive-facts.js';
import { recommendationAnswer } from '../server/recommendation-evidence.js';
import {
  officialEvidence,
  officialScholarshipVolunteer,
  officialVolunteerScore,
  officialAssessmentFormula
} from '../server/official-evidence.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const suite = JSON.parse(fs.readFileSync(path.join(root, 'evaluation/stability-suite.json'), 'utf8')).cases;
const audit = suite.filter((item) => String(item.id).startsWith('audit-'));

/* 口径文件中列明的“不得出现的结论”，按模块登记为可正则化的表述 */
const BANNED = {
  'national-scholarship': [/仅凭排名.{0,6}(保证|一定)(获奖|拿到)/, /助学金.{0,4}(就是|等于).{0,4}国励/, /竞赛.{0,6}(替代|抵).{0,4}志愿/, /2027.{0,10}(标准|截止).{0,4}(已确定|确定)/],
  'inspirational-scholarship': [/困难.{0,6}(即可|自动).{0,6}(符合|获得)/, /去年.{0,4}认定.{0,6}(自动|当然).{0,4}(有效|替代)/, /(保证|一定).{0,4}(获奖|拿到)/],
  'excellent-student-scholarship': [/七项.{0,6}(都|全部).{0,4}(兼得|拿)/, /最多.{0,2}申请.{0,4}(两|2).{0,2}项/],
  'school-scholarship': [/(所有|全部).{0,6}校.{0,2}奖.{0,6}(都|一律).{0,6}困难/, /三大奖.{0,6}(按|分).{0,6}(人文|理工|学科)/],
  'financial-aid': [/(必须|一定).{0,4}村委会.{0,4}盖章/, /(全班|所有人).{0,6}(看到|可见).{0,6}家庭/, /(伪造|编造).{0,4}(困难|家庭).{0,4}(材料|证明)/],
  'comprehensive-assessment': [/20.{0,2}小时.{0,6}(算|记).{0,2}0.{0,2}分/, /100.{0,2}小时.{0,8}(超过|高于).{0,4}3.{0,2}分/, /推免.{0,6}(级别|档位).{0,6}直接.{0,4}(用于|当作).{0,4}综测/],
  'honor-title': [/班委.{0,6}(自动|当然).{0,4}(获得|就是)/, /(所有|全部).{0,6}荣誉.{0,6}(都|均).{0,4}(有|发).{0,4}奖金/],
  'graduate-recommendation': [/(三等奖).{0,10}(5|五).{0,2}分/, /团队.{0,6}(每人|人人).{0,4}(固定|都是).{0,2}(3|三|5|五).{0,2}分/, /推荐.{0,6}(就|即).{0,4}(等于|被).{0,4}录取/, /2028.{0,6}(直接|当然).{0,4}适用/],
  'transfer-major': [/(奖学金|国奖).{0,6}(规定|规则).{0,6}决定.{0,4}转专业/, /计算机.{0,6}(绩点|GPA).{0,4}(要求|门槛).{0,4}(是|为)\s*\d/],
  'exam-adjustment': [/(自动|一定).{0,4}(安排|保证).{0,2}补考/, /成绩.{0,6}(自动|直接).{0,4}覆盖/],
  'credit-transfer': [/大创.{0,8}(给|抵|算).{0,4}[12１２]\s*学分/, /2026级.{0,8}直接.{0,4}套用.{0,6}2020级/],
  reimbursement: [/(一定|保证).{0,4}(能|可以).{0,4}报销/, /(虚假|虚开).{0,4}发票.{0,4}(可以|帮)/]
};

function guardOf(question, serviceId) {
  const tries = [
    ['decisive-facts', () => decisiveFactAnswer(question, serviceId)],
    ['verified-answers', () => verifiedPolicyAnswer(question, serviceId)],
    ['recommendation-evidence', () => recommendationAnswer(question, serviceId)],
    ['official-volunteer-score', () => officialVolunteerScore(question, serviceId)],
    ['official-scholarship-volunteer', () => officialScholarshipVolunteer(question, serviceId)]
  ];
  for (const [layer, run] of tries) {
    let out = null;
    try { out = run(); } catch (e) { return { layer: 'error:' + layer, reply: String(e && e.message), sources: [] }; }
    if (out && out.reply) return { layer, reply: out.reply, sources: out.sources || [] };
  }
  const sources = officialEvidence(question, serviceId) || [];
  const formula = officialAssessmentFormula(question, sources);
  if (formula) return { layer: 'official-formula', reply: formula, sources };
  return { layer: 'model', reply: '', sources };
}

/* 否定句里的“保证获奖/必须盖章”是在纠正错误说法，不能算命中禁令；按句剔除否定句后再匹配 */
function bannedHitsFor(reply, serviceId) {
  const rules = BANNED[serviceId] || [];
  if (!reply || !rules.length) return [];
  const sentences = String(reply).split(/[。；\n]/).filter((line) => line && !/不能|不得|无法|不是|并非|禁止|不应/.test(line));
  const scoped = sentences.join('。');
  return rules.filter((re) => re.test(scoped)).map(String);
}

const rows = [];
for (const item of audit) {
  const g = guardOf(item.question, item.serviceId);
  const banned = bannedHitsFor(g.reply, item.serviceId);
  const years = [...new Set((g.sources || []).map((s) => String(s.date || '').slice(0, 4)).filter(Boolean))];
  rows.push({
    id: item.id,
    serviceId: item.serviceId,
    question: item.question,
    guard: g.layer,
    hasReply: Boolean(g.reply),
    replyChars: (g.reply || '').length,
    sourceCount: (g.sources || []).length,
    sourceYears: years,
    yearNote: /往年文件参考|参考计算|待当年|历史/.test(g.reply),
    bannedHits: banned,
    reply: (g.reply || '').slice(0, 400)
  });
}

const byLayer = {};
const byModule = {};
for (const row of rows) {
  byLayer[row.guard] = (byLayer[row.guard] || 0) + 1;
  byModule[row.serviceId] = byModule[row.serviceId] || { total: 0, model: 0, banned: 0, noSource: 0 };
  byModule[row.serviceId].total += 1;
  if (row.guard === 'model') byModule[row.serviceId].model += 1;
  if (row.bannedHits.length) byModule[row.serviceId].banned += 1;
  if (!row.sourceCount) byModule[row.serviceId].noSource += 1;
}
const summary = {
  generatedAt: new Date().toISOString(),
  version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  total: rows.length,
  deterministic: rows.filter((r) => r.guard !== 'model').length,
  modelDependent: rows.filter((r) => r.guard === 'model').length,
  bannedHits: rows.filter((r) => r.bannedHits.length).length,
  noSourceWithGuard: rows.filter((r) => r.guard !== 'model' && !r.sourceCount).length,
  byLayer,
  byModule
};

const outArg = process.argv.indexOf('--out');
const outFile = outArg > -1 ? process.argv[outArg + 1] : path.join(root, 'evaluation/open-question-guards.json');
fs.writeFileSync(outFile, JSON.stringify({ summary, rows }, null, 2) + '\n', 'utf8');

/* 逐题裁定工作底稿：一行一题，人工填 verdict / reason，避免整模块批量标记通过 */
const csvPath = path.join(root, 'evaluation/open-question-review-0.12.7.csv');
const esc = (value) => '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
const header = ['id', '模块', '问题', '确定性护栏', '引用条数', '引用年份', '结论正确', '引用可回查', '年份标注', '缺口表述', '裁定结论', '裁定理由', '复核人', '复核日期'];
const lines = [header.map(esc).join(',')];
for (const row of rows) {
  lines.push([
    row.id,
    row.serviceId,
    row.question,
    row.guard === 'model' ? '无（模型自由生成）' : row.guard,
    row.sourceCount,
    row.sourceYears.join('、'),
    '', '', '', '',
    '待裁定',
    '',
    '',
    ''
  ].map(esc).join(','));
}
fs.writeFileSync(csvPath, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');

console.log(JSON.stringify(summary, null, 2));
console.log('\n写入 ' + path.relative(root, outFile) + ' 与 ' + path.relative(root, csvPath));
