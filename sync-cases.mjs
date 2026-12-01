/* 黄金案例入库：把已核验案例写到 data/agent/cases/，供 search_verified_case 在线复用。
 *   scholarship-golden.json  ← assets/js/data.js 的 NW.cases（团队已核验的 12 条，status=approved，可在线命中）
 *   p2-draft.json            ← 国励 / 保研 / 综测的新案例草稿（status=reviewed，需所有者确认后改为 approved 才会命中）
 * 只覆盖这两个文件，不碰人工放入的其他案例。用法：node tools/sync-cases.mjs [dataDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.argv[2] || path.join(root, 'data'));
const casesDir = path.join(dataDir, 'agent', 'cases');
fs.mkdirSync(casesDir, { recursive: true });

const strip = (facts) => Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== null && v !== undefined));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/* 1. 奖学金黄金案例（已核验） */
globalThis.window = globalThis;
await import(path.join(root, 'assets/js/data.js'));
const NS = 'xmu-national-scholarship-2026', NSV = '2026.2';
const serviceOf = { national: 'national-scholarship', inspirational: 'inspirational-scholarship' };
const golden = globalThis.NW.cases.map((c, i) => ({
  case_id: 'ns-' + String(i + 1).padStart(3, '0'),
  status: 'approved',
  service_id: serviceOf[c.facts.target_award],
  rule_id: NS, version: NSV,
  facts: strip(c.facts),
  expected_conclusion: c.expected,
  expected_exception: Boolean(c.expectedException),
  citations: [],
  valid_until: '2027-09-30',
  reviewed_by: 'team-golden-set',
  note: c.name
}));

/* 2. P2 新案例草稿（待所有者确认） */
const REC = 'aero-graduate-recommendation-2025', RECV = '2025.7';
const ASC = 'aero-comprehensive-assessment-2025', ASCV = '2025';
const draft = [
  { case_id: 'gr-001', service_id: 'graduate-recommendation', rule_id: REC, version: RECV, name: '保研 · 排名 35% · 六级 524 · 无处分 · 国内读研',
    facts: { college: '航空航天学院', grade_year: 3, has_unretaken_courses: false, cheating_record: false, discipline_record: 'none', post_grad_plan: 'none', academic_rank_percentile: 35, english_level: 'cet6_425', has_special_talent_certified: false }, expected_conclusion: 'eligible' },
  { case_id: 'gr-002', service_id: 'graduate-recommendation', rule_id: REC, version: RECV, name: '保研 · 排名 60% · 无特殊专长认定',
    facts: { college: '航空航天学院', grade_year: 3, has_unretaken_courses: false, cheating_record: false, discipline_record: 'none', post_grad_plan: 'none', academic_rank_percentile: 60, english_level: 'cet6_425', has_special_talent_certified: false }, expected_conclusion: 'ineligible' },
  { case_id: 'gr-003', service_id: 'graduate-recommendation', rule_id: REC, version: RECV, name: '保研 · 排名 60% · 已通过特殊专长认定',
    facts: { college: '航空航天学院', grade_year: 3, has_unretaken_courses: false, cheating_record: false, discipline_record: 'none', post_grad_plan: 'none', academic_rank_percentile: 60, english_level: 'none', has_special_talent_certified: true }, expected_conclusion: 'eligible', expected_exception: true },
  { case_id: 'gr-004', service_id: 'graduate-recommendation', rule_id: REC, version: RECV, name: '保研 · 有需重修课程',
    facts: { college: '航空航天学院', grade_year: 3, has_unretaken_courses: true, cheating_record: false, discipline_record: 'none', post_grad_plan: 'none', academic_rank_percentile: 20, english_level: 'cet6_425', has_special_talent_certified: false }, expected_conclusion: 'ineligible' },
  { case_id: 'ca-001', service_id: 'comprehensive-assessment', rule_id: ASC, version: ASCV, name: '优秀三好学生 · 排名 8% · 体测良好',
    facts: { college: '航空航天学院', target_award: 'excellent_triple', discipline_violation: false, failed_required_courses: false, required_courses_passed: true, academic_rank_percentile: 8, pe_test_good: true }, expected_conclusion: 'eligible' },
  { case_id: 'ca-002', service_id: 'comprehensive-assessment', rule_id: ASC, version: ASCV, name: '三好学生 · 体测及格',
    facts: { college: '航空航天学院', target_award: 'triple', discipline_violation: false, failed_required_courses: false, required_courses_passed: true, academic_rank_percentile: 20, pe_test_good: false }, expected_conclusion: 'ineligible' },
  { case_id: 'ca-003', service_id: 'comprehensive-assessment', rule_id: ASC, version: ASCV, name: '优秀学生干部 · 干部两年 · 排名 40%',
    facts: { college: '航空航天学院', target_award: 'cadre', discipline_violation: false, failed_required_courses: false, required_courses_passed: true, academic_rank_percentile: 40, cadre_tenure_years: 2 }, expected_conclusion: 'eligible' },
  { case_id: 'ca-004', service_id: 'comprehensive-assessment', rule_id: ASC, version: ASCV, name: '优秀毕业生 · 一次荣誉 + 国奖',
    facts: { college: '航空航天学院', target_award: 'excellent_graduate', discipline_violation: false, failed_required_courses: false, required_courses_passed: true, academic_rank_percentile: 20, honor_award_count: 1, national_or_school_scholarship: true }, expected_conclusion: 'eligible', expected_exception: true }
].map((c) => ({ status: 'reviewed', citations: [], valid_until: '', reviewed_by: 'ai-draft', note: c.name, ...c, name: undefined }));

fs.writeFileSync(path.join(casesDir, 'scholarship-golden.json'), JSON.stringify({ cases: golden }, null, 2) + '\n');
fs.writeFileSync(path.join(casesDir, 'p2-draft.json'), JSON.stringify({ cases: draft }, null, 2) + '\n');
console.log('黄金案例：approved ' + golden.length + ' 条（奖学金），reviewed ' + draft.length + ' 条（保研 / 综测，待确认）→ ' + casesDir);
