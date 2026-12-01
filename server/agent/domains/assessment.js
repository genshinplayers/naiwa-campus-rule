/* 综测 / 荣誉称号事项域：航院本科生综合素质测评细则暨学生表彰奖励评定办法（2025 版）。
 * 预检对象为第四条的不得参评情形 + 第十九条四项荣誉称号的硬性条件；加分细则与评审裁量项不做自动判定。
 *   target_award               excellent_triple 优秀三好学生 | triple 三好学生 | cadre 优秀学生干部 | excellent_graduate 优秀毕业生
 *   discipline_violation       true = 参评年度有违纪 / 网络不当言论 / 被通报批评（第四条 一、三、四 合并为一问）
 *   failed_required_courses    true = 必修 / 专业选修课有挂科未重修通过
 *   required_courses_passed    false = 应修课程（含往年重修）未全部合格
 *   academic_rank_percentile   课程 / 推免年级排名百分位
 *   pe_test_good               true = 上一学年体质健康测试良好及以上
 *   honor_award_count          校级以上荣誉称号获得次数
 *   national_or_school_scholarship  true = 获得过国家奖学金或校级奖学金
 *   cadre_tenure_years         担任学生干部年数
 */
import { extractRank, extractGrade, extractCollege, text as norm } from './common.js';

export const id = 'assessment';
export const serviceIds = ['comprehensive-assessment'];
export const keyword = /综测|综合素质测评|三好学生|优秀学生干部|优秀毕业生|荣誉称号|评奖评优/;
export const subjects = ['target_award', 'discipline_violation', 'failed_required_courses', 'required_courses_passed', 'academic_rank_percentile', 'pe_test_good', 'honor_award_count', 'national_or_school_scholarship', 'cadre_tenure_years'];
export const awardOptions = [
  { label: '优秀三好学生', value: 'excellent_triple' },
  { label: '三好学生', value: 'triple' },
  { label: '优秀学生干部', value: 'cadre' },
  { label: '优秀毕业生', value: 'excellent_graduate' }
];
export const clarification = '你想预检哪一项荣誉称号？各项排名与条件不同，请先选择一项。';

export const questions = {
  discipline_violation: { subject: 'discipline_violation', question: '参评年度内你有没有以下任一情况：违纪或纪律处分、在网络媒体发布/转发不当言论引发负面影响、被学校或学院通报批评？', options: [{ label: '都没有', value: false }, { label: '有其中一项', value: true }] },
  failed_required_courses: { subject: 'failed_required_courses', question: '必修课或专业选修课有没有挂科（未重修通过）？', options: [{ label: '没有挂科', value: false }, { label: '有挂科未重修通过', value: true }] },
  required_courses_passed: { subject: 'required_courses_passed', question: '应修课程（含往年应重修课程，全校性选修课不计）是否全部合格？', options: [{ label: '全部合格', value: true }, { label: '有未合格的', value: false }] },
  academic_rank_percentile: { subject: 'academic_rank_percentile', question: '你的课程成绩排名大约在同年级本专业前百分之几？', options: [{ label: '前 10%' }, { label: '前 30%' }, { label: '前 50%' }] },
  pe_test_good: { subject: 'pe_test_good', question: '上一学年体质健康测试成绩是什么等级？', options: [{ label: '良好及以上', value: true }, { label: '及格 / 不及格', value: false }] },
  honor_award_count: { subject: 'honor_award_count', question: '在校期间你获得过几次校级以上荣誉称号（优秀三好学生、三好学生、优秀学生干部、优秀共青团员等）？', options: [{ label: '0 次', value: 0 }, { label: '1 次', value: 1 }, { label: '2 次及以上', value: 2 }] },
  national_or_school_scholarship: { subject: 'national_or_school_scholarship', question: '你有没有获得过国家奖学金或校级奖学金？', options: [{ label: '获得过', value: true }, { label: '没有', value: false }] },
  cadre_tenure_years: { subject: 'cadre_tenure_years', question: '你担任学生干部多长时间了？', options: [{ label: '一年及以上', value: 1 }, { label: '不足一年', value: 0.5 }] }
};
export const options = Object.fromEntries(Object.values(questions).map((q) => [q.subject, q.options]));

const NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5 };

function target(text) {
  if (/优秀三好学生|优秀三好/.test(text)) return 'excellent_triple';
  if (/优秀毕业生/.test(text)) return 'excellent_graduate';
  if (/优秀学生干部|学生干部/.test(text)) return 'cadre';
  if (/三好学生/.test(text)) return 'triple';
  return undefined;
}

export function intent(message, previous, accountCollege) {
  const text = norm(message);
  const facts = Object.assign({ college: accountCollege || null }, (previous && previous.facts) || {});
  const college = extractCollege(text, accountCollege);
  if (college) facts.college = college;
  const grade = extractGrade(text);
  if (grade !== undefined) facts.grade_year = grade;
  const rank = extractRank(text);
  if (rank !== undefined) facts.academic_rank_percentile = rank;

  const t = target(text);
  if (t) facts.target_award = t;
  else if (facts.target_award === undefined) facts.target_award = null;

  if (/(?:没(?:有)?|无|未)(?:受过|被)?(?:任何)?(?:违纪|处分|违反纪律|不当言论|通报批评)|(?:没有|无)(?:违纪|处分|通报批评)/.test(text)) facts.discipline_violation = false;
  else if (/(?:有|受过|被)(?:违纪|处分|通报批评)|(?:发布|转发)(?:过)?不当言论|违纪/.test(text)) facts.discipline_violation = true;

  if (/(?:没(?:有)?|无)(?:任何)?(?:挂科|不及格)|(?:课程|科目)(?:全过|全部合格|全部通过)|0\s*门(?:挂科|不及格)/.test(text)) { facts.failed_required_courses = false; facts.required_courses_passed = true; }
  else if (/有挂科|挂过科|挂了|有不及格|有\d+\s*门(?:挂科|不及格)/.test(text)) { facts.failed_required_courses = true; facts.required_courses_passed = false; }

  if (/体测(?:成绩)?(?:良好|优秀|满分)|体质健康测试.{0,4}(?:良好|优秀)/.test(text)) facts.pe_test_good = true;
  else if (/体测(?:成绩)?(?:及格|合格|不及格|没过|未过|没通过)|体质健康测试.{0,4}(?:及格|不及格)/.test(text)) facts.pe_test_good = false;

  const honor = text.match(/(?:荣誉称号|优秀三好学生|三好学生|优秀学生干部|优秀共青团员)[^。]{0,12}?([一二两三四五]|\d)\s*次/) || text.match(/([一二两三四五]|\d)\s*次[^。]{0,10}?(?:校级以上)?(?:荣誉称号|优秀三好学生|三好学生|优秀学生干部|优秀共青团员)/);
  if (honor) facts.honor_award_count = Number(honor[1]) || NUM[honor[1]];

  if (/(?:没(?:有)?|未)(?:获得|拿过|得过)?(?:国家奖学金|国奖|校级奖学金|校奖)/.test(text)) facts.national_or_school_scholarship = false;
  else if (/(?:获得|拿过|得过|有)(?:过|了)?[^。；，]{0,15}?(?:国家奖学金|国奖|校级奖学金|校奖)/.test(text)) facts.national_or_school_scholarship = true;

  const tenure = text.match(/(?:担任|当)[^。]{0,10}?(?:学生干部|班长|团支书|部长|主席)[^。]{0,8}?(\d+(?:\.\d+)?)\s*年/);
  if (tenure) facts.cadre_tenure_years = Number(tenure[1]);
  else if (/(?:学生干部|班长|团支书|部长|主席)[^。]{0,6}(?:满|一|1|两|2)\s*年|一年以上/.test(text)) facts.cadre_tenure_years = 1;
  else if (/(?:担任|当)(?:过)?(?:班级|年级|校院)?(?:学生干部|班长|团支书|部长|主席)/.test(text) && facts.cadre_tenure_years === undefined) facts.cadre_tenure_years = null;

  if (!t && !keyword.test(text) && !previous) return null;
  return { serviceId: serviceIds[0], facts, batchYear: null, batchHalf: null, clarification: facts.target_award ? null : clarification };
}
