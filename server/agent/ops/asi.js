/* ASI：把一次失败翻译成「下一步该往哪改」，而不只是扣一分。
 *
 * 为什么必须是规则生成的：诊断会被下游拿去做自动改写（path-patch / 模板提案），
 * 一旦诊断本身不稳定，改写就会在两次运行之间漂移，回归门也就失去意义。
 * 模型只负责「按诊断改」，不负责「判断哪里坏了」。
 *
 * 三类诊断，对应三种修法，不能混：
 *   NO_RECALL  gold 一条都没进候选 → 查词（别名 / 查询降级），不是排序问题
 *   RANK_LOW   进了候选但排得靠后 → 查融合权重 / 旁路是否吃到，不是缺条款
 *   GAP_MISS   该判「无对应条款」却返回了条款 → 闸门阈值问题，不是检索问题
 */

const STOP = new Set([
  '的', '了', '是', '在', '和', '与', '或', '有', '没', '能', '可以', '要', '需要',
  '怎么', '什么', '哪些', '多少', '如何', '是否', '请问', '一下', '我们', '我', '你',
  '吗', '呢', '吧', '啊', '这', '那', '个', '条', '按', '照', '会', '被', '把', '为'
]);

/* 二元切分比整句匹配稳：中文没有空格，问句和条款的措辞几乎不会完全一样 */
function grams(text) {
  const s = String(text || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    if (!STOP.has(g)) out.add(g);
  }
  return out;
}

const keyOf = (c) => (c && (c.clause_id || c.article)) || '';

/* 一句话说清某条条款讲什么，用于诊断里指代，避免只给编号 */
function label(c) {
  const head = String((c && (c.heading || c.article)) || '').trim();
  return head ? head.slice(0, 18) : '未命名条款';
}

export function retrievalAsi({ question, gold = [], got = [], clauseMap = {}, verdict }) {
  const goldList = gold.filter(Boolean);
  if (!goldList.length) {
    return verdict === 'GAP_MISS'
      ? '这条问句本该判「没有对应条款」，却返回了 ' + got.slice(0, 3).join('、') + '。修法在闸门：该题的命中分已越过截断阈值，说明阈值对这个主题太松，不是检索召回错了。'
      : '';
  }

  const top = got.slice(0, 5);
  const hitIdx = top.findIndex((id) => goldList.includes(id));
  const goldText = goldList.map((id) => clauseMap[id]).filter(Boolean);
  const q = grams(question);
  const goldGrams = new Set();
  for (const c of goldText) {
    for (const g of grams([c.heading || '', c.text || ''].join(' '))) goldGrams.add(g);
  }
  const topText = top.map((id) => clauseMap[id]).filter(Boolean);
  const topGrams = new Set();
  for (const c of topText) for (const g of grams([c.heading || '', c.text || ''].join(' '))) topGrams.add(g);

  /* 问句里命中 gold、但没命中 top1 的词：这些词才是把正确答案拉出来的钥匙 */
  const keysInGoldOnly = [...q].filter((g) => goldGrams.has(g) && !topGrams.has(g)).slice(0, 4);

  if (hitIdx < 0) {
    const first = top[0];
    const firstClause = clauseMap[first];
    const base = 'gold ' + goldList.slice(0, 2).join('/') + '（' + label(goldText[0]) + '）一条都没进 top5，'
      + (first ? '首位是 ' + first + '（' + label(firstClause) + '）' : '候选为空') + '。';
    const why = keysInGoldOnly.length
      ? '问句里的「' + keysInGoldOnly.join('」「') + '」只在 gold 里出现、top1 没有，说明查询没把这几个词带进去。'
      : '问句与 gold 的措辞没有共同二元词，靠字面匹配召不回来。';
    const fix = keysInGoldOnly.length
      ? '修法在查询侧：给这几个词建别名（' + keysInGoldOnly.slice(0, 2).join(' / ') + ' → ' + goldList[0] + '），或把它们并进同一路查询，不要拆成旁支。'
      : '修法在别名或向量侧：这条只能靠语义召回，检查该 pack 的向量索引是否覆盖 ' + goldList[0] + '。';
    return base + why + fix;
  }

  if (hitIdx > 0) {
    const first = top[0];
    const firstClause = clauseMap[first];
    const extra = keysInGoldOnly.length
      ? '；「' + keysInGoldOnly.join('」「') + '」只出现在 gold 里'
      : '；两者与问句的字面重合度接近';
    return 'gold ' + goldList[0] + '（' + label(goldText[0]) + '）在第 ' + (hitIdx + 1) + ' 位，首位是 '
      + first + '（' + label(firstClause) + '）。差异不在召回而在排序：首条与问句的主题词重合更多' + extra
      + '。修法在融合侧——让 ' + goldList[0] + ' 也吃到别名路（目前大概率只有单通道命中，档位压不过双通道）。';
  }

  return '';
}

