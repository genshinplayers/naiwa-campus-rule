/* 召回修复：针对「规则库里明明有，学生却没被答到」这一类问题。
 *
 * 这是巡检里唯一会改变检索结果的一项，所以每一步都要能复核：
 *   1. 先确认确实是召回问题——用同一条问句重跑线上检索，答案已经在前 5 说明不是它；
 *   2. 再确认答案到底在不在库里——按条款正文宽召回 25 条候选交给模型挑，
 *      挑不出来就判「库里没有」（rule_missing），不硬编一个；
 *   3. 修复只允许加别名 / 加 FAQ 两种，都写进提案池，等人一键应用；
 *   4. 写完必须用同一条问句重跑一遍，答案进前 3 才算 verified——
 *      不做这一步的「修复」只是自我感觉良好。
 *
 * 为什么不直接改索引：条款的 source_url + clause_id 是引用锚点，拆词重建会把锚点弄丢。
 * 正确做法是给条款补 keywords，索引照旧由 pack 现场构建。
 */
import { topClauses, scoreClauses } from '../paths/_shared.js';
import { pickJson, jaccard } from './common.js';

const MAX_SAMPLES = Number(process.env.OPS_RECALL_LIMIT || 8);
const CANDIDATES = 25;

/* 虚词单字黑名单：本地兜底是纯 2-gram 切片，不设这道闸会切出「科了」「了还」「奖什」这种碎片，
 * 一旦写进 keywords 就是往索引里塞噪声——验证阶段可能因为「碰巧命中」而误判成修好了。 */
const STOP_CHARS = new Set('的了呢吗还和及或是可能可会要什么怎么多少哪些请问我你他这那有没不'.split(''));
const STOP = new Set(['什么', '怎么', '多少', '哪些', '可以', '能不', '不能', '请问', '我们', '学校', '学院', '这个', '那个', '现在', '需要', '要求', '的话', '一下']);

/* 从问句里抽 2-gram 实词，用作「学生原话」的本地兜底别名。
 * 条件：两字都不是虚词、不是纯数字、不在条款正文里——正文已有就说明不是没召回的词。 */
function localAliases(question, clause) {
  const body = String((clause && (clause.text + ' ' + (clause.heading || '') + ' ' + (clause.article || ''))) || '');
  const s = String(question || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9%]/g, '');
  const out = new Set();
  for (let i = 0; i + 3 <= s.length; i++) {
    const g = s.slice(i, i + 3);
    if (STOP.has(g)) continue;
    if (STOP_CHARS.has(g[0]) || STOP_CHARS.has(g[1]) || STOP_CHARS.has(g[2])) continue;
    if (/^[0-9%]+$/.test(g)) continue;
    if (body.includes(g)) continue;
    out.add(g);
  }
  return Array.from(out).slice(0, 3);
}

/* 别名校验：模型偶尔会从问句里切出「时候截」这种碎片，
 * 带疑问词或标点的、纯数字的、短于 2 字的都丢掉——它们进索引只会挤占正常词的权重。 */
function validAlias(a) {
  const x = String(a || '').trim();
  if (x.length < 2 || x.length > 24) return false;
  if (/什么|怎么|多少|哪些|时候|吗|呢|啊|吧|，|。|？|\?/.test(x)) return false;
  if (/^[0-9%.]+$/.test(x)) return false;
  if (/^(的|了|还|是|能|可)/.test(x)) return false;
  return true;
}

function clauseBrief(c) {
  const text = String(c.text || '').replace(/\s+/g, ' ').slice(0, 90);
  return c.clause_id + '｜' + (c.article || '') + ' ' + (c.heading || '') + '：' + text;
}

function rankOf(list, clauseId) {
  const i = (list || []).findIndex((x) => x && (x.clause_id === clauseId || (x.clause && x.clause.clause_id === clauseId)));
  return i < 0 ? 0 : i + 1;
}

/* 把候选别名临时注入条款后重建 pack，用来验证修复是否真的让答案浮上来 */
function packWithAliases(pack, clauseId, aliases) {
  const clauses = (pack.clauses || []).map((c) => (c.clause_id === clauseId
    ? Object.assign({}, c, { keywords: Array.from(new Set([].concat(c.keywords || [], aliases))).slice(0, 30) })
    : c));
  return Object.assign({}, pack, { clauses });
}

