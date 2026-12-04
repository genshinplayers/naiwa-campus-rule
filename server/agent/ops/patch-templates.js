/* 路径修补模板：把「让模型写代码」换成「让模型填参数，代码由我们写」。
 *
 * 为什么要有这层：免费模型写 JS 的实测成绩是 5 次 0 成功——它能指对文件和位置，
 * 但一动手就把语句写成文案、写伪代码、抄错原文。继续加大提示词工程是徒劳的，
 * 真正的解法是把「生成代码」这件事从模型手里拿走：模板是我们写死并测过的，
 * 模型只负责判断「这条反馈属于哪类毛病」以及填几个关键词。
 *
 * 硬约束：
 *   1. 每个模板必须有一个文件里唯一的锚点字符串，找不到或有歧义就不生成补丁；
 *   2. 参数只收短词（中文/字母/数字，1-6 字，最多 6 个），拼进代码前做转义；
 *   3. 生成的补丁仍然要过语法探针、复核、回归门——模板不等于免检。
 */

export const TEMPLATES = [
  {
    name: 'boost_clause',
    file: 'rule-lookup.js',
    describe: '问某类问题时，把含指定词的条款排到最前。治「答非所问 / 关键条款没被优先引用」（如问团队奖项，却只列了个人档位表）。',
    params: {
      when: '触发词表：问句里出现其中任意一个词才生效（2-4 个短词）',
      prefer: '条款匹配词表：条款标题或正文含其中任意一个词就优先（2-4 个短词）'
    },
    anchor: '  let clauses = topClauses(pack, query, 5);',
    build(p) {
      const when = cleanWords(p.when);
      const prefer = cleanWords(p.prefer);
      if (!when.length || !prefer.length) return null;
      const code = [
        '  /* auto-patch：' + when.join('/') + ' 类问句优先引用含 ' + prefer.join('/') + ' 的条款（路径自修生成） */',
        '  if (new RegExp(' + jsStr(when.join('|')) + ').test(String(ctx.text))) {',
        '    const at = clauses.findIndex((c) => new RegExp(' + jsStr(prefer.join('|')) + ').test(String(c.heading || \'\') + String(c.text || \'\')));',
        '    if (at > 0) clauses = [clauses[at]].concat(clauses.slice(0, at), clauses.slice(at + 1));',
        '  }'
      ].join('\n');
      return code;
    }
  },
  {
    name: 'add_query_hint',
    file: 'rule-lookup.js',
    describe: '问句里带了某类说法时必须补检索词，否则召不回分值表。治「库里有这条却答不出来」。',
    params: {
      when: '触发词表：问句含其中任意一个词就补词（2-4 个短词）',
      hints: '要补进检索的词（1-4 个短词，必须是规则原文里真有的说法）'
    },
    anchor: '  let clauses = topClauses(pack, query, 5);',
    build(p) {
      const when = cleanWords(p.when);
      const hints = cleanWords(p.hints);
      if (!when.length || !hints.length) return null;
      const code = [
        '  /* auto-patch：' + when.join('/') + ' 类问句补检索词 ' + hints.join('/') + '（路径自修生成） */',
        '  if (new RegExp(' + jsStr(when.join('|')) + ').test(String(ctx.text))) {',
        '    clauses = topClauses(pack, query + \' \' + ' + jsStr(hints.join(' ')) + ', 5);',
        '  }'
      ].join('\n');
      return code;
    }
  }
];

function cleanWords(v) {
  /* 模型给词的方式很随意：数组、单串、"团队,分摊"、带顿号或斜杠。
     先统一拆成碎片再过滤，别让它因为一个顿号就整条白干。 */
  const arr = Array.isArray(v) ? v : (v ? [v] : []);
  const flat = [];
  arr.forEach((x) => String(x || '').split(/[，,、/|\s]+/).forEach((y) => { if (y) flat.push(y); }));
  return flat
    .map((x) => String(x || '').trim())
    .filter((x) => x && x.length <= 6 && /^[\u4e00-\u9fa5a-zA-Z0-9]+$/.test(x))
    .slice(0, 6);
}

function jsStr(s) {
  return JSON.stringify(String(s));
}

/* 用锚点定位：模型不给行号，行号由我们在文件里找，找到且唯一才生成补丁。 */
export function buildTemplatePatch(root, readFile, pathDir, pick) {
  const name = pick && pick.template;
  const tpl = TEMPLATES.find((t) => t.name === name);
  if (!tpl) return { error: '没有这个模板：' + name };
  const rel = pathDir + '/' + tpl.file;
  let src = '';
  try { src = readFile(root, rel); } catch (e) { return { error: '读不到 ' + rel }; }
  const lines = src.split('\n');
  const hits = [];
  lines.forEach((l, i) => { if (l === tpl.anchor) hits.push(i); });
  if (hits.length !== 1) return { error: tpl.file + ' 里锚点出现 ' + hits.length + ' 次，无法确定插入位置' };
  const code = tpl.build(pick.params || {});
  if (!code) return { error: '模板参数不合法（词表为空或含超长/非常规字符）' };
  const at = hits[0];
  return {
    patch: {
      kind: 'edit',
      template: tpl.name,
      reason: (pick.why ? String(pick.why).slice(0, 80) + '｜' : '') + '模板 ' + tpl.name + '：' + tpl.describe.slice(0, 40),
      edits: [{
        file: tpl.file,
        from: at + 1,
        to: at + 1,
        quote: tpl.anchor.trim(),
        replace: tpl.anchor + '\n' + code
      }]
    }
  };
}

/* 给模型看的模板清单：只给「能解决什么」和「要填什么」，不给实现细节 */
export function templateMenu() {
  return TEMPLATES.map((t) => '- ' + t.name + '（' + t.file + '）：' + t.describe
    + ' 参数：' + Object.keys(t.params).map((k) => k + '=' + t.params[k]).join('；')).join('\n');
}
