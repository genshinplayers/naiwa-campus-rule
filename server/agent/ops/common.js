/* 后台巡检的公共底座：读数据、写报告、给模型调用上闸。
 *
 * 为什么单独一层：六项巡检都要「读发布包 / 读反馈 / 读标注 / 落报告」，
 * 各写一遍就会出现六份口径不一致的读盘代码；更麻烦的是模型调用量没人管，
 * 夜里跑一轮把免费额度烧完，第二天线上问答就集体降级。
 *
 * 这里的硬约束：
 *   1. LLM 调用总量由 OPS_LLM_BUDGET 卡死（默认 24 次/轮），超了就跳过而不是排队等；
 *   2. 报告只写 data/agent/ops/，从不碰 rule-files / published-rules；
 *   3. 任何一项巡检抛错都只影响自己，整轮继续跑并记 next_run 提示。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chatCompletion } from '../../llm.js';

const readJson = (file, dflt) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return dflt; }
};

/* 已发布规则包：{ serviceId: { rule_id, version, pack } }。
 * 只用「线上真正生效的包」，不看 rule-files 里没发布的历史版本——
 * 拿没上线的条款去解释学生看到的回答，等于自己骗自己。 */
export function readPublished(root) {
  const raw = readJson(path.join(root, 'data/published-rules.json'), {}) || {};
  const out = [];
  Object.keys(raw).forEach((sid) => {
    const e = raw[sid] || {};
    const pack = e.pack || (e.rule_id ? e : null);
    if (!pack || !Array.isArray(pack.clauses)) return;
    out.push({ service_id: sid, rule_id: pack.rule_id || e.rule_id, version: pack.version || e.version, pack });
  });
  return out;
}

export function packOf(published, serviceId) {
  if (!published.length) return null;
  if (serviceId) {
    const hit = published.find((p) => p.service_id === serviceId || p.rule_id === serviceId);
    if (hit) return hit;
  }
  return published[0];
}

/* 服务 id → 学生看得懂的名字；报告是给人看的，不该出现 slug */
export function serviceLabel(root, serviceId) {
  const data = readJson(path.join(root, 'data/services.json'), { services: [] });
  const list = data.services || data || [];
  const hit = (Array.isArray(list) ? list : []).find((s) => s.id === serviceId);
  return (hit && (hit.name || hit.title)) || serviceId || '未指定服务';
}

/* 反馈工单：只在 data/agent/feedback/*.jsonl 里，按月分文件、新的在前 */
export function readFeedback(root, limit = 500) {
  const dir = path.join(root, 'data/agent/feedback');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().reverse(); } catch (e) { return []; }
  const out = [];
  for (const f of files) {
    let lines = [];
    try { lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean); } catch (e) { continue; }
    for (let i = lines.length - 1; i >= 0; i--) {
      try { out.push(JSON.parse(lines[i])); } catch (e) { /* 单行损坏跳过 */ }
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/* 带标准答案的题：两条线合起来才有用——
 *   retrieval-gold.json 只有 { case_id: [clause_id] }，没有问句；
 *   golden-audit-240.tagged.json 有问句和服务，但没有标注条款。
 * 单用任何一份都跑不了「同一条问句重跑检索」，所以按 case_id 对齐。 */
export function readGold(root) {
  const g = readJson(path.join(root, 'data/agent/retrieval-gold.json'), { cases: {} }) || {};
  const audit = readJson(path.join(root, 'data/agent/cases/golden-audit-240.tagged.json'), { cases: [] }) || {};
  const byId = new Map();
  (Array.isArray(audit.cases) ? audit.cases : Object.values(audit.cases || {})).forEach((it) => {
    if (it && it.case_id) byId.set(String(it.case_id), it);
  });
  const out = [];
  Object.keys(g.cases || {}).forEach((id) => {
    const clauses = Array.isArray(g.cases[id]) ? g.cases[id] : [];
    const a = byId.get(String(id)) || {};
    const q = String(a.question || '').trim();
    if (!clauses.length || q.length < 4) return;
    out.push({ id: String(id), question: q, clauses, service_id: String(a.service_id || '') });
  });
  return out;
}

export function reportDir(root) {
  const dir = path.join(root, 'data/agent/ops');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* 报告落盘：每天一个文件 + 一个 latest.json。
 * 分文件是为了「昨天的结论」不被今天的覆盖——排查体验退化时，对比两天才有意义。 */
export function writeReport(root, report) {
  const dir = reportDir(root);
  const day = String(report.at || new Date().toISOString()).slice(0, 10);
  const file = path.join(dir, 'report-' + day + '.json');
  fs.writeFileSync(file, JSON.stringify(report, null, 1), 'utf8');
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(report, null, 1), 'utf8');
  return path.relative(root, file);
}

export function readLatest(root) {
  return readJson(path.join(reportDir(root), 'latest.json'), null);
}

/* 模型闸门：一次巡检的调用总预算。
 * 超预算不是报错，是让该项「跳过并在报告里写明」，这样第二天的报告能看出
 * 「不是没问题，是没跑完」，而不是静默变成 0 条结论。 */
export function createBudget(limit = Number(process.env.OPS_LLM_BUDGET || 24)) {
  let used = 0;
  return {
    get used() { return used; },
    get left() { return Math.max(0, limit - used); },
    exhausted() { return used >= limit; },
    /* chatCompletion 返回的是 { content, model, provider, ... } 而不是纯文本，
       这里统一剥成字符串：巡检各项只关心模型说了什么，不关心走的是哪条通道。 */
    async ask(messages, opts = {}, owner = '巡检') {
      if (used >= limit) { const e = new Error('LLM 预算用尽'); e.budget = true; throw e; }
      used += 1;
      const r = await chatCompletion(Object.assign({ messages, temperature: 0.2, max_tokens: 900, owner }, opts));
      return String((r && r.content) || '');
    }
  };
}

/* 模型输出取 JSON：各家模型爱加 <think>、```json、前后寒暄，统一剥掉再取第一个平衡对象 */
export function pickJson(text) {
  let s = String(text || '').replace(/<\/?think>/gi, ' ').replace(/```(?:json)?/gi, ' ');
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{' && s[i] !== '[') continue;
    const open = s[i];
    const close = open === '{' ? '}' : ']';
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(s.slice(i, j + 1)); } catch (e) { break; }
        }
      }
    }
  }
  return null;
}

/* 文本相似度（字符三元组 Jaccard），聚类去重用；和检索层的 similarity 同口径 */
export function trigrams(text) {
  const s = String(text || '').replace(/\s+/g, '').toLowerCase();
  const set = new Set();
  for (let i = 0; i < s.length - 2; i++) set.add(s.slice(i, i + 3));
  return set;
}

export function jaccard(a, b) {
  const A = trigrams(a), B = trigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((x) => { if (B.has(x)) inter++; });
  return inter / (A.size + B.size - inter);
}

/* 按相似度聚成簇，保留每簇的样本量与代表问句 */
export function cluster(items, threshold = 0.62) {
  const clusters = [];
  items.forEach((it) => {
    const q = it.question || '';
    const hit = clusters.find((c) => jaccard(c.rep, q) >= threshold);
    if (hit) { hit.items.push(it); if (jaccard(c.rep, q) > hit.best) { hit.best = jaccard(c.rep, q); hit.rep = q; } }
    else clusters.push({ rep: q, best: 1, items: [it] });
  });
  return clusters.sort((a, b) => b.items.length - a.items.length);
}
