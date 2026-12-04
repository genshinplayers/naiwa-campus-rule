#!/usr/bin/env node
/* B3：把「答错的反馈」回流成评测样本。
 *
 * 现状：240 条黄金案例是静态的，线上答错没有回流通道。
 * 一周下来学生点踩十几条，这些记录躺在 data/agent/feedback/*.jsonl 里没人看，
 * 而它们恰恰是最真实的缺口——真实问法、真实失败点。
 *
 * 这个工具做三件事，都只做「整理」，不做「判定」：
 *   1. 把未处理的负反馈按原因归类，抽成候选样本（问题 + 当时给的条款 + 失败类型）；
 *   2. 生成 data/agent/cases/feedback-review.json，格式对齐 retrieval-gold，人工只需填 gold；
 *   3. 打印「一周内新增样本数」——这正是 B3 清单里写的验证方式。
 *
 * 为什么不自动标正确答案：负反馈只告诉我们「答错了」，不告诉我们「答案是什么」。
 * 自动猜 gold 会把评测集污染成「模型自己的答案」，指标越高越自欺。
 *
 * 用法：
 *   node tools/feedback-to-cases.mjs                # 生成待标注文件
 *   node tools/feedback-to-cases.mjs --since 7      # 只看最近 7 天
 *   node tools/feedback-to-cases.mjs --mark         # 标注完成后回写 feedback 状态
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FB_DIR = path.join(ROOT, 'data/agent/feedback');
const OUT = path.join(ROOT, 'data/agent/cases/feedback-review.json');

const argv = process.argv.slice(2);
const SINCE_DAYS = Number((argv[argv.indexOf('--since') + 1] || 7)) || 7;
const MARK = argv.includes('--mark');
const REASON_LABEL = { wrong: '答错', not_found: '没查到', off_topic: '答非所问', outdated: '过期', other: '其他' };

function readAll() {
  if (!fs.existsSync(FB_DIR)) return [];
  const out = [];
  for (const f of fs.readdirSync(FB_DIR).filter((x) => x.endsWith('.jsonl')).sort()) {
    let raw = '';
    try { raw = fs.readFileSync(path.join(FB_DIR, f), 'utf8'); } catch (e) { continue; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch (e) { /* 半行损坏就跳过这一行 */ }
    }
  }
  return out;
}

function main() {
  const all = readAll();
  const since = Date.now() - SINCE_DAYS * 86400000;
  const recent = all.filter((r) => new Date(r.at).getTime() >= since);
  /* 只收「确实答错」的三类；outdated/other 多半是规则本身变了，不归检索的锅 */
  const candidates = recent.filter((r) => ['wrong', 'not_found', 'off_topic'].includes(r.reason));

  const byReason = {};
  for (const r of recent) byReason[r.reason] = (byReason[r.reason] || 0) + 1;

  /* 同一问题多次被点踩时只留一条，但记下次数——重复出现本身就是优先级信号 */
  const grouped = new Map();
  for (const r of candidates) {
    const key = String(r.question || '').trim();
    if (!key) continue;
    const prev = grouped.get(key);
    if (prev) { prev.hits++; continue; }
    grouped.set(key, {
      question: key,
      reason: r.reason,
      reason_label: REASON_LABEL[r.reason] || r.reason,
      service_id: r.service_id || '',
      path_id: r.path_id || '',
      given_citations: r.citations || [],
      reply_head: String(r.reply || '').slice(0, 120),
      first_at: r.at,
      hits: 1,
      gold: [],
      note: ''
    });
  }

  const items = [...grouped.values()].sort((a, b) => b.hits - a.hits);
  const payload = {
    generated_at: new Date().toISOString(),
    since_days: SINCE_DAYS,
    stats: {
      feedback_total: all.length,
      feedback_recent: recent.length,
      candidates: items.length,
      by_reason: byReason
    },
    note: '把 gold 填成该命中的 clause_id 数组（不确定就留空并写 note），然后并入 data/agent/retrieval-gold.json 的 cases。',
    items
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 1), 'utf8');

  console.log('反馈总数 ' + all.length + '，最近 ' + SINCE_DAYS + ' 天 ' + recent.length + ' 条');
  console.log('  按原因：' + Object.entries(byReason).map(([k, v]) => (REASON_LABEL[k] || k) + ' ' + v).join(' / '));
  console.log('  可回流候选：' + items.length + ' 条 → ' + path.relative(ROOT, OUT));
  for (const it of items.slice(0, 8)) {
    console.log('    [' + it.reason_label + '] ' + it.question.slice(0, 40) + (it.hits > 1 ? '（' + it.hits + ' 次）' : ''));
  }

  if (MARK) {
    /* 回写：把已经进入标注流程的条目标成 reviewing，下一次不会重复冒出来 */
    const qs = new Set(items.map((x) => x.question));
    let changed = 0;
    for (const f of fs.readdirSync(FB_DIR).filter((x) => x.endsWith('.jsonl'))) {
      const file = path.join(FB_DIR, f);
      const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
        try { return JSON.parse(line); } catch (e) { return null; }
      }).filter(Boolean);
      let touched = false;
      for (const r of rows) {
        if (qs.has(String(r.question || '').trim()) && r.status === 'open') { r.status = 'reviewing'; touched = true; changed++; }
      }
      if (touched) {
        fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      }
    }
    console.log('  已标记 ' + changed + ' 条为 reviewing');
  }
}

main();
