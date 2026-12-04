/* 缺口雷达：把「学生问了、我们答不上来」的问句，变成一份「该去导哪份文件」的清单。
 *
 * 为什么这一项优先级最高：线上 5 条反馈里 3 条是「没查到」，13 次诊断里 5 次是检索没召回、
 * 1 次是规则缺失。答不上来的第一原因不是模型笨，是规则库里压根没有那份文件。
 * 而「缺哪份文件」这件事，现在没人系统性地统计——都是学生问了、管理员凭印象去官网翻。
 *
 * 做法刻意保守：
 *   1. 只用「已经确认答不上」的样本（点踩没查到 + 召回修复判定库里没有的），不猜；
 *   2. 先按字符相似度聚簇，同一件事问十遍算一个缺口，不刷数量；
 *   3. 每簇最多问一次模型「这大概是什么文件」，模型说不出就只列问句，
 *      绝不编一个文件名让管理员去找——找不到的文件比没有清单更浪费时间。
 */
import { cluster, jaccard } from './common.js';
import { pickJson } from './common.js';
import { scoreClauses } from '../paths/_shared.js';

const MAX_CLUSTERS = Number(process.env.OPS_GAP_CLUSTERS || 5);

export function collectGapSamples({ feedback, recallMissing }) {
  const items = [];
  (feedback || []).forEach((f) => {
    if (f && f.question && (f.reason === 'not_found' || f.reason === 'other')) {
      items.push({ question: String(f.question), from: 'feedback', service_id: f.service_id || '', at: f.at || '' });
    }
  });
  (recallMissing || []).forEach((m) => {
    if (m && m.question) items.push({ question: String(m.question), from: 'recall', service_id: m.service || '', at: '' });
  });
  return items;
}

/* 本地兜底：从问句里抽关键词，给管理员一个能直接粘进官网搜索框的词 */
export function searchKeywords(question) {
  const s = String(question || '');
  const picked = [];
  const rules = [
    [/国家奖学金|国奖/, '国家奖学金'],
    [/国家励志|国励/, '国家励志奖学金'],
    [/综合测评|综测/, '综合素质测评'],
    [/推荐免试|推免|保研/, '推荐免试研究生'],
    [/转专业/, '转专业'],
    [/缓考/, '缓考'],
    [/重修/, '重修'],
    [/免修/, '免修'],
    [/学分认定|学分转换/, '学分认定'],
    [/困难|贫困/, '家庭经济困难'],
    [/勤工助学/, '勤工助学'],
    [/助学贷款|还款/, '助学贷款'],
    [/荣誉称号|三好|优秀学生干部/, '荣誉称号'],
    [/违纪|处分/, '违纪处分'],
    [/志愿|工时/, '志愿服务'],
    [/竞赛|比赛/, '学科竞赛']
  ];
  rules.forEach(([re, word]) => { if (re.test(s)) picked.push(word); });
  return Array.from(new Set(picked)).slice(0, 4);
}

/* 先看库里是不是其实有：很多「答不上来」不是缺文件，是没召回。
 * 不先分这个流，雷达就会让管理员去官网导一份本来就在库里的文件。 */
/* 问句要的是「哪种信息」。光看分数会误判：
   「国家奖学金一年多少钱」会命中「国奖与国励不能兼得」那条（都含「国家奖学金」四个字），
   分数还挺高，于是一句「库里已有」就把真正的缺口盖掉了——用户看到的就是「它说我库里有，可根本没答案」。
   所以命中之后还要核对：条款正文里到底有没有问句要的那类信息。 */
const INTENT_RULES = [
  { key: 'money', q: /多少钱|多少元|发多少|给多少|金额|奖金|资助标准|奖励标准|几万|多少钱/, c: /元|万元|金额|奖励标准|资助标准|奖金/ , lack: '金额' },
  { key: 'deadline', q: /什么时候|截止|几号|期限|时限|ddl|最晚/, c: /截止|前提交|前完成|日期|工作日|时限|以前/, lack: '时限' },
  { key: 'quota', q: /名额|几个|多少人|比例是多少/, c: /名额|比例|不超过|名以内|\d+\s*名/, lack: '名额比例' },
  { key: 'material', q: /材料|交什么|带什么|怎么申请|如何申请|流程/, c: /材料|申请|提交|流程|表格|证明/, lack: '材料清单' },
  { key: 'condition', q: /条件|要求|能不能|可以吗|够不够|资格/, c: /条件|要求|应当|须|必须|具备/, lack: '条件要求' },
  { key: 'effect', q: /什么影响|会怎样|后果|取消|追回|处理/, c: /取消|追回|影响|处理|不予/, lack: '后果处理' }
];
function intentOf(q) {
  for (const r of INTENT_RULES) if (r.q.test(String(q || ''))) return r;
  return null;
}

