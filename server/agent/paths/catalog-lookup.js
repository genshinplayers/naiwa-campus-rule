/* 赛事级别查询：三库对照。
 *   ① 学院《学业竞赛等级认定库》—— 决定加几分，唯一加分依据
 *   ② 校级《本科生学业竞赛项目库》—— 只说明学校认它是几级赛事
 *   ③ 两库都没有 —— 才是真的「不在任何库里」
 * 之前只有 ①，学生问「ACM 能加多少分」会被回「库外赛事不予加分」，
 * 但校库里 ACM-ICPC 是国家级顶级赛事，这么答等于答错。
 */
import { makeBrief } from '../brief.js';
import { topClauses, toCitation } from './_shared.js';
import {
  resolveLevel, describeLevel, matchBank, describeBankLevel,
  describeField, listByTopic, explainCompetition, asksAboutContent
} from './competition-catalog.js';

export const meta = {
  id: 'catalog_lookup',
  label: '赛事级别与介绍查询',
  description: '用户问某个比赛属于什么级别、学校认不认、能不能加分，或问某个比赛比什么、有哪些某类竞赛',
  examples: ['ACM 算几级赛事', '蓝桥杯学校认吗', '这个比赛在竞赛库里吗', 'RoboMaster 是什么比赛', '有什么英语相关的竞赛'],
  serviceTypes: ['graduate-recommendation', 'comprehensive-assessment', 'national', 'inspirational'],
  priority: 12,
  requiredEntities: [],
  searchHints: ['竞赛库', '认定', '级别', '国家级', '省级', '竞赛介绍', '比什么', '哪些竞赛'],
  tools: ['load_rule_pack'],
  maxSteps: 3,
  fallbackPath: 'rule_lookup',
  answerPrompt: '先说级别以及依据哪个库；认定库没有、校库有时必须点明「加分仍以学院认定库为准」。'
};


/* 「ACM」「iGEM」这类缩写，LLM1 会把 keywords 展开成「程序设计竞赛」，
   再拿去做核心词/LCS 匹配就会误配到「福建省大学生程序设计竞赛（省级）」。
   缩写一律不走认定库弱匹配，交给校级项目库按别名查。 */
const ACRONYM_CONTEST = /(^|[^a-z])(acm|icpc|igem|cupt)([^a-z]|$)|蓝桥/i;

