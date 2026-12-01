/* 规则包体检与版本差异。
 *
 * 为什么要在发布前做：现有 publish 只检查「rule_id/version 对得上、clauses 是数组」，
 * 条款级的问题一律放行——重复的 clause_id 会让后一条静默覆盖前一条，
 * 空的 text 会让这条永远检索不到也答不出，非法的 op 会让资格引擎跳过整个条件。
 * 这些包一旦发布，用户看到的是「这条规定查不到」，而日志里一切正常。
 *
 * 分两档：
 *   error  必须拦下，发布后功能一定不对
 *   warn   可以发，但要在评审记录里说明原因
 *
 * diff 用来看「这次改了什么」：版本号推进不等于内容变化，
 * 很多时候只是补了别名（keywords），也常常夹带了不该动的正文改动。
 */

const ALLOWED_OPS = new Set(['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in', 'not_in', 'exists', 'between']);
/* 条款编号在正文里被引用（[C-03]、R-09），格式乱了引用就对不上 */
const CLAUSE_ID = /^[A-Z]{1,3}-\d{1,3}$/;

export function validatePack(pack, { expectRuleId = '', expectVersion = '' } = {}) {
  const errors = [];
  const warns = [];
  const e = (code, message, where) => errors.push({ code, message, where: where || '' });
  const w = (code, message, where) => warns.push({ code, message, where: where || '' });

  if (!pack || typeof pack !== 'object') return { ok: false, errors: [{ code: 'NOT_OBJECT', message: '规则包不是对象' }], warns: [] };
  if (!pack.rule_id) e('NO_RULE_ID', '缺少 rule_id');
  if (!pack.version) e('NO_VERSION', '缺少 version');
  if (expectRuleId && pack.rule_id !== expectRuleId) e('RULE_ID_MISMATCH', 'rule_id 应为 ' + expectRuleId + '，实际 ' + pack.rule_id);
  if (expectVersion && String(pack.version) !== String(expectVersion)) e('VERSION_MISMATCH', 'version 应为 ' + expectVersion + '，实际 ' + pack.version);
  if (!Array.isArray(pack.clauses) || !pack.clauses.length) {
    e('NO_CLAUSES', 'clauses 为空或不是数组');
    return { ok: errors.length === 0, errors, warns };
  }

  const seen = new Map();
  pack.clauses.forEach((c, i) => {
    const where = c && c.clause_id ? c.clause_id : '第 ' + (i + 1) + ' 条';
    if (!c || typeof c !== 'object') { e('CLAUSE_NOT_OBJECT', '条款不是对象', where); return; }

    if (!c.clause_id) e('NO_CLAUSE_ID', '缺少 clause_id', where);
    else if (!CLAUSE_ID.test(c.clause_id)) w('ODD_CLAUSE_ID', 'clause_id 格式不像 C-03 / R-09：' + c.clause_id, where);

    if (c.clause_id) {
      if (seen.has(c.clause_id)) e('DUPLICATE_CLAUSE_ID', 'clause_id 重复（后者会覆盖前者）：' + c.clause_id, where);
      else seen.set(c.clause_id, i);
    }

    if (!c.text || !String(c.text).trim()) e('EMPTY_TEXT', '条款正文为空，检索与作答都拿不到内容', where);
    if (!c.article && !c.heading) w('NO_TITLE', '既没有 article 也没有 heading，标题前缀无法生成', where);

    const conds = c.conditions;
    if (conds !== undefined && !Array.isArray(conds)) e('CONDITIONS_NOT_ARRAY', 'conditions 不是数组', where);
    (Array.isArray(conds) ? conds : []).forEach((k, j) => {
      const cw = where + ' 条件 ' + (j + 1);
      if (!k || typeof k !== 'object') { e('CONDITION_NOT_OBJECT', '条件不是对象', cw); return; }
      if (!k.subject || typeof k.subject !== 'string') e('CONDITION_NO_SUBJECT', '条件缺少 subject', cw);
      else if (!/^[a-z][a-z0-9_]*$/i.test(k.subject)) w('CONDITION_ODD_SUBJECT', 'subject 不是稳定字段名（应如 grade_year）：' + k.subject, cw);
      if (!ALLOWED_OPS.has(k.op)) e('CONDITION_BAD_OP', 'op 不在允许集合：' + k.op, cw);
    });

    for (const key of ['exceptions', 'checklist']) {
      if (c[key] !== undefined && c[key] !== null && !Array.isArray(c[key])) e(key.toUpperCase() + '_NOT_ARRAY', key + ' 不是数组', where);
    }
    if (c.deadline && typeof c.deadline === 'object') {
      const anyValue = Object.values(c.deadline).some((v) => v && String(v).trim());
      if (!anyValue) w('EMPTY_DEADLINE', 'deadline 存在但内容全空', where);
    }
    if (c.keywords !== undefined) {
      if (!Array.isArray(c.keywords)) e('KEYWORDS_NOT_ARRAY', 'keywords 不是数组', where);
      else if (c.keywords.some((k) => !k || !String(k).trim())) w('EMPTY_KEYWORD', 'keywords 里有空串', where);
    }
  });

  return { ok: errors.length === 0, errors, warns };
}

