/* 回填黄金片段字段：记下「回答这条问题时应当引用的那一条原文」。
 *
 * 为什么需要：现有评测只衡量「找没找到条款」（hit@k），不衡量「答的是不是这一条」。
 * 问「国奖一年多少钱」，检索命中《评审对象》也算 hit@1，回答引用了它同样能过 judge，
 * 但答案对用户没有用处。golden_passage 把「应当命中的条款 + 该问句对应的原文窗口」
 * 固化下来，评测才能区分「命中」与「命中且正确」。
 *
 * 关键教训（v1 作废原因）：第一版直接取检索 top1 回填，抽查三条全错——
 * 「大一能申请国奖吗」命中《家庭经济困难认定》，「国奖多少钱」命中《评审对象》。
 * 检索本来就有误差，用它当黄金标准，等于把误差固化成判卷答案：
 * 系统答对了反而被判错。评测基准绝不能由被评测的组件自己生成。
 *
 * v2 改为从人工核验过的回复里反查事实，再回定位条款：
 *   1. 从 reply_targeted / reply_final 抽数字短语（8000 元、前 10%、20 小时、6 门）；
 *   2. 在包内统计每个短语出现在哪些条款，按 1/文档频率 加权；
 *   3. 取加权命中最高的一条作为 golden_passage，origin 记 answer_match；
 *   4. 回复里没有可用的数字短语时才退回检索，origin 记 retrieval，
 *      评测时这类只作提示、不进严格命中率。
 * 只读规则库与案例，不调模型，可反复重跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { topClauses, clipForQuery } from '../server/agent/paths/_shared.js';

const ROOT = process.cwd();
const RULES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/published-rules.json'), 'utf8'));
const DIR = path.join(ROOT, 'data/agent/cases');

/* 数字 + 单位：这是条款里最硬的事实，也是回复里最不可能被改写的部分。
   纯百分号单独抽会把「前 10%」拆碎，所以把「前 N%」「N 小时」整体保留。 */
/* 只抽「有辨识度」的事实：金额、百分比、时长、门数、年级。
   刻意排除年/月/日——「2026 年」几乎每条条款都有，抽它等于给所有条款平均投票，
   实测把「大一能申请国奖吗」指到了《转专业》（只因那条写着 2026 年 7 月）。 */
const FACT_RE = /(?:前\s*)?\d+(?:\.\d+)?\s*(?:%|％|元|万元|小时|个|门|分|人|次)|[一二三四五六七八九十]\s*年级/g;

function factsOf(text) {
  const s = String(text || '').replace(/[，。；、]/g, ' ');
  const out = new Set();
  for (const m of s.match(FACT_RE) || []) out.add(m.replace(/\s+/g, '').replace('％', '%'));
  return [...out];
}


/* 标题字面重合：回复里经常直接写出条款标题的词（「奖励对象」「材料与时限」「兼得限制」），
   这是比数字更广的信号——说明性问答往往没有数字，但会复述标题。
   只算 2-gram 覆盖率，不做长度归一化：标题短，长标题不该因为字多而更容易命中。 */
