/* 裸答案解析：把「是 / 否 / 没有 / 大三 / 前 15%」这类简短回答映射成事实值。
 * 设计原则：
 *   1) 先按选项原文精确命中（「没有其他奖学金」只会属于 other_scholarship），零歧义；
 *   2) 再认数字类（年级、排名、挂科门数），这类 token 自身就带类型，不存在歧义；
 *   3) 纯极性词（是/否/没有）**按引擎的问序逐个消费**：第 1 个词答第 1 个待问项、
 *      第 2 个词答第 2 个待问项——这正是用户一行回「是 没有 否」时的本意。
 *      没有待问项顺序（既无 pending 也无 queue）时一律不猜，避免凭空造事实。
 *   4) 遇到无法识别的 token 立即停止，剩余词不猜；已有明确值的项目不覆盖。
 * 问句一律是肯定式（「你目前有不及格科目吗？」），所以「是」= 该事实成立。
 */

const norm = (s) => String(s || '').normalize('NFKC').replace(/[\s,，。.;；、!！?？]+/g, '');
const SPLIT = /[\s,，。.;；、]+/;

const UNCERTAIN = /^(不清楚|不知道|不确定|忘了|记不清|没印象|再看看|待定)/;
const NEGATIVE = /^(没有|没|不是|无|未|否|不|没得|没有过)/;
const POSITIVE = /^(是|是的|对|对的|嗯|有|要|可以|好|通过的|过了|算)/;

/* 各事实的「是 / 否」对应值；不在表内的事实只接受选项命中或数字 */
export const POLARITY_VALUES = {
  college: { yes: 'AERO', no: '其他学院' },          /* yes 由调用方替换成规则包适用学院 */
  failed_courses_count: { yes: 1, no: 0 },
  other_scholarship: { yes: 'other', no: 'none' },
  has_exceptional_evidence: { yes: true, no: false },
  family_financial_hardship: { yes: true, no: false },
  is_transfer_student: { yes: true, no: false },
  has_resit_record: { yes: true, no: false },
  has_disciplinary_record: { yes: true, no: false },
  has_cheating_record: { yes: true, no: false },
  has_specialty_approval: { yes: true, no: false },
  plans_overseas: { yes: true, no: false },
  has_cet_result: { yes: true, no: false },
  holds_office_over_one_year: { yes: true, no: false },
  has_honors_twice: { yes: true, no: false },
  physical_test_good: { yes: true, no: false }
};

/* 是否像一句「回答」而不是一个新问题 */
export function looksLikeAnswer(text) {
  /* 切词必须用原文：norm 会把空格抹掉，「是 没有 否」变成一个连写词后只能靠前缀侥幸匹配 */
  const tokens = String(text || '').trim().split(SPLIT).filter(Boolean);
  if (!tokens.length || tokens.length > 6) return false;
  if (norm(tokens.join('')).length > 40) return false;
  return tokens.every((token) => {
    const n = norm(token);
    return UNCERTAIN.test(n) || NEGATIVE.test(n) || POSITIVE.test(n) ||
      /^(大[一二三四五六1-6])/.test(n) || /^(前?\d+(\.\d+)?%?)$/.test(n) ||
      /^(其他学院|航空航天学院)$/.test(n);
  });
}

export function numberFor(subject, token) {
  const t = norm(token);
  if (subject === 'grade_year') {
    /* 「34级」= 3、4 级连写（顿号/逗号丢失）；取第一个数字，避免整词被当未识别跳过 */
    const m = /^(?:我是|我|现在|目前是|读|为|大)?([一二三四五六1-6])(?:[、,，/和]?\s*[一二三四五六1-6](?:级|年级))?(?:年级|年|级)?$/.exec(t);
    if (!m) return undefined;
    return Number(m[1]) || '一二三四五六'.indexOf(m[1]) + 1;
  }
  if (subject === 'academic_rank_percentile') {
    const m = /^前?(\d+(?:\.\d+)?)%?$/.exec(t);
    if (m && Number(m[1]) <= 100) return Number(m[1]);
    return undefined;
  }
  if (subject === 'failed_courses_count') {
    const m = /^(\d{1,2})门?$/.exec(t);
    if (m) return Number(m[1]);
    if (/^没有挂科$|^无挂科$|^没挂科$/.test(t)) return 0;
    return undefined;
  }
  if (/^(cet4|cet6|english)/.test(subject) || /score$/.test(subject)) {
    const m = /^(\d{2,3})$/.exec(t);
    if (m) return Number(m[1]);
  }
  return undefined;
}

/**
 * @param text   用户本轮消息
 * @param pending { subject } —— 上一轮 ask_user 正在问的那一项（永远排第 1 位）
 * @param queue  [subject] —— 引擎本轮其余待补项，按问序排列（多词回答按此顺序消费）
 * @param options domain.options：{ subject: [{ label, value }] }
 * @param known  已有事实，已有值的项不再覆盖
 * @param scopeCollege 规则包适用学院，用于 college 的「是」
 * @returns {{ facts: object, answers: [{subject, value, via, token}], unparsed: [token] }}
 */
