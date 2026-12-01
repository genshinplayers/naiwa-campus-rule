/* 生成 P2 两个规则包：保研（航院推免实施办法 2025.7）与综测（航院综测细则暨表彰办法 2025 版）。
 * 条款原文来自官方 PDF（OCR / 官网附件文本），只做结构化，不改写原文。
 * 用法：node tools/build-p2-packs.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lib = path.join(root, 'rule-files/library');

const base = (o) => Object.assign({ schema_version: '1.0', status: 'active', conflicts: [], alternatives: [] }, o);

/* ---------- 保研：厦门大学航空航天学院推免工作实施办法（2025 年 7 月修订） ---------- */
const recommend = base({
  rule_id: 'aero-graduate-recommendation-2025',
  title: '厦门大学航空航天学院推荐优秀应届本科毕业生免试攻读研究生工作实施办法（2025 年 7 月修订）',
  matter_type: 'recommendation',
  issuer: '厦门大学航空航天学院',
  version: '2025.7',
  effective_from: '2025-07-01',
  effective_to: '2027-08-31',
  scope: { college: '航空航天学院', batch_year: null, batch: '2025—2027 年推免工作' },
  source: { file: 'assets/data/aero-recommend-2025.pdf', url: '', note: '官方 PDF 为扫描件，条款经 OCR 后人工校正明显识别错误' },
  extraction_notes: '由 AI 从官方 PDF 抽取并结构化；条款序号与原文一致，数值以原文为准。',
  clauses: [
    {
      clause_id: 'R-01', article: '第八条 1', heading: '应届毕业生且无应修未修课程',
      text: '所有参加推免的学生应具备以下条件：1. 拥护中国共产党的领导，遵纪守法、德智体美劳全面发展、身心健康、学习成绩良好的应届本科毕业生，在参加推免当年（截止为推免工作报名时）没有应当修读而未修读、需要重修的课程（游泳课除外）。',
      conditions: [
        { cond_id: 'R-01-a', subject: 'grade_year', label: '推免当年须为应届本科毕业生（大三按下一学年预检）', op: 'gte', value: 3 },
        { cond_id: 'R-01-b', subject: 'has_unretaken_courses', label: '没有应修未修、需要重修的课程', op: 'eq', value: false }
      ],
      exceptions: [], checklist: [], deadline: null
    },
    {
      clause_id: 'R-02', article: '第八条 2', heading: '无作弊记录与纪律处分',
      text: '2. 无任何考试作弊、剽窃他人学术成果记录。受过学校记过纪律处分以下（不含记过处分）的学生，推免工作开始（日期以学校发文为准，下同）前处分已解除的，不受原处分的影响。',
      conditions: [
        { cond_id: 'R-02-a', subject: 'cheating_record', label: '无考试作弊、剽窃他人学术成果记录', op: 'eq', value: false },
        { cond_id: 'R-02-b', subject: 'discipline_record', label: '无记过及以上处分（记过以下处分须在推免工作开始前已解除）', op: 'in', value: ['none', 'below_demerit_removed'] }
      ],
      exceptions: [], checklist: [], deadline: null
    },
    {
      clause_id: 'R-03', article: '第八条 5', heading: '毕业后无出国留学或就业计划',
      text: '5. 本科毕业后无出国留学或参加就业的计划。',
      conditions: [{ cond_id: 'R-03-a', subject: 'post_grad_plan', label: '本科毕业后无出国留学或参加就业的计划', op: 'eq', value: 'none' }],
      exceptions: [], checklist: [], deadline: null
    },
    {
      clause_id: 'R-04', article: '第九条', heading: '学业成绩专业排名',
      text: '学业成绩的具体要求：专业排名为前 50%。',
      conditions: [{ cond_id: 'R-04-a', subject: 'academic_rank_percentile', label: '专业排名前 50%', op: 'lte', value: 50, unit: '%' }],
      exceptions: [{
        exception_id: 'R-04-ex1',
        when: [
          { subject: 'has_special_talent_certified', op: 'eq', value: true },
          { subject: 'academic_rank_percentile', op: 'lte', value: 70 }
        ],
        then: '已通过特殊学术专长认定（三名以上本专业教授联名推荐并经学院专家审核），不受综合排名限制，学业成绩专业排名可放宽至前 70% [第十一条]'
      }],
      checklist: [{ item: '三名以上本专业教授联名推荐信及科研成果、论文、竞赛证明（特殊专长通道）', format: '教授签字推荐信 + 成果原件', channel: '提交学院专家审核小组审核并公开答辩', only_on_exception: true, required: true }], deadline: null
    },
    {
      clause_id: 'R-05', article: '第九条', heading: '外语水平',
      text: '外语水平的具体要求：全国大学英语四级（含网考）成绩>500 分，或六级（含网考）成绩>425 分，或 TOEFL（IBT）成绩>90 分（两年有效），或 GRE 成绩>204 分（五年有效），或雅思（学术类）>6.0 分（两年有效）。第一外语为其它语种的，需提供等同全国大学外语四、六级考试的成绩证明。外语成绩证明应于推免当年 8 月 31 日前获得。',
      conditions: [{
        cond_id: 'R-05-a', subject: 'english_level', label: '外语水平达标（四级>500 / 六级>425 / 托福>90 / GRE>204 / 雅思>6.0）', op: 'in',
        value: ['cet4_500', 'cet6_425', 'toefl_90', 'gre_204', 'ielts_6', 'other_equivalent']
      }],
      exceptions: [{
        exception_id: 'R-05-ex1',
        when: [{ subject: 'has_special_talent_certified', op: 'eq', value: true }],
        then: '已通过特殊学术专长认定，不受外语水平限制 [第十一条]'
      }],
      checklist: [{ item: '外语成绩证明（须在推免当年 8 月 31 日前获得）', format: '成绩单原件或官方成绩截图', channel: '按学院推免通知提交', required: true }],
      deadline: { window: '推免当年 8 月 31 日前', place: '学院推免工作小组（以当年通知为准）', note: '外语成绩证明、科研成果与竞赛获奖均以 8 月 31 日为截止' }
    },
    {
      clause_id: 'R-06', article: '第十一条', heading: '特殊学术专长通道',
      text: '对有特殊学术专长或具有突出的培养潜质而未达到本办法第九条规定的推免条件者，如满足以下条件之一，并由三名以上本专业教授联名推荐（需提供教授推荐信）的，学院结合学科特点，成立专家审核小组，对申请推免资格学生的科研创新成果、论文、竞赛获奖奖项及内容进行审核鉴定……通过认定后学生可以不受综合排名和外语水平限制，学业成绩专业排名可放宽至前 70%。',
      conditions: [], exceptions: [], checklist: [], deadline: null
    },
    {
      clause_id: 'R-07', article: '第十二条', heading: '重修成绩计分',
      text: '第十二条 在涉及成绩排名计算时，重修通过的成绩按 60 分（百分制）计算。',
      conditions: [], exceptions: [], checklist: [], deadline: null
    },
    {
      clause_id: 'R-08', article: '第十三条、第十五条', heading: '综合排名成绩构成',
      text: '学院推免综合成绩（百分制）由学业成绩（82%）和考核成绩（18%）组成，即综合排名成绩=学业成绩×82%+考核成绩×18%。……考核成绩（满分 100 分）由科研成果（20%）、学业竞赛（60%）、本科期间综合表现（20%）组成。',
      conditions: [], exceptions: [], checklist: [], deadline: null
    },
    {
      clause_id: 'R-09', article: '第十七条 2', heading: '学业竞赛个人基准分',
      text: '根据竞赛等级（以学院年度公示为准），分别认定团队个人分数。国际/全国赛：一等奖 5 分、二等奖 4 分、三等奖 3 分；区域/省赛：一等奖 3 分、二等奖 2 分、三等奖 1 分。……单项竞赛中的各级别赛事获奖（如国家级、省级、校级），不累计加分，取最高级别加分计算。',
      conditions: [], exceptions: [], checklist: [], deadline: null
    },
    {
      clause_id: 'R-10', article: '第十四条', heading: '学业成绩依据',
      text: '推免成绩以教学秘书出具并公示 3 天以上的入学以来主修专业 8 个学期的成绩为准。',
      conditions: [], exceptions: [], checklist: [], deadline: null
    },
    {
      clause_id: 'R-11', article: '第二十三条', heading: '推免诚信承诺书',
      text: '申请参加推免的学生应与学院签订推免诚信承诺书并履行相关承诺。',
      conditions: [], exceptions: [],
      checklist: [{ item: '推免诚信承诺书', format: '签字原件', channel: '与学院签订', required: true }], deadline: null
    }
  ]
});