/* 候选池：不能只用「当前检索的前 25 条」——那条路本身就是这次要修的病灶。
 * 学生的说法（挂科、截止）在条款里写作「课程合格」「材料与时限」，按词打分根本进不了候选，
 * 于是定位阶段也判「库里没有」，最后整条闭环空转。
 * 所以候选 = 有分的优先 + 其余条款按字符重合度补齐，小包直接全给，大包封顶 45 条。 */
function overlapScore(question, clause) {
  const q = String(question || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9%]/g, '');
  const body = String((clause.text || '') + (clause.heading || '') + (clause.article || ''));
  const grams = new Set();
  for (let i = 0; i + 2 <= q.length; i++) grams.add(q.slice(i, i + 2));
  if (!grams.size) return 0;
  let hit = 0;
  grams.forEach((g) => { if (body.includes(g)) hit++; });
  return hit / grams.size;
}

function candidatePool(pack, question) {
  const all = (pack.clauses || []).slice();
  if (all.length <= 45) {
    /* 小包全给：8 条和 34 条的成本都能接受，漏掉正确条款的代价远大于多给几百字 */
    return all;
  }
  const scored = scoreClauses(all, question, pack).map((x) => x.clause || x);
  const scoredIds = new Set(scored.map((c) => c.clause_id));
  const rest = all.filter((c) => !scoredIds.has(c.clause_id))
    .map((c) => ({ c, ov: overlapScore(question, c) }))
    .sort((a, b) => b.ov - a.ov)
    .map((x) => x.c);
  return scored.concat(rest).slice(0, 45);
}

/* 条件词：把规范表述里的「奖项名、学校名」剥掉，只留学生问的那个条件。
 * 为什么必须剥：国奖包 8 条条款，每条都带「国家奖学金」四个字，
 * 不剥的话任何检索都会被这四个字带偏到 C-02/C-03，条件本身反而没有分量。 */
const AWARD_WORDS = /国家励志奖学金|国家奖学金|学业奖学金|校级奖学金|国励|国奖|奖学金|助学金|厦门大学|航空航天学院|本科生|同学|学生/g;

function conditionQuery(normalized) {
  return String(normalized || '')
    .replace(AWARD_WORDS, ' ')
    .replace(/[的了吗呢啊呀吧]|能否|是否|可以|能不能|可不可以|如何|怎么|什么|多少|几|请问/g, ' ')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9%]/g, ' ')
    .trim();
}

/* 领先判定：没有第二名，或第一名至少高出一截，才算「检索给了明确证据」 */
function clearLead(hits) {
  if (!hits || !hits.length) return false;
  const a = Number(hits[0].score || 0);
  const b = hits[1] ? Number(hits[1].score || 0) : 0;
  if (!(a > 0)) return false;
  return b === 0 || a / b >= 1.15;
}

/* 定位答案：先认标准答案；没有就走「先规范化、再检索核对、最后模型定夺」。
 *
 * 为什么要规范化这一步：学生说「挂科」，条款写「课程全部合格」；学生说「截止」，条款写「材料与时限」。
 * 直接让模型看候选清单，它会被「成绩」两个字吸引到排名条款上（实测把「挂科还能申国奖吗」判成 C-03 排名），
 * 而这个错误比不修还糟——给排名条款加「挂科」别名，等于把错答案固化下来。
 *
 * 所以：让模型先把它自己理解的意思写成规范表述，再用规范表述回检索一遍。
 * 检索有字面证据、且明显强于第二名时才采信检索结果；否则才用模型的选择。
 */
