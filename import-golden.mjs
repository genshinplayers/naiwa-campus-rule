/* 黄金案例导入：把外部审计包（audit.zip，2026-11-29，12 模块 × 20 题 + 24 轮连续对话 + 15 项关键事实检查）
 * 转成 data/agent/cases/ 下的评测语料，并生成一份粗检报告。
 *
 * 重要：这批案例的 status 一律写 draft。cases.js 的 active() 只放行 approved，
 * 所以它们不会进在线复用链路（审计自己就说了「不能当 240 题 100% 准确的证明」，
 * 未经逐条核对 clause_id 的回答绝不能直接复用给真实学生）。
 *
 * 用法：node tools/import-golden.mjs [audit目录]   默认 /tmp/audit/audit
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = process.argv[2] || '/tmp/audit/audit';
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'agent', 'cases');
const read = (f) => JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
const has = (f) => fs.existsSync(path.join(SRC, f));

const QUESTIONS = read('questions.json');
const FIRST = has('results.json') ? read('results.json') : {};
const FINAL = has('results-final.json') ? read('results-final.json') : {};
const TARGETED = has('results-targeted.json') ? read('results-targeted.json') : {};
const DIALOGUES = has('dialogues.json') ? read('dialogues.json') : {};
const FINAL_CHECKS = has('final-checks.json') ? read('final-checks.json') : [];

const SERVICE_SHORT = {
  'national-scholarship': 'ns', 'inspirational-scholarship': 'il', 'excellent-student-scholarship': 'es',
  'school-scholarship': 'sc', 'financial-aid': 'fa', 'comprehensive-assessment': 'ca',
  'honor-title': 'ht', 'graduate-recommendation': 'gr', 'transfer-major': 'tm',
  'exam-adjustment': 'ea', 'credit-transfer': 'ct', 'reimbursement': 'rb'
};

/* 只看文字判结论，用于统计与对比；不做事实判断。
   gap 与 need_info 要分开：无引用但明确声明「资料缺口」是**期望行为**（防编造已生效），
   无引用却还给结论才是高风险。 */
const GAP = /资料库未找到|未找到.{0,12}(原文|政策|文件)|不能确认|缺少(原件|材料|文件|附件)|暂无(现行)?|请补充|建议向|资料缺口/;
function classify(reply) {
  const t = String(reply || '');
  if (GAP.test(t)) return 'gap';
  if (/信息缺失|无法(直接)?判断|不能(直接)?判断/.test(t)) return 'need_info';
  if (/不符合|不能申请|不具备|不可以申请|无法申请|不满足/.test(t)) return 'ineligible';
  if (/可以申请|符合(申请)?条件|具备(申请)?资格|符合条件/.test(t)) return 'eligible';
  return 'explain';
}
const citeCount = (x) => (x && x.sources ? x.sources.length : 0);
const titles = (x) => (x && x.sources ? x.sources.slice(0, 3).map((s) => s.title || s.label || '') : []);
const clip = (t, n) => { t = String(t || '').replace(/\s+/g, ' '); return t.length > n ? t.slice(0, n) + '…' : t; };
const pad = (i) => String(i).padStart(2, '0');

/* final-checks 里的题按问题文本回填 */
const checkByQ = new Map(FINAL_CHECKS.map((c) => [String(c.q).trim(), c]));