/* ---------- 综测：航院本科生综合素质测评细则暨学生表彰奖励评定办法（2025 版） ---------- */
const A = (id, article, heading, text, extra = {}) => Object.assign({ clause_id: id, article, heading, text, conditions: [], exceptions: [], checklist: [], deadline: null }, extra);
const assessment = base({
  rule_id: 'aero-comprehensive-assessment-2025',
  title: '厦门大学航空航天学院本科生综合素质测评细则暨学生表彰奖励评定办法（2025 版）',
  matter_type: 'assessment',
  issuer: '厦门大学航空航天学院',
  version: '2025',
  effective_from: '2025-10-09',
  effective_to: '',
  scope: { college: '航空航天学院', batch_year: null, batch: '2025—2026 学年起评优' },
  source: { file: '', url: 'https://aerospace.xmu.edu.cn/info/2763/64594.htm', note: '2026 年评优工作通知附件 4《…（2025 版）》，官网 PDF 文本' },
  extraction_notes: '由 AI 从官网附件文本抽取并结构化；条款序号与原文一致。第四条（五）政治思想分与各加分细则为评审裁量项，不作自动判定。',
  clauses: [
    A('A-01', '第四条', '不得参评当年度奖学金或荣誉称号的情形',
      '第四条 参评年度内有下列情况之一者，不得参评当年度奖学金或荣誉称号：（一）违反学院或学校纪律规定，或触犯《厦门大学学生违纪处分规定（2024 年修订）》相关规定；（二）必修课或专业选修课有挂科者（未重修通过）；（三）在校园网等网络媒体发布或转发不当言论，引发负面影响者；（四）受学校或学院通报批评 1 次以上（含 1 次）者；（五）政治思想素质与纪律意识总分未达到 2 分以上者。',
      { conditions: [
        { cond_id: 'A-01-a', subject: 'discipline_violation', label: '参评年度无违纪、无网络不当言论、未被通报批评', op: 'eq', value: false },
        { cond_id: 'A-01-b', subject: 'failed_required_courses', label: '必修课或专业选修课无挂科（未重修通过）', op: 'eq', value: false }
      ] }),
    A('A-02', '第五条', '通报批评三次以上取消在学期间资格',
      '第五条 受学院通报批评 3 次以上（含 3 次）者，取消在学期间评奖评优资格。', { conditions: [] }),
    A('A-03', '第十九条', '荣誉称号参评前置条件：应修课程全部合格',
      '第十九条 凡参评“优秀毕业生”、“优秀三好学生”、“三好学生”、“优秀学生干部”的本科生除了应具备《厦门大学学生表彰奖励暂行规定》中第十一条的要求外，应修课程（包括往年应当重修的课程，全校性选修课不计在内）全部合格，还应具备以下评选条件：',
      { conditions: [{ cond_id: 'A-03-a', subject: 'required_courses_passed', label: '应修课程（含往年应重修课程，全校性选修课不计）全部合格', op: 'eq', value: true }] }),
    A('A-04', '第十九条（一）', '优秀毕业生',
      '（一）优秀毕业生 1.学习成绩优良，推免年级排名（以教学秘书提供的排名为依据）应居于同年级本专业前 30%；2.在校期间获得“优秀共产党员”、“优秀三好学生”、“三好学生”、“优秀学生干部”、“优秀共青团员”、“优秀团总支书记”或“优秀团支部书记”等校级以上荣誉称号两次及以上。或者获得上述校级以上荣誉称号一次，且获得国家奖学金或校级奖学金一次及以上；',
      { applies_to: 'excellent_graduate', conditions: [
        { cond_id: 'A-04-a', subject: 'academic_rank_percentile', label: '推免年级排名前 30%', op: 'lte', value: 30, unit: '%', applies_to: 'excellent_graduate' },
        { cond_id: 'A-04-b', subject: 'honor_award_count', label: '校级以上荣誉称号两次及以上（或一次 + 国家/校级奖学金一次）', op: 'gte', value: 2, applies_to: 'excellent_graduate' }
      ], exceptions: [{ exception_id: 'A-04-ex1', when: [
        { subject: 'honor_award_count', op: 'gte', value: 1, applies_to: 'excellent_graduate' },
        { subject: 'national_or_school_scholarship', op: 'eq', value: true, applies_to: 'excellent_graduate' }
      ], then: '校级以上荣誉称号一次，且获得国家奖学金或校级奖学金一次及以上，同样满足条件' }] }),
    A('A-05', '第十九条（二）', '优秀三好学生',
      '（二）优秀三好学生 1.学习成绩优秀，课程成绩排名应居于同年级本专业前 10%；2.在学习、生活和各项活动中起表率作用，表现突出，有健康的身体、良好的卫生习惯及较强的心理素质。3.体质健康测试成绩达到良好及以上，方有资格申请综合性奖项，体质健康测试评审成绩以上一学年的测试成绩为准。',
      { applies_to: 'excellent_triple', conditions: [
        { cond_id: 'A-05-a', subject: 'academic_rank_percentile', label: '课程成绩排名前 10%', op: 'lte', value: 10, unit: '%', applies_to: 'excellent_triple' },
        { cond_id: 'A-05-b', subject: 'pe_test_good', label: '上一学年体质健康测试良好及以上', op: 'eq', value: true, applies_to: 'excellent_triple' }
      ] }),
    A('A-06', '第十九条（三）', '三好学生',
      '（三）三好学生 1.学习成绩优良，课程成绩排名应居于同年级本专业前 30%；2.在学习、生活和各项活动中表现优秀，有健康的身体、良好的卫生习惯及较强的心理素质。3.体质健康测试成绩达到良好及以上，方有资格申请综合性奖项，体质健康测试评审成绩以上一学年的测试成绩为准。',
      { applies_to: 'triple', conditions: [
        { cond_id: 'A-06-a', subject: 'academic_rank_percentile', label: '课程成绩排名前 30%', op: 'lte', value: 30, unit: '%', applies_to: 'triple' },
        { cond_id: 'A-06-b', subject: 'pe_test_good', label: '上一学年体质健康测试良好及以上', op: 'eq', value: true, applies_to: 'triple' }
      ] }),
    A('A-07', '第十九条（四）', '优秀学生干部',
      '（四）优秀学生干部 1.学习成绩良好，课程成绩排名应居于同年级本专业前 50%；2.担任学生干部一年以上，工作积极主动，认真负责，有较强的责任心和奉献精神，在同学中有较高威信，工作取得一定成绩。',
      { applies_to: 'cadre', conditions: [
        { cond_id: 'A-07-a', subject: 'academic_rank_percentile', label: '课程成绩排名前 50%', op: 'lte', value: 50, unit: '%', applies_to: 'cadre' },
        { cond_id: 'A-07-b', subject: 'cadre_tenure_years', label: '担任学生干部一年以上', op: 'gte', value: 1, applies_to: 'cadre', unit: '年' }
      ] }),
    A('A-08', '第十八条', '荣誉称号不得兼得',
      '第十八条 “优秀三好学生”、“三好学生”、“优秀学生干部”在同一学年度评优工作中不能同时兼得，校级“优秀三好学生”、“三好学生”、“优秀学生干部”在同一学年度评优工作中与院级荣誉称号不能同时兼得。'),
    A('A-09', '第二十条', '评选依据',
      '第二十条 “优秀三好学生”、“三好学生”根据前三个学期的综测排名作为评选依据；“优秀毕业生”为在学期间综测成绩的累加。“优秀学生干部”由符合条件的学生干部提交申请，以综测中社会工作单项得分排名作为评选依据。'),
    A('A-10', '第二十一条', '评选比例',
      '第二十一条 各项荣誉称号的评选比例为：（一）优秀毕业生：可参评学生数的 10%；（二）优秀三好学生：可参评学生数的 2%；（三）三好学生：可参评学生数的 8%；（四）优秀学生干部：可参评学生数的 2%。'),
    A('A-11', '第六条、第七条', '综测计分构成',
      '第六条 ……本办法从学业成绩和综合表现两部分对学生进行评定，按百分制计分。……第七条 学业成绩（总 70 分）学业成绩=过去一学年平均绩点成绩/4.0×70（绩点满分为 4.0）。注：平均绩点=∑[各科绩点×各科学分]/∑各科学分。……第八条 综合表现（加分上限为 30 分）'),
    A('A-12', '第二十六条', '弄虚作假',
      '第二十六条 对参评学生要严格要求，宁缺毋滥：（一）在评奖评优过程中，凡发现弄虚作假者，取消评奖评优资格，视情节给予纪律处分，并不得参加下一学年度的评奖评优。')
  ]
});

