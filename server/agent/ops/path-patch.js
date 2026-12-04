/* 路径自修：让后台 AI 直接改判定路径，甚至新增一条判定路径。
 *
 * 为什么要有这个：巡检能诊断出「这条答得不对」，但过去只能给人留一句待办。
 * 真实情况是——大部分修法都很小：某条路径漏了一个判断、某个问法该走 A 却走了 B、
 * 缺一条「问上限先给数字」的分支。这种小修补让模型自己写，比人一次次改代码快得多。
 *
 * 给权力就得给约束，这里的四条是硬性的：
 *   1. 只能碰 server/agent/paths/ 下的路径文件（不含 _shared.js / index.js / competition-catalog.js）；
 *   2. 只允许「精确片段替换」（find→replace）或「新增一个路径文件」，不让它整文件重写；
 *   3. 改完必须过 tools/gate.mjs（语法 / 路径契约 / 检索不退化 / 翻车问句回归），不过就自动回滚；
 *   4. 每一笔都留备份与日志，任何一次都能一句话还原。
 */
import fs from 'node:fs';
/* 写补丁/写模板这类「要动脑」的活优先用 DeepSeek：GLM 免费档既限流，写 JS 也不行。
   指定模型只是排到队首，挂了仍会自动回落，不会把整轮卡死。 */
const PATCH_MODEL = process.env.NAIWA_PATCH_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash';

import { buildTemplatePatch, templateMenu, trialTemplate, saveTemplate, listTemplates } from './template-store.js';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pickJson } from './common.js';

const PATH_DIR = 'server/agent/paths';
const CANNOT_TOUCH = new Set(['_shared.js', 'index.js', 'competition-catalog.js']);
const BANNED = [
  [/child_process/, '不允许起子进程'],
  [/process\.exit/, '不允许在路径里退出进程'],
  [/(unlink|rm|rmdir)Sync/, '不允许删文件'],
  [/writeFileSync/, '不允许在路径里写盘'],
  [/eval\s*\(/, '不允许 eval'],
  [/new\s+Function/, '不允许动态构造函数']
];
const MAX_EDITS = 3;
const MAX_FIND = 4000;
const MAX_NEW_LINES = 320;

const stamp = () => 'pp_' + Date.now().toString(36);
const readFile = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const writeFile = (root, rel, text) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, 'utf8');
};

/* 模型会给一堆解释、```json、<think>；统一剥掉只取对象 */
function parsePatch(text) {
  const j = pickJson(text);
  if (!j) return null;
  /* 模型经常把单个对象包进数组里，直接取第一个，别因为外层是 [] 就判失败 */
  if (Array.isArray(j)) return j.length && j[0] && typeof j[0] === 'object' ? j[0] : null;
  return typeof j === 'object' ? j : null;
}

/* 原文证据：模型必须从被替换的行里逐字抄一小段回来。
   它编行号、凭印象写替换，是前 5 次全挂的第一大原因；要求它「指认原文」能把这类蒙混挡在门外。 */
/* 模型常把「  61| 」这种行标一起抄下来，那是我加的坐标不是文件内容，比对前先剥掉。 */
const stripLineNo = (x) => String(x || '').split('\n').map((l) => l.replace(/^\s*\d+\s*[|｜]\s?/, '')).join('\n');
const normWS = (x) => stripLineNo(x).replace(/\s+/g, '');