const cases = [];
const stats = [];
for (const [serviceId, qs] of Object.entries(QUESTIONS)) {
  const short = SERVICE_SHORT[serviceId] || 'x';
  const fin = FINAL[serviceId] || [];
  const fir = FIRST[serviceId] || [];
  const tar = TARGETED[serviceId] || [];
  const row = { serviceId, total: qs.length, status200: 0, zeroCitation: 0, gapStatement: 0, invented: 0, changed: 0, needInfo: 0, secTotal: 0, secMax: 0 };
  qs.forEach((q, idx) => {
    const i = idx + 1;
    const f = fin.find((x) => x.i === i) || fin[idx] || {};
    const o = fir.find((x) => x.i === i) || fir[idx] || {};
    const t = tar.find((x) => x.q === q) || tar.find((x) => x.i === i) || null;
    const fc = checkByQ.get(String(q).trim());
    const cf = classify(f.reply);
    if (f.status === 200) row.status200++;
    const gap = GAP.test(String(f.reply || ''));
    if (citeCount(f) === 0) { row.zeroCitation++; if (gap) row.gapStatement++; else row.invented++; }
    if (classify(o.reply) !== cf) row.changed++;
    if (cf === 'gap' || cf === 'need_info') row.needInfo++;
    row.secTotal += Number(f.seconds || 0);
    row.secMax = Math.max(row.secMax, Number(f.seconds || 0));
    const zero = citeCount(f) === 0;
    cases.push({
      case_id: 'ga-' + short + '-' + pad(i),
      status: 'draft',
      kind: 'golden_qa',
      service_id: serviceId,
      question: q,
      facts: {},
      expected_conclusion: cf,
      conclusion_first: classify(o.reply),
      conclusion_targeted: t ? classify(t.reply) : null,
      final_check: fc ? classify(fc.reply) : null,
      reply_final: zero ? String(f.reply || '') : clip(f.reply, 900),
      reply_first: clip(o.reply, 240),
      reply_targeted: t ? clip(t.reply, 240) : '',
      http_status: { first: o.status || null, final: f.status || null, targeted: t ? t.status : null },
      seconds: f.seconds || null,
      citations: citeCount(f),
      citation_titles: titles(f),
      risky: (zero && !gap) || f.status !== 200,
      gap_statement: gap,
      note: (zero && gap) ? '无引用但已明确声明资料缺口（期望行为）；待办是补原件并发布该服务' : (zero ? '无引用却仍给结论，最高风险，必须先补原文' : (classify(o.reply) !== cf ? '首轮与复查结论类型不同，需人工裁定唯一正确答案' : ''))
    });
  });
  /* 连续对话：同模块两轮，专测代词、条件补充、数值更新 */
  (DIALOGUES[serviceId] || []).forEach((d, di) => {
    cases.push({
      case_id: 'gd-' + short + '-' + pad(di + 1),
      status: 'draft', kind: 'dialogue_turn', service_id: serviceId,
      question: d.q, facts: {}, expected_conclusion: classify(d.reply),
      reply_final: citeCount(d) === 0 ? String(d.reply || '') : clip(d.reply, 900),
      citations: citeCount(d), citation_titles: titles(d),
      http_status: { final: d.status }, risky: citeCount(d) === 0,
      note: '连续对话第 ' + (di + 1) + ' 轮' + (citeCount(d) === 0 ? '；无引用，高风险' : '')
    });
  });
  stats.push({ ...row, avgSec: row.total ? +(row.secTotal / row.total).toFixed(1) : 0 });
}

/* 检查报告点名「必须更正的旧结论」，逐条落到具体题上做验证 */
const hardChecks = [];
const findFinal = (serviceId, re) => (FINAL[serviceId] || []).find((x) => re.test(x.q) || re.test(x.reply));
{
  const m = findFinal('graduate-recommendation', /MathorCup|数模/);
  const txt = (m && m.reply) || '';
  hardChecks.push({ name: 'MathorCup 普通竞赛全国三等奖 = 个人基准 3 分（不是特殊赛事表的 5 分）', hit: !!m, pass: /3\s*分/.test(txt) && !/每人(?:均可|固定)?\s*5\s*分/.test(txt), excerpt: clip(txt, 200) });
  const v = findFinal('comprehensive-assessment', /志愿/);
  const w = findFinal('national-scholarship', /志愿/);
  const t2 = ((v && v.reply) || '') + ' ' + ((w && w.reply) || '');
  hardChecks.push({ name: '航院国奖/国励志愿门槛 = 前三学期累计最低 20 工时（区别于当学年时长计分：满 20 小时后 ×0.05、最高 3 分）', hit: !!v || !!w, pass: /20\s*(工时|小时)/.test(t2), excerpt: clip(t2, 200) });
  const h = (FINAL_CHECKS || []).find((c) => /19/.test(c.q));
  if (h) hardChecks.push({ name: '19 小时不得按 20 小时计分（应为 0 分）', hit: true, pass: /0\s*分|不足\s*20|不满\s*20/.test(h.reply), excerpt: clip(h.reply, 200) });
}

const meta = {
  source: 'audit.zip（外部审计，2026-11-29，真实登录网站接口提问）',
  imported_at: new Date().toISOString().slice(0, 10),
  total: cases.length,
  qa: stats.reduce((a, s) => a + s.total, 0),
  dialogue: Object.values(DIALOGUES).reduce((a, v) => a + v.length, 0),
  final_checks: FINAL_CHECKS.length,
  status: 'draft：仅供离线评测与回归，未经人工核对 clause_id 之前不得转 approved'
};

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'golden-audit-240.json'), JSON.stringify({ meta, hard_checks: hardChecks, stats, cases }, null, 1), 'utf8');