function writePack(pack, sourceMd) {
  const dir = path.join(lib, pack.rule_id, pack.version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rule_pack.json'), JSON.stringify(pack, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'source.md'), sourceMd);
  console.log('写入', path.relative(root, dir), '条款', pack.clauses.length);
}

/* 原文文本只在本机生成；服务器上没有 /tmp 原件时跳过写入，只做索引登记（source.md 随部署同步） */
const ocrFile = '/tmp/recommend-ocr.txt', zcFile = '/tmp/zongce.txt';
if (fs.existsSync(ocrFile) && fs.existsSync(zcFile)) {
  writePack(recommend, '# 来源\n\n- 文件：assets/data/aero-recommend-2025.pdf（厦门大学航空航天学院，2025 年 7 月修订，扫描件）\n- 获取方式：OCR（chi_sim），明显识别错误已在 rule_pack.json 引文中人工校正\n\n---\n\n' + fs.readFileSync(ocrFile, 'utf8').replace(/\r/g, ''));
  writePack(assessment, '# 来源\n\n- 页面：https://aerospace.xmu.edu.cn/info/2763/64594.htm（关于组织开展 2026 年评优工作的通知，2026-07-30）\n- 附件：厦门大学航空航天学院本科生综合素质测评细则暨学生表彰奖励评定办法（2025 版）.pdf\n- 文本：官网 PDF 文本层，按页分隔\n\n---\n\n' + fs.readFileSync(zcFile, 'utf8'));
} else {
  for (const pack of [recommend, assessment]) if (!fs.existsSync(path.join(lib, pack.rule_id, pack.version, 'rule_pack.json'))) throw new Error('缺少规则包：' + pack.rule_id);
  console.log('未找到 /tmp 原件，跳过写入规则包，仅登记索引');
}

/* ---------- 登记到规则索引与服务目录（幂等；不改动其他条目） ---------- */
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return fb; } };
const rulesFile = path.join(root, 'rules/index.json');
const servicesFile = path.join(root, 'services/index.json');
const rules = readJson(rulesFile, { updated_at: '', rules: [] });
for (const pack of [recommend, assessment]) {
  const entry = {
    rule_id: pack.rule_id, title: pack.title, version: pack.version, status: 'active', matter_type: pack.matter_type,
    clause_count: pack.clauses.length, path: 'rule-files/library/' + pack.rule_id + '/' + pack.version + '/rule_pack.json',
    skill_path: '', source: 'rule-files/library/' + pack.rule_id + '/' + pack.version + '/source.md'
  };
  const i = rules.rules.findIndex((r) => r.rule_id === pack.rule_id && r.version === pack.version);
  if (i >= 0) rules.rules[i] = entry; else rules.rules.push(entry);
}
rules.updated_at = new Date().toISOString();
fs.writeFileSync(rulesFile, JSON.stringify(rules, null, 2) + '\n');