export function answerAsi({ issues = [], brief = {}, reply = '' }) {
  if (!issues.length) return '';
  const byCode = new Map();
  for (const it of issues) {
    if (!byCode.has(it.code)) byCode.set(it.code, []);
    byCode.get(it.code).push(it.message || '');
  }
  const parts = [];
  for (const [code, msgs] of byCode) {
    switch (code) {
      case 'NUMBER_NOT_IN_BRIEF':
        parts.push('回复里出现了 brief 没有的数字（' + msgs[0].replace(/^.*?：/, '') + '）。这不是措辞问题，是模型在做算术或回忆原文——提示词里应明确「除 brief 给的值外一个数字都不许写」。');
        break;
      case 'SCORE_MISSING':
        parts.push('brief 给了分值但回复没写出来。多数是因为回答先铺了三行背景，模型把结论挤掉了；修法在提示词开头加「先给数字，再解释」。');
        break;
      case 'SCORE_CHANGED':
        parts.push('模型用原文里其他奖级的分值替换了本次计算结果。这是危险的近义替换，修法必须点名「只用本次计算值」，不能只说「不要编数字」。');
        break;
      case 'CITATION_UNKNOWN':
        parts.push('引用了 brief 之外的条款编号。要么是模型顺手抄了别的题，要么是 brief 的 citations 漏了这条——先查 brief 再改提示词。');
        break;
      case 'ELIGIBILITY_CLAIM':
        parts.push('回复替用户下了资格判断。这类只能答规则本身，修法是在提示词里禁掉「你符合/不符合」的句式，并给出替代说法。');
        break;
      case 'SLOT_UNCLOSED':
        parts.push('有必答槽位没问到。检查 brief.next_question 是否为空——为空时模型无从问起，是数据缺失不是措辞问题。');
        break;
      case 'EMPTY_REPLY':
        parts.push('回复为空，先查模型可用性与超时，不要动提示词。');
        break;
      default:
        parts.push(code + '：' + (msgs[0] || ''));
    }
  }
  return parts.join(' ');
}

/* 把一批 per-case 诊断收成「先修哪些」。同一失败类型出现 3 次以上才值得动
 * 提示词；只出现 1 次的，多数是案例本身标注偏了。 */
export function summarizeAsi(cases = []) {
  const byVerdict = new Map();
  for (const c of cases) {
    if (!c.verdict || c.verdict === 'OK') continue;
    if (!byVerdict.has(c.verdict)) byVerdict.set(c.verdict, []);
    byVerdict.get(c.verdict).push(c);
  }
  const out = [];
  for (const [verdict, list] of byVerdict) {
    const perSvc = new Map();
    for (const c of list) perSvc.set(c.service_id, (perSvc.get(c.service_id) || 0) + 1);
    out.push({
      verdict,
      count: list.length,
      services: [...perSvc.entries()].sort((a, b) => b[1] - a[1]),
      actionable: list.length >= 3,
      sample: list.slice(0, 3).map((c) => ({ case_id: c.case_id, asi: c.asi }))
    });
  }
  return out.sort((a, b) => b.count - a.count);
}