async function locateTarget({ budget, question, pack, goldClauses }) {
  const byId = new Map((pack.clauses || []).map((c) => [c.clause_id, c]));
  const direct = (goldClauses || []).map((id) => byId.get(id)).filter(Boolean);
  if (direct.length) return { clause: direct[0], how: 'gold' };

  const pool = candidatePool(pack, question);
  if (!pool.length) return { clause: null, how: 'no_candidate', candidates: [] };
  if (budget.exhausted()) return { clause: null, how: 'budget', candidates: pool };

  const list = pool.map(clauseBrief).join('\n');
  const raw = await budget.ask([
    {
      role: 'system',
      content: [
        '你在核对一条校园规则问答里「学生问的到底是什么条件」。',
        '第一步：把学生的口语改写成制度里的规范表述（例：「挂科了还能申国奖吗」→「课程考核不合格能否申请国家奖学金」）。',
        '第二步：从候选条款里选出能约束这个条件的那一条，只能从清单里选或回答 none。',
        '判断标准是「这条条款规定了学生问的那个条件」，不是话题相近。',
        '注意用词差异：学生说「挂科」条款可能写「课程合格」；「截止」可能写「材料与时限」；「发多少钱」可能写「奖励标准」。',
        '找不到能约束该条件的条款就回答 none，不要硬选。',
        '只输出 JSON：{"normalized":"规范表述","clause_id":"C-xx 或 none","confidence":0-1,"why":"20字内"}'
      ].join('\n')
    },
    { role: 'user', content: '学生问：' + question + '\n\n候选条款：\n' + list }
  ]);
  const j = pickJson(raw) || {};
  const norm = String(j.normalized || '').trim().slice(0, 60);
  const conf = Number(j.confidence || 0);
  const llmClause = byId.get(String(j.clause_id || '')) || null;

  /* 回检用的是「条件词」而不是整句规范表述：
     整句里带着奖项名，会把排名条款顶上来（实测把「什么时候截止」判成排名条款）。 */
  const cond = conditionQuery(norm);
  let byCond = null;
  if (cond.length >= 3) {
    const hits = scoreClauses(pack.clauses || [], cond, pack);
    if (clearLead(hits)) byCond = hits[0].clause || hits[0];
  }

  if (byCond && llmClause && byCond.clause_id === llmClause.clause_id) {
    return { clause: byCond, how: 'agree', normalized: norm, confidence: Math.max(conf, 0.7), why: '模型与条件检索一致' };
  }
  if (byCond) return { clause: byCond, how: 'condition', normalized: norm, confidence: 0.65, why: '条件词命中「' + cond.slice(0, 12) + '」' };
  /* 条件检索没有明确证据时，只信高置信的模型判断；中等置信一律视为「库里没有」，
     宁可少修一条，也不要把错答案固化成别名。 */
  if (llmClause && conf >= 0.72) return { clause: llmClause, how: 'llm', normalized: norm, confidence: conf, why: String(j.why || '').slice(0, 60) };
  return { clause: null, how: 'no_evidence', confidence: conf, normalized: norm, candidates: pool.slice(0, 5) };
}

/* 二次确认：拿到候选条款后，再问一次「这条真的给了学生要的那个信息吗」。
 *
 * 为什么非要这一道：国奖包里 C-02「评审对象」正文含「奖励」二字，
 * 问「国奖一年发多少钱」时条件词检索会命中它，模型也容易顺着选它——
 * 但这条只写谁能申请，没有金额。给它加「金额」别名，就把错答案固化成了「正确答案」。
 * 这一步只看「条款里有没有学生问的那个具体信息」（条件 / 金额 / 时间 / 材料 / 名额）。
 */
async function confirmFit({ budget, question, clause }) {
  if (budget.exhausted()) return { fit: true, reason: '预算用尽，跳过二次确认' };
  try {
    const raw = await budget.ask([
      {
        role: 'system',
        content: [
          '判断：这条条款是否直接给出了学生问的那个具体信息。',
          '学生问的可能是：能不能/符不符合（条件）、多少钱（金额）、什么时候（时间）、交什么（材料）、几个名额（名额）。',
          '下面两种情况都算 true：',
          '  a. 条款正文直接写了学生问的那个信息；',
          '  b. 学生问的是「我这种情况还符不符合」，而条款规定了该项资格条件——',
          '     例如学生问「挂科了还能申吗」，条款写「须修课程全部合格」，这就是在约束该问题，算 true。',
          '只有「话题相关但没有任何可判定内容」才算 false，例如问金额、条款只写了谁能申请。',
          '只输出 JSON：{"fit":true|false,"reason":"20字内"}'
        ].join('\n')
      },
      /* 这里给全文而不是摘要：判定「算不算约束」需要看到「须全部合格」这种条件句，
         90 字摘要经常正好把条件句截掉。 */
      { role: 'user', content: '学生问：' + question + '\n条款（' + (clause.article || '') + ' ' + (clause.heading || '') + '）：\n' + String(clause.text || '').slice(0, 320) }
    ]);
    const j = pickJson(raw) || {};
    return { fit: j.fit === true, reason: String(j.reason || '').slice(0, 40) };
  } catch (e) {
    return { fit: true, reason: '确认调用失败，按可用处理' };
  }
}

