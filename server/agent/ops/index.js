/* 后台巡检总调度：一轮跑六项，出一份给管理员看的报告。
 *
 * 为什么要「一轮」而不是六条独立的定时任务：
 *   六项之间有依赖——缺口雷达要用召回修复判定的「库里没有」，
 *   报告要横向对比「这周答不上来的 12 个问题里，有几件是缺文件、有几件是没召回」。
 *   拆成六个 cron 就得在文件里互相读结果，反而更脆。
 *
 * 执行顺序也是刻意排的：
 *   1. 召回修复（会判断库里有没有、能不能修）
 *   2. 缺口雷达（吃掉第 1 步判成 rule_missing 的样本）
 *   3. 诊断队列（处理点踩工单，有同题核对先挡一道）
 *   4~6. 三项统计（不花模型额度，放最后，前面挂了也能给数）
 */
import fs from 'node:fs';
import path from 'node:path';
import { readPublished, readFeedback, readGold, writeReport, createBudget } from './common.js';
import { runRecallFix } from './recall-fix.js';
import { runGapRadar } from './gap-radar.js';
import { runDoctor } from './doctor.js';
import { auditSample, faqGrow, contextCheck } from './quality.js';
import { runPathPatch } from './path-patch.js';

export const JOBS = ['recall', 'gap', 'doctor', 'audit', 'faq', 'context', 'patch'];

export const JOB_LABEL = {
  recall: '召回修复（库里有却没答到）',
  gap: '缺口雷达（该导入哪份文件）',
  doctor: '诊断队列（点踩工单）',
  audit: '回答抽检（引用与耗时）',
  faq: 'FAQ 增长（同题自增）',
  context: '多轮条件继承',
  patch: '路径自修（AI 直接改判定路径，过门才留）'
};

function todosOf(r) {
  const todos = [];
  const gap = r.gap && r.gap.clusters ? r.gap.clusters : [];
  gap.filter((g) => g.doc && !g.covered).forEach((g) => {
    todos.push({ kind: 'import', priority: g.count >= 2 ? 'high' : 'normal', text: '去导《' + g.doc + '》' + (g.where ? '（' + g.where + '）' : '') + '，对应 ' + g.count + ' 次提问：' + g.topic });
  });
  gap.filter((g) => g.covered).forEach((g) => {
    todos.push({ kind: 'recall', priority: 'high', text: '库里已有『' + g.covered.clause + ' ' + String(g.covered.heading).slice(0, 10) + '』却没答到：' + g.topic + '（' + g.count + ' 次提问），先查检索' });
  });
  gap.filter((g) => !g.doc && !g.covered).forEach((g) => {
    todos.push({ kind: 'search', priority: 'normal', text: '没能确定文件，用关键词去官网翻：' + (g.keywords || []).join(' / ') + '（' + g.count + ' 次提问）' });
  });
  const v = r.recall && r.recall.fixes ? r.recall.fixes.filter((f) => f.verified) : [];
  if (v.length) todos.push({ kind: 'patch', priority: 'high', text: '有 ' + v.length + ' 条别名修复已验证生效，去「规则体检」勾选应用（' + v.map((f) => f.clause).slice(0, 4).join('、') + '）' });
  const un = r.recall && r.recall.fixes ? r.recall.fixes.filter((f) => !f.verified) : [];
  if (un.length) todos.push({ kind: 'review', priority: 'normal', text: r.recall.unverified + ' 条别名修复没能验证生效，需人工看问句与目标条款是否对得上' });
  if (r.doctor && r.doctor.known && r.doctor.known.length) todos.push({ kind: 'engineering', priority: 'high', text: r.doctor.known.length + ' 条工单「答案本来就有却没答到」，先查检索召回再查生成引用' });
  if (r.doctor && r.doctor.failed && r.doctor.failed.length) todos.push({ kind: 'retry', priority: 'low', text: r.doctor.failed.length + ' 条工单诊断失败，下一轮自动重试' });
  if (r.audit && r.audit.no_cite && r.audit.no_cite.pct >= 10) todos.push({ kind: 'quality', priority: 'high', text: '无引用回答占比 ' + r.audit.no_cite.pct + '%，先看这几条：' + (r.audit.no_cite.samples || []).map((s) => s.question).slice(0, 2).join('；') });
  if (r.audit && r.audit.slow && r.audit.slow.pct >= 20) todos.push({ kind: 'latency', priority: 'normal', text: '慢回答（>15s）占 ' + r.audit.slow.pct + '%，平均 ' + r.audit.avg_ms + 'ms' });
  if (r.context && r.context.reask_after_short >= 2) todos.push({ kind: 'memory', priority: 'normal', text: '多轮里已有条件被重问 ' + r.context.reask_after_short + ' 次，检查事实继承' });
  if (r.faq && r.faq.candidates) todos.push({ kind: 'faq', priority: 'low', text: 'FAQ 可新增 ' + r.faq.candidates + ' 条（下一轮构建知识库时自动并入）' });
  if (r.patch && r.patch.status === 'applied') todos.push({ kind: 'restart', priority: 'high', text: '路径已自动修好并过门（' + (r.patch.files || []).join('、') + '），重启服务生效：' + String(r.patch.reason || '').slice(0, 40) });
  if (r.patch && r.patch.status === 'reverted') todos.push({ kind: 'manual', priority: 'high', text: '路径自修没过门已回滚（' + ((r.patch.gate || []).filter((g) => !g.ok).map((g) => g.name).join('；') || '校验未通过') + '），需人工看' });
  if (r.patch && (r.patch.problems || []).length) todos.push({ kind: 'manual', priority: 'normal', text: '路径自修被安全校验拒了：' + r.patch.problems.slice(0, 2).join('；') });
  return todos;
}

