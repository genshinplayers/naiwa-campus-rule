/* 补丁规整：把模型随手写的 patch 收拾成 apply.js 认得的样子。
 *
 * 为什么要有这一层：诊断提示词只约定「patch 是个对象」，模型因此各写各的。
 * 21 条历史草稿里，两条检索没命中的别名补丁都写成 `add_keywords`，
 * 而落地代码只读 `keywords | alias`，于是点「应用」必然报「补丁没有给出任何关键词」。
 * 六条检索没命中的记录里还有四条被写成 engine_fix，其实内容里就躺着 suggested_alias_keywords。
 *
 * 这里的处理全在内存里做，不碰磁盘，也不改模型判断本身：
 *   1. 字段名归一（add_keywords / aliases / 关键词 … → keywords）
 *   2. 根因与补丁类型对齐（retrieval_miss 就该是加别名，模型给 none/engine_fix 时纠正）
 *   3. 别名缺词时用问句兜底生成（标 auto_keywords，界面上提示人工确认）
 */

import { canResolve } from './target.js';

const KEY_FIELDS = ['keywords', 'keyword', 'alias', 'aliases', 'add_keywords', 'add_keyword', 'suggested_alias_keywords', 'suggestedKeywords', 'words', 'terms', '关键词', '别名'];
const CLAUSE_FIELDS = ['clause_id', 'clauseId', 'article', 'expected_clause', 'clause', '条款'];

/* 根因 → 能真正落地的补丁类型。只用于纠正模型写歪的类型，不改根因判断 */
export const REASON_FORCE = {
  retrieval_miss: 'add_alias',
  rule_missing: 'add_clause',
  compose_drift: 'prompt_fix',
  verdict_wrong: 'engine_fix'
};

const toList = (v) => (Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,，、;；\s\/|]+/))
  .map((s) => String(s || '').trim())
  .filter((s) => s && s.length <= 24 && !/^[gG]oal$/i.test(s));

/* 从 content 里任何像「关键词」的字段取值：先按固定名找，再按名字含 keyword/alias/词 兜底 */
export function pickKeywords(content) {
  const c = content && typeof content === 'object' ? content : {};
  for (const f of KEY_FIELDS) {
    if (c[f] == null) continue;
    const list = toList(c[f]);
    if (list.length) return list;
  }
  for (const [k, v] of Object.entries(c)) {
    if (!/keyword|alias|term|词/i.test(k) || v == null) continue;
    const list = toList(v);
    if (list.length) return list;
  }
  return [];
}

/* 条款号：先看字段，再看文本里有没有 A-22 / C-05 / 第十二条 这种写法 */
const CLAUSE_RE = /\b([A-Z]{1,2}-\d{1,3})\b/;
const ARTICLE_RE = /第[一二三四五六七八九十百零\d]{1,4}条/;

/* 字段里可能是纯条款号，也可能是一整句话（"A-22 非本专业学术竞赛"），先抽号再退回原值 */
function parseClause(s) {
  const t = String(s == null ? '' : s).trim();
  if (!t) return '';
  const a = t.match(CLAUSE_RE);
  if (a) return a[1];
  const b = t.match(ARTICLE_RE);
  if (b) return b[0];
  return t.length <= 12 ? t : '';
}

export function pickClauseId(content) {
  const c = content && typeof content === 'object' ? content : {};
  for (const f of CLAUSE_FIELDS) {
    const v = c[f];
    const first = Array.isArray(v) ? v[0] : v;
    const got = parseClause(first);
    if (got) return got;
  }
  const blob = JSON.stringify(c);
  const a = blob.match(CLAUSE_RE);
  if (a) return a[1];
  const b = blob.match(ARTICLE_RE);
  return b ? b[0] : '';
}

/* 问句 → 候选别名。克制：最多 4 条，2–12 字，宁可少给也不塞噪声。
   别名加多了会伤检索（实测补 7 条别名 MRR 从 0.861 掉到 0.857），
   所以这里只在模型一个词都没给的时候才用。 */
