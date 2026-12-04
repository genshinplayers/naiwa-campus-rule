/* 规则包体检：扫描已发布包，产出「可以直接修」的候选提案。
 *
 * 与 diagnose.js 的分工：
 *   diagnose 是「用户反馈 → 工单 → 调模型定位原因 → 出草稿」，一条一条来，要花 token；
 *   propose 是「全量静态扫描 → 出候选」，不调模型，秒级返回。
 * 两者最后都落到 apply.js，共享备份、原子写、409 冲突与生产绑定同步。
 *
 * 借自 Wiki.js 3 的 Check & Fix Content（backend/helpers/contentFixes.ts）三点：
 * 修复是纯函数、先预览后保存、保存时用内容哈希复核。奶蛙缺的正是第一层，
 * 这里补上；预览与复核由 apply.js 已有机制承担。
 *
 * 提案只描述「问题 + 建议改动 + 前后对比」，不写盘。是否应用由人决定。
 */
import fs from 'node:fs';
import path from 'node:path';

/* 条款标题 → 学生实际会怎么问。
   只补标题本身不含这些说法的条款，不改已有 keywords，避免覆盖人工维护过的别名。 */
const ALIAS_HINTS = [
  { re: /评审对象|申请对象|奖励对象/, words: ['谁能申请', '申请条件', '面向谁'] },
  { re: /排名/, words: ['排名要求', '名次', '前多少'] },
  { re: /奖励标准|金额|标准/, words: ['多少钱', '奖励金额', '发多少'] },
  { re: /材料/, words: ['交什么', '要准备什么', '材料清单'] },
  { re: /时限|时间|截止/, words: ['什么时候截止', '截止日期', '多久'] },
  { re: /兼得|重复获得/, words: ['能不能同时拿', '重复获得'] },
  { re: /课程|合格|挂科/, words: ['挂科', '不及格', '补考'] },
  { re: /困难认定/, words: ['贫困证明', '困难生'] },
  { re: /名额|指标/, words: ['几个名额', '多少人'] },
  { re: /志愿|工时|服务/, words: ['志愿时长', '工时'] }
];

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return d; } };

/* 提案 id 必须稳定：同一条问题反复扫描要得到同一个 id，
   否则「已应用」的状态对不上，界面会把修过的又列一遍。 */
function proposalId(serviceId, clause, type) {
  return 'fx-' + String(serviceId || '').replace(/[^a-z0-9-]/gi, '') + '-' + String(clause || '').replace(/[^a-zA-Z0-9-]/g, '') + '-' + type;
}

/* 已应用的提案记在 data/agent/repair/applied.json，扫描时跳过；
   重复提案不会重复弹出来，也不会被误当成新问题统计。 */
export function loadApplied(root) {
  return readJson(path.join(root, 'data/agent/repair/applied.json'), {}) || {};
}

export function markApplied(root, ids, by) {
  const file = path.join(root, 'data/agent/repair/applied.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const all = loadApplied(root);
  const at = new Date().toISOString();
  for (const id of ids) all[id] = { at: at, by: by || 'admin' };
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1), 'utf8');
  fs.renameSync(tmp, file);
  return all;
}

