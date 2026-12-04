/* 联网查询路径：用户明确说「帮我上网搜一下」时，以搜索结果为主体作答。
 *
 * 为什么单独一条路径：原来的联网是「回答完规则问题，末尾附两条线索」，
 * 那是给「库里查不到」补料用的。用户显式要求搜索时，他要的是搜索结果本身，
 * 给他一段规则 + 两条链接，在他看来就是「根本没上网」。
 *
 * 这条路径只做一件事：搜，然后把搜到的标题、站点、链接如实列出来，
 * 并说清楚「这是网上结果，不是本资料库收录的原文」。
 */
import { makeBrief } from '../brief.js';
import { webSearch } from '../websearch.js';
import { explainCompetition } from './competition-catalog.js';

export const meta = {
  id: 'web_lookup',
  label: '联网查询',
  description: '用户明确要求上网搜索、查网上的通知或资料（不属于本资料库收录的校园规则）',
  examples: ['帮我上网搜一下厦大 2026 保研通知', '网上查一下国家奖学金多少钱', '搜一下航空航天学院推免名单'],
  serviceTypes: [],
  priority: 30,
  requiredEntities: [],
  searchHints: [],
  tools: [],
  maxSteps: 1,
  fallbackPath: 'out_of_scope',
  answerPrompt: '只复述搜到的标题与站点，按相关性列 2-4 条；必须说明这是网上结果、需要点开核实，不能当作本资料库的条款引用。搜不到就说搜不到，不要说「没有这项规定」。'
};

export async function run(ctx) {
  const q = ctx.searchQuery || ctx.text || '';
  /* LLM1 也可能直接选中本路径（用户话说得像要搜），这时 ctx 里没有现成结果，自己补一次 */
  let r = ctx.webResult;
  if (!r || !Array.isArray(r.items)) {
    try {
      r = await webSearch(ctx.root, q, { k: 4, prefer: 'remote' });
    } catch (e) {
      r = { items: [], note: String((e && e.message) || '搜索失败') };
    }
  }
  /* 搜索结果只按「词面命中率」过了一次闸（0.5），问「推免办法」仍会带出「辅修简章」这种。
   * 这里按查询核心词再排一次：命中的排前面，一条都不命中的最多留一条垫底。 */
  const core = String(q)
    .replace(/(厦门大学|厦大|帮我|麻烦|请|上网|网上|联网|在线|搜索|搜一下|搜|查一下|查|找一下|找|看一下|看|一下|20\d\d|年|的)/g, ' ')
    .split(/[\s，,、/。？?！!]+/)
    .filter((t) => t.length >= 2);
  const relOf = (it) => {
    const hay = (String(it.title || '') + ' ' + String(it.snippet || it.content || '')).toLowerCase();
    return core.filter((t) => hay.includes(t.toLowerCase())).length;
  };
  const ranked = (r.items || []).map((it) => ({ it, rel: relOf(it) })).sort((a, b) => b.rel - a.rel);
  const strong = ranked.filter((x) => x.rel > 0).map((x) => x.it);
  /* 一条核心词都不命中的，只留官网/高校站点（至少是「这个学校有这页」的线索）；
     第三方站点的泛结果（「2026年日历」这类）列出来只会让人以为搜索坏了 */
  const weak = ranked.filter((x) => x.rel === 0 && /厦大官网|高校官网/.test(x.it.site || '')).map((x) => x.it);
  const items = (strong.length ? strong : weak.slice(0, 2)).slice(0, 4);
  /* 事件类查询（「华教杯是什么」「上网搜 XX 比赛」）：认定库里有没有这一条，
     比搜索结果更该先说。只说「没搜到」，学生并不知道加分到底算不算。 */
  const isContest = /竞赛|比赛|赛事|大赛|杯/.test(q);
  const exp = isContest ? explainCompetition(q) : null;
  const inCatalog = !!(exp && exp.item);
  const catalogNote = isContest && !inCatalog
    ? '学院《学业竞赛等级认定库（2025-2026）》里没有这项赛事的记录，所以级别和加分都无法确认。'
    : '';
  if (!items.length) {
    return makeBrief({
      path_id: 'web_lookup', service_id: ctx.serviceId, user_question: q,
      fallback_text: '这次联网没搜到像样的结果——不是没有这项规定，是搜索没捞到。'
        + (catalogNote ? catalogNote : '')
        + '可以换成「学校全称 + 学院 + 事项 + 年份」再让我搜一次，或者直接去官网通知页、学院办公室确认。',
      conclusion: '这次联网没搜到像样的结果' + (r.note && /不可用|失败/.test(r.note) ? '（' + r.note + '）' : ''),
      notes: catalogNote,
      allowed_claims: ['说明是「这次没搜到」，不等于没有这项规定'].concat(catalogNote ? ['说明学院认定库里没有这项赛事，级别与加分无法确认'] : ['建议换成「学校全称 + 学院 + 事项 + 年份」再搜，或者直接去官网通知页、学院办公室确认']),
      forbidden_claims: ['不要说「没有这项规定」', '不要把「没搜到」等同于「不存在」', '不得编造赛事级别或加分分值'],
      style: '两句话，不超过 80 字'
    });
  }
  return makeBrief({
    path_id: 'web_lookup', service_id: ctx.serviceId, user_question: q,
    citations: items.map((it) => ({
      clause_id: 'WEB-' + (it.site || 'SRC'),
      heading: String(it.title || '').slice(0, 60),
      quote: String(it.snippet || it.content || it.title || '网上搜索结果').slice(0, 200),
      version: '网络',
      url: it.url || ''
    })),
    /* conclusion 必须写：brief-gate 的意图覆盖检查靠它判断「有没有答到问点上」，
       只给标题列表时会被判 INTENT_MISS，整条掉回模板排版 */
    conclusion: '这次联网搜「' + q + '」，搜到下面这些页面线索（' + (r.source === 'authority' ? '厦大官网索引' : '站外搜索引擎') + '）',
    notes: '以上是站外搜索结果，不是本资料库收录的规则原文。' + (catalogNote ? catalogNote : ''),
    allowed_claims: ['以上是网上搜索到的线索，不是本资料库收录的原文，需要点开核实之后再用'].concat(catalogNote ? ['说明学院认定库里没有这项赛事，级别与加分无法确认'] : []),
    forbidden_claims: ['不要把站外内容当条款引用', '不要据此判资格或算分'],
    style: '先一句说搜到了什么方向，再列 2-4 条标题与站点；不超过 120 字'
  });
}