export function suggestAliases(question) {
  const q = String(question || '').replace(/[\s　]+/g, '');
  if (q.length < 2) return [];
  const out = [];
  const push = (s) => {
    const t = String(s || '').trim();
    if (t.length < 2 || t.length > 16) return;
    if (!out.includes(t)) out.push(t);
  };
  push(q.length <= 16 ? q : '');
  const core = q
    .replace(/^(请问|想问一下|我想问|想问问|问一下|问下)/, '')
    .replace(/(有什么|有哪些|哪些|哪个|什么样|什么)/g, '')
    .replace(/(可不可以|能不能|能不能够|是否可以|可以|能否|行不行|是否|需要)/g, '')
    .replace(/(相关|关于|方面|的话)/g, '')
    .replace(/(加分吗|能加分|加分|算不算|算)/g, '')
    .replace(/[?？。！!，,、；;：:\s]/g, '')
    .replace(/的/g, '');
  push(core);
  /* 「英语竞赛」「数学竞赛」这种组合词比整句更像学生真会说的说法 */
  const m = core.match(/^(.{2,10}?)(竞赛|比赛|活动|项目|奖|加分)$/);
  if (m) push(m[1] + m[2]);
  return out.slice(0, 4);
}

export function normalizePatch(patch, ctx = {}) {
  const src = patch && typeof patch === 'object' ? patch : {};
  const content = src.content && typeof src.content === 'object' ? Object.assign({}, src.content) : {};
  const out = {
    type: String(src.type || 'none'),
    target: String(src.target || ''),
    content,
    source_url: String(src.source_url || content.source_url || '')
  };
  const notes = [];

  /* 1. 类型纠偏：只往「可控」方向纠 —— 模型说没事（none）或把检索问题说成引擎问题 */
  const force = REASON_FORCE[ctx.root_cause];
  if (force && out.type !== force) {
    const mislabeled = out.type === 'none' || (ctx.root_cause === 'retrieval_miss' && out.type === 'engine_fix');
    if (mislabeled) {
      notes.push('根因是 ' + ctx.root_cause + '，补丁类型由 ' + out.type + ' 纠正为 ' + force);
      out.type = force;
    }
  }

  /* 2. 字段归一（保留原始 content，只补 keywords，避免丢模型的 note/issue） */
  const kws = pickKeywords(content);
  if (kws.length) content.keywords = kws;
  const clause = pickClauseId(content);
  if (clause && !content.clause_id) content.clause_id = clause;

  /* 3. 目标为空时用工单的服务兜底 */
  if (!out.target && ctx.service_id) out.target = String(ctx.service_id);

  /* 4. 加别名但一个词都没有：用问句生成，并标出处 */
  if (out.type === 'add_alias' && !kws.length) {
    const auto = suggestAliases(ctx.question);
    if (auto.length) {
      content.keywords = auto;
      out.auto_keywords = true;
      notes.push('模型没给别名，已按问句生成 ' + auto.length + ' 条候选，应用前请确认');
    }
  }

  return { patch: out, normalized: notes.length > 0, notes };
}

/* 这条补丁点了「应用」会怎样：能落地 / 为什么不能 / 人该做什么。
   后台列表直接用它，避免「有按钮但一点就报错」和「没按钮也不说为什么」。 */
export function applyability(patch, ctx = {}) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const type = String(p.type || 'none');
  const content = p.content && typeof p.content === 'object' ? p.content : {};
  /* 目标包必须真的能解析出来：模型常把 target 写成「national-scholarship / 检索链路（…）」
     或者「新建规则包：厦门大学景润杯数学竞赛」，格式看着像补丁，落地时一定找不到包。
     判定与落地共用 resolveTarget，避免「后台说可应用、一点就失败」。 */
  const needsTarget = type === 'add_alias' || type === 'edit_clause' || type === 'add_clause';
  if (needsTarget && ctx.root) {
    const t = String(p.target || '').trim();
    if (t) {
      const r = canResolve(ctx.root, t, ctx.service_id);
      if (!r.ok) return { applicable: false, blocked: 'target 解析不到规则包：' + t.slice(0, 40), next_action: type === 'add_clause' ? '新建规则包要走人工导入（上传原文 → 建 pack → 发布），补丁只能改已有包' : '把 target 改成已有 rule_id 或服务 id' };
    } else if (!ctx.service_id) {
      return { applicable: false, blocked: '补丁没有指定目标', next_action: '补上 rule_id 或服务 id' };
    }
  }
  if (type === 'add_alias') {
    if (!pickKeywords(content).length) return { applicable: false, blocked: '补丁里没有任何关键词', next_action: '手工在条款 keywords 里补上学生常用说法' };
    if (!pickClauseId(content)) return { applicable: false, blocked: '没写要改哪一条', next_action: '补上条款号（如 C-10 / A-22）再应用' };
    return { applicable: true };
  }
  if (type === 'edit_clause') {
    if (String(content.text || '').trim().length < 6) return { applicable: false, blocked: '新正文缺失或过短', next_action: '按原文补全新条款正文' };
    return { applicable: true };
  }
  if (type === 'add_clause') {
    const src = String(p.source_url || content.source_url || '');
    if (!/^https?:\/\//i.test(src)) return { applicable: false, blocked: '新增条款没有可核验出处', next_action: '先到官网核实原文，补上 https 出处' };
    return { applicable: true };
  }
  const dict = {
    prompt_fix: ['写话偏离问题，属提示词/作答策略', '改 prompts/composer 后跑回归门，或在后台「修补模板」里加一条约束'],
    engine_fix: ['检索/判定逻辑问题，属代码改动', '改对应路径文件后跑 node tools/gate.mjs，不能自动落地'],
    none: ['诊断没给出可执行补丁', '看下方分析确认缺什么，必要时重新诊断']
  };
  const d = dict[type] || ['未知补丁类型', '人工判断'];
  return { applicable: false, blocked: d[0], next_action: d[1] };
}