export async function run(ctx) {
  const pack = ctx.pack;
  const text = [ctx.text].concat(ctx.keywords || []).filter(Boolean).join(' ');
  const acronym = ACRONYM_CONTEST.test(ctx.text || '') || ACRONYM_CONTEST.test(String(ctx.text || '').trim());
  const known = acronym ? { item: null, candidates: [], level: '' } : resolveLevel(ctx.text || '');

  /* ⓪ 按类列清单：「有什么英语相关的竞赛」「保研加分的外语竞赛有哪些」
     带方向词就列，顺带说清加分口径；只有问「哪个加分最多」才留给推荐路径。 */
  const askList = /推荐|哪些|有什么|有没有|哪几|一类|这类|类别|能参加|可以参加|该打|值得|适合|来几个|介绍几个|能加|可以加|算不算/.test(String(ctx.text || ''));
  const askScore = /加分|分值|几分|算多少|算分/.test(String(ctx.text || ''));
  const askRank = /最多|最高|前几|排名|排第一|哪个更/.test(String(ctx.text || ''));
  const topicRaw = listByTopic(ctx.text || '', 12);
  /* 纠正句（「不是数学建模，只是数学相关」）：把被否掉的那一类从清单里剔掉。
     只按名字过滤不够——MathorCup 这类名字里没有「数学建模」，分类却是数学建模。 */
  const excl = String(ctx.exclude || '').trim();
  const dropModeling = /数学建模|数模/.test(excl);
  const topic = excl
    ? Object.assign({}, topicRaw, {
      items: topicRaw.items.filter((i) => {
        const name = String(i.name || '');
        if (dropModeling) {
          return !/数学建模/.test(String(i.category || '') + name) && !(i.tags || []).includes('数学建模');
        }
        return !name.includes(excl);
      })
    })
    : topicRaw;
  if ((askList || ctx.forceList) && !askRank && topic.items.length >= 2) {
    const n = Math.min(topic.items.length, 8);
    const picked = topic.items.slice(0, n);
    const lines = picked.map((i) => i.name + '（' + (i.level_raw || describeLevel(i)) + '）');
    return makeBrief({
      path_id: 'catalog_lookup', service_id: ctx.serviceId, user_question: ctx.text,
      citations: picked.map((i) => ({
        clause_id: '认定库-' + (i.no || String(i.name).slice(0, 6)), heading: i.name,
        quote: (i.level_raw || describeLevel(i)) + '；' + describeField(i) + '；' + String(i.intro || '').slice(0, 60)
      })),
      allowed_claims: [
        '认定库里属于「' + topic.topics.join('、') + '」方向的竞赛共 ' + picked.length + ' 项，其中这几项级别较高或较常用',
        '清单：' + lines.join('；')
      ].concat(excl ? ['已按你的说明排除「' + excl + '」这一类'] : []).concat(askScore ? [
        '这几项都在学院认定库里，属于可加分的范围；具体分值按级别对应分值表计分，认定库以外的赛事不加分',
        '同一方面多项只取一项、同质化赛事累计有上限，报之前先按级别核对'
      ] : []),
      forbidden_claims: ['不得给出未经条款支持的具体分值', '不得把库外赛事混进清单', '不得编造赛事内容'],
      next_question: { question: '想细看哪一项的赛制，或者要我按加分口径排？', options: picked.slice(0, 3).map((i) => ({ label: i.name.slice(0, 18), value: i.name + ' 是什么比赛' })) },
      style: (askScore
        ? '先报类别和总项数，一行一项列 5–8 项并带级别，最后一句点明「加分只认认定库、分值按级别对应」；不超过 240 字'
        : '先报类别和总项数，再用一行一项列 5–8 项并带级别；最后问一句要不要细看；不超过 220 字')
    });
  }

  /* ① 问「这个比赛比什么」→ 用库内简介答，级别一起给（学生最终要的是加分） */
  if (asksAboutContent(ctx.text || '')) {
    const exp = explainCompetition(ctx.text || '') || (known.item && known.item.intro ? { item: known.item, intro: known.item.intro, rivals: [] } : null);
    if (exp && exp.item) {
      const it = exp.item;
      return makeBrief({
        path_id: 'catalog_lookup', service_id: ctx.serviceId, user_question: ctx.text,
        citations: [{
          clause_id: '认定库-' + (it.no || String(it.name).slice(0, 6)), heading: it.name,
          quote: describeField(it) + '；' + it.intro + '；认定级别：' + (it.level_raw || describeLevel(it))
        }].concat(topClauses(pack, ctx.text, 1).map((c) => toCitation(c, pack, ctx.text))),
        allowed_claims: [
          it.name + '：' + it.intro,
          '学科方向归为' + describeField(it) + '，在学院认定库中为' + describeLevel(it) + '（原文：' + (it.level_raw || it.level) + '）'
        ].concat(exp.rivals && exp.rivals.length ? ['另有一项相近赛事：' + exp.rivals.map((r) => r.name).join('、') + '，不要混为一谈'] : []),
        forbidden_claims: ['不得编造届次、奖项名额、历年获奖情况', '不得给出具体加分分值', '不得把简介说成学院文件原文'],
        next_question: null,
        style: '先用一两句说清这是什么比赛、比什么，再补一句认定级别和学科方向；不超过 140 字'
      });
    }
  }

  /* ① 学院认定库命中且唯一 → 这就是加分依据 */
  if (known.item && !(known.candidates && known.candidates.length > 1)) {
    const it = known.item;
    return makeBrief({
      path_id: 'catalog_lookup', service_id: ctx.serviceId, user_question: ctx.text,
      citations: [{
        clause_id: '认定库-' + (it.no || String(it.name).slice(0, 6)), heading: it.name,
        quote: '级别：' + (it.level_raw || it.level) + '（' + describeLevel(it) + '）；认定库 = 加分依据'
      }].concat(topClauses(pack, ctx.text, 1).map((c) => toCitation(c, pack, ctx.text))),
      allowed_claims: [
        it.name + '在学院《学业竞赛等级认定库（2025-2026）》中认定为' + describeLevel(it) + '（原文：' + (it.level_raw || it.level) + '）',
        '该库是加分定级依据，级别确定后按对应分值表计分'
      ],
      forbidden_claims: ['不得给出具体分值（那是分值计算路径的事）', '不得说该赛事不在库里'],
      next_question: null,
      style: '一句话给级别并点明依据哪条认定库，再补一句分值要按级别查表；不超过 90 字'
    });
  }

  /* ② 多义：库里同名不同级，列出来让人选 */
  if (known.candidates && known.candidates.length > 1) {
    return makeBrief({
      path_id: 'catalog_lookup', service_id: ctx.serviceId, user_question: ctx.text,
      citations: known.candidates.slice(0, 4).map((c) => ({
        clause_id: '认定库-' + (c.no || String(c.name).slice(0, 6)), heading: c.name,
        quote: '级别：' + (c.level_raw || c.level)
      })),
      allowed_claims: ['这几个同名赛事在认定库里级别不同，需要确认具体是哪一个']
        .concat(known.candidates.slice(0, 4).map((c) => c.name + '：' + (c.level_raw || c.level))),
      forbidden_claims: ['不得挑一个直接给结论'],
      next_question: { question: '你参加的是哪一个？', options: known.candidates.slice(0, 4).map((c) => ({ label: c.name.slice(0, 18), value: c.name })) },
      style: '列出候选并问一句，不要给分值；不超过 120 字'
    });
  }

  /* ③ 认定库没有 → 查校级项目库 */
  const bank = matchBank(text);
  if (bank.length) {
    const top = bank[0].item;
    const list = bank.slice(0, 3).map((b) => b.item.name + '：' + describeBankLevel(b.item));
    return makeBrief({
      path_id: 'catalog_lookup', service_id: ctx.serviceId, user_question: ctx.text,
      citations: bank.slice(0, 3).map((b) => ({
        clause_id: '校库-' + (b.item.no || 'NA'), heading: b.item.name,
        quote: '校级《本科生学业竞赛项目库（2021 修订）》认定为' + describeBankLevel(b.item)
      })),
      allowed_claims: [
        '学院《学业竞赛等级认定库（2025-2026）》未收录' + top.name + '（该库是唯一加分依据）',
        '校级《本科生学业竞赛项目库》把它列为 —— ' + list.join('；'),
        '按 R-18，加分只认学院认定库，所以能不能按该级别加分需要学院奖学金评审组认定'
      ],
      forbidden_claims: ['不得直接按校库级别给加分结论', '不得说该赛事「不算竞赛」或「不予加分」了事'],
      next_question: { question: '要不要我按校库级别先算一遍分值，作为向学院申请的依据？', options: [{ label: '按校库级别算' }, { label: '先看认定规则' }] },
      style: '先说校库级别，再说加分须学院认定，最后给一句可操作的下一步；不超过 140 字'
    });
  }

  /* ④ 两库都没有 */
  return makeBrief({
    path_id: 'catalog_lookup', service_id: ctx.serviceId, user_question: ctx.text,
    citations: [],
    allowed_claims: ['学院认定库和校级学业竞赛项目库都没有检索到这个赛事', '需要赛事全称或主办单位才能进一步核对'],
    forbidden_claims: ['不得断言该赛事不能加分', '不得猜级别'],
    next_question: { question: '赛事全称或主办单位是什么？' },
    style: '说明两库都没检索到，请补全称；不超过 90 字'
  });
}