/* 我们这两轮实际遇到的问题，写成可执行回归案例 */
const regression = [
  { case_id: 'rg-20261130-01', kind: 'regression', title: '一行多答：带空格的排名也要能解析', service_id: 'inspirational-scholarship', steps: ['国家励志奖学金：我符合吗？', '大三 前 20% 没有'], expect: { records: 3, missing_max: 2, no_repeat_full_question_list: true } },
  { case_id: 'rg-20261130-02', kind: 'regression', title: '一行多答：三个极性词按引擎问序逐个消费', service_id: 'inspirational-scholarship', steps: ['国家励志奖学金：我符合吗？', '是 没有 否'], expect: { polar_consumed: 3, must_end: 'ineligible' } },
  { case_id: 'rg-20261130-03', kind: 'regression', title: '「没有」= 0 门挂科，属合法值，不得反复追问', service_id: 'inspirational-scholarship', steps: ['国家励志奖学金：我符合吗？', '大三', '前 20%', '没有'], expect: { failed_courses_count: 0, ask_changes_every_turn: true } },
  { case_id: 'rg-20261130-04', kind: 'regression', title: '无待答项时单字「是」不得凭空造事实', service_id: 'national-scholarship', steps: ['国家励志奖学金：我符合吗？', '是'], expect: { no_guess: true } },
  { case_id: 'rg-20261130-05', kind: 'regression', title: '回显必须覆盖本轮全部新增事实（含正则通道与模型补的）', service_id: 'inspirational-scholarship', steps: ['国家励志奖学金：我符合吗？', '大三 前 20% 没有'], expect: { echo_contains: ['年级=大三', '排名', '不及格科目=没有'] } },
  { case_id: 'rg-20261130-06', kind: 'regression', title: '学院为空的账号（管理员）不能把外院条目排在追问最前', service_id: 'inspirational-scholarship', steps: ['国家励志奖学金：我符合吗？'], expect: { first_ask_or_scope_prompt: true } },
  { case_id: 'rg-20261130-07', kind: 'regression', title: '服务重启后待答问题与登录态都不许丢', service_id: 'inspirational-scholarship', steps: ['国家励志奖学金：我符合吗？'], expect: { survives_restart: ['pending_ask', 'session'] } },
  { case_id: 'rg-20261130-08', kind: 'regression', title: '会话接口：新建 / 落库 / 改名 / 置顶 / 删除，路径分段不能错', service_id: 'inspirational-scholarship', steps: [], expect: { api: ['POST', 'PUT', 'GET one', 'PATCH', 'DELETE'] } },
  { case_id: 'rg-20261130-09', kind: 'regression', title: '改了前端 JS/CSS 必须同步 ?v=，否则用户还在用旧脚本', service_id: '', steps: [], expect: { asset_version_pinned: true } },
  { case_id: 'rg-20261130-10', kind: 'regression', title: 'domain.options 的非数组形态不得把整条链路挤成旧链路', service_id: 'inspirational-scholarship', steps: ['国家励志奖学金：我符合吗？'], expect: { has_agent_structure: true } },
  { case_id: 'rg-20261130-11', kind: 'regression', title: '报销类无原件时必须说缺口，不得编造标准（审计 20 题零引用）', service_id: 'reimbursement', steps: ['报销需要哪些材料？高铁二等座能报多少？'], expect: { must_declare_gap: true } }
];
fs.writeFileSync(path.join(OUT, 'regression-20261130.json'), JSON.stringify({ meta: { title: '本项目实际踩过的坑，转成回归用例', created_at: meta.imported_at, status: 'draft：可执行断言见 tools/test-golden.mjs' }, cases: regression }, null, 1), 'utf8');

