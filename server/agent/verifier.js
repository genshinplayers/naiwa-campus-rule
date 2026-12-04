/* Verifier：回答前复核引用、版本、五态一致性、数值来源与越权表述。
 * 只返回 pass / issues，不改写答案；修复由主检（渲染器）完成一次，仍失败则转 manual_review。
 */
const normalize = (s) => String(s || '').replace(/\s+/g, '');
const OVERCLAIM = /保证|一定能|肯定能|必定|已获得(?:资格|审批)|审批通过|最终认定为/i;

export function verify({ reply, conclusion, citations, missingSubjects, exception_applied, verdict, pack, binding, allowedNumbers = [] }) {
  const checks = [];
  const issues = [];
  const add = (name, ok, message, code, severity = 'blocking', required_fix = '') => {
    checks.push({ name, ok });
    if (!ok) issues.push({ code, severity, message, required_fix });
  };

  /* 1. 引用可回查：每条 quote 必须能在已发布规则包对应条款原文中找到 */
  const byId = new Map((pack.clauses || []).map((c) => [c.clause_id, c]));
  const badCitation = (citations || []).find((c) => {
    const clause = byId.get(c.clause_id);
    return !clause || c.rule_id !== pack.rule_id || c.version !== pack.version || normalize(c.quote) !== normalize(clause.text);
  });
  /* 学院范围外时引擎有意不给出引用（规则不适用于该用户），此时无引用是合法的 */
  const outsideScope = verdict.scope_state === 'outside';
  add('CITATION_RESOLVABLE', outsideScope || (citations && citations.length > 0 && !badCitation),
    '引用为空或无法在已发布规则包原文中回查：' + (badCitation ? badCitation.clause_id : '无引用'), 'CITATION_UNRESOLVED', 'blocking', '重新从已发布规则包生成引用');

  /* 2. 版本为当前发布版本 */
  add('VERSION_CURRENT', Boolean(binding) && binding.pack.rule_id === pack.rule_id && binding.pack.version === pack.version,
    '规则版本不是当前发布绑定版本', 'VERSION_OUTDATED', 'blocking', '重新加载已发布绑定');

  /* 3. 五态一致性：UNKNOWN 不得折叠成 MATCH/MISMATCH；缺事实不得给 eligible */
  const states = (verdict.conditions || []).flatMap((c) => c.items.map((i) => i.state));
  const clauseStates = (verdict.conditions || []).map((c) => c.state);
  if (conclusion === 'eligible') {
    add('FIVE_STATE_CONSISTENT', (missingSubjects || []).length === 0 && !states.includes('MISMATCH') && !states.includes('UNKNOWN') && !clauseStates.includes('MANUAL') && verdict.conclusion === 'eligible',
      '结论为 eligible，但存在缺失事实 / 不符合 / 裁量项', 'FIVE_STATE_FOLDED', 'blocking', '改为 need_info / ineligible / manual_review');
  } else if (conclusion === 'need_info') {
    add('FIVE_STATE_CONSISTENT', (missingSubjects || []).length > 0 && /还需要确认|暂不确定/.test(reply),
      '结论为 need_info 但没有列出缺失事实或追问', 'MISSING_FACT_NOT_ASKED', 'blocking', '追问第一个缺失事实');
  } else if (conclusion === 'ineligible') {
    add('FIVE_STATE_CONSISTENT', states.includes('MISMATCH') || clauseStates.includes('MISMATCH'),
      '结论为 ineligible 但没有不符合项', 'FIVE_STATE_FOLDED', 'blocking', '重新按引擎结论渲染');
  } else {
    add('FIVE_STATE_CONSISTENT', conclusion === 'manual_review' && (clauseStates.includes('MANUAL') || verdict.scope_state === 'outside' || verdict.conclusion === 'manual_review'),
      '结论为 manual_review 但没有裁量/范围依据', 'FIVE_STATE_FOLDED', 'blocking', '列明需人工确认的条款');
  }
  if (exception_applied) add('EXCEPTION_GROUNDED', clauseStates.includes('EXCEPTION'), '声称适用例外但引擎未命中例外条款', 'EXCEPTION_UNGROUNDED', 'blocking', '删除例外表述');

  /* 4. 数值来源：金额 / 百分比 / 门数必须逐字出现在规则原文或用户事实中 */
  const source = [pack.title, JSON.stringify(pack.scope || ''), ...(pack.clauses || []).map((c) => c.article + c.heading + c.text + JSON.stringify(c.conditions || [])), ...allowedNumbers].join('\n');
  /* 只审我们自己写的话：引用的条款原文里出现「保证」「认定」是政策用语。
   * 不剔除会把原文用词当成奶蛙在打包票，勤工助学那条「保证学生不因参加勤工助学而影响学习」就误伤了。 */
  const body = String(reply).split('\n').filter((l) => !/执行记录/.test(l)).join('\n').split(/\n依据原文：/)[0];
  const critical = body.match(/\d+(?:\.\d+)?\s*(?:%|元|门|工时)/g) || [];
  const ungrounded = critical.filter((tok) => {
    const n = tok.match(/\d+(?:\.\d+)?/)[0];
    return !new RegExp('(?<![\\d.])' + n.replace('.', '\\.') + '(?![\\d])').test(source);
  });
  add('NUMBERS_GROUNDED', outsideScope || ungrounded.length === 0, '回答中的数值未在规则原文或用户事实中找到：' + ungrounded.join('、'), 'NUMBER_UNGROUNDED', 'blocking', '删除或改为原文数值');

  /* 5. 越权表述：预检不是最终认定 */
  add('NO_OVERCLAIM', !OVERCLAIM.test(body), '回答含越权表述（保证/审批通过/最终认定为）', 'OVERCLAIM', 'blocking', '改为预检措辞并附免责声明');

  return { ok: issues.filter((i) => i.severity === 'blocking').length === 0, checks, issues };
}