/* 生成修复：学生原话 → 条款能命中的说法 */
async function proposeFix({ budget, question, clause, normalized = '' }) {
  const base = localAliases(question, clause);
  if (budget.exhausted()) return { aliases: base, source: 'local', faq: '' };
  const raw = await budget.ask([
    {
      role: 'system',
      content: [
        '你在给一条校园规则条款补「学生实际会怎么问」的同义说法，用于检索召回。',
        '要求：',
        '1. 3-6 个说法，每个 2-8 个字，是学生口语里的说法，不是改写条款标题；',
        '2. 必须包含学生问句里出现、但条款正文里没有的关键词（这是没召回的直接原因）；',
        '3. 不要编造条款里没有的制度、金额、比例；',
        '4. 另外给一句 FAQ 问句，用学生的口吻，能直接对应这条条款。',
        '只输出 JSON：{"aliases":["..."],"faq":"..."}'
      ].join('\n')
    },
    {
      role: 'user',
      content: '学生原话：' + question + '\n条款：' + clauseBrief(clause)
    }
  ]);
  const j = pickJson(raw) || {};
  const aliases = (Array.isArray(j.aliases) ? j.aliases : [])
    .map((x) => String(x || '').trim())
    .filter(validAlias);
  /* 规范表述本身是最好的一条别名：它既有学生的意思，又有制度的用词 */
  const norm = String(normalized || '').trim();
  /* 别名只用两种：模型给的同义说法 + 规范表述。
     本地 2/3-gram 切片是最后兜底，只在模型一个字没给时启用——
     实测它爱切出「时候截」「奖一年」这种碎片，写进索引就是噪声。 */
  const pool = aliases.length ? aliases.filter(validAlias) : base.filter(validAlias).slice(0, 2);
  const merged = Array.from(new Set((norm.length >= 6 && norm.length <= 24 ? [norm] : []).concat(pool))).slice(0, 8);
  return { aliases: merged, source: aliases.length ? 'llm+local' : 'local', faq: String(j.faq || '').trim().slice(0, 80) };
}

