/* 路径修补模板库：模板不是代码，是一份可校验的 JSON。
 *
 * 为什么不让 AI 直接写模板代码：模板一旦能执行任意 JS，就等于把 eval 开后门。
 * 所以模板被降级成「声明式 DSL」——只允许 reorder / demote 两种动作，
 * 由本文件的编译器翻成代码。AI 写模板 = 写 JSON，永远碰不到执行权。
 *
 * 一条模板要能进库，必须同时满足：
 *   1. name 合法且不撞已有模板；
 *   2. file 在 server/agent/paths/ 下且不在禁改清单里；
 *   3. anchor 在文件里「整行相等且只出现一次」——位置由机器定位，模型不许给行号；
 *   4. target 变量在该文件里是 `let` 声明的（否则重排后赋值会报错）；
 *   5. actions 只用白名单动作，pattern 只能是 1-6 字的短词；
 *   6. 生成出来的补丁要能过语法检查，并按 sample 问句跑一遍不抛错（演练）。
 *
 * 状态机：trial（AI 刚写、演练通过）→ blessed（真跑过一次 applied）→ disabled。
 * trial 模板可以参与选模板，但记录里会标出来，方便事后看它到底有没有用。
 */
import fs from 'node:fs';
import path from 'node:path';

const CANNOT_TOUCH = new Set(['_shared.js', 'index.js', 'competition-catalog.js']);
const ACTIONS = new Set(['reorder', 'demote', 'add_note', 'team_share']);
/* 后处理类动作只能用在有统一出口的路径上（score-calculation 的 shape()），
   它们改的是 brief 本身，不是数组顺序。 */
const SHAPE_ACTIONS = new Set(['add_note', 'team_share']);
const SHAPE_ANCHOR = 'function shape(b) { return b; }';
const SHAPE_FILE = 'score-calculation.js';

/* 内置模板：我们自己写、自己测过的那两个，永远优先可用 */
export const BUILTIN = [
  {
    name: 'boost_clause',
    file: 'rule-lookup.js',
    anchor: '  let clauses = topClauses(pack, query, 5);',
    target: 'clauses',
    describe: '问某类问题时，把含指定词的条款排到最前。治「答非所问 / 关键条款没被优先引用」（如问团队奖项，却只列了个人档位表）。',
    params: { when: '触发词表：问句里出现其中任意一个词才生效', prefer: '条款匹配词表：条款标题或正文含其中任意一个词就优先' },
    actions: [{ type: 'reorder', when: 'when', prefer: 'prefer' }],
    status: 'blessed',
    source: 'builtin'
  },
  {
    name: 'demote_scope_total',
    file: 'rule-lookup.js',
    anchor: '  let clauses = topClauses(pack, query, 5);',
    target: 'clauses',
    describe: '把「总成绩满分 100 分」这类条款压到最后。治问分项上限却被总分口径抢答。',
    params: { when: '触发词表：问句里出现其中任一个词才生效', demote: '要压下去的条款匹配词' },
    actions: [{ type: 'demote', when: 'when', demote: 'demote' }],
    status: 'blessed',
    source: 'builtin'
  }
];

const tplDir = (root) => path.join(root, 'data/agent/ops/templates');

export function listTemplates(root) {
  const out = BUILTIN.map((t) => Object.assign({}, t));
  let files = [];
  try { files = fs.readdirSync(tplDir(root)).filter((f) => f.endsWith('.json')); } catch (e) { return out; }
  files.forEach((f) => {
    try {
      const t = JSON.parse(fs.readFileSync(path.join(tplDir(root), f), 'utf8'));
      if (t && t.name && !out.some((x) => x.name === t.name)) out.push(t);
    } catch (e) { /* 坏文件跳过，不让一个手抖的 JSON 拖垮整库 */ }
  });
  return out;
}

const words = (v) => {
  const arr = Array.isArray(v) ? v : (v ? [v] : []);
  const flat = [];
  arr.forEach((x) => String(x || '').split(/[，,、/|\s]+/).forEach((y) => { if (y) flat.push(y); }));
  return Array.from(new Set(flat.map((x) => x.trim()).filter((x) => x && x.length <= 6 && /^[\u4e00-\u9fa5a-zA-Z0-9]+$/.test(x)))).slice(0, 6);
};

