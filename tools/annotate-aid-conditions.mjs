/* 给新入包的 8 个服务补结构化字段（conditions / exceptions / checklist / deadline / keywords）。
 *
 * 原则：只挂「能从用户对话里问出来、且原文写死了判据」的条件。
 * 需要学院评议、裁量、主观评价的，一律不挂条件，改写成 checklist 或 discretion，
 * 否则引擎会拿一条不可核验的条件去给「不符合」——这比不判更坏。
 */
import fs from 'node:fs';

const RULES = 'data/published-rules.json';
const map = JSON.parse(fs.readFileSync(RULES, 'utf8'));

const C = (service, cid, subject, label, op, value, unit = '') => ({
  cond_id: cid + '-a', subject, label, op, value, unit, source: 'user', applies_to: service
});
const K = (arr) => arr;

/* 键 = `服务|条款` */
const PATCH = {
  /* ---------- 国家助学金 ---------- */
  'national-grant|GZ-C-02': {
    conditions: [
      C('national-grant', 'GZ-C-02', 'family_financial_hardship', '已通过家庭经济困难认定', 'eq', true),
      C('national-grant', 'GZ-C-02', 'degree_level', '全日制本科生（含预科、第二学士学位）', 'in', ['undergrad'])
    ],
    keywords: K(['国家助学金', '国助', '困难认定', '资助对象', '本科'])
  },
  'national-grant|GZ-C-04': { keywords: K(['一等', '二等', '4000', '3000', '资助标准', '每年多少钱']) },
  'national-grant|GZ-C-05': {
    /* 国籍/守法/诚信这几项无法从对话核验：挂成 discretionary 条件会让
     * 「没通过困难认定」这种明确不符合也被判成「需人工确认」，所以只进材料清单。 */
    checklist: [
      { item: '《本专科生国家助学金申请表》', format: '纸质原件或扫描件', channel: '向所在学院提交' },
      { item: '家庭经济困难认定结果', format: '认定结论', channel: '学生资助管理中心系统' },
      { item: '国籍、守法、诚信等基本条件', format: '学院审核（无法在线核验）', channel: '学院学生工作组' }
    ]
  },
  'national-grant|GZ-C-07': { deadline: { text: '每年秋季学期集中申请评审', kind: 'batch' } },
  'national-grant|GZ-C-09': {
    checklist: [
      { item: '向学院提交申请', format: '按学院当年通知', channel: '学院学生工作组' },
      { item: '学院初选名单班级公示 3 个工作日', format: '公示（学生无需提交）', channel: '学院' }
    ]
  },
  'national-grant|GZ-C-11': { keywords: K(['兼得', '同时拿', '国奖', '国励', '能不能一起']) },
  'national-grant|GZ-C-14': { keywords: K(['取消资格', '追回', '弄虚作假', '退学']) },

  /* ---------- 临时困难补助 / 爱心急助金 ---------- */
  'relief-aid|ANTA-C-02': { conditions: [C('relief-aid', 'ANTA-C-02', 'emergency_event', '在校期间发生突发变故、急需经济救助', 'eq', true)], keywords: K(['突发事件', '急助金', '安踏', '急救金']) },
  'relief-aid|ZWT-C-02': { conditions: [C('relief-aid', 'ZWT-C-02', 'emergency_event', '在校期间发生突发变故、急需经济救助', 'eq', true)], keywords: K(['周詠棠', '急助金']) },
  'relief-aid|GD-C-02': { conditions: [C('relief-aid', 'GD-C-02', 'emergency_event', '在校期间发生突发变故、致生活陷入困境', 'eq', true)], keywords: K(['广东校友会', '爱心急助金']) },
  'relief-aid|TZ-C-01': { conditions: [C('relief-aid', 'TZ-C-01', 'emergency_event', '因台风强降雨等灾害导致家庭经济困难', 'eq', true)], keywords: K(['台风', '受灾', '灾害', '临时困难补助']) },
  'relief-aid|ANTA-C-03': { keywords: K(['30000', '10000', '5000', '3000', '档位', '给多少钱']) },
  'relief-aid|ZWT-C-04': { deadline: { text: '原则上事情发生之日起 30 天内提交', kind: 'relative', days: 30 } },
  'relief-aid|TZ-C-02': { deadline: { text: '2026-08-17 12:00 前（该批次已截止）', kind: 'fixed', date: '2026-08-17' } },
  'relief-aid|ANTA-C-04': { checklist: [{ item: '《爱心急救金申请表》（加盖公章后扫描）', format: '扫描件', channel: '通过 OA 提交校学生处' }, { item: '突发事件及家庭经济情况证明材料', format: '原件或扫描件', channel: '随申请表一并提交' }] },

  /* ---------- 国家助学贷款 ---------- */
  'student-loan|LOAN-C-04': {
    conditions: [
      C('student-loan', 'LOAN-C-04', 'family_financial_hardship', '家庭经济困难', 'eq', true),
      C('student-loan', 'LOAN-C-04', 'degree_level', '全日制本科生或研究生', 'in', ['undergrad', 'master'])
    ],
    keywords: K(['谁能贷', '申请对象', '困难', '全日制'])
  },
  'student-loan|LOAN-C-05': { checklist: [{ item: '国籍、民事行为能力、学籍等基本条件', format: '银行审核（无法在线核验）', channel: '经办银行' }] },
  'student-loan|LOAN-C-06': { keywords: K(['8000', '12000', '一年最多', '额度', '本科', '研究生']) },
  'student-loan|LOAN-C-09': { keywords: K(['校园地', '生源地', '同时申请', '二选一', '重复']) },
  'student-loan|LOAN-C-10': { checklist: [{ item: '《国家助学贷款申请审批表》', format: '原件', channel: '学院学生工作组' }, { item: '学生证和居民身份证复印件', format: '复印件', channel: '学院学生工作组' }, { item: '家庭经济困难情况证明', format: '原件', channel: '学院学生工作组' }] },

  /* ---------- 勤工助学 ---------- */
  'work-study|QG-C-03': { conditions: [C('work-study', 'QG-C-03', 'degree_level', '全日制本科生或研究生（含预科、第二学士）', 'in', ['undergrad', 'master'])] },
  'work-study|QG-C-04': { checklist: [{ item: '学有余力情况', format: '学院与岗位负责老师审核（无法在线核验）', channel: '用人岗位' }] },
  'work-study|QG-C-08': { keywords: K(['困难优先', '优先安排', '家庭经济困难']) },
  'work-study|QG-C-11': { keywords: K(['每周8小时', '每月40小时', '能打几小时', '工时上限']) },

  /* ---------- 燕宝奖学金 ---------- */
  'special-scholarship|YB-C-01': { conditions: [C('special-scholarship', 'YB-C-01', 'grade_year', '二年级及以上在读', 'gte', 2)], keywords: K(['燕宝', '10000', '100名']) },
  'special-scholarship|YB-C-02': {
    conditions: [C('special-scholarship', 'YB-C-02', 'failed_courses_count', '评审周期内无不及格科目', 'eq', 0)],
    keywords: K(['评选条件', '挂科', '成绩'])
  },
  'special-scholarship|YB-C-05': { keywords: K(['兼得', '能不能同时拿', '三大奖']) },

  /* ---------- 处分 / 申诉 / 住宿（流程型，不挂资格条件） ---------- */
  'discipline|WJ-C-06': { deadline: { text: '处分期原则上一年，自处分决定作出之日起算', kind: 'relative', days: 365 } },
  'discipline|WJ-C-12': { keywords: K(['影响评优', '影响评奖', '表彰', '学生干部', '处分期']) },
  'appeal|SS-C-09': { deadline: { text: '送达处理或处分决定书之日起 10 日内', kind: 'relative', days: 10 } },
  'appeal|SS-C-10': { checklist: [{ item: '书面申诉书（姓名、院系、专业年级、联系方式、申诉请求与理由）', format: '纸质原件', channel: '校团委（申诉受理）' }] },
  'appeal|SS-C-11': { deadline: { text: '校团委收到申诉书之日起 5 个工作日内决定是否受理', kind: 'sla', days: 5 } },
  'appeal|SS-C-13': { deadline: { text: '接到书面申诉之日起 15 日内作出复查决定', kind: 'sla', days: 15 } },
  'dormitory|ZS-C-01': { checklist: [{ item: '登录学工系统提交申请', format: '线上表单', channel: 'xmuxg.xmu.edu.cn「入住、退宿及调宿申请」' }, { item: '物业手续办理', format: '线下办理', channel: '所在楼栋物业管理站' }] }
};