const services = readJson(servicesFile, { services: [] });
const patchService = (id, patch) => {
  const s = services.services.find((x) => x.id === id);
  if (!s) throw new Error('服务不存在：' + id);
  Object.assign(s, patch);
};
patchService('graduate-recommendation', {
  status: 'active', audience: '航空航天学院本科生 · 2025—2027 年推免',
  summary: '按航院推免实施办法核对年级、课程、处分、排名、外语与毕业后计划，并说明综合成绩构成。',
  keywords: ['保研', '推免', '推荐免试', '推免资格', '学业竞赛', '竞赛库', '支教团'],
  rule_refs: [{ rule_id: recommend.rule_id, version: recommend.version }],
  prompt: { title: '推免资格：我够条件吗？', sub: '核对课程、处分、排名、外语与计划' }
});
patchService('comprehensive-assessment', {
  status: 'active', audience: '航空航天学院本科生 · 2025 版综测细则',
  summary: '按航院综测细则核对不得参评情形，并预检优秀三好学生、三好学生、优秀学生干部、优秀毕业生的硬性条件。',
  scope: { level: 'college', college: '航空航天学院', cohort: '在校本科生' },
  keywords: ['综测', '综合素质测评', '三好学生', '优秀学生干部', '优秀毕业生', '荣誉称号', '加分', '测评'],
  rule_refs: [{ rule_id: assessment.rule_id, version: assessment.version }],
  prompt: { title: '荣誉称号：我够条件吗？', sub: '核对不得参评情形、排名、体测与干部年限' }
});
fs.writeFileSync(servicesFile, JSON.stringify(services, null, 2) + '\n');
console.log('索引已登记：', recommend.rule_id, assessment.rule_id, '；服务 graduate-recommendation / comprehensive-assessment → active');