/* 条款级差异：按 clause_id 对齐，只看影响行为的字段 */
const DIFF_FIELDS = ['article', 'heading', 'text', 'conditions', 'exceptions', 'checklist', 'deadline', 'keywords'];

function norm(v) {
  if (v === undefined || v === null || v === '') return '';
  return typeof v === 'string' ? v.trim() : JSON.stringify(v);
}

export function diffPack(oldPack, newPack) {
  const oldList = (oldPack && Array.isArray(oldPack.clauses)) ? oldPack.clauses : [];
  const newList = (newPack && Array.isArray(newPack.clauses)) ? newPack.clauses : [];
  const oldMap = new Map(oldList.map((c) => [c.clause_id || c.article, c]));
  const newMap = new Map(newList.map((c) => [c.clause_id || c.article, c]));

  const added = [];
  const removed = [];
  const changed = [];

  for (const id of newMap.keys()) if (!oldMap.has(id)) added.push(id);
  for (const id of oldMap.keys()) if (!newMap.has(id)) removed.push(id);

  for (const [id, nc] of newMap) {
    const oc = oldMap.get(id);
    if (!oc) continue;
    const fields = [];
    for (const f of DIFF_FIELDS) {
      if (norm(oc[f]) !== norm(nc[f])) fields.push(f);
    }
    if (fields.length) changed.push({ clause_id: id, fields, old: oc, new: nc });
  }

  return {
    from: oldPack ? { rule_id: oldPack.rule_id, version: oldPack.version } : null,
    to: newPack ? { rule_id: newPack.rule_id, version: newPack.version } : null,
    counts: { old: oldList.length, new: newList.length },
    added, removed, changed,
    /* 只改了 keywords / version_note 的，视为「仅检索别名调整」，评审时不必逐条核原文 */
    aliasOnly: changed.length > 0 && changed.every((c) => c.fields.length === 1 && c.fields[0] === 'keywords'),
    identical: !added.length && !removed.length && !changed.length
  };
}

/* 人可读摘要：给管理端和 CLI 共用 */
export function describeDiff(d) {
  if (!d) return '';
  if (d.identical) return '两个版本内容完全一致（版本号或说明可能有变）';
  const lines = [];
  lines.push('条款 ' + d.counts.old + ' → ' + d.counts.new);
  if (d.added.length) lines.push('新增 ' + d.added.length + '：' + d.added.join('、'));
  if (d.removed.length) lines.push('删除 ' + d.removed.length + '：' + d.removed.join('、'));
  if (d.changed.length) {
    lines.push('修改 ' + d.changed.length + '：' + d.changed.map((c) => c.clause_id + '(' + c.fields.join('/') + ')').join('、'));
    if (d.aliasOnly) lines.push('改动仅限检索别名（keywords），条款正文未变');
  }
  return lines.join('\n');
}
