/* 黄金案例层：强模型/人工核验过的问答，只有 approved 且规则版本一致、事实键完整匹配时才能在线复用。
 * 案例 ≠ 模型蒸馏。任何新事实、版本变化、范围不符都回退到 Agent 循环。
 * 文件：data/agent/cases/*.json，单个案例结构：
 * {
 *   "case_id": "ns-001", "status": "approved",            // draft | reviewed | approved | expired
 *   "service_id": "national-scholarship", "rule_id": "xmu-national-scholarship-2026", "version": "2026.2",
 *   "facts": { "target_award": "national", "grade_year": 3, "academic_rank_percentile": 8, "failed_courses_count": 0,
 *              "other_scholarship": "none", "has_exceptional_evidence": null },
 *   "expected_conclusion": "eligible",
 *   "citations": [{ "clause_id": "C-03", "quote": "……" }],
 *   "valid_until": "2027-09-30", "reviewed_by": "admin", "note": ""
 * }
 */
import fs from 'node:fs';
import path from 'node:path';

export function createCaseStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  function load() {
    const out = [];
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      try {
        const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const items = Array.isArray(obj) ? obj : Array.isArray(obj.cases) ? obj.cases : [obj];
        for (const c of items) if (c && c.case_id) out.push(c);
      } catch (e) { /* 跳过损坏文件 */ }
    }
    return out;
  }
  function active(now = new Date()) {
    return load().filter((c) => c.status === 'approved' && (!c.valid_until || c.valid_until >= now.toISOString().slice(0, 10)));
  }
  /* match_level: exact（事实键完全一致）| none */
  function match({ serviceId, ruleId, version, facts }) {
    const userFacts = Object.fromEntries(Object.entries(facts || {}).filter(([, v]) => v !== null && v !== undefined && v !== ''));
    for (const c of active()) {
      if (c.service_id !== serviceId || c.rule_id !== ruleId || c.version !== version) continue;
      const keys = Object.keys(c.facts || {});
      const userKeys = Object.keys(userFacts).filter((k) => k !== 'target_award' && k !== 'college');
      const same = keys.every((k) => JSON.stringify(userFacts[k]) === JSON.stringify(c.facts[k]));
      const noNew = userKeys.every((k) => k in c.facts);
      if (same && noNew) return { case: c, match_level: 'exact' };
    }
    return { case: null, match_level: 'none' };
  }
  return { load, active, match, count: () => active().length };
}