/* 修复说明：每次修复结束都要能回答两件事——「这属于哪种修」「要人做什么」。
 *
 * 以前后台只显示 `prompt_fix` 这种代码名，学生看不出所以然，管理员也得回头翻代码。
 * 这里把类型翻译成「做什么 + 影响哪 + 缺什么」，前端只负责排版，不再自己猜。
 */
export function describeFix(patch, meta = {}) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const type = String(p.type || 'none');
  const content = p.content && typeof p.content === 'object' ? p.content : {};
  const clause = pickClauseId(content) || '';
  const kws = pickKeywords(content);
  const auto = Boolean(meta.auto_keywords || p.auto_keywords);

  if (type === 'add_alias') {
    return {
      kind: '加检索别名',
      what: (clause ? '给条款 ' + clause + ' ' : '') + '补学生常用说法，让检索能召回它；条款正文一个字不动',
      impact: '影响「能不能搜到」，不影响条款内容',
      need: [
        (auto ? '这几个说法是按问句自动生成的，请确认学生真的会这么说' : '确认这些说法学生真的会这么说'),
        '点「应用补丁」即生效，不用改代码、不用重新部署'
      ],
      auto_apply: true
    };
  }
  if (type === 'edit_clause') {
    return {
      kind: '改条款正文',
      what: (clause ? '改写条款 ' + clause + ' 的正文' : '改写条款正文'),
      impact: '会改掉线上作答的依据原文，学生看到的就是改后的版本',
      need: ['对照官网原文逐字核对，改错等于造假', '确认新正文没有删掉条件或例外', '点应用后备份会自动留一份'],
      auto_apply: true
    };
  }
  if (type === 'add_clause') {
    return {
      kind: '新增条款',
      what: (content.heading ? '给规则包加一条「' + String(content.heading).slice(0, 20) + '」' : '给规则包加一条新条款'),
      impact: '新增后这条会参与检索，可能改变相邻问题的回答',
      need: ['必须给出可核验出处（http 链接）', '条款号不能与现有冲突', '若是全新规则包，要走人工导入（上传原文 → 建包 → 发布），补丁只能改已有包'],
      auto_apply: true
    };
  }
  if (type === 'prompt_fix') {
    return {
      kind: '改作答提示词',
      what: '回答的写法偏了（答非所问、多说了原文没有的话），要改提示词或加一条作答约束',
      impact: '影响所有走这条链路的回答，不只是这一条工单',
      need: ['在后台「修补模板」加一条约束，或改 prompts/composer 下的提示词', '改完必须跑 node tools/gate.mjs，看 66 题有没有退化', '模型不能自己改，这一步只能人做'],
      auto_apply: false
    };
  }
  if (type === 'engine_fix') {
    return {
      kind: '改检索/判定代码',
      what: '问题出在检索召回或路径判定逻辑上，不是资料也不是写法',
      impact: '影响整条链路的判定，改动范围最大',
      need: ['定位到具体文件（payload 里的 file / target）', '改完跑 node tools/gate.mjs，检索指标与逐题都不能退化', '重新部署才生效'],
      auto_apply: false
    };
  }
  return {
    kind: '没有可执行补丁',
    what: '这次诊断没给出能落地的改动',
    impact: '线上行为不变',
    need: ['看下方分析确认缺的是什么', '必要时重新诊断，或人工判断是否属于规则缺口'],
    auto_apply: false
  };
}