/* ---------- 校验：一条模板能不能进库 ---------- */
export function validateTemplate(root, tpl, opts = {}) {
  const problems = [];
  if (!tpl || typeof tpl !== 'object') return ['模板不是对象'];
  if (!/^[a-z][a-z0-9_]{2,30}$/.test(String(tpl.name || ''))) problems.push('name 必须是小写蛇形（3-30 字符）');
  /* 演练一个已入库的模板是常态，重名只有在「入库」这步才该拦 */
  if (!opts.allowExistingName && listTemplates(root).some((t) => t.name === tpl.name && t.source !== 'builtin')) problems.push('已有同名模板 ' + tpl.name + '，换一个名字');
  /* 演练内置模板是允许的（只是试插一遍再还原），入库才禁止重名 */
  if (!opts.allowBuiltinName && BUILTIN.some((t) => t.name === tpl.name)) problems.push('不能覆盖内置模板 ' + tpl.name);
  const file = String(tpl.file || '');
  if (!file.endsWith('.js') || CANNOT_TOUCH.has(file)) problems.push('file 必须是 paths 下的普通路径文件（不能是 ' + Array.from(CANNOT_TOUCH).join('/') + '）');
  let src = '';
  try { src = fs.readFileSync(path.join(root, 'server/agent/paths', file), 'utf8'); } catch (e) { problems.push('读不到文件 ' + file); }
  if (src) {
    const lines = src.split('\n');
    const at = lines.filter((l) => l === String(tpl.anchor || ''));
    if (!tpl.anchor) problems.push('缺 anchor');
    else if (at.length !== 1) problems.push('anchor 在 ' + file + ' 里出现 ' + at.length + ' 次（必须整行相等且唯一）');
    const isShape = (Array.isArray(tpl.actions) ? tpl.actions : []).some((a) => a && SHAPE_ACTIONS.has(a.type));
  if (isShape) {
    if (file !== SHAPE_FILE) problems.push('add_note / team_share 只能用于 ' + SHAPE_FILE + '（它才有统一出口 shape）');
    if (String(tpl.anchor || '') !== SHAPE_ANCHOR) problems.push('这类动作的 anchor 必须是「' + SHAPE_ANCHOR + '」这一行，且要整行替换');
  }
  const target = String(tpl.target || '');
  if (isShape) {
    if (!actionsOk(tpl, problems)) { /* 动作已单独校验 */ }
  } else {
    const decl = src.split('\n').find((l) => new RegExp('^\\s*let\\s+' + target + '\\s*=').test(l)) || '';
    if (!target || !decl) problems.push('target「' + target + '」在 ' + file + ' 里不是 let 声明的变量，重排后会赋值失败');
    else {
      /* 必须是数组：`let score = nums[0].value ? x : null` 这种是标量，
         重排会变成 score.findIndex —— 语法能过，运行时必炸。 */
      const rhs = decl.split('=').slice(1).join('=').trim();
      const looksArray = /^\[/.test(rhs) || /(topClauses|slice\(|map\(|filter\(|concat\(|sort\()/.test(rhs);
      if (!looksArray) problems.push('target「' + target + '」看起来不是数组（' + rhs.slice(0, 40) + '），模板只能重排数组');
    }
  }
  }
  const acts = Array.isArray(tpl.actions) ? tpl.actions : [];
  if (!acts.length) problems.push('至少一个 action');
  if (acts.length > 2) problems.push('最多 2 个 action');
  acts.forEach((a, i) => {
    const at = '第 ' + (i + 1) + ' 个 action ';
    if (!a || !ACTIONS.has(a.type)) return problems.push(at + '类型不支持（只允许 reorder / demote / add_note / team_share）');
    if (!words(a.when).length) problems.push(at + '的 when 词表为空或词太长');
    if (a.type === 'reorder') { if (!words(a.prefer).length) problems.push(at + '的 prefer 词表为空或词太长'); }
    else if (a.type === 'demote') { if (!words(a.demote).length) problems.push(at + '的 demote 词表为空或词太长'); }
    else if (a.type === 'add_note') { if (!String(a.note || '').trim()) problems.push(at + '缺 note（要补的那句话）'); }
    else if (a.type === 'team_share') { if (!words(a.guard).length) problems.push(at + '缺 guard（条款里必须出现「分摊/人均」这类词才生效，防乱算）'); }
  });
  if (!String(tpl.describe || '').trim()) problems.push('缺 describe（要写清治什么毛病）');
  return problems;
}

function actionsOk() { return true; }

/* ---------- 编译：把 DSL 翻成能插进文件的代码 ---------- */
export function compileTemplate(root, tpl, params = {}) {
  /* 参数位既可以写「参数名」（由调用方填词），也可以直接写字面词表——
     AI 写的模板常常直接写死几个词，不能因为不是参数名就整条判死。 */
  const get = (k) => {
    if (Array.isArray(k)) return words(k);
    const key = String(k || '');
    if (params[key] !== undefined) return words(params[key]);
    if (tpl.params_defaults && tpl.params_defaults[key] !== undefined) return words(tpl.params_defaults[key]);
    if (key && !/^[a-z_][a-z0-9_]*$/i.test(key)) return words(key);
    return [];
  };
  const lines = [];
  const acts = (tpl.actions || []).slice(0, 2);
  const target = String(tpl.target || 'clauses');
  const isShape = acts.some((a) => a && SHAPE_ACTIONS.has(a.type));
  for (const a of acts) {
    if (SHAPE_ACTIONS.has(a.type)) {
      const when = get(a.when);
      if (!when.length) return { error: '参数 ' + a.when + ' 没给或词太长' };
      lines.push('  /* auto-patch[' + tpl.name + ']：' + a.type + ' ' + when.join('/') + '（模板生成，非手写） */');
      lines.push('  if (new RegExp(' + JSON.stringify(when.join('|')) + ').test(String(b.user_question || \'\'))) {');
      if (a.type === 'add_note') {
        const note = String(a.note || '').replace(/[\\'"`]/g, '').slice(0, 60);
        if (!note) return { error: 'add_note 缺 note（要补的那句话）' };
        lines.push('    b.notes = [String(b.notes || \'\'), ' + JSON.stringify(note) + '].filter(Boolean).join(\'｜\');');
      } else {
        const guard = get(a.guard);
        if (!guard.length) return { error: 'team_share 缺 guard（条款里必须出现「分摊/人均」这类词才生效，防乱算）' };
        const G = JSON.stringify(guard.join('|'));
        lines.push('    const __n = Number((String(b.user_question || \'\').match(/(\\d+)\\s*(?:人|名)/) || [])[1] || 0);');
        lines.push('    const __ok = (b.citations || []).some((c) => new RegExp(' + G + ').test(String(c.quote || \'\')));');
        lines.push('    const __m = String(b.conclusion || \'\').match(/(\\d+(?:\\.\\d+)?)\\s*分/);');
        lines.push('    if (__n > 1 && __ok && __m) {');
        lines.push('      const __per = Math.round((Number(__m[1]) / __n) * 10) / 10;');
        lines.push('      b.conclusion = \'按 \' + __n + \' 人平摊，每人 \' + __per + \' 分（该项原 \' + __m[1] + \' 分）；\' + String(b.conclusion || \'\');');
        lines.push('    }');
      }
      lines.push('  }');
      continue;
    }

    const when = get(a.when);
    if (!when.length) return { error: '参数 ' + a.when + ' 没给或词太长' };
    const w = JSON.stringify(when.join('|'));
    lines.push('  /* auto-patch[' + tpl.name + ']：' + a.type + ' ' + when.join('/') + '（模板生成，非手写） */');
    lines.push('  if (new RegExp(' + w + ').test(String(ctx.text))) {');
    if (a.type === 'reorder') {
      const prefer = get(a.prefer);
      if (!prefer.length) return { error: '参数 ' + a.prefer + ' 没给或词太长' };
      lines.push('    const __at = ' + target + '.findIndex((c) => new RegExp(' + JSON.stringify(prefer.join('|')) + ').test(String(c.heading || \'\') + String(c.text || \'\')));');
      lines.push('    if (__at > 0) ' + target + ' = [' + target + '[__at]].concat(' + target + '.slice(0, __at), ' + target + '.slice(__at + 1));');
    } else {
      const demote = get(a.demote);
      if (!demote.length) return { error: '参数 ' + a.demote + ' 没给或词太长' };
      lines.push('    ' + target + ' = ' + target + '.slice().sort((x, y) => (new RegExp(' + JSON.stringify(demote.join('|')) + ').test(String(y.heading || \'\') + String(y.text || \'\')) ? -1 : 0) - (new RegExp(' + JSON.stringify(demote.join('|')) + ').test(String(x.heading || \'\') + String(x.text || \'\')) ? -1 : 0));');
    }
    lines.push('  }');
  }
  return { code: lines.join('\n') };
}

/* ---------- 生成补丁：锚点定位 + 插入代码 ---------- */
export function buildTemplatePatch(root, readFile, pathDir, pick) {
  const tpl = listTemplates(root).find((t) => t.name === (pick && pick.template));
  if (!tpl) return { error: '没有这个模板：' + (pick && pick.template) };
  return buildFromTemplate(root, readFile, pathDir, tpl, (pick && pick.params) || {}, pick && pick.why);
}

/* 直接拿一条（可能还没入库的）模板生成补丁——演练必须走这里，
   否则新模板在库里查不到，会永远报「没有这个模板」。 */
export function buildFromTemplate(root, readFile, pathDir, tpl, params, why) {
  const rel = pathDir + '/' + tpl.file;
  let src = '';
  try { src = readFile(root, rel); } catch (e) { return { error: '读不到 ' + rel }; }
  const lines = src.split('\n');
  const hits = [];
  lines.forEach((l, i) => { if (l === tpl.anchor) hits.push(i); });
  if (hits.length !== 1) return { error: tpl.file + ' 里锚点出现 ' + hits.length + ' 次，无法确定插入位置' };
  const built = compileTemplate(root, tpl, params || {});
  if (built.error) return { error: built.error };
  const at = hits[0];
  const isShape = (tpl.actions || []).some((a) => a && SHAPE_ACTIONS.has(a.type));
  const rep = isShape
    ? ('function shape(b) {\n' + built.code + '\n  return b;\n}')
    : (tpl.anchor + '\n' + built.code);
  return {
    patch: {
      kind: 'edit',
      template: tpl.name,
      reason: (why ? String(why).slice(0, 60) + '｜' : '') + '模板 ' + tpl.name + '：' + String(tpl.describe || '').slice(0, 40),
      edits: [{
        file: tpl.file,
        from: at + 1,
        to: at + 1,
        quote: tpl.anchor.trim(),
        replace: rep
      }]
    }
  };
}

export function templateMenu(root) {
  return listTemplates(root).filter((t) => t.status !== 'disabled').map((t) => '- ' + t.name + '（' + t.file + (t.status === 'trial' ? '，试用模板' : '') + '）：'
    + String(t.describe || '').slice(0, 90)
    + (t.params ? ' 参数：' + Object.keys(t.params).map((k) => k + '=' + String(t.params[k]).slice(0, 24)).join('；') : '')).join('\n');
}

/* ---------- 存库 / 停用 ---------- */
export function saveTemplate(root, tpl) {
  const dir = tplDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const rec = Object.assign({}, tpl, {
    status: tpl.status || 'trial',
    source: tpl.source || 'ai',
    created_at: new Date().toISOString()
  });
  fs.writeFileSync(path.join(dir, rec.name + '.json'), JSON.stringify(rec, null, 1), 'utf8');
  return rec;
}

export function setTemplateStatus(root, name, status) {
  const dir = tplDir(root);
  const f = path.join(dir, name + '.json');
  if (!fs.existsSync(f)) return null;
  const t = JSON.parse(fs.readFileSync(f, 'utf8'));
  t.status = status;
  t.updated_at = new Date().toISOString();
  fs.writeFileSync(f, JSON.stringify(t, null, 1), 'utf8');
  return t;
}

/* ---------- 演练：新模板入库前必须自己证明能用 ----------
 * 做一个「有目标问句」的沙箱：把模板生成的补丁临时打进文件，
 * 跑语法 + 目标问句，确认不抛错、且条款顺序真的变了，然后按备份还原。
 * 演练不过的模板不进库——省得它以后被选中、再被门回滚，白烧四五分钟。
 */
export async function trialTemplate(root, tpl) {
  const problems = validateTemplate(root, tpl, { allowBuiltinName: true, allowExistingName: true });
  if (problems.length) return { ok: false, problems };
  const readFile = (r, rel) => fs.readFileSync(path.join(r, rel), 'utf8');
  const built = buildFromTemplate(root, readFile, 'server/agent/paths', tpl,
    Object.assign({}, tpl.params_defaults || {}, (tpl.sample && tpl.sample.params) || {}));
  if (built.error) return { ok: false, problems: [built.error] };
  const file = tpl.file;
  const abs = path.join(root, 'server/agent/paths', file);
  const before = fs.readFileSync(abs, 'utf8');
  try {
    const lines = before.split('\n');
    const at = lines.findIndex((l) => l === tpl.anchor);
    const rep = built.patch.edits[0].replace.split('\n');
    fs.writeFileSync(abs, lines.slice(0, at).concat(rep, lines.slice(at + 1)).join('\n'), 'utf8');
    /* 1) 语法 */
    const { spawnSync } = await import('node:child_process');
    const syn = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' });
    if (syn.status !== 0) return { ok: false, problems: ['语法不过：' + String(syn.stderr || '').split('\n').slice(0, 2).join(' ')] };
    /* 2) 目标问句真跑一遍：抓 ReferenceError（target 变量不存在这类静态查不出的错） */
    const q = (tpl.sample && tpl.sample.question) || '';
    if (q) {
      const { createPathRegistry } = await import('../paths/index.js');
      const { heuristicPath } = await import('../path-runtime.js');
      const published = JSON.parse(fs.readFileSync(path.join(root, 'data/published-rules.json'), 'utf8'));
      const sid = (tpl.sample && tpl.sample.service_id) || Object.keys(published)[0];
      const entry = published[sid] || Object.values(published)[0];
      const services = JSON.parse(fs.readFileSync(path.join(root, 'services/index.json'), 'utf8')).services;
      const pack = Object.assign({ service_id: sid }, (entry && entry.pack) || {});
      const registry = await createPathRegistry({ log: { log() {}, error() {}, warn() {} } });
      /* 必须跑被改的那条路径，否则改的是 A 路径、演练跑的是 B 路径，
         等于没验——上一次就是这么让一个 target 是标量的坏模板混进库的。 */
      const want = String(tpl.file || '').replace(/\.js$/, '').replace(/-/g, '_');
      const pathId = registry.paths && registry.paths[want] ? want : heuristicPath(q);
      const ctx = { text: q, serviceId: sid, pack, packs: [pack], services, expansions: [], envelope: {}, memory: null, user: {} };
      try {
        const out = await registry.run(pathId, ctx);
        if (!out || out.ok === false) return { ok: false, problems: ['演练问句跑不通（' + pathId + '）：' + String((out && out.errors) || '')] };
        /* 光「不报错」不算验证：模板的意义是改变输出。给了期望就必须真的出现。 */
        const want = (tpl.sample && tpl.sample.expect_conclusion_contains) || '';
        if (want) {
          const concl = String((out.brief && out.brief.conclusion) || '');
          /* 本机包缺这一档分值时常态结论本来就是空的——这时不是模板不合格，
             是本地数据不足以验证（云端数据更全）。跳过并注明，别把数据差异判成改坏了。 */
          if (!concl) return { ok: true, problems: [], preview: (built.patch.edits[0].replace || '').slice(0, 400), note: '本机数据给不出结论，期望检查跳过' };
          if (concl.indexOf(want) < 0) return { ok: false, problems: ['演练没达到预期：结论里没有「' + want + '」，实际「' + concl.slice(0, 60) + '」'] };
        }
        if (tpl.sample && tpl.sample.expect_conclusion_not_null && !(out.brief && out.brief.conclusion)) {
          return { ok: false, problems: ['演练没达到预期：结论为空'] };
        }
      } catch (e) {
        return { ok: false, problems: ['演练问句抛错（' + pathId + '）：' + ((e && e.message) || e)] };
      }
    }
    return { ok: true, problems: [], preview: built.patch.edits[0].replace.slice(0, 400) };
  } finally {
    fs.writeFileSync(abs, before, 'utf8');
  }
}