/* 召回修复的提案单独落一份，供规则体检面板合并展示 */
function saveRecallFixes(root, recall) {
  if (!recall || !Array.isArray(recall.fixes)) return;
  const file = path.join(root, 'data/agent/ops/recall-fixes.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const prev = (() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { items: [] }; } })();
  const byId = new Map((prev.items || []).map((x) => [x.id, x]));
  recall.fixes.forEach((f) => byId.set(f.id, Object.assign({ saved_at: new Date().toISOString() }, f)));
  fs.writeFileSync(file, JSON.stringify({ items: Array.from(byId.values()) }, null, 1), 'utf8');
}

/* 给路径自修挑一个样本：优先用调用方明确指的那条，否则拿最近一条点踩。
   只挑「回答方式不对」的，不挑「库里没有」的——后者该去导文件，改代码没用。 */
function pickPatchIntent(root, feedback) {
  const usable = (feedback || []).filter((f) => f && f.question && (f.reason === 'wrong' || f.reason === 'off_topic'));
  const hit = usable[usable.length - 1];
  if (!hit) return null;
  return {
    symptom: '问「' + hit.question + '」时，回答' + (hit.reason === 'off_topic' ? '答跑了题（没正面回答问题）' : '答错了') + (hit.note ? '；学生补充：' + String(hit.note).slice(0, 80) : ''),
    question: hit.question,
    service_id: hit.service_id || '',
    expected: hit.conclusion && hit.conclusion !== 'spam' ? String(hit.conclusion).slice(0, 120) : '直接回答学生问的那一项，先给结论再给依据'
  };
}

/* 按问句从逐题评估结果里捞 ASI。
 *
 * 为什么按 question 而不是 case_id 匹配：工单来自线上，case_id 是案例库的编号，
 * 两者只在「这句话我们早就标过」时才临时对上，按原话匹配才总是能命中。 */
function asiForIntent(root, intent = {}) {
  try {
    const file = path.join(root, 'data/agent/eval/per-case-latest.json');
    if (!fs.existsSync(file)) return '';
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const q = String(intent.question || '').trim();
    if (!q) return '';
    const hit = (data.cases || []).find((c) => String(c.question || '').trim() === q);
    return hit && hit.asi ? hit.asi : '';
  } catch { return ''; }
}

export async function runOps({ root, jobs = JOBS, mode = 'manual', patchIntent = null } = {}) {
  const started = Date.now();
  const want = new Set(jobs);
  const budget = createBudget();
  const published = readPublished(root);
  const feedback = readFeedback(root, 500);
  const gold = readGold(root);
  const report = {
    at: new Date().toISOString(),
    mode,
    jobs: {},
    budget: { limit: Number(process.env.OPS_LLM_BUDGET || 24) },
    inputs: { published: published.length, feedback: feedback.length, gold: gold.length },
    todos: []
  };

  if (want.has('recall')) {
    try {
      report.jobs.recall = await runRecallFix({ published, feedback, gold, budget });
      saveRecallFixes(root, report.jobs.recall);
    } catch (e) { report.jobs.recall = { error: (e && e.message) || String(e) }; }
  }
  if (want.has('gap')) {
    try {
      const missing = (report.jobs.recall && report.jobs.recall.rule_missing) || [];
      report.jobs.gap = await runGapRadar({ feedback, recallMissing: missing, budget, published });
    } catch (e) { report.jobs.gap = { error: (e && e.message) || String(e) }; }
  }
  if (want.has('doctor')) {
    try {
      report.jobs.doctor = await runDoctor({ root, feedback, gold, budget });
    } catch (e) { report.jobs.doctor = { error: (e && e.message) || String(e) }; }
  }
  if (want.has('audit')) {
    try { report.jobs.audit = auditSample({ root }); } catch (e) { report.jobs.audit = { error: (e && e.message) || String(e) }; }
  }
  if (want.has('faq')) {
    try { report.jobs.faq = faqGrow({ root, gold }); } catch (e) { report.jobs.faq = { error: (e && e.message) || String(e) }; }
  }
  if (want.has('context')) {
    try { report.jobs.context = contextCheck({ root }); } catch (e) { report.jobs.context = { error: (e && e.message) || String(e) }; }
  }

  if (want.has('patch')) {
    try {
      const intent = patchIntent || pickPatchIntent(root, feedback);
      if (!intent) report.jobs.patch = { skipped: '没有需要改路径的样本（最近没有答错的工单）' };
      else {
        /* 带上评估器诊断：同一条工单，「词没写对」和「条款没召回」的修法相反，
           而工单里那句话（「答非所问」）两种都说得通，只有 ASI 能分开。 */
        const asi = asiForIntent(root, intent);
        report.jobs.patch = await runPathPatch({ root, budget, symptom: intent.symptom, question: intent.question, expected: intent.expected, serviceId: intent.service_id || '', asi });
        report.jobs.patch.intent = intent;
      }
    } catch (e) { report.jobs.patch = { error: (e && e.message) || String(e) }; }
  }

  report.budget.used = budget.used;
  report.budget.left = budget.left;
  report.duration_ms = Date.now() - started;
  report.todos = todosOf(report.jobs);
  report.file = writeReport(root, report);
  return report;
}
