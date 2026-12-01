/* 保研（推免）事项域：航院推免实施办法（2025.7）。
 * 只识别用户明示的事实；事实键与 rule-files/library/aero-graduate-recommendation-2025/2025.7 一一对应。
 *   grade_year                 年级（大三按下一学年预检，推免当年须为应届毕业生）
 *   has_unretaken_courses      true = 有应修未修 / 需要重修的课程（游泳课除外）
 *   cheating_record            true = 有考试作弊或剽窃记录
 *   discipline_record          none | below_demerit_removed | below_demerit_active | demerit_or_above
 *   post_grad_plan             none = 无出国留学或就业计划；has = 有
 *   academic_rank_percentile   专业排名百分位
 *   english_level              cet4_500 | cet6_425 | toefl_90 | gre_204 | ielts_6 | other_equivalent | none
 *   has_special_talent_certified  true = 已通过特殊学术专长认定（三名以上教授联名 + 学院审核）
 */
import { extractRank, extractGrade, extractCollege, text as norm } from './common.js';

export const id = 'recommendation';
export const serviceIds = ['graduate-recommendation'];
export const keyword = /保研|推免|推荐免试|免试攻读|免试研究生|推免资格/;
export const subjects = ['grade_year', 'has_unretaken_courses', 'cheating_record', 'discipline_record', 'post_grad_plan', 'academic_rank_percentile', 'english_level', 'has_special_talent_certified'];
export const awardOptions = [{ label: '推免资格预检', value: 'recommendation' }];

export const questions = {
  grade_year: { subject: 'grade_year', question: '你现在是几年级？（大三按下一学年预检）', options: [{ label: '大三', value: 3 }, { label: '大四 / 毕业班', value: 4 }, { label: '大二', value: 2 }, { label: '大一', value: 1 }] },
  has_unretaken_courses: { subject: 'has_unretaken_courses', question: '你目前有没有应当修读而未修读、需要重修的课程（游泳课除外）？', options: [{ label: '没有', value: false }, { label: '有', value: true }] },
  cheating_record: { subject: 'cheating_record', question: '你有没有考试作弊或剽窃他人学术成果的记录？', options: [{ label: '没有', value: false }, { label: '有', value: true }] },
  discipline_record: { subject: 'discipline_record', question: '你有没有受过纪律处分？', options: [{ label: '没有受过处分', value: 'none' }, { label: '警告 / 严重警告，已解除', value: 'below_demerit_removed' }, { label: '警告 / 严重警告，未解除', value: 'below_demerit_active' }, { label: '记过及以上', value: 'demerit_or_above' }] },
  post_grad_plan: { subject: 'post_grad_plan', question: '你本科毕业后有没有出国留学或就业的计划？', options: [{ label: '没有，计划国内读研', value: 'none' }, { label: '有出国或就业计划', value: 'has' }] },
  academic_rank_percentile: { subject: 'academic_rank_percentile', question: '你的专业排名大约在前百分之几？', options: [{ label: '前 10%' }, { label: '前 30%' }, { label: '前 50%' }, { label: '前 70%' }] },
  english_level: { subject: 'english_level', question: '你的外语水平属于哪一档？', options: [{ label: '六级 425 以上', value: 'cet6_425' }, { label: '四级 500 以上', value: 'cet4_500' }, { label: '托福 90 以上', value: 'toefl_90' }, { label: '雅思 6.0 以上', value: 'ielts_6' }, { label: 'GRE 204 以上', value: 'gre_204' }, { label: '其他语种等同证明', value: 'other_equivalent' }, { label: '都没达到', value: 'none' }] },
  has_special_talent_certified: { subject: 'has_special_talent_certified', question: '你是否已通过特殊学术专长认定（三名以上本专业教授联名推荐并经学院审核）？', options: [{ label: '已通过', value: true }, { label: '没有', value: false }] }
};

export const options = Object.fromEntries(Object.values(questions).map((q) => [q.subject, q.options]));

const NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4 };

