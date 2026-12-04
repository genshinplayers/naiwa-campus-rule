/* 真实规则包：2026 年下半年国家奖学金 / 国家励志奖学金 */
(function () {
  var NW = window.NW = window.NW || {};

  NW.pack = {
    schema_version: '1.0',
    rule_id: 'xmu-national-scholarship-2026',
    title: '2026 年下半年国家奖学金、国家励志奖学金',
    matter_type: 'scholarship',
    issuer: '厦门大学航空航天学院团委',
    doc_no: '2026-09-19 通知',
    version: '2026.2',
    effective_from: '2026-09-19',
    effective_to: '2027-09-30',
    status: 'active',
    scope: { college: '航空航天学院', batch_year: 2026, batch: '2026 年下半年' },
    source: { file: 'rules/library/xmu-national-scholarship-2026/2026.2/source.docx', sha256: 'notice' },
    clauses: [
      {
        clause_id: 'C-02', article: '二、评审对象', heading: '评审对象',
        text: '本科生国家奖学金的奖励对象为在校二年级以上（含二年级）的本科学生中特别优秀的学生，奖励标准为每人每年10000元；国家励志奖学金的奖励对象为在校二年级以上（含二年级）的本科学生中品学兼优的家庭经济困难学生，奖励标准为每人每年6000元。',
        conditions: [
          { cond_id: 'C-02-a', subject: 'grade_year', label: '二年级及以上', op: 'gte', value: 2, unit: '年级', source: 'user', applies_to: 'both' }
        ],
        exceptions: [], checklist: [], deadline: null
      },
      {
        clause_id: 'C-03', article: '四、注意事项 2–3', heading: '国家奖学金排名', applies_to: 'national',
        text: '国家奖学金申请者成绩排名应位于同年级本专业前10%，有突出表现者可适当放宽至30%（具体要求可见附件1）\n上学年学业成绩排名超出前10%，但位于前30%的国家奖学金候选人还需提交在道德风尚、学术研究、学科竞赛、创新发明、社会实践、社会工作、体育竞赛、文艺比赛等某一方面表现特别优秀的详细证明材料。学术类或发明类证明材料需通过专家鉴定，并且所有证明材料需经过学院审查，学院需对学生提供的证明材料出具审查通过证明，确认学生提供材料真实有效，并加盖学院公章；',
        conditions: [
          { cond_id: 'C-03-a', subject: 'academic_rank_percentile', label: '成绩排名前 10%', op: 'lte', value: 10, unit: '%', source: 'user', applies_to: 'national' }
        ],
        exceptions: [
          {
            exception_id: 'C-03-ex1',
            when: [
              { subject: 'academic_rank_percentile', op: 'lte', value: 30 },
              { subject: 'has_exceptional_evidence', op: 'eq', value: true }
            ],
            then: '排名超过前 10% 且在前 30% 以内，须按放宽条款提交经学院核验的证明'
          }
        ],
        checklist: [{ item: '突出表现的详细证明材料及学院审查通过证明', format: '学院审查并加盖公章；学术或发明类还需专家鉴定', channel: '申请学生交学院审查', only_on_exception: true, required: true }],
        deadline: null
      },
      {
        clause_id: 'C-04', article: '四、注意事项 2', heading: '国家励志奖学金排名', applies_to: 'inspirational',
        text: '国家励志奖学金申请者成绩排名应位于同年级本专业前50%。',
        conditions: [
          { cond_id: 'C-04-a', subject: 'academic_rank_percentile', label: '成绩排名前 50%', op: 'lte', value: 50, unit: '%', source: 'user', applies_to: 'inspirational' }
        ],
        exceptions: [], checklist: [], deadline: null
      },
      {
        clause_id: 'C-05', article: '四、注意事项 2', heading: '课程合格',
        text: '国家奖学金、国家励志奖学金申请者在校期间应修课程含往年应当重修的课程和全校性校选课全部合格（不包含辅修）。',
        conditions: [
          { cond_id: 'C-05-a', subject: 'failed_courses_count', label: '应修课程全部合格', op: 'eq', value: 0, unit: '门', source: 'user', applies_to: 'both' }
        ],
        exceptions: [], checklist: [], deadline: null
      },
      {
        clause_id: 'C-06', article: '四、注意事项 5', heading: '家庭经济困难认定', applies_to: 'inspirational',
        text: '申请国家励志奖学金的同学需提前通过2026-2027学年的家庭经济困难认定；',
        conditions: [
          { cond_id: 'C-06-a', subject: 'family_financial_hardship', label: '已通过家庭经济困难认定', op: 'eq', value: true, unit: '', source: 'user', applies_to: 'inspirational' }
        ],
        exceptions: [], checklist: [{ item: '确认已通过 2026–2027 学年家庭经济困难认定', format: '前置条件', channel: '申请学生核对认定结果', required: true }], deadline: null
      },
      {
        clause_id: 'C-07', article: '四、注意事项 6–7', heading: '兼得限制',
        text: '但国家奖学金和国家励志奖学金不能同时兼得；\n7、国家奖学金、国家励志奖学金与除文庆、本栋、亚南三大奖之外的校级奖学金在同一学年内不能同时兼得；',
        conditions: [
          { cond_id: 'C-07-a', subject: 'other_scholarship', label: '无冲突奖学金', op: 'in', value: ['none', 'wenqing', 'bendong', 'yanan'], unit: '', source: 'user', applies_to: 'both' }
        ],
        exceptions: [], checklist: [], deadline: null
      },
      {
        clause_id: 'C-08', article: '四、注意事项 1', heading: '转专业',
        text: '2026年7月份转专业的同学应回转专业前的所在单位参评；',
        conditions: [],
        exceptions: [], checklist: [], deadline: null
      },
      {
        clause_id: 'C-09', article: '三、工作进度', heading: '材料与时限',
        text: '9月19日-9月22日，分团总支组织各系各班级同学申请\n9月22日下午20:00之前各班负责人汇总各班级民主评议表、申请表、汇总表等各项材料（请仔细查看材料提交要求）并提交给系团总支负责人，由学术部进行统一审核。',
        conditions: [], exceptions: [],
        checklist: [
          { item: '班级民主评议表（附件 7）', format: '纸质 1 份', channel: '班长填写，班级负责人汇总交系团总支', required: true },
          { item: '国家奖学金申请审批表（附件 8）', format: '电子版及纸质 2 份，纸质正反面打印', channel: '申请学生交班级负责人', applies_to: 'national', required: true },
          { item: '国家励志奖学金申请表（附件 10）', format: '纸质 1 份', channel: '申请学生交班级负责人', applies_to: 'inspirational', required: true },
          { item: '国家奖学金初审名单汇总表（附件 11）', format: '电子版', channel: '班级负责人提交系团总支负责人', applies_to: 'national', required: true },
          { item: '国家励志奖学金初审名单汇总表（附件 12）', format: '电子版', channel: '班级负责人提交系团总支负责人', applies_to: 'inspirational', required: true },
          { item: '成绩单（推优版本）', format: '纸质 1 份，可在学生活动中心学生事务办理大厅打印', channel: '申请学生交班级负责人', required: true }
        ],
        deadline: {
          opens_at: '2026-09-19T00:00:00+08:00',
          closes_at: '2026-09-22T20:00:00+08:00',
          window: '2026-09-19 至 2026-09-22 20:00',
          place: '各系团总支 / 学术部',
          note: '2026 年 7 月转专业同学在原班级参评，并按通知向学术部另发一份电子材料'
        }
      }
    ],
    conflicts: [],
    alternatives: [
      { rule_id: 'xmu-college-scholarship-2026', title: '院级 / 优秀学生奖学金', reason: '排名要求通常更宽，可先走院级通道' }
    ]
  };

  NW.defaultFacts = {
    target_award: 'national',
    grade_year: null,
    academic_rank_percentile: null,
    failed_courses_count: null,
    other_scholarship: null,
    is_transfer_student: null,
    has_exceptional_evidence: null,
    family_financial_hardship: null
  };

  NW.questions = {
    grade_year: {
      question: '你现在是本科几年级？',
      options: [
        { label: '大一', value: 1 },
        { label: '大二', value: 2 },
        { label: '大三', value: 3 },
        { label: '大四', value: 4 }
      ]
    },
    academic_rank_percentile: { question: '请补充同年级本专业的学业排名百分比（例如前 15%）。', options: [] },
    other_scholarship: { question: '同一学年是否已获得其他奖学金？请说明名称，或回答「没有其他奖学金」。', options: [] },
    has_exceptional_evidence: {
      subject: 'has_exceptional_evidence',
      question: '你排名在前 10%–30% 之间，是否有突出表现证明（道德风尚、学术、竞赛、发明、社会实践、社会工作、体育、文艺等）？',
      options: [
        { label: '有，且能提供学院审查证明', value: true },
        { label: '没有', value: false },
        { label: '不清楚', value: null }
      ]
    },
    is_transfer_student: { question: '你是否在本批次通知所指时间转专业？', options: [] },
    failed_courses_count: {
      subject: 'failed_courses_count',
      question: '你目前有不及格科目吗（含应重修课程）？',
      options: [
        { label: '没有', value: 0 },
        { label: '有 1 门', value: 1 },
        { label: '有 2 门及以上', value: 2 },
        { label: '不清楚', value: null }
      ]
    },
    family_financial_hardship: {
      subject: 'family_financial_hardship',
      question: '你是否已通过 2026—2027 学年家庭经济困难认定？',
      options: [
        { label: '已通过', value: true },
        { label: '未通过 / 没有', value: false },
        { label: '不清楚', value: null }
      ]
    }
  };

  var complete = {
    target_award: 'national', college: '航空航天学院', grade_year: 3, academic_rank_percentile: 8,
    failed_courses_count: 0, other_scholarship: 'none', is_transfer_student: false
  };
  NW.cases = [
    { id: 'case-1', name: '国奖 · 排名 8% · 课程全过', facts: { target_award: 'national', grade_year: 3, academic_rank_percentile: 8, failed_courses_count: 0, other_scholarship: 'none', is_transfer_student: false, has_exceptional_evidence: null, family_financial_hardship: null }, expected: 'eligible' },
    { id: 'case-2', name: '国奖 · 排名 15% · 无证明', facts: { target_award: 'national', grade_year: 3, academic_rank_percentile: 15, failed_courses_count: 0, other_scholarship: 'none', is_transfer_student: false, has_exceptional_evidence: false, family_financial_hardship: null }, expected: 'ineligible' },
    { id: 'case-3', name: '国奖 · 排名 15% · 未填证明', facts: { target_award: 'national', grade_year: 3, academic_rank_percentile: 15, failed_courses_count: 0, other_scholarship: 'none', is_transfer_student: false, has_exceptional_evidence: null, family_financial_hardship: null }, expected: 'need_info' },
    { id: 'case-4', name: '励志 · 排名 40% · 困难认定', facts: { target_award: 'inspirational', grade_year: 3, academic_rank_percentile: 40, failed_courses_count: 0, other_scholarship: 'none', is_transfer_student: false, has_exceptional_evidence: null, family_financial_hardship: true }, expected: 'eligible' },
    { id: 'case-5', name: '国奖 · 15% · 例外证明', facts: Object.assign({}, complete, { academic_rank_percentile: 15, has_exceptional_evidence: true }), expected: 'eligible', expectedException: true },
    { id: 'case-6', name: '国奖 · 排名缺失', facts: Object.assign({}, complete, { academic_rank_percentile: null }), expected: 'need_info' },
    { id: 'case-7', name: '国奖 · 外院', facts: Object.assign({}, complete, { college: '管理学院' }), expected: 'manual_review' },
    { id: 'case-8', name: '国励 · 缺少困难认定', facts: Object.assign({}, complete, { target_award: 'inspirational', family_financial_hardship: false }), expected: 'ineligible' },
    { id: 'case-9', name: '国励 · 50% 边界', facts: Object.assign({}, complete, { target_award: 'inspirational', academic_rank_percentile: 50, family_financial_hardship: true }), expected: 'eligible' },
    { id: 'case-10', name: '国奖 · 大一', facts: Object.assign({}, complete, { grade_year: 1 }), expected: 'ineligible' },
    { id: 'case-11', name: '国奖 · 30% 边界 · 有证明', facts: Object.assign({}, complete, { academic_rank_percentile: 30, has_exceptional_evidence: true }), expected: 'eligible', expectedException: true },
    { id: 'case-12', name: '国奖 · 超出例外上限', facts: Object.assign({}, complete, { academic_rank_percentile: 30.1, has_exceptional_evidence: true }), expected: 'ineligible' }
  ];
})();