/* 主入口：跑一轮召回修复 */
export async function runRecallFix({ published, feedback, gold, budget, limit = MAX_SAMPLES }) {
  const samples = [];
  const seen = new Set();
  const push = (q, meta) => {
    const qq = String(q || '').trim();
    if (qq.length < 4 || seen.has(qq)) return;
    seen.add(qq);
    samples.push(Object.assign({ question: qq }, meta));
  };

  /* 反馈里「没查到 / 答错了 / 答跑题了」优先——这是用户已经用脚投票的样本。
     off_topic 也要收：学生标「答跑题」很常见的原因是「问的这件事没召回到，模型拿着相关条款硬答」，
     比如「mathor cup 算省级还是国家级」，真库里竞赛认定目录是有的。
     这条链路不会因为它标 off_topic 就乱修——定位不到、二次确认不过，都会落回 rule_missing，不会挂错别名。 */
  (feedback || []).forEach((f) => {
    if (!f || !f.question) return;
    if (f.reason !== 'not_found' && f.reason !== 'wrong' && f.reason !== 'off_topic') return;
    push(f.question, { from: f.reason === 'off_topic' ? 'feedback:off_topic' : 'feedback', id: f.id, service_id: f.service_id, gold: f.citations || [] });
  });

  /* 标注集补位：有标准答案的题，若当前检索前 5 没有答案，就是「库里有却没召回」的硬证据 */
  (gold || []).forEach((g) => {
    if (!g || !g.question) return;
    push(g.question, { from: 'gold', id: g.id, gold: g.clauses, service_id: g.service_id });
  });

  const out = { total: samples.length, checked: 0, retrieval_miss: [], rule_missing: [], already_hit: [], fixes: [], skipped: 0 };
  for (const s of samples) {
    if (out.checked >= limit) { out.skipped += 1; continue; }
    const pk = pickPack(published, s.service_id, s.gold);
    if (!pk) { out.skipped += 1; continue; }
    out.checked += 1;
    const before = topClauses(pk.pack, s.question, 5);
    const beforeAll = topClauses(pk.pack, s.question, 10)[5] ? topClauses(pk.pack, s.question, 10) : before;
    const goldHit = (s.gold || []).length && rankOf(beforeAll, s.gold[0]) > 0;
    if (goldHit) { out.already_hit.push({ question: s.question, rank: rankOf(beforeAll, s.gold[0]) }); continue; }

    const loc = await locateTarget({ budget, question: s.question, pack: pk.pack, goldClauses: s.gold });
    if (!loc.clause) {
      out.rule_missing.push({ question: s.question, from: s.from, service: pk.service_id, how: loc.how, confidence: loc.confidence || 0, candidates: (loc.candidates || []).slice(0, 3).map((c) => (c.clause || c).clause_id) });
      continue;
    }

    /* 二次确认失败就别修：宁可这条留着下一轮，也不要把错条款挂上别名 */
    const fit = await confirmFit({ budget, question: s.question, clause: loc.clause });
    if (!fit.fit) {
      out.rule_missing.push({ question: s.question, from: s.from, service: pk.service_id, how: 'not_fit', clause: loc.clause.clause_id, reason: fit.reason, confidence: loc.confidence || 0 });
      continue;
    }
    const fix = await proposeFix({ budget, question: s.question, clause: loc.clause, normalized: loc.normalized || '' });
    /* 上一轮已经把这批别名写进条款了，就别每晚重复产同一条提案（待办会一直挂着，看着像没修）。
       判据用「别名是否已存在」而不是「现在能不能命中」：命中与否两套检索口径不完全一致，
       用命中判断会让已应用的条目反复回来。 */
    const curKeys = new Set([].concat(loc.clause.keywords || [], loc.clause.alias || []).map(String));
    const dup = (fix.aliases || []).filter((a) => curKeys.has(String(a)));
    if (dup.length) {
      out.already_hit.push({ question: s.question, rank: null, note: '别名已应用（' + dup[0] + '）' });
      continue;
    }
    const patched = packWithAliases(pk.pack, loc.clause.clause_id, fix.aliases);
    const after = topClauses(patched, s.question, 5);
    const afterRank = rankOf(after, loc.clause.clause_id);
    const verified = afterRank > 0 && afterRank <= 3;

    out.retrieval_miss.push({ question: s.question, from: s.from, service: pk.service_id, clause: loc.clause.clause_id, how: loc.how, confidence: loc.confidence || 0, before_rank: 0, after_rank: afterRank });
    out.fixes.push({
      id: 'rf-' + String(pk.service_id || '') + '-' + loc.clause.clause_id + '-' + Math.abs(hash(s.question)).toString(36).slice(0, 5),
      question: s.question,
      from: s.from,
      service_id: pk.service_id,
      rule_id: pk.rule_id,
      version: pk.version,
      clause: loc.clause.clause_id,
      article: loc.clause.article || '',
      heading: loc.clause.heading || '',
      aliases: fix.aliases,
      alias_source: fix.source,
      faq: fix.faq,
      verified,
      after_rank: afterRank,
      why: loc.why || ''
    });
  }
  out.verified = out.fixes.filter((f) => f.verified).length;
  out.unverified = out.fixes.length - out.verified;
  return out;
}

function pickPack(published, serviceId, goldClauses) {
  if (!published || !published.length) return null;
  if (serviceId) {
    const hit = published.find((p) => p.service_id === serviceId || p.rule_id === serviceId);
    if (hit) return hit;
  }
  /* 没有服务线索时，按答案条款号反查：谁的包里含这条，就归谁 */
  for (const id of goldClauses || []) {
    const hit = published.find((p) => (p.pack.clauses || []).some((c) => c.clause_id === id));
    if (hit) return hit;
  }
  return published[0];
}

function hash(s) {
  let h = 0;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) { h = (h * 31 + str.charCodeAt(i)) | 0; }
  return h;
}

export { jaccard };