function english(text) {
  const cet6 = text.match(/六级[^\d]{0,8}(\d{3})/);
  if (cet6) return Number(cet6[1]) >= 425 ? 'cet6_425' : 'none';
  const cet4 = text.match(/四级[^\d]{0,8}(\d{3})/);
  if (cet4) return Number(cet4[1]) >= 500 ? 'cet4_500' : 'none';
  const ielts = text.match(/雅思[^\d]{0,6}(\d(?:\.\d)?)/);
  if (ielts) return Number(ielts[1]) >= 6 ? 'ielts_6' : 'none';
  const toefl = text.match(/托福[^\d]{0,6}(\d{2,3})/);
  if (toefl) return Number(toefl[1]) >= 90 ? 'toefl_90' : 'none';
  const gre = text.match(/GRE[^\d]{0,6}(\d{3})/i);
  if (gre) return Number(gre[1]) >= 204 ? 'gre_204' : 'none';
  if (/(?:没|未)(?:有)?(?:过|达到|达线|通过)(?:四级|六级|外语)|(?:四级|六级)(?:没|未)(?:过|达线|通过)|外语(?:没|不)(?:达标|过)/.test(text)) return 'none';
  if (/其他语种|小语种|日语|德语|法语|俄语.{0,6}(?:等同|证明)/.test(text)) return 'other_equivalent';
  return undefined;
}

export function intent(message, previous, accountCollege) {
  const raw = norm(message);
  const text = raw;
  const facts = Object.assign({ college: accountCollege || null }, (previous && previous.facts) || {});
  let touched = false;

  const college = extractCollege(text, accountCollege);
  if (college) facts.college = college;
  const grade = extractGrade(text);
  if (grade !== undefined) { facts.grade_year = grade; touched = true; }
  const rank = extractRank(text);
  if (rank !== undefined) { facts.academic_rank_percentile = rank; touched = true; }

  if (/重修(?:通过|过了)|重修.{0,3}已通过/.test(text)) facts.has_unretaken_courses = false;
  else if (/(?:没(?:有)?|无)(?:任何)?(?:挂科|不及格|需要重修|应修未修)|(?:课程|科目)(?:全过|全部合格|全部通过)|0\s*门(?:挂科|不及格)/.test(text)) facts.has_unretaken_courses = false;
  else if (/有挂科|挂过科|挂了|有不及格|需要重修|应修未修|有\d+\s*门(?:挂科|不及格)/.test(text)) facts.has_unretaken_courses = true;
  else if (facts.has_unretaken_courses === undefined) facts.has_unretaken_courses = null;

  if (/(?:没(?:有)?|无|从未)(?:考试)?作弊|没有剽窃|无剽窃|无学术不端|没有学术不端/.test(text)) facts.cheating_record = false;
  else if (/(?:有|曾|做过)(?:考试)?作弊|剽窃|学术不端/.test(text)) facts.cheating_record = true;
  else if (facts.cheating_record === undefined) facts.cheating_record = null;

  if (/记过|记大过|留校察看|开除学籍/.test(text)) facts.discipline_record = 'demerit_or_above';
  else if (/(?:警告|严重警告)(?:.{0,8})(?:已解除|解除)/.test(text)) facts.discipline_record = 'below_demerit_removed';
  else if (/警告|严重警告/.test(text)) facts.discipline_record = 'below_demerit_active';
  else if (/(?:没(?:有)?|无|未)(?:受过|受到|被)?(?:任何)?(?:纪律)?处分|无处分记录|没有处分/.test(text)) facts.discipline_record = 'none';
  else if (facts.discipline_record === undefined) facts.discipline_record = null;

  if (/(?:打算|计划|要|想|准备)(?:出国|留学|就业|工作)|出国留学|毕业后(?:直接)?(?:工作|就业)/.test(text)) facts.post_grad_plan = 'has';
  else if (/(?:不|没(?:有)?|无)(?:打算|计划)?(?:出国|留学|就业|工作)|国内(?:读研|深造)|继续读研|读研/.test(text)) facts.post_grad_plan = 'none';
  else if (facts.post_grad_plan === undefined) facts.post_grad_plan = null;

  const eng = english(text);
  if (eng !== undefined) { facts.english_level = eng; touched = true; }
  else if (facts.english_level === undefined) facts.english_level = null;

  if (/(?:有|已)(?:三名|3\s*名)?(?:以上)?(?:本专业)?教授(?:联名)?推荐|(?:已|已通过|通过)(?:了)?特殊(?:学术)?专长.{0,4}(?:认定|审核)|已通过.{0,8}认定/.test(text)) facts.has_special_talent_certified = true;
  else if (/(?:没(?:有)?|无)(?:教授推荐|特殊专长|特殊学术专长)/.test(text)) facts.has_special_talent_certified = false;
  else if (facts.has_special_talent_certified === undefined) facts.has_special_talent_certified = null;

  /* 没有任何新事实且本句也没提到保研（只是在回答别的问题）时，视为无意图 */
  if (!touched && !keyword.test(text) && !previous) return null;
  facts.target_award = 'recommendation';
  return { serviceId: serviceIds[0], facts, batchYear: null, batchHalf: null };
}