export function resolveAnswer(text, { pending = null, queue = [], options = {}, known = {}, scopeCollege = '航空航天学院' } = {}) {
  const items = String(text || '').normalize('NFKC').split(SPLIT).map((t) => t.trim()).filter(Boolean).map((t) => ({ t, n: norm(t), used: false }));
  const facts = {}; const answers = []; const unparsed = [];
  const take = (subject, value, via, token) => {
    if (value === undefined || subject in facts) return false;
    if (known[subject] !== undefined && known[subject] !== null) return false;
    facts[subject] = value; answers.push({ subject, value, via, token }); return true;
  };

  /* 选项没写 value 时（如排名档、学院）从 label 推断，推不出就不认领，留给数字 / 极性步骤 */
  const labelValue = (subject, raw) => {
    const o = typeof raw === 'string' ? { label: raw } : (raw || {});
    if (o.value !== undefined) return o.value;
    const num = numberFor(subject, o.label);
    if (num !== undefined) return num;
    const label = norm(o.label);
    if (subject === 'college') return /其他学院|非航空航天/.test(label) ? '其他学院' : (/航空航天|本科/.test(label) ? 'AERO' : undefined);
    return undefined;
  };

  /* 1) 逐词比对追问选项原文：最可靠，先全部扫一遍 */
  for (const item of items) {
    if (item.used) continue;
    for (const [subject, opt] of Object.entries(options)) {
      const opts = Array.isArray(opt) ? opt : (opt && Array.isArray(opt.options) ? opt.options : []);
      const hit = opts.find((o) => {
        const label = norm(typeof o === 'string' ? o : (o && o.label));
        return label.length >= 3 && !/^(不清楚|不知道|不确定)$/.test(label) && (item.n === label || item.n.includes(label));
      });
      if (!hit) continue;
      const value = labelValue(subject, hit);
      if (value === undefined) continue;
      if (take(subject, value, 'label', item.t)) item.used = true;
      break;
    }
  }

  /* 2) 数字 / 年级 / 排名：token 自带类型，不存在错配 */
  for (const item of items) {
    if (item.used) continue;
    const candidates = [pending && pending.subject, 'grade_year', 'academic_rank_percentile', 'failed_courses_count'].filter(Boolean);
    for (const subject of candidates) {
      const v = numberFor(subject, item.t);
      if (v !== undefined && take(subject, v, 'number', item.t)) { item.used = true; break; }
    }
  }

  /* 3) 极性词按引擎问序逐个消费：pending 第 1，其余按 queue */
  const order = [pending && pending.subject].concat(queue || []).filter((x, i, a) => x && a.indexOf(x) === i);
  const slots = order.filter((subject) => POLARITY_VALUES[subject]);
  let slot = 0;
  for (const item of items) {
    if (item.used) continue;
    const pol = UNCERTAIN.test(item.n) ? 'uncertain' : NEGATIVE.test(item.n) ? 'no' : POSITIVE.test(item.n) ? 'yes' : null;
    if (!pol) { unparsed.push(item.t); continue; }
    while (slot < slots.length && (slots[slot] in facts)) slot++;   /* 已被选项 / 数字认领，跳下一项 */
    if (slot >= slots.length) { unparsed.push(item.t); continue; }
    const subject = slots[slot++];
    const map = POLARITY_VALUES[subject];
    take(subject, pol === 'uncertain' ? null : pol === 'no' ? map.no : map.yes, 'polarity', item.t);
    item.used = true;
  }
  if (facts.college === 'AERO') facts.college = scopeCollege;
  return { facts, answers, unparsed };
}


/* 把本轮解析结果写成给用户看的一句话——按问序消费必须回显，方便他一眼发现错配 */
export function describeAnswers(answers, options = {}, scopeCollege = '航空航天学院') {
  const CN = {
    college: '学院', grade_year: '年级', academic_rank_percentile: '专业排名', failed_courses_count: '不及格科目',
    family_financial_hardship: '困难认定', other_scholarship: '其他奖学金', has_exceptional_evidence: '突出表现证明',
    is_transfer_student: '转专业', has_resit_record: '重修记录', has_disciplinary_record: '纪律处分', has_cheating_record: '作弊记录',
    physical_test_good: '体测良好', holds_office_over_one_year: '任职满一年', has_honors_twice: '两次荣誉', plans_overseas: '出国计划', has_cet_result: '外语成绩'
  };
  const cnLabel = (subject) => CN[subject] || subject;
  const valueText = (a) => {
    if (a.value === null || a.value === undefined) return '待核实';
    /* 学院写成院名而不是「是」：用户要能核对，也便于从对话里还原已确认事实 */
    if (a.subject === 'college') return a.value === scopeCollege || a.value === 'AERO' ? scopeCollege : '其他学院';
    if (a.subject === 'grade_year') return '大' + ['', '一', '二', '三', '四', '五', '六'][a.value];
    if (a.subject === 'academic_rank_percentile') return '前 ' + a.value + '%';
    if (a.subject === 'failed_courses_count') return a.value === 0 ? '没有' : a.value + ' 门';
    if (a.subject === 'other_scholarship') return a.value === 'none' ? '没有' : '有';
    if (a.value === true) return '是';
    if (a.value === false) return '否';
    return String(a.value);
  };
  return answers.map((a) => cnLabel(a.subject) + '=' + valueText(a)).join('；');
}
