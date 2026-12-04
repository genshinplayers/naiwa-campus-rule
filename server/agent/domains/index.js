/* 事项域注册表：每个域 = 服务集合 + 关键词 + 事实抽取 + 追问选项。
 * 新增事项只需在此注册；Router / Orchestrator / Tools 不再直接依赖奖学金域。
 */
import * as recommendation from './recommendation.js';
import * as assessment from './assessment.js';
import * as aid from './aid.js';

export const SCHOLARSHIP_SUBJECTS = ['grade_year', 'academic_rank_percentile', 'failed_courses_count', 'other_scholarship', 'is_transfer_student', 'has_exceptional_evidence', 'family_financial_hardship'];

export const SCHOLARSHIP_ASK_OPTIONS = {
  grade_year: [{ label: '大一', value: 1 }, { label: '大二', value: 2 }, { label: '大三', value: 3 }, { label: '大四', value: 4 }, { label: '大五及以上', value: 5 }, { label: '不清楚', value: null }],
  academic_rank_percentile: [{ label: '前 5%' }, { label: '前 10%' }, { label: '前 15%' }, { label: '前 20%' }, { label: '前 30%' }, { label: '前 50%' }],
  failed_courses_count: [
    { label: '没有挂科，没有不及格科目', value: 0 },
    { label: '有 1 门挂科', value: 1 },
    { label: '有 2 门及以上挂科', value: 2 },
    { label: '不清楚是否有挂科', value: null }
  ],
  other_scholarship: [
    { label: '没有其他奖学金', value: 'none' },
    { label: '已获得文庆、本栋或亚南三大奖', value: 'wenqing' },
    { label: '已获得其他校级奖学金', value: 'other' }
  ],
  has_exceptional_evidence: [
    { label: '我有突出表现证明', value: true },
    { label: '没有突出表现证明', value: false },
    { label: '不清楚是否有突出表现证明', value: null }
  ],
  family_financial_hardship: [
    { label: '已通过家庭经济困难认定', value: true },
    { label: '没有通过家庭经济困难认定', value: false },
    { label: '不清楚是否通过困难认定', value: null }
  ],
  is_transfer_student: [
    { label: '2026 年 7 月转专业', value: true },
    { label: '没有转专业', value: false },
    { label: '不清楚', value: null }
  ],
  college: [{ label: '我是航空航天学院本科生' }, { label: '其他学院' }]
};

export function buildDomains(NW) {
  /* 非奖学金域的追问文案注册进 NW.questions，供 engine-core.questionFor 读取 */
  /* 奖学金域已有的事实键（年级、排名）文案保持不变；新域只补充自己的事实键 */
  NW.questions = Object.assign({}, recommendation.questions, assessment.questions, aid.questions, NW.questions || {});
  return [
    {
      id: 'scholarship',
      serviceIds: Array.from(NW.scholarshipIds || []).concat(['scholarship']),
      keyword: /国家奖学金|国奖|国家励志奖学金|国励|励志奖学金|奖学金/,
      subjects: SCHOLARSHIP_SUBJECTS,
      options: SCHOLARSHIP_ASK_OPTIONS,
      awardOptions: [{ label: '国家奖学金', value: 'national' }, { label: '国家励志奖学金', value: 'inspirational' }],
      notice: '你同时提到了国家奖学金和国家励志奖学金，两项条件不同，需要先选择一项再做预检。',
      /* 问「两项奖学金能不能同时拿」是兼得规则，不是个人资格预检，别在这里拦成「先选一项」 */
      intent: (message, serviceId, college, previous) => {
        const t = String(message || '');
        if (/同时(拿|获得|申请|参评|兼得)|能不能同时|可以同时|兼得|冲突|互斥/.test(t) && /奖学金|奖项|国奖|国励/.test(t)) return null;
        return NW.scholarshipIntent(message, serviceId, college, previous);
      }
    },
    {
      id: recommendation.id, serviceIds: recommendation.serviceIds, keyword: recommendation.keyword, subjects: recommendation.subjects,
      questions: recommendation.questions, awardOptions: recommendation.awardOptions, notice: '需要先确认要预检的事项。',
      intent: (message, serviceId, college, previous) => recommendation.intent(message, previous, college)
    },
    {
      id: assessment.id, serviceIds: assessment.serviceIds, keyword: assessment.keyword, subjects: assessment.subjects,
      questions: assessment.questions, awardOptions: assessment.awardOptions, notice: '综测 / 荣誉称号有多项，各项条件不同，需要先选择一项再做预检。',
      intent: (message, serviceId, college, previous) => assessment.intent(message, previous, college)
    },
    {
      id: aid.id, serviceIds: aid.serviceIds, keyword: aid.keyword, subjects: aid.subjects,
      questions: aid.questions, awardOptions: aid.awardOptions, notice: '资助类有多项，条件与口径不同，需要先确认是哪一项。',
      intent: (message, serviceId, college, previous) => aid.intent(message, serviceId, college, previous)
    }
  ];
}