function bigrams(str) {
  const t = String(str || '').replace(/[\s（）()·、，,。：:；;]/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

const norm = (s) => String(s || '').replace(/\s+/g, '').replace('％', '%');

const stats = { total: 0, answer_match: 0, retrieval: 0, null_gap: 0, null_need_info: 0, null_no_hit: 0, null_not_in_pack: 0, weak: 0 };

for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.json') && /golden/.test(x))) {
  const fp = path.join(DIR, f);
  const obj = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const arr = Array.isArray(obj) ? obj : (obj.cases || []);
  let changed = 0;

  for (const c of arr) {
    if (!c || !c.case_id) continue;
    stats.total += 1;
    if (c.expected_conclusion === 'gap') { c.golden_passage = null; stats.null_gap += 1; changed += 1; continue; }
    if (c.expected_conclusion === 'need_info') { c.golden_passage = null; stats.null_need_info += 1; changed += 1; continue; }

    const entry = RULES[c.service_id];
    const pack = entry && entry.pack;
    if (!pack || !Array.isArray(pack.clauses) || !pack.clauses.length) { c.golden_passage = null; stats.null_no_hit += 1; continue; }

    /* 必须优先 reply_final：reply_targeted 是「信息缺失，不能据这一个条件……」的通用模板，
       同一服务下十几条案例共用一段话，事实全是「前10%」「20工时」，
       用它反查会把所有案例都指向排名条款。reply_final 才是针对本问题的答复。 */
    const answer = String(c.reply_final || c.reply_targeted || '');
    let facts = factsOf(answer).slice(0, 12);

    /* 问题类型对齐：问金额就只认金额类事实，问排名只认百分比。
       不这么做的后果很直观——「国奖一年多少钱」的答复里同时有「前10%」和「10000元」，
       两个短语各自只出现在一条条款时权重相同，取谁都算「并列」，
       Map 的遍历顺序决定结果，等于抛硬币。 */
    const TYPE_RULES = [
      { type: 'money', q: /多少钱|金额|奖励标准|每年|一年|每月|多少元|发多少/, f: /元$/ },
      { type: 'percent', q: /排名|百分|前多少|前几|多少名/, f: /%$/ },
      { type: 'hours', q: /小时|志愿|工时|服务时长/, f: /小时$/ },
      { type: 'count', q: /几门|多少门|几项|几个|几份/, f: /(门|项|个|份)$/ }
    ];
    const qText = String(c.question || '');
    const hitType = TYPE_RULES.find((r) => r.q.test(qText));
    if (hitType && facts.some((f) => hitType.f.test(f))) {
      facts = facts.filter((f) => hitType.f.test(f));
    }

    /* 每个短语的文档频率，用于给泛短语降权：「10%」到处都有，「8000元」只在一处 */
    const df = new Map();
    const where = new Map();
    for (const cl of pack.clauses) {
      const t = norm(cl.text);
      for (const f of facts) {
        if (!t.includes(f)) continue;
        df.set(f, (df.get(f) || 0) + 1);
        if (!where.has(f)) where.set(f, []);
        where.get(f).push(cl.clause_id || cl.article);
      }
    }
    const score = new Map();
    for (const f of facts) {
      const n = df.get(f) || 0;
      if (!n) continue;
      const w = 1 / n;
      for (const id of where.get(f)) score.set(id, (score.get(id) || 0) + w);
    }

    /* 标题通道：回复复述了哪个标题，就指向哪条。权重低于事实（事实权重 1，标题 0.6） */
    const ansBi = bigrams(answer);
    const headScore = new Map();
    for (const cl of pack.clauses) {
      const hb = bigrams(cl.heading);
      if (hb.size < 2) continue;
      let hit = 0;
      for (const b of hb) if (ansBi.has(b)) hit += 1;
      const cov = hit / hb.size;
      if (cov >= 0.5) headScore.set(cl.clause_id || cl.article, cov * 0.6);
    }
    for (const [id, v] of headScore) score.set(id, (score.get(id) || 0) + v);

    let best = null, bestScore = 0;
    for (const [id, v] of score) if (v > bestScore) { bestScore = v; best = id; }

    if (best && bestScore >= 0.5) {
      const cl = pack.clauses.find((x) => (x.clause_id || x.article) === best);
      c.golden_passage = {
        clause_id: best,
        heading: (cl && cl.heading) || '',
        quote: String(clipForQuery((cl && cl.text) || '', c.question, 120) || '').trim(),
        matched_facts: facts.filter((f) => norm(cl.text).includes(f)).slice(0, 6),
        origin: (facts.some((f) => norm(cl.text).includes(f)) ? 'answer_match' : 'heading_match'),
        rule_id: pack.rule_id,
        version: pack.version
      };
      stats.answer_match += 1;
      changed += 1;
      continue;
    }

    /* 答复里的事实一条都不在包内：这通常不是案例的问题，而是包缺条款。
       「国奖一年多少钱」答复写 10000 元，而 2026 通知包里只有 9 条、没有奖励标准，
       正是这种情况。标成 answer_not_in_pack，交给数据侧补条款，不硬凑一条充数。 */
    if (facts.length && !score.size) {
      c.golden_passage = null;
      c.golden_passage_reason = 'answer_not_in_pack';
      stats.null_not_in_pack = (stats.null_not_in_pack || 0) + 1;
      changed += 1;
      continue;
    }

    /* 回复里没有可反查的数字（多为「说明性」问答），退回检索，但明确标注低置信 */
    let hits = [];
    try { hits = topClauses(pack, c.question, 1); } catch (e) { hits = []; }
    if (!hits.length) { c.golden_passage = null; stats.null_no_hit += 1; continue; }
    const top = hits[0];
    c.golden_passage = {
      clause_id: top.clause_id || top.article || '',
      heading: top.heading || '',
      quote: String(clipForQuery(top.text, c.question, 120) || '').trim(),
      matched_facts: [],
      origin: 'retrieval',
      rule_id: pack.rule_id,
      version: pack.version
    };
    stats.retrieval += 1; stats.weak += 1;
    changed += 1;
  }

  if (changed) {
    if (Array.isArray(obj)) fs.writeFileSync(fp, JSON.stringify(arr, null, 1), 'utf8');
    else { obj.cases = arr; fs.writeFileSync(fp, JSON.stringify(obj, null, 1), 'utf8'); }
  }
  console.log(f.padEnd(30), '更新', changed);
}

console.log('\n合计', JSON.stringify(stats, null, 0));