export function validatePatch(root, patch, opts = {}) {
  const problems = [];
  if (!patch || typeof patch !== 'object') return ['模型没有给出可解析的 JSON'];
  const edits = Array.isArray(patch.edits) ? patch.edits : [];
  const nw = patch.new_path && typeof patch.new_path === 'object' ? patch.new_path : null;
  if (!edits.length && !nw) problems.push('既没有 edits 也没有 new_path');

  if (edits.length > MAX_EDITS) problems.push('一次最多改 ' + MAX_EDITS + ' 处（实际 ' + edits.length + '）');
  for (const e of edits) {
    const file = String((e && e.file) || '').trim();
    const rep = String((e && e.replace) || '');
    if (!file) { problems.push('edit 缺 file'); continue; }
    if (CANNOT_TOUCH.has(path.basename(file))) { problems.push('不允许改 ' + path.basename(file) + '（全局共享，影响所有路径）'); continue; }
    const rel = path.posix.join(PATH_DIR, path.basename(file));
    let src = '';
    try { src = readFile(root, rel); } catch (err) { problems.push('文件不存在：' + rel); continue; }
    const lines = src.split('\n');

    /* 两种定位方式：行号（模型照着带行号的文件写，最稳）与片段（find 必须唯一）。
       拿到 oldSeg 之后，后面的安全检查一视同仁。 */
    let oldSeg = '';
    if (e.from !== undefined && e.from !== null && e.from !== '') {
      const from = Number(e.from);
      const to = Number(e.to === undefined || e.to === null || e.to === '' ? e.from : e.to);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) { problems.push(file + '：行号不合法（from=' + e.from + ' to=' + e.to + '）'); continue; }
      if (to > lines.length) { problems.push(file + '：行号越界（文件只有 ' + lines.length + ' 行，给了 ' + to + '）'); continue; }
      oldSeg = lines.slice(from - 1, to).join('\n');
      if (!oldSeg.trim() && !rep.trim()) { problems.push(file + '：要替换的是空行'); continue; }
      /* 最常见的一种「改坏了」：把代码行整行换成一句中文文案。
         文案要进字符串，不能顶替语句，否则语法直接崩（实测 3 次里有 2 次是这样倒的）。 */
      const CODE = /(=>|\bconst\b|\blet\b|\bvar\b|\breturn\b|\bif\s*\(|\bfunction\b|\bawait\b|\.push\(|\.map\(|=)/;
      const CJK = /[\u4e00-\u9fa5]/;
      if (CODE.test(oldSeg) && !CODE.test(rep) && CJK.test(rep)) {
        problems.push(file + '：把第 ' + from + ' 行的代码换成了纯文案，文案应写进字符串（\'…\'）而不是顶替语句');
        continue;
      }
      /* 窄口径：自动通道只接「改字符串里的说法」和「加注释」，碰逻辑语句一律不接。
         实测免费模型写逻辑行 100% 编译不过，宽口径等于 0 成功率；文案级改动是它做得对的那一小块。
         人工确认过的补丁（applyValidatedPatch）传 allowLogic 绕开这条。 */
      if (!opts.allowLogic) {
        /* 归一化：先剥注释、再把字符串字面量换成 S、再压掉空白。
           剥完还一样 = 只动了「说法」或「注释」，放行；不一样 = 动了逻辑，拦。 */
        const norm = (x) => String(x)
          .replace(/\/\*[\s\S]*?\*\//g, ' ')
          .split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')
          .replace(/(['"`])(?:[^'"`\\]|\\.)*\1/g, 'S')
          .replace(/\s+/g, '');
        if (opts.requireQuote) {
        const q = String(e.quote || '');
        if (q.trim().length < 4) { problems.push(file + '：缺 quote（必须逐字抄被替换行的片段，用来证明你看的是这一行）'); continue; }
        if (normWS(oldSeg).indexOf(normWS(q)) < 0) { problems.push(file + '：quote 与第 ' + from + ' 行对不上，说明行号或内容记错了'); continue; }
      }
      if (norm(oldSeg) !== norm(rep)) {
          problems.push(file + '：第 ' + from + ' 行动到了逻辑结构，自动通道只接文案级修补（改引号里的说法）或加注释；要改逻辑请人工确认后走 applyValidatedPatch');
          continue;
        }
      }
    } else {
      const find = String((e && e.find) || '');
      if (!find) { problems.push(file + '：既没给行号也没给 find'); continue; }
      if (find.length > MAX_FIND) { problems.push(file + '：find 太长'); continue; }
      if (src.indexOf(find) < 0) { problems.push(file + '：find 片段没在文件里找到（模型改的可能是旧版本）'); continue; }
      if (src.indexOf(find) !== src.lastIndexOf(find)) { problems.push(file + '：find 片段在文件里出现多次，无法确定改哪一处（改用 from/to 行号）'); continue; }
      oldSeg = find;
    }

    if (oldSeg === rep) { problems.push(file + '：替换前后相同'); continue; }
    const delta = rep.split('\n').length - oldSeg.split('\n').length;
    if (Math.abs(delta) > 60) { problems.push(file + '：单处改动超过 60 行'); continue; }
    for (const [re, why] of BANNED) {
      if (re.test(rep)) { problems.push(file + '：' + why); break; }
    }
    /* 不许凭空造分值：模型很爱在 replace 里写「每人加 10 分」这种看起来很像真的数。
       规则是 replace 里出现的「数+分/元/%」必须在被替换的那段里也出现过，否则一律拒绝。 */
    const numsNew = (rep.match(/\d+(?:\.\d+)?\s*(?:分|元|%)/g) || []);
    const numsOld = new Set((oldSeg.match(/\d+(?:\.\d+)?\s*(?:分|元|%)/g) || []).map((x) => x.replace(/\s/g, '')));
    const invented = numsNew.filter((x) => !numsOld.has(x.replace(/\s/g, '')));
    if (invented.length) problems.push(file + '：replace 里凭空出现数值 ' + invented.join('、') + '（不允许自己编分数）');
  }

  if (nw) {
    const name = String(nw.name || '').trim();
    const content = String(nw.content || '');
    if (!/^[a-z][a-z0-9_]{1,30}\.js$/.test(name)) problems.push('新路径文件名必须是小写蛇形 .js（' + name + '）');
    if (CANNOT_TOUCH.has(name)) problems.push('新路径不能叫 ' + name);
    if (!/export\s+const\s+meta\s*=/.test(content)) problems.push('新路径缺 export const meta');
    if (!/export\s+(async\s+)?function\s+run/.test(content)) problems.push('新路径缺 export function run');
    if (content.split('\n').length > MAX_NEW_LINES) problems.push('新路径超过 ' + MAX_NEW_LINES + ' 行');
    for (const [re, why] of BANNED) if (re.test(content)) problems.push('新路径：' + why);
    try { if (fs.existsSync(path.join(root, PATH_DIR, name))) problems.push('新路径文件已存在：' + name); } catch (e) { /* ignore */ }
  }
  return problems;
}

function backup(root, id, files) {
  const dir = path.join(root, 'data/agent/ops/patch-backup', id);
  fs.mkdirSync(dir, { recursive: true });
  const saved = {};
  files.forEach((f) => {
    const rel = path.posix.join(PATH_DIR, f);
    try { saved[f] = readFile(root, rel); } catch (e) { saved[f] = null; }
  });
  fs.writeFileSync(path.join(dir, 'saved.json'), JSON.stringify(saved, null, 1), 'utf8');
  return dir;
}

function revert(root, id, touched, created) {
  const dir = path.join(root, 'data/agent/ops/patch-backup', id);
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(path.join(dir, 'saved.json'), 'utf8')); } catch (e) { saved = {}; }
  touched.forEach((f) => {
    const rel = path.posix.join(PATH_DIR, f);
    if (saved[f] === null || saved[f] === undefined) return;
    writeFile(root, rel, saved[f]);
  });
  created.forEach((f) => {
    try { fs.unlinkSync(path.join(root, PATH_DIR, f)); } catch (e) { /* 已不存在 */ }
  });
}

function applyPatch(root, patch) {
  const touched = [];
  const created = [];
  const edits = Array.isArray(patch.edits) ? patch.edits : [];
  /* 同一文件多处行号替换时从后往前改，否则前面插删行会让后面行号错位 */
  const ordered = edits.slice().sort((a, b) => Number(b.from || 0) - Number(a.from || 0));
  for (const e of ordered) {
    const base = path.basename(String(e.file).trim());
    const rel = path.posix.join(PATH_DIR, base);
    const src = readFile(root, rel);
    let next = '';
    if (e.from !== undefined && e.from !== null && e.from !== '') {
      const lines = src.split('\n');
      const from = Number(e.from);
      const to = Number(e.to === undefined || e.to === null || e.to === '' ? e.from : e.to);
      const rep = String(e.replace);
      next = lines.slice(0, from - 1).concat(rep === '' ? [] : rep.split('\n')).concat(lines.slice(to)).join('\n');
    } else {
      next = src.replace(String(e.find), String(e.replace));
    }
    writeFile(root, rel, next);
    if (touched.indexOf(base) < 0) touched.push(base);
  }
  if (patch.new_path && patch.new_path.name) {
    const name = String(patch.new_path.name).trim();
    writeFile(root, path.posix.join(PATH_DIR, name), String(patch.new_path.content));
    created.push(name);
    touched.push(name);
  }
  return { touched, created };
}

function runGate(root, files, id, extraCase) {
  const out = path.join('data/agent/ops/gate-' + id + '.json');
  const extraArg = [];
  if (extraCase) {
    try {
      const f = path.join(root, 'data/agent/ops/gate-' + id + '-extra.json');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify([extraCase], null, 1), 'utf8');
      extraArg.push('--extra-case', 'data/agent/ops/gate-' + id + '-extra.json');
    } catch (e) { /* 写不进去就少一条动态用例，不影响整体 */ }
  }
  const r = spawnSync(process.execPath, ['tools/gate.mjs', '--files', files.map((f) => PATH_DIR + '/' + f).join(','), '--json', out].concat(extraArg), {
    cwd: root, encoding: 'utf8', timeout: 240000, env: Object.assign({}, process.env)
  });
  let detail = null;
  try { detail = JSON.parse(fs.readFileSync(path.join(root, out), 'utf8')); } catch (e) { detail = null; }
  return { ok: r.status === 0, out, detail, stdout: String(r.stdout || '').split('\n').slice(-8).join('\n') };
}

/* 复核：让模型当第二个评审，只回答「这段替换能不能让回答变好、会不会误伤别的问句」。
   免费模型自己写、自己看都不靠谱，但「换一个提问角度让它挑刺」明显比它自评有效。
   复核本身失败（限流、超时）时不阻塞，只在记录里标 unavailable。 */
async function verifyDiff(budget, root, patch, symptom, expected) {
  if (!patch || !Array.isArray(patch.edits) || !patch.edits.length) return { problems: [], status: 'skip' };
  const show = [];
  for (const e of patch.edits) {
    let oldSeg = String(e.quote || '');
    try {
      const lines = readFile(root, path.posix.join(PATH_DIR, path.basename(String(e.file)))).split('\n');
      const from = Number(e.from);
      const to = Number(e.to === undefined || e.to === null || e.to === '' ? e.from : e.to);
      if (Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from) oldSeg = lines.slice(from - 1, to).join('\n');
    } catch (err) { /* 用 quote 兜底 */ }
    show.push('【' + e.file + ' 原第 ' + e.from + ' 行】\n' + String(oldSeg).slice(0, 600) + '\n【改成】\n' + String(e.replace).slice(0, 600));
  }
  try {
    const raw = await budget.ask([
      { role: 'system', content: '你是代码评审。判断这段改动能否解决反馈里的问题，且不会误伤同文件里其他问句的分支。只输出 JSON：{"ok":true|false,"why":"不超过 60 字"}' },
      { role: 'user', content: '【学生反馈的问题】' + String(symptom || '').slice(0, 200) + '\n【期望】' + String(expected || '').slice(0, 160) + '\n' + show.join('\n\n') + '\n【判断标准】改完以后，同类问句应当得到更贴题的回答；改动不能只是把一句话换个说法，也不能删掉其他分支的判断。' }
    ], { max_tokens: 300, temperature: 0, model: PATCH_MODEL });
    const j = JSON.parse(String(raw).replace(/```(?:json)?/gi, '').replace(/<\/?think>/gi, ' ').trim());
    if (j && j.ok === false) return { problems: ['复核未通过：' + String(j.why || '').slice(0, 120)], status: 'no' };
    return { problems: [], status: 'yes' };
  } catch (e) {
    return { problems: [], status: 'unavailable' };
  }
}

/* 语法探针：把补丁临时落到文件上，只跑 node --check，再立刻按备份还原。
   目的不是「改完看效果」，而是把「这段 JS 根本编译不过」提前 2 秒告诉模型，让它自己改一次，
   不必每次都等三四分钟的整轮 gate 才发现语法崩了。 */
function syntaxProbe(root, id, patch) {
  const files = Array.from(new Set([]
    .concat((patch.edits || []).map((e) => path.basename(e.file)))
    .concat(patch.new_path && patch.new_path.name ? [patch.new_path.name] : [])));
  const probeId = 'probe-' + id;
  backup(root, probeId, files);
  const { touched, created } = applyPatch(root, patch);
  const bad = [];
  touched.forEach((f) => {
    const abs = path.join(root, PATH_DIR, f);
    const r = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' });
    if (r.status !== 0) bad.push(f + '：' + String(r.stderr || '').split('\n').slice(0, 3).join(' ').slice(0, 200));
  });
  revert(root, probeId, touched, created);
  try { fs.rmSync(path.join(root, 'data/agent/ops/patch-backup', probeId), { recursive: true, force: true }); } catch (e) { /* 清不掉也不影响 */ }
  return bad;
}

function logPatch(root, rec) {
  const file = path.join(root, 'data/agent/ops/patch-log.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
}

function promptFor({ symptom, question, expected, pathsNow, target, ctxBlock, plan, asi }) {
  return [
    {
      role: 'system',
      content: [
        '你是奶蛙校园规则助手的路径维护员。判定路径在 server/agent/paths/ 下，每个 .js 导出 meta 与 run(ctx)，返回答题 brief。',
        '你可以：改现有路径里的一小段（精确片段替换），或新增一条路径文件。',
        '硬限制：不得改 _shared.js / index.js / competition-catalog.js；不得起子进程、不得写盘、不得 process.exit；一次最多 3 处替换，每处不超过 60 行。',
        '只输出 JSON，不要解释。格式（优先用行号，下面会给带行号的文件）：',
        '{"kind":"edit","reason":"一句话为什么这么改","edits":[{"file":"rule-lookup.js","from":61,"to":61,"quote":"逐字抄第 61 行里的一小段（4-30 字，必须和文件一模一样）","replace":"改后的那几行（不带行号，按原缩进）"}]}',
        '注意：quote 是必填的。它用来证明你确实在看这一行，不是凭印象编行号。',
        '下面给你的文件每行开头有「  61| 」这样的行标，那只是坐标，不是文件内容，quote 和 replace 里都不要抄它。',
        '也可以用片段定位：{"file":"rule-lookup.js","find":"文件里唯一的原文片段","replace":"改后片段"}',
        '新增路径时用 {"kind":"new_path","reason":"...","new_path":{"name":"snake_case.js","content":"完整文件内容，必须含 export const meta 与 export function run"}}',
        '注意：find 必须与文件现有内容逐字符一致（包括缩进），否则会被拒绝。'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        '【问题】' + (symptom || ''),
        question ? '【原问句】' + question : '',
        expected ? '【期望】' + expected : '',
        '【现有路径清单】' + pathsNow,
        target ? '【本次要改的文件】' + target + '（下面是全文，find 必须从里面逐字符复制，含缩进）' : '',
        plan ? '【上一轮判断】' + plan : '',
        /* ASI：评估器给的诊断，比工单的一句话准得多。它直接说明问题在「词」还是「排序」还是
            「库里没这条」——这三种的修法完全不同，模型看不到就会一律往改话术上使劲。 */
        asi ? '【评估器诊断】' + asi : '',
        ctxBlock ? '【文件全文】\n' + ctxBlock : '',
        '【要求】改动要尽量小，能一行修好就不要改十行；改完必须让原问句能答对，且不影响其他问句。'
      ].filter(Boolean).join('\n')
    }
  ];
}

/* 人工/接口直接提交一份补丁：同样走校验 → 备份 → 应用 → 过门 → 失败回滚。
   面板上「我确认这条改法」就走这里，不必再让模型重写一遍。 */
export function applyValidatedPatch({ root, patch }) {
  const id = stamp();
  const problems = validatePatch(root, patch, { allowLogic: true });
  if (problems.length) return { id, ok: false, status: 'rejected', problems };
  const files = []
    .concat((patch.edits || []).map((e) => path.basename(e.file)))
    .concat(patch.new_path && patch.new_path.name ? [patch.new_path.name] : []);
  backup(root, id, Array.from(new Set(files)));
  /* 打补丁这一步和过门之间任何异常都必须回滚：
     之前没有 try/catch，一次「变量名写错」就把线上文件停在了「已改但没过门」的状态。 */
  let touched = [];
  let created = [];
  try {
    const r = applyPatch(root, patch);
    touched = r.touched; created = r.created;
  } catch (e) {
    try { revert(root, id, touched, created); } catch (e2) { /* 备份已写，救不回来也要把错抛出去 */ }
    return { id, ok: false, status: 'rejected', problems: ['打补丁时抛错，已回滚：' + ((e && e.message) || e)] };
  }
  let gate;
  try {
    gate = runGate(root, Array.from(new Set(touched)), id);
  } catch (e) {
    try { revert(root, id, touched, created); } catch (e2) { /* 同上 */ }
    return { id, ok: false, status: 'reverted', problems: ['过门时抛错，已回滚：' + ((e && e.message) || e)] };
  }
  const rec = {
    id, at: new Date().toISOString(), status: gate.ok ? 'applied' : 'reverted',
    by: 'manual', reason: patch.reason, files: touched, created, gate: gate.out, gate_ok: gate.ok,
    gate_detail: gate.detail && gate.detail.steps ? gate.detail.steps.map((s2) => ({ name: s2.name, ok: s2.ok, detail: String(s2.detail || '').slice(0, 200) })) : null
  };
  if (!gate.ok) { revert(root, id, touched, created); rec.rolled_back = true; logPatch(root, rec); return { id, ok: false, status: 'reverted', problems: [], gate: rec.gate_detail, files: touched }; }
  logPatch(root, rec);
  return { id, ok: true, status: 'applied', files: touched, created, need_restart: true, gate: rec.gate_detail };
}

/* 给每个路径文件抽 id/label/description/example，让模型按「这条问句该由谁接」选文件，
   只给文件名时它会凭字面猜（实测把团队加分的问题指给了 followup-answer）。 */
function describePaths(root) {
  const dir = path.join(root, PATH_DIR);
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !CANNOT_TOUCH.has(f)); } catch (e) { return ''; }
  return files.map((f) => {
    let src = '';
    try { src = readFile(root, path.posix.join(PATH_DIR, f)); } catch (e) { src = ''; }
    const grab = (k, n) => { const m = src.match(new RegExp(k + ":\\s*['\"`]([^'\"`]{0," + n + "})")); return m ? m[1].replace(/\s+/g, ' ').trim() : ''; };
    const lab = grab('label', 40);
    const desc = grab('description', 160);
    const ex = (src.match(/examples:\s*\[([\s\S]{0,200}?)\]/) || [])[1] || '';
    return '- ' + f + (lab ? '（' + lab + '）' : '') + '：' + desc + (ex ? '｜例：' + ex.replace(/\s+/g, ' ').replace(/['"`]/g, '').slice(0, 90) : '');
  }).join('\n');
}

/* 确定性兜底选路：问句与各路径 description/examples 做二字组重叠打分。
   模型偶尔指错文件（把团队加分的问句指给 followup-answer），这里在它明显跑偏时纠正。 */
function guessPath(root, question, symptom) {
  const text = String(question || '') + String(symptom || '');
  const clean = text.replace(/[\s，。？！、：；（）()「」"'“”]/g, '');
  const grams = new Set();
  for (let i = 0; i < clean.length - 1; i += 1) grams.add(clean.slice(i, i + 2));
  const dir = path.join(root, PATH_DIR);
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !CANNOT_TOUCH.has(f)); } catch (e) { return []; }
  return files.map((f) => {
    let src = '';
    try { src = readFile(root, path.posix.join(PATH_DIR, f)); } catch (e) { src = ''; }
    const body = src.slice(0, 1600);
    let hit = 0;
    grams.forEach((g) => { if (body.indexOf(g) >= 0) hit += 1; });
    return { file: f, score: grams.size ? hit / grams.size : 0 };
  }).sort((a, b) => b.score - a.score);
}

/* 「库里到底有没有这条规则」不该让模型说了算——它会误判成 clause_missing 把该修的也放走。
   这里用确定性证据核对：期望里的数字/条款号能不能在已发布条款里找到。找得到就说明库里有依据，
   只是说得不对，按写法问题继续改；找不到才真的该去补库。 */
function ruleEvidence(root, expected, serviceId) {
  let pub = {};
  try { pub = JSON.parse(fs.readFileSync(path.join(root, 'data/published-rules.json'), 'utf8')); } catch (e) { return { hit: false, nums: [] }; }
  const entry = (serviceId && pub[serviceId]) || Object.values(pub)[0] || {};
  const pack = entry.pack || (entry.clauses ? entry : null) || {};
  const clauses = Array.isArray(pack.clauses) ? pack.clauses : [];
  const text = clauses.map((c) => String(c.clause_id || '') + ' ' + String(c.text || '')).join('\n');
  const nums = (String(expected || '').match(/\d+(?:\.\d+)?/g) || []).filter((n) => text.indexOf(n) >= 0);
  return { hit: nums.length > 0, nums: Array.from(new Set(nums)).slice(0, 3) };
}

/* 主入口：给一条症状，让它自己写补丁 → 校验 → 备份 → 应用 → 过门 → 通过保留 / 失败回滚 */
export async function runPathPatch({ root, budget, symptom, question, expected, serviceId = '', dryRun = false, deadlineMs = 240000, asi = '' }) {
  const id = stamp();
  const started = Date.now();
  /* 夜间无人值守跑这个 job 必须能自己收手：限流时单次 ask 能拖一两分钟，
     不设死线会让整轮巡检挂在这里。超时一律不改文件，只回报一句。 */
  const overdue = () => Date.now() - started > deadlineMs;
  const TIMEUP = { id, ok: false, status: 'rejected', problems: ['超过时间预算（' + Math.round(deadlineMs / 1000) + 's），本轮不改，等下次巡检'] };
  let pathsNow = '';
  try {
    pathsNow = describePaths(root);
  } catch (e) { pathsNow = ''; }

  if (budget.exhausted()) return { id, ok: false, skipped: '预算用尽' };

  /* 两阶段：先让它指着文件说「改哪里」，再把该文件全文给它写精确替换。
     一上来就给清单要 find/replace，模型只能凭想象编片段（实测编出来的一句都不在文件里）。 */
  let pick = null;
  if (overdue()) return TIMEUP;
  if (!budget.exhausted()) {
    try {
      const rawPick = await budget.ask([
        { role: 'system', content: '你是路径维护员。先判这条反馈的病在哪，再决定要不要动代码。只输出 JSON：{"cause":"wording|reroute|clause_missing|none","file":"要改的文件名，不改则留空","new_path_name":"新增路径时的 snake_case.js","plan":"一句话说明改什么"}。cause 的取法：wording=路径接对了但说的话不对（能给结论没给、顺序不对、漏了分摊说明），这种才改代码；reroute=该由另一条路径接；clause_missing=库里根本没有这条规则，改代码没用，该走补库；none=这条反馈不成立。' },
        { role: 'user', content: '【问题】' + (symptom || '') + (question ? '\n【原问句】' + question : '') + (expected ? '\n【期望】' + expected : '') + (asi ? '\n【评估器诊断】' + asi : '') + '\n【可选路径】\n' + pathsNow + '\n【提示】先判断这条问句本该由哪条路径接：能小修就填 file；只有确实没有路径能接才填 new_path_name。若诊断说问题在检索召回（gold 没进候选），cause 应填 none 或 clause_missing，不要改判定路径。' }
      ], { max_tokens: 300, temperature: 0, model: PATCH_MODEL });
      pick = parsePatch(rawPick);
    } catch (e) { pick = null; }
  }

  /* 病不在代码上就别动代码：库里没这条规则，改判定路径只会把「不知道」改得更像知道。 */
  let cause = pick && pick.cause ? String(pick.cause) : '';
  let causeNote = '';
  if (cause === 'clause_missing') {
    const ev = ruleEvidence(root, expected, serviceId);
    if (ev.hit) { cause = 'wording'; causeNote = '模型判「库里没有」，但条款里能对上 ' + ev.nums.join('/') + '，按写法问题继续改'; }
  }
  if (cause === 'clause_missing' || cause === 'none') {
    const why = cause === 'clause_missing' ? '库里没有这条规则，改路径没用，该走补库/请求导入' : '这条反馈不成立，无需改代码';
    logPatch(root, { id, at: new Date().toISOString(), status: 'rejected', symptom, question, cause, plan: pick && pick.plan, problems: [why] });
    return { id, ok: false, status: 'rejected', cause, problems: [why], plan: pick && pick.plan };
  }
  let target = pick && pick.new_path_name ? String(pick.new_path_name) : (pick && pick.file ? path.basename(String(pick.file)) : '');
  let targetNote = '';
  if (target && !(pick && pick.new_path_name)) {
    const ranked = guessPath(root, question, symptom);
    const idx = ranked.findIndex((r) => r.file === target);
    if (idx > 2 && ranked[0]) { targetNote = '模型原选 ' + target + '，按问句实词改为 ' + ranked[0].file; target = ranked[0].file; }
  }
  /* 先试模板：模板是我们写死的代码，模型只填词表，成功率远高于它自己写。
     模板都不合适才回落到「自由写补丁」（那条路有门兜底，但成功率低）。 */
  let tplPick = null;
  if (!overdue() && !budget.exhausted() && !(pick && pick.new_path_name)) {
    try {
      const rawTpl = await budget.ask([
        { role: 'system', content: '你是路径修补员。下面有几套预置修补模板，你只需要判断这条反馈适合哪套，并填几个短词。只输出 JSON：{"template":"模板名","params":{"参数名":["短词","短词"]},"why":"一句话"}。都不适合就输出 {"template":"none"}。不要写代码。' },
        { role: 'user', content: '【学生反馈】' + String(symptom || '').slice(0, 240) + (question ? '\n【原问句】' + question : '') + (expected ? '\n【期望】' + String(expected).slice(0, 160) : '') + '\n【模板清单】\n' + templateMenu() + '\n【要求】词必须是这条问句/规则里真会出现的说法，不要造词。' }
      ], { max_tokens: 400, temperature: 0, model: PATCH_MODEL });
      tplPick = parsePatch(rawTpl);
    } catch (e) { tplPick = null; }
  }

  let ctxBlock = '';
  if (target && !(pick && pick.new_path_name)) {
    try {
      const full = readFile(root, path.posix.join(PATH_DIR, target));
      /* 带行号给模型：让它用 from/to 精确指行，比让它逐字符复制 find 稳得多 */
      const numbered = full.split('\n').map((l, i) => String(i + 1).padStart(4, ' ') + '| ' + l).join('\n');
      ctxBlock = numbered.length > 12000 ? numbered.slice(0, 12000) + '\n…文件过长，以上为前半部分' : numbered;
    } catch (e) { ctxBlock = ''; }
  }

  /* 模板优先：能套模板就不让它写代码。模板补丁的 code 是我们写的，
     所以放行逻辑改动（allowLogic），但仍然要过语法探针、复核、门。 */
  let patch = null;
  let tplError = '';
  if (tplPick && tplPick.template && tplPick.template !== 'none') {
    const built = buildTemplatePatch(root, readFile, PATH_DIR, tplPick);
    if (built.patch) patch = built.patch;
    else tplError = built.error || '模板生成失败';
  }

  let raw = '';
  if (!patch) {
    if (overdue()) return TIMEUP;
    try {
      raw = await budget.ask(promptFor({ symptom, question, expected, pathsNow, target, ctxBlock, plan: pick && pick.plan, asi }), { max_tokens: 2000, temperature: 0.1, model: PATCH_MODEL });
    } catch (e) {
      return { id, ok: false, error: '模型调用失败：' + ((e && e.message) || e) };
    }
    patch = parsePatch(raw);
  }
  let problems = validatePatch(root, patch, { requireQuote: true, allowLogic: Boolean(patch && patch.template) });
  if (!problems.length) problems = syntaxProbe(root, id, patch);
  let verify = { problems: [], status: 'skip' };
  if (!problems.length && !dryRun) {
    verify = await verifyDiff(budget, root, patch, symptom, expected);
    problems = verify.problems;
  }

  /* 自纠错一次：模型第一次经常行号数错（文件 19 行它写 123）或片段抄错一位。
     把「哪里不合法」原样回给它，比人再喊一遍有效。只重试一次，避免无限循环烧额度。 */
  if (problems.length && !budget.exhausted() && !overdue()) {
    try {
      const fixRaw = await budget.ask([
        { role: 'system', content: '你上一版的改动被安全校验拒绝了。只输出修正后的 JSON，格式不变。' },
        { role: 'user', content: '【问题】' + (symptom || '') + '\n【上一次提交】' + JSON.stringify(patch).slice(0, 1500) + '\n【被拒原因】' + problems.join('；') + (ctxBlock ? '\n【文件全文（带行号）】\n' + ctxBlock : '') + '\n【要求】只改必要的行，from/to 必须在文件行数范围内。' }
      ], { max_tokens: 1800, temperature: 0, model: PATCH_MODEL });
      const p2 = parsePatch(fixRaw);
      let probs2 = validatePatch(root, p2, { requireQuote: true });
      if (!probs2.length) probs2 = syntaxProbe(root, id, p2);
      if (!probs2.length) { patch = p2; problems = []; }
      else { problems = probs2; }
    } catch (e) { /* 重试用尽，按原 problems 处理 */ }
  }
  if (problems.length) {
    logPatch(root, { id, at: new Date().toISOString(), status: 'rejected', symptom, question, problems, reason: patch && patch.reason, template: (patch && patch.template) || null, tpl_error: tplError || null });
    return { id, ok: false, status: 'rejected', problems, reason: patch && patch.reason, raw: String(raw).slice(0, 600) };
  }

  if (dryRun) {
    logPatch(root, { id, at: new Date().toISOString(), status: 'dry_run', symptom, question, patch });
    return { id, ok: true, status: 'dry_run', patch, reason: patch.reason };
  }

  const files = []
    .concat((patch.edits || []).map((e) => path.basename(e.file)))
    .concat(patch.new_path && patch.new_path.name ? [patch.new_path.name] : []);
  backup(root, id, Array.from(new Set(files)));
  const { touched, created } = applyPatch(root, patch);

  /* 把「这次要修的那条问句」变成门的一部分：改完如果这条还是答不对，就不该留。
     期望里的数字（「最多 20 分」的 20）是能被机器检查的那部分，抽出来当断言。 */
  let extraCase = null;
  if (question) {
    const num = (String(expected || '').match(/(\d+(?:\.\d+)?)\s*(?:分|元|%|人|天)/) || [])[1];
    extraCase = {
      id: 'patch-target',
      question: String(question).slice(0, 200),
      service_id: serviceId || undefined,
      conclusion_not_null: true
    };
    if (num) extraCase.conclusion_contains = num;
  }
  const gate = runGate(root, Array.from(new Set(touched)), id, extraCase);
  const rec = {
    id, at: new Date().toISOString(), status: gate.ok ? 'applied' : 'reverted',
    symptom, question, expected, reason: patch.reason,
    files: touched, created, gate: gate.out, gate_ok: gate.ok, verify: verify.status, extra_case: extraCase ? extraCase.id : null,
    template: patch.template || null, tpl_error: tplError || null,
    gate_detail: gate.detail && gate.detail.steps ? gate.detail.steps.map((s) => ({ name: s.name, ok: s.ok, detail: String(s.detail || '').slice(0, 200) })) : null,
    duration_ms: Date.now() - started
  };
  if (!gate.ok) {
    revert(root, id, touched, created);
    rec.rolled_back = true;
    logPatch(root, rec);
    return { id, ok: false, status: 'reverted', patch, reason: patch.reason, gate: rec.gate_detail, files: touched };
  }
  rec.need_restart = true;
  logPatch(root, rec);
  return { id, ok: true, status: 'applied', patch, reason: patch.reason, gate: rec.gate_detail, files: touched, created, need_restart: true };
}

/* 读最近若干条补丁记录，给面板展示 */
export function readPatchLog(root, limit = 20) {
  const file = path.join(root, 'data/agent/ops/patch-log.jsonl');
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch (e) { return []; }
  return lines.slice(-limit).reverse().map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
}

/* 模型写模板时最常见的一种错：file 编一个不存在的文件名（如 student_feedback.js）。
   与其让它重写，不如按 anchor 反查——anchor 是逐字复制来的整行，反查出来的文件几乎不会错，
   target 也能从「let xxx =」里读出来。这一步能救回大多数「文件写错」的模板。 */
function normalizeTemplate(root, tpl, files, cands = []) {
  if (!tpl || typeof tpl !== 'object') return tpl;
  const notes = [];
  const pickTarget = (a) => { const m = String(a || '').match(/^\s*let\s+(\w+)\s*=/); return m ? m[1] : ''; };
  const srcOf = (f) => { try { return readFile(root, path.posix.join(PATH_DIR, f)); } catch (e) { return ''; } };

  /* 1) 文件写错：按 anchor 反查 */
  if (!files.includes(String(tpl.file || ''))) {
    const anchor = String(tpl.anchor || '');
    const hits = files.filter((f) => anchor && srcOf(f).split('\n').includes(anchor));
    if (hits.length === 1) { notes.push('file 纠正为 ' + hits[0]); tpl.file = hits[0]; }
  }
  if (!files.includes(String(tpl.file || ''))) return tpl;

  /* 2) anchor 抄歪：忽略行首缩进再找一次，仍要求唯一 */
  let anchor = String(tpl.anchor || '');
  const src = srcOf(String(tpl.file));
  const lines = src.split('\n');
  if (!lines.includes(anchor)) {
    const loose = anchor.trim();
    const found = lines.filter((l) => l.trim() === loose);
    if (loose && found.length === 1) { anchor = found[0]; tpl.anchor = anchor; notes.push('anchor 缩进纠正'); }
  }

  /* 3) target 填错（常见是把文件名填进 target）：从 anchor 的 let 声明里读，读不到就用该文件唯一的候选 */
  const bad = !tpl.target || /\.js$/.test(String(tpl.target)) || String(tpl.target) === String(tpl.file);
  if (bad) {
    const fromAnchor = pickTarget(anchor);
    if (fromAnchor) { tpl.target = fromAnchor; notes.push('target 纠正为 ' + fromAnchor); }
    else {
      const same = cands.filter((c) => c.file === tpl.file);
      const uniq = Array.from(new Set(same.map((c) => c.target)));
      if (uniq.length === 1) { tpl.target = uniq[0]; notes.push('target 纠正为 ' + uniq[0]); }
    }
  }

  /* 4) anchor 仍然不在文件里：该文件只有一个候选锚点时，直接换成它（后面还有演练兜着） */
  if (anchor && !srcOf(String(tpl.file)).split('\n').includes(anchor)) {
    const same = cands.filter((c) => c.file === tpl.file);
    const uniq = Array.from(new Set(same.map((c) => c.anchor)));
    if (uniq.length === 1) { tpl.anchor = uniq[0]; tpl.target = pickTarget(uniq[0]) || tpl.target; notes.push('anchor 换成该文件唯一候选'); }
  }

  /* 5) actions 字段名写歪：模型常用 trigger/keywords/if 代替 when、boost/hit 代替 prefer。
     这里按别名收一次，收不到的整条动作丢弃——宁可少一条，也不要留一条永远不触发的模板。 */
  const pick = (o, keys) => {
    for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
    return '';
  };
  let acts = Array.isArray(tpl.actions) ? tpl.actions : [];
  if (!acts.length && (tpl.when || tpl.prefer || tpl.demote)) {
    acts = [{ type: tpl.demote ? 'demote' : 'reorder', when: tpl.when, prefer: tpl.prefer, demote: tpl.demote }];
    notes.push('actions 从顶层字段补出');
  }
  acts = acts.map((a) => {
    if (!a || typeof a !== 'object') return a;
    const when = pick(a, ['when', 'trigger', 'triggers', 'keywords', 'kw', 'if', 'condition', '触发词', '条件']);
    if (a.type === 'reorder' || !a.type) {
      const prefer = pick(a, ['prefer', 'prefers', 'boost', 'hit', 'priority', '优先', '提升']);
      return { type: 'reorder', when, prefer };
    }
    if (a.type === 'demote') {
      const demote = pick(a, ['demote', 'demotes', 'suppress', 'down', '降权', '后压', '压后']);
      return { type: 'demote', when, demote };
    }
    return a;
  }).filter((a) => a && typeof a === 'object');
  if (acts.length !== (Array.isArray(tpl.actions) ? tpl.actions.length : 0)) notes.push('动作已按别名归一');
  tpl.actions = acts.slice(0, 2);

  if (notes.length) tpl._fixed = notes.join('；');
  return tpl;
}

/* ---------- 让 AI 自己写模板 ----------
 * 模板是声明式 JSON，AI 写它不涉及执行权，所以这条路可以放开给它。
 * 但写出来必须自己证明能用：先演练（语法 + 目标问句真跑），过了才进库，状态是 trial。
 * 返回的问题清单会原样回给模型让它改一版，最多两轮。
 */
export async function runTemplateAuthoring({ root, budget, symptom, question, expected, serviceId = '', maxRounds = 2 }) {
  const id = stamp();
  /* 校准点：把每个可改文件里「let 声明的数组变量」当锚点候选给模型，
     它不用猜行号，只需挑一行 + 填词表。 */
  const cands = [];
  let files = [];
  try { files = fs.readdirSync(path.join(root, PATH_DIR)).filter((f) => f.endsWith('.js') && !CANNOT_TOUCH.has(f)); } catch (e) { files = []; }
  files.forEach((f) => {
    let src = '';
    try { src = readFile(root, path.posix.join(PATH_DIR, f)); } catch (e) { return; }
    src.split('\n').forEach((l) => {
      const m = l.match(/^\s*let\s+(\w+)\s*=\s*.{0,80}(\[|\(|topClauses|find|map)/);
      if (m) cands.push({ file: f, target: m[1], anchor: l });
    });
  });

  const dsl = [
    '【模板 DSL】只允许这两种动作，不要写代码：',
    '1) {"type":"reorder","when":"词表","prefer":"词表"} —— 把数组里匹配 prefer 的那一项移到最前',
    '2) {"type":"demote","when":"词表","demote":"词表"} —— 把匹配 demote 的项压到最后',
    '词表写法：when / prefer / demote 都直接写字符串数组，例如 "when":["保研","科研分"]、"prefer":["科研分上限","科研加分"]。',
    '每个词 2-4 个汉字，不要写整句、不要写标点、不要留空数组。',
    '不要用 trigger / keywords / boost 之类别的字段名——只能用 when / prefer / demote。'
  ].join('\n');

  let lastProblems = [];
  let lastRaw = '';
  for (let round = 0; round < maxRounds; round += 1) {
    if (budget.exhausted()) return { id, ok: false, problems: ['预算用尽'] };
    let raw = '';
    try {
      raw = await budget.ask([
        { role: 'system', content: '你是修补模板作者。只输出一份 JSON 模板，不要写代码、不要解释。字段：name(小写蛇形)、file(只能是【可改文件】里列出的名字，不许自己编)、anchor(必须从候选里原样复制整行)、target(候选里的变量名)、describe(治什么毛病)、params(参数说明)、actions(见 DSL)、sample({"question":"一个能触发的问句","service_id":"","params":{...}})。' },
        { role: 'user', content: '【学生反馈】' + String(symptom || '').slice(0, 240) + (question ? '\n【原问句】' + question : '') + (expected ? '\n【期望】' + String(expected).slice(0, 160) : '')
          + '\n' + dsl
          + '\n【可用锚点所属文件（file 只能从这几个里选）】' + Array.from(new Set(cands.map((c) => c.file))).join('、')
          + '\n【锚点候选（file | target | 整行原文）】\n' + cands.slice(0, 40).map((c) => c.file + ' | ' + c.target + ' | ' + c.anchor.trim()).join('\n')
          + (round ? '\n【上一版被拒原因】' + lastProblems.join('；') + '\n请改一版。' : '')
          + '\n【要求】file 必须来自上面这份清单；anchor 必须逐字复制候选里的整行；target 用冒号左边那个变量名。模板要能真正改变这类问句的回答顺序；sample.question 必须是这类问句里的一句。' }
      ], { max_tokens: 900, temperature: 0, model: PATCH_MODEL });
    } catch (e) {
      return { id, ok: false, error: '模型调用失败：' + ((e && e.message) || e) };
    }
    lastRaw = String(raw || '').slice(0, 1200);
    let tpl = parsePatch(raw);
    if (!tpl || !tpl.name) { lastProblems = ['模型没给出可解析的模板 JSON']; continue; }
    tpl = normalizeTemplate(root, tpl, files, cands);
    /* 模型常把「算分路径」当成可模板化目标，但那里没有可重排的数组变量。
       与其让它硬造一个坏模板，不如直接判失败并说清：这类要新动作类型，得人工扩 DSL。 */
    const anchorFiles = Array.from(new Set(cands.map((c) => c.file)));
    if (tpl.file && !anchorFiles.includes(String(tpl.file))) {
      lastProblems = ['选了 ' + tpl.file + '，但该文件里没有可重排的数组锚点（当前只支持 ' + anchorFiles.join('、') + '）；这类要新增动作类型，得人工扩 DSL'];
      continue;
    }
    if (tpl._fixed) tpl.describe = String(tpl.describe || '') + '（' + tpl._fixed + '）';
    const trial = await trialTemplate(root, tpl);
    if (trial.ok) {
      /* 同名模板已经落地过：不要再写一遍把状态从 applied 打回 trial */
      const existed = listTemplates(root).find((t) => t.name === String(tpl.name));
      if (existed && existed.status === 'applied') {
        return { id, ok: true, template: existed, preview: trial.preview, rounds: round + 1, reused: true };
      }
      const saved = saveTemplate(root, Object.assign({}, tpl, { status: 'trial', source: 'ai', symptom: String(symptom || '').slice(0, 200), service_id: serviceId || '' }));
      return { id, ok: true, template: saved, preview: trial.preview, rounds: round + 1 };
    }
    lastProblems = trial.problems;
  }
  return { id, ok: false, problems: lastProblems, raw: lastRaw };
}
