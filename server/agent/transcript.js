/* 对话档案：只从「这一段对话」里取事实，不读账号级档案。
 * 来源是本系统自己在历史消息里写下的「本轮已记录：年级=大三；专业排名=前 35%；…」，
 * 好处：用户能看见的，和系统认为已确认的，永远是同一份；新建对话即归零。
 */
const YEAR = { 大一: 1, 大二: 2, 大三: 3, 大四: 4, 研一: 5, 研二: 6, 研三: 7 };

const LABEL_TO_SUBJECT = {
  学院: 'college',
  年级: 'grade_year',
  专业排名: 'academic_rank_percentile',
  不及格科目: 'failed_courses_count',
  困难认定: 'family_financial_hardship',
  其他奖学金: 'other_scholarship',
  突出表现证明: 'has_exceptional_evidence',
  转专业: 'is_transfer_student',
};

function normalize(subject, raw) {
  const v = String(raw || '').replace(/[（(][^）)]*[）)]/g, '').trim();
  if (!v) return undefined;
  if (subject === 'college') return v === '其他学院' ? undefined : v;
  if (subject === 'grade_year') {
    if (YEAR[v]) return YEAR[v];
    const n = Number((v.match(/\d/) || [])[0]);
    return Number.isFinite(n) && n >= 1 && n <= 7 ? n : undefined;
  }
  if (subject === 'academic_rank_percentile') {
    const n = Number(v.replace(/前|%|％|排名|名次|约|top/gi, ''));
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined;
  }
  if (subject === 'failed_courses_count') {
    if (/没有|无|没挂|全过/.test(v)) return 0;
    const n = Number((v.match(/\d+/) || [])[0]);
    return Number.isFinite(n) ? n : undefined;
  }
  if (subject === 'other_scholarship') {
    if (/没有|无/.test(v)) return 'none';
    if (/待核实|不确定/.test(v)) return undefined;
    return v;
  }
  if (subject === 'has_exceptional_evidence' || subject === 'family_financial_hardship' || subject === 'is_transfer_student') {
    if (/^(是|有|已|对|在)/.test(v)) return true;
    if (/^(否|没有|无|不|非)/.test(v)) return false;
    return undefined;
  }
  return v;
}

/* 从 assistant 消息里反解「本轮已记录」，后出现的覆盖先出现的（用户改口以后一次为准） */
export function factsFromMessages(messages = []) {
  const out = {};
  for (const m of messages) {
    if (!m || m.role !== 'assistant') continue;
    const text = String(m.content || '');
    const at = text.indexOf('本轮已记录：');
    if (at === -1) continue;
    const from = at + '本轮已记录：'.length;
    const stop = text.indexOf('（按刚才', from);
    const seg = text.slice(from, stop === -1 ? text.indexOf('\n', from) === -1 ? text.length : text.indexOf('\n', from) : stop);
    for (const part of seg.split('；')) {
      const hit = part.match(/^\s*([^=＝]+)\s*[=＝]\s*(.+?)\s*$/);
      if (!hit) continue;
      const subject = LABEL_TO_SUBJECT[hit[1].trim()];
      if (!subject) continue;
      const value = normalize(subject, hit[2]);
      if (value !== undefined) out[subject] = value;
    }
  }
  return out;
}

/* 本轮之前的历史事实：用于计算「这一轮新增了什么」，最后一条用户消息不算历史 */
export function factsBeforeTurn(messages = []) {
  const list = (messages || []).slice();
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i] && list[i].role === 'user') return factsFromMessages(list.slice(0, i));
  }
  return {};
}