function coveredBy(published, question) {
  let best = null;
  (published || []).forEach((pk) => {
    const hits = scoreClauses(pk.pack.clauses || [], question, pk.pack);
    if (!hits.length) return;
    const a = Number(hits[0].score || 0);
    const b = hits[1] ? Number(hits[1].score || 0) : 0;
    if (!(a > 0)) return;
    if (b > 0 && a / b < 1.3) return;
    const c = hits[0].clause || hits[0];
    /* 意图核对：问金额的那条，条款里连「元」都没有，就不算覆盖 */
    const want = intentOf(question);
    if (want && !want.c.test(String(c.text || '') + ' ' + String(c.heading || ''))) return;
    if (!best || a > best.score) best = { service: pk.service_id, clause: c.clause_id, heading: c.heading || c.article || '', score: Number(a.toFixed(2)) };
  });
  return best;
}

export async function runGapRadar({ feedback, recallMissing, budget, published }) {
  const samples = collectGapSamples({ feedback, recallMissing });
  if (!samples.length) return { total: 0, clusters: [], note: '本轮没有「答不上来」的样本' };

  const groups = cluster(samples, 0.6).slice(0, MAX_CLUSTERS);
  const out = [];
  for (const g of groups) {
    const reps = g.items.slice(0, 3).map((x) => x.question);
    const covered = coveredBy(published, g.rep);
    const base = {
      topic: g.rep,
      covered,
      count: g.items.length,
      samples: reps,
      services: Array.from(new Set(g.items.map((x) => x.service_id).filter(Boolean))),
      keywords: searchKeywords(g.rep),
      doc: '',
      where: '',
      why: '',
      source: 'local'
    };
    /* 库里已有相关条款：这条归「没召回」，不再花模型预算去猜文件 */
    if (covered) {
      base.why = '库里已有『' + covered.clause + ' ' + String(covered.heading).slice(0, 12) + '』，先查为什么没召回';
      base.keywords = searchKeywords(g.rep);
      out.push(base);
      continue;
    }
    if (!budget.exhausted()) {
      try {
        const raw = await budget.ask([
          {
            role: 'system',
            content: [
              '你是高校学生事务的规则库维护者。下面是一组学生问了、但我们规则库里查不到的问题。',
              '请判断：这最可能是缺哪一份正式文件（如「XX大学本科生XX管理办法」）？应该在哪个官方栏目找？',
              '要求：',
              '1. 只想「最可能的一两份」，不要罗列一堆；',
              '2. 给不出有把握的文件名就留空字符串，不要编；',
              '3. where 写栏目路径（如「厦门大学教务处-规章制度」），不确定就留空；',
              '4. 另外给 2-4 个官网搜索框里能直接用的关键词。',
              '只输出 JSON：{"doc":"","where":"","keywords":["..."],"why":"30字内"}'
            ].join('\n')
          },
          { role: 'user', content: '学生问题：\n' + reps.map((q, i) => (i + 1) + '. ' + q).join('\n') }
        ]);
        const j = pickJson(raw) || {};
        base.doc = String(j.doc || '').slice(0, 60);
        base.where = String(j.where || '').slice(0, 60);
        base.why = String(j.why || '').slice(0, 60);
        const kw = (Array.isArray(j.keywords) ? j.keywords : []).map((x) => String(x || '').trim()).filter((x) => x && x.length <= 12);
        if (kw.length) base.keywords = Array.from(new Set(kw.concat(base.keywords))).slice(0, 5);
        base.source = 'llm';
      } catch (e) {
        base.why = e && e.budget ? '模型预算用尽，只列问句' : '模型调用失败，只列问句';
      }
    }
    out.push(base);
  }
  return {
    total: samples.length,
    clusters: out,
    note: out.some((c) => !c.doc) ? '部分聚类没能确定文件，先按关键词去官网翻' : ''
  };
}

export { jaccard };
