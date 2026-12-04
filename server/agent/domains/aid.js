/* 资助类四事项域：国家助学金 / 临时困难补助 / 国家助学贷款 / 勤工助学。
 *
 * 这四个包 2026.12 才入库，此前只有条款文本，服务页点「资格预检」永远走不到五态。
 * 2026-12-03 给条款补了 conditions（`tools/annotate-aid-conditions.mjs`），这里补事实抽取：
 *   degree_level             undergrad 本科（含预科、第二学士） | master 研究生
 *   family_financial_hardship true 已通过家庭经济困难认定
 *   emergency_event          true 在校期间发生突发变故 / 受灾
 *   grade_year               年级（燕宝等按年级限定，本域暂只用于追问回填）
 *
 * 只抽能问清楚、且原文写死判据的事实。国籍、守法、诚信、学有余力这类
 * 需要学院/银行审核的，留在材料清单里，不在这里猜——猜错会给出「不符合」的假结论。
 */
import { extractGrade, extractCollege, text as norm } from './common.js';

export const id = 'aid';
export const serviceIds = ['national-grant', 'relief-aid', 'student-loan', 'work-study', 'special-scholarship'];
export const keyword = /国家助学金|国助|急助金|临时困难(?:补助)?|困难补助|受灾|台风|助学贷款|贷款|勤工助学|勤工|管理助理|燕宝/;
export const subjects = ['target_award', 'degree_level', 'family_financial_hardship', 'emergency_event', 'grade_year', 'failed_courses_count'];
export const awardOptions = [
  { label: '国家助学金', value: 'national-grant' },
  { label: '临时困难补助', value: 'relief-aid' },
  { label: '国家助学贷款', value: 'student-loan' },
  { label: '勤工助学', value: 'work-study' },
  { label: '燕宝奖学金', value: 'special-scholarship' }
];

export const questions = {
  degree_level: { subject: 'degree_level', question: '你现在是本科生还是研究生？', options: [{ label: '本科生（含预科、第二学士学位）', value: 'undergrad' }, { label: '研究生', value: 'master' }] },
  family_financial_hardship: { subject: 'family_financial_hardship', question: '你有没有通过学校的家庭经济困难认定？', options: [{ label: '已通过困难认定', value: true }, { label: '没有通过 / 还没认定', value: false }, { label: '不清楚', value: null }] },
  grade_year: { subject: 'grade_year', question: '你现在大几？（燕宝奖学金要求大二及以上）', options: [{ label: '大一', value: 1 }, { label: '大二', value: 2 }, { label: '大三', value: 3 }, { label: '大四', value: 4 }] },
  failed_courses_count: { subject: 'failed_courses_count', question: '你到现在有没有挂过科（应修课程不合格）？', options: [{ label: '没有挂过科', value: 0 }, { label: '有挂过科', value: 1 }] },
  emergency_event: { subject: 'emergency_event', question: '在校期间，你或家里有没有遇到突发情况（家庭变故、意外受伤、重病、灾害等）？', options: [{ label: '有，属于突发情况', value: true }, { label: '没有', value: false }] }
};
export const options = Object.fromEntries(Object.values(questions).map((q) => [q.subject, q.options]));

function pickService(text, serviceId) {
  if (/国家助学金|国助/.test(text)) return 'national-grant';
  if (/急助金|临时困难补助|困难补助|受灾|台风|灾害/.test(text)) return 'relief-aid';
  if (/助学贷款|贷款/.test(text)) return 'student-loan';
  if (/勤工助学|勤工|管理助理/.test(text)) return 'work-study';
  if (/燕宝/.test(text)) return 'special-scholarship';
  return serviceIds.includes(serviceId) ? serviceId : '';
}

export function intent(message, serviceId, accountCollege, previous) {
  const text = norm(message);
  if (!text) return null;
  const sid = pickService(text, serviceId);
  if (!sid) return null;

  const prevFacts = (previous && previous.facts) || {};
  const facts = { college: accountCollege || null };

  if (/研究生|硕士|博士/.test(text)) facts.degree_level = 'master';
  else if (/本科|预科|第二学士|大[一二三四五六]/.test(text)) facts.degree_level = 'undergrad';

  if (/(?:没有|未|没)通过(?:家庭经济)?困难认定|未认定|不属于(?:家庭经济)?困难/.test(text)) facts.family_financial_hardship = false;
  else if (/通过(?:了)?(?:家庭经济)?困难认定|是困难生|家庭经济困难|家里(?:经济)?困难/.test(text)) facts.family_financial_hardship = true;

  if (/(?:没有|没遇到|无)(?:什么)?(?:突发|变故|受灾)/.test(text)) facts.emergency_event = false;
  else if (/突发|变故|受灾|台风|意外|重病|住院|火灾|家人去世/.test(text)) facts.emergency_event = true;

  if (/(?:没有|没|从未|不曾)挂(?:过)?科|无挂科|没(?:有)?不及格|全部(?:课程)?(?:都)?合格/.test(text)) facts.failed_courses_count = 0;
  else if (/挂(?:过)?科|有(?:课程)?不及格|补考/.test(text)) facts.failed_courses_count = 1;

  const grade = extractGrade(text);
  if (grade !== undefined) facts.grade_year = grade;
  const college = extractCollege(text, accountCollege);
  if (college) facts.college = college;

  /* 回答上一轮追问：优先按选项标签，其次认「是 / 不是」 */
  const next = previous && previous.next_question;
  const askSubject = next && next.subject;
  if (askSubject && askSubject !== 'college') {
    const opts = (questions[askSubject] && questions[askSubject].options) || [];
    const hit = opts.find((o) => {
      const label = String(o.label || '').normalize('NFKC');
      return label === text || (text.length >= 2 && (label.indexOf(text) >= 0 || text.indexOf(label.slice(0, 3)) >= 0));
    });
    if (hit) facts[askSubject] = hit.value;
    else if (/^(?:是|是的|对|符合)[。！!]*$/.test(text) && opts.length) facts[askSubject] = opts[0].value;
    else if (/^(?:不是|否|没有|不符合)[。！!]*$/.test(text) && opts.length) facts[askSubject] = opts[opts.length - 1].value;
  }

  const merged = Object.assign({}, prevFacts, facts, { target_award: sid });
  const engaged = /能(?:不能)?申请|可以申请|够不够|符不符合|符合吗|预检|帮我(?:看|核对)|我(?:想|要)申请/.test(text)
    || Object.keys(merged).length > 2;
  if (!engaged) return null;
  return { serviceId: sid, facts: merged, batchYear: null, batchHalf: null, clarification: null };
}