let touched = 0;
const missing = [];
for (const [key, patch] of Object.entries(PATCH)) {
  const [sid, cid] = key.split('|');
  const pack = map[sid] && map[sid].pack;
  if (!pack) { missing.push(key + '（无包）'); continue; }
  const cl = (pack.clauses || []).find((c) => c.clause_id === cid);
  if (!cl) { missing.push(key + '（无条款）'); continue; }
  if (patch.conditions) cl.conditions = patch.conditions;
  if (patch.checklist) cl.checklist = patch.checklist;
  if (patch.deadline) cl.deadline = patch.deadline;
  if (patch.keywords) cl.keywords = Array.from(new Set([...(cl.keywords || []), ...patch.keywords]));
  cl.source_of_structure = 'manual-review';
  touched += 1;
}
/* 没挂条件的条款也补一个空数组，前端遍历时不用判 undefined */
for (const sid of ['national-grant', 'relief-aid', 'student-loan', 'work-study', 'special-scholarship', 'discipline', 'appeal', 'dormitory']) {
  const pack = map[sid] && map[sid].pack;
  if (!pack) continue;
  for (const c of pack.clauses || []) {
    if (!Array.isArray(c.conditions)) c.conditions = [];
    if (!Array.isArray(c.exceptions)) c.exceptions = [];
    if (!Array.isArray(c.checklist)) c.checklist = [];
  }
  if (!/-struct$/.test(String(pack.version || ''))) pack.version = String(pack.version || '2026.12') + '-struct';
  /* 绑定记录的版本必须与包内 version 同步：
   * evaluate_conditions 会拿 args.version 与 pack.version 严格比对，
   * 只改包里不改外层 → VERSION_MISMATCH → 整个资格链退回 LLM 自由答（说「资料库尚缺原文」）。 */
  if (map[sid]) map[sid].version = pack.version;
  /* 一个条款下多条条件不能共用一个 cond_id：trace 里去重会吃掉第二条，
   * 排查时看不出到底是哪一项没过。统一按出现顺序补 -a/-b 后缀。 */
  for (const cl of pack.clauses || []) {
    (cl.conditions || []).forEach((c, i) => {
      const base = c.cond_id || (cl.clause_id + '-c');
      c.cond_id = base.replace(/-[a-z]$/, '') + '-' + String.fromCharCode(97 + i);
    });
  }
}

fs.writeFileSync(RULES, JSON.stringify(map));
fs.writeFileSync('/tmp/upload-rules-annot.json', JSON.stringify(map));
console.log('patched clauses:', touched, '| missing:', missing.length ? missing : 'none');
for (const sid of ['national-grant', 'relief-aid', 'student-loan', 'work-study', 'special-scholarship', 'discipline', 'appeal', 'dormitory']) {
  const p = map[sid].pack;
  const conds = p.clauses.reduce((n, c) => n + (c.conditions || []).length, 0);
  const dl = p.clauses.filter((c) => c.deadline).length;
  console.log(' ', sid, '| ver', p.version, '| 条件', conds, '| 时限', dl, '| 清单', p.clauses.filter((c) => (c.checklist || []).length).length);
}