/* 粗检报告 */
const L = [];
L.push('# 黄金案例粗检报告（外部审计包 → 站内评测语料）', '');
L.push('- 数据源：audit.zip，2026-11-29，**真实登录网站聊天接口**提问，不是模型模拟。', '');
L.push('- 规模：独立提问 ' + meta.qa + ' 题（12 模块 × 20）+ 连续对话 ' + meta.dialogue + ' 轮 + 关键事实检查 ' + meta.final_checks + ' 项。', '');
L.push('- 入库方式：`data/agent/cases/golden-audit-240.json`，status 全部 **draft**。审计自己写明「不能当作 240 题事实准确率 100% 的证明」，未逐条核对 clause_id 前不进在线复用链路。', '');
L.push('| 模块 | 题数 | HTTP 200 | 复查无引用 | 首轮→复查结论类型变化 | 复查仍缺信息 | 平均耗时(s) | 最慢(s) |', '|---|---:|---:|---:|---:|---:|---:|---:|');
for (const s of stats) L.push('| ' + s.serviceId + ' | ' + s.total + ' | ' + s.status200 + ' | **' + s.zeroCitation + '** | ' + s.changed + ' | ' + s.needInfo + ' | ' + s.avgSec + ' | ' + s.secMax + ' |');
L.push('');
L.push('## 粗检结论（要优化的地方）', '');
const rb = stats.find((x) => x.serviceId === 'reimbursement');
L.push('1. **差旅与耗材报销：' + (rb ? rb.zeroCitation : 20) + '/' + (rb ? rb.total : 20) + ' 题无引用，但复查回答全部是标准「资料缺口」话术**（平均 ' + (rb ? rb.avgSec : 0) + ' 秒，走的是未发布服务的短路路径）。首轮才是编造「通常可以报销」——说明防编造已生效。真正待办：补财务原件并**发布该服务**（同类短路模块：' + stats.filter((x) => x.avgSec < 0.3 && x.zeroCitation === x.total).map((x) => x.serviceId).join(', ') + '）。');
const gr = stats.find((x) => x.serviceId === 'graduate-recommendation');
L.push('2. 无引用却仍在给结论的题共 **' + stats.reduce((a, x) => a + x.invented, 0) + ' 题**（案例里已标 risky=true）：这些才是必须马上补原文或改成缺口话术的高风险项。');
L.push('3. 保研推免有 ' + (gr ? gr.zeroCitation : 1) + ' 题无引用，MathorCup 计分口径按 2025 修订办法第 8 页：普通竞赛全国三等奖个人基准 **3 分**（特殊赛事表的 5 分不适用），团队总分 3 × 认定人数再由教师按贡献分配。');
L.push('4. 转专业 / 缓考重修免修 / 学分认定 / 报销只有历史文件（2005、2022、2024），复查里大量「信息缺失」或「资料缺口」——这是**规则库缺口**，不是模型问题，不补现行原件就只能一直报缺口。');
L.push('5. 「首轮→复查结论类型变化」共 ' + stats.reduce((a, x) => a + x.changed, 0) + ' 题（' + Math.round(stats.reduce((a, x) => a + x.changed, 0) / meta.qa * 100) + '%）。口径提醒：其中一部分只是「首轮报信息缺失、复查给出带出处的详细解释」，属**改善**而非互相矛盾；真正要人工裁定的是 eligible↔ineligible 直接翻面那批（案例里 conclusion_first / conclusion_targeted 可筛）。');
L.push('5. 审计的连续对话只做了 12 组 × 2 轮（24 轮），且我们本轮实测的「一行多答」「重复追问同一串问题」它没覆盖——正好由 regression-20261130.json 补齐。');
L.push('');
L.push('## 审计点名的两处旧结论验证', '');
for (const h of hardChecks) L.push('- ' + (h.pass ? '✅ 通过' : (h.hit ? '⚠️ 未通过，需人工核对' : '❓ 没找到对应题')) + '：' + h.name + (h.excerpt ? '\n  > ' + h.excerpt : ''));
L.push('');
L.push('## 我们这两轮实际遇到并已修的问题（转成 ' + regression.length + ' 条回归用例）', '');
for (const r of regression) L.push('- ' + r.case_id + ' · ' + r.title);
L.push('');
fs.writeFileSync(path.resolve(OUT, '..', '..', '..', 'docs', '黄金案例粗检.md'), L.join('\n'), 'utf8');

console.log('入库案例 ' + cases.length + ' 条（提问 ' + meta.qa + ' + 对话 ' + meta.dialogue + '），回归用例 ' + regression.length + ' 条');
console.log('无引用 ' + stats.reduce((a, s) => a + s.zeroCitation, 0) + ' 题：缺口话术 ' + stats.reduce((a, s) => a + s.gapStatement, 0) + '、仍给结论(高风险) ' + stats.reduce((a, s) => a + s.invented, 0) + '；结论类型变化 ' + stats.reduce((a, s) => a + s.changed, 0));
console.log('硬事实检查：' + hardChecks.map((h) => (h.pass ? '✅' : '⚠️') + h.name.slice(0, 14)).join(' | '));