export function scanProposals(root, opts = {}) {
  const only = String(opts.service || '');
  const rules = readJson(path.join(root, 'data/published-rules.json'), {});
  const applied = loadApplied(root);
  const proposals = [];
  const summary = { packs: 0, rules: 0, bindings: 0, clauses: 0, alias_missing: 0, heading_missing: 0, empty_text: 0, applied_skipped: 0 };

  /* 一个规则包会同时绑定多个服务（国奖/国励/奖学金共用一份办法，转专业/缓考共用学籍规定）。
     按 rule_id 去重，否则同一条 C-02 会在 3 个服务下各提一次，勾选全部会重复写同一处。 */
  /* 条款 → 绑定了它的服务列表：召回修复只知道条款号，得反查该写到哪个服务的包上 */
  const clauseIndex = new Map();
  for (const [sid, e] of Object.entries(rules)) {
    const pk = e && e.pack;
    if (!pk || !Array.isArray(pk.clauses)) continue;
    pk.clauses.forEach((c) => {
      const cid = c && c.clause_id;
      if (!cid) return;
      /* key 必须带 rule_id：C-05 这种条款号在十个包里都有，只按条款号查会把
         一条「挂科」修复同时挂到缓考、转专业、学分认定等九个不相干的包上。 */
      const key = String(pk.rule_id || '') + '#' + cid;
      if (!clauseIndex.has(key)) clauseIndex.set(key, []);
      clauseIndex.get(key).push({ serviceId: sid, ruleId: pk.rule_id, version: pk.version, keys: [].concat(c.keywords || [], c.alias || []).map(String) });
    });
  }
  const ruleServices = new Map();
  for (const [sid, e] of Object.entries(rules)) {
    const rid = e && e.pack && e.pack.rule_id;
    if (!rid) continue;
    if (!ruleServices.has(rid)) ruleServices.set(rid, []);
    ruleServices.get(rid).push(sid);
  }
  const scanned = new Set();

  for (const [serviceId, entry] of Object.entries(rules)) {
    const pack = entry && entry.pack;
    if (!pack || !Array.isArray(pack.clauses)) continue;
    if (only && !serviceId.includes(only) && !String(pack.title || '').includes(only)) continue;
    summary.bindings += 1;
    if (scanned.has(pack.rule_id)) continue;
    scanned.add(pack.rule_id);
    summary.rules += 1;
    summary.packs += 1;

    for (const c of pack.clauses) {
      summary.clauses += 1;
      const id = c.clause_id || c.article || '';
      const heading = String(c.heading || '').trim();
      const text = String(c.text || '').trim();

      /* 正文为空：进了索引也是噪声，检索命中后无法作答。只能人工补。 */
      if (text.length < 8) {
        summary.empty_text += 1;
        const pid = proposalId(serviceId, id, 'manual-empty');
        if (applied[pid]) { summary.applied_skipped += 1; continue; }
        proposals.push({
          id: pid, service_id: serviceId, rule_id: pack.rule_id, version: pack.version,
          clause: id, heading: heading, type: 'manual', severity: 'error', applicable: false,
          why: '正文为空或过短，检索命中后也无法作答',
          before: text, after: '', suggest: '按原文补全这一条，或删除'
        });
        continue;
      }

      /* 缺标题：引用时只能显示条款号，学生看不出在说哪件事 */
      if (!heading) {
        summary.heading_missing += 1;
        const pid = proposalId(serviceId, id, 'edit_clause-heading');
        if (applied[pid]) { summary.applied_skipped += 1; continue; }
        const guess = text.slice(0, 16);
        proposals.push({
          id: pid, service_id: serviceId, rule_id: pack.rule_id, version: pack.version,
          clause: id, heading: heading, type: 'edit_clause', severity: 'warn', applicable: true,
          confidence: 'medium',
          why: '条款没有标题，引用时只能显示编号',
          before: heading, after: guess,
          note: '标题取自正文前 16 字，建议改成名词短语',
          patch: { type: 'edit_clause', target: serviceId, content: { clause_id: id, text: text, heading: guess } }
        });
      }

      /* 没有任何检索别名：学生说「多少钱」，条款写「奖励标准」，字面完全不重合 */
      const kws = Array.isArray(c.keywords) ? c.keywords : [];
      const als = Array.isArray(c.alias) ? c.alias : [];
      if (!kws.length && !als.length) {
        summary.alias_missing += 1;
        const hit = ALIAS_HINTS.find((h) => h.re.test(heading) || h.re.test(text.slice(0, 60)));
        if (hit && heading) {
          const pid = proposalId(serviceId, id, 'add_alias');
          if (applied[pid]) { summary.applied_skipped += 1; continue; }
          const before = kws.length ? kws : als;
          const after = before.slice();
          hit.words.forEach((w) => { if (!after.includes(w)) after.push(w); });
          proposals.push({
            id: pid, service_id: serviceId, rule_id: pack.rule_id, version: pack.version,
            clause: id, heading: heading, type: 'add_alias', severity: 'warn', applicable: true,
            confidence: 'low',
            why: '条款没有检索别名，「' + heading + '」这类书面标题与学生口语不重合',
            before: before, after: after,
            note: '别名按标题模式生成，应用前请确认说法确实常用',
            patch: { type: 'add_alias', target: serviceId, content: { clause_id: id, keywords: hit.words } }
          });
        }
      }
    }
  }

  /* 并入后台巡检产出的「召回修复」提案。
   *
   * 静态扫描只看得到「字段缺了」，看不见「问法对不上」——那是学生真实提问才会暴露的。
   * 巡检里的召回修复会用同一条问句重跑检索验证过（verified=true 才进这里），
   * 所以这类提案的置信度比按标题模式猜出来的别名高，排在前面。
   */
  try {
    const rf = readJson(path.join(root, 'data/agent/ops/recall-fixes.json'), { items: [] });
    (rf.items || []).filter((x) => x && x.verified && Array.isArray(x.aliases) && x.aliases.length).forEach((x) => {
      const pid = 'fx-recall-' + String(x.id || '').replace(/[^a-zA-Z0-9-]/g, '');
      if (applied[pid]) { summary.applied_skipped += 1; return; }
      if (proposals.some((p) => p.id === pid)) return;
      const targets = x.rule_id ? (clauseIndex.get(String(x.rule_id) + '#' + x.clause) || []) : [];
      if (!targets.length) return;
      targets.forEach((t) => {
        /* 别名已经写进条款了就不再提：面板上挂着「可修」但实际早修好，比不显示更误导 */
        if ((t.keys || []).some((k) => x.aliases.indexOf(k) >= 0)) return;
        proposals.unshift({
          id: pid + '-' + String(t.serviceId || ''),
          service_id: t.serviceId, rule_id: t.ruleId, version: t.version,
          clause: x.clause, heading: x.heading || '',
          type: 'add_alias', severity: 'warn', applicable: true, confidence: 'high',
          why: '学生问「' + x.question + '」，库里第 ' + (x.after_rank || 1) + ' 位就能命中，但修复前没召回到',
          before: [], after: x.aliases,
          note: '来自后台巡检的召回修复，已用原问句验证生效',
          patch: { type: 'add_alias', target: t.serviceId, content: { clause_id: x.clause, keywords: x.aliases } }
        });
      });
    });
  } catch (e) { /* 巡检产物读不到不影响静态扫描 */ }

  const bySev = { error: 0, warn: 0, info: 0 };
  proposals.forEach((p) => {
    bySev[p.severity] = (bySev[p.severity] || 0) + 1;
    /* 同一条款被多个服务共用时，改一次就全生效，界面上要说清楚，免得以为只修了一个服务 */
    p.services = ruleServices.get(p.rule_id) || [p.service_id];
  });
  return {
    summary: Object.assign({}, summary, {
      proposals: proposals.length,
      applicable: proposals.filter((p) => p.applicable).length,
      manual: proposals.filter((p) => !p.applicable).length,
      by_severity: bySev
    }),
    proposals
  };
}
