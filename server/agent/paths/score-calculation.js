/* 分值计算路径：用户已有赛事/奖项事实，要一个分值。
 * 硬约束：分值必须来自规则原文。规则库没收录该赛事就明说未收录，绝不套用别赛事的分值。
 */
import { topClauses, toCitation, expandAliases, guessAwardLevel, numbersWithUnit } from './_shared.js';
import { makeBrief } from '../brief.js';
import { resolveLevel, describeLevel, matchBank, describeBankLevel } from './competition-catalog.js';
import * as ruleLookup from './rule-lookup.js';

/* 从原话里读奖级：一/二/三 等，或「省一」「国二」这类缩写 */
function rankOf(t) {
  const s = String(t || '').normalize('NFKC');
  if (/特等奖|金奖/.test(s)) return '特';
  if (/银奖/.test(s)) return '一';   /* 互联网+/挑战杯口径：一等奖(银奖) */
  if (/铜奖/.test(s)) return '二';   /* 二等奖(铜奖) */
  const m = s.match(/([一二三123])\s*等/) || s.match(/[国省]\s*([一二三123])/);
  if (!m) return '';
  return ({ 1: '一', 2: '二', 3: '三' })[m[1]] || m[1];
}

/* 分值表每一档前面的「国际/全国赛」「区域/省赛」「市赛/校赛」就是级别，
   用它过滤比看单句里有没有「省」字可靠 */
function scopeLevel(scope) {
  const s = String(scope || '');
  if (/国际|全国|国家/.test(s)) return 'national';
  if (/区域|省/.test(s)) return 'provincial';
  /* 院级单列：综测表里校级和院级是两行，不能都算成 school */
  if (/院/.test(s)) return 'college';
  if (/市|校/.test(s)) return 'school';
  return '';
}

/* 分值表每档的前缀写法：推免用「国际/全国赛」，综测用「国家级及以上」「省市级（含区域级）」 */
const SCOPE_RE = /(国际\/全国|区域\/?省|区域赛\/省|市赛\/校赛|市\/校|国家级及以上|省市级|国际级|国家级|省级|校级|院级)/;

/* 级别一律以《学业竞赛等级认定库》为准。库里没有的赛事不猜级别，交回调用方追问或说明未收录。 */
const CATALOG_PREFIX = { international: 'national', national: 'national', provincial: 'provincial', regional: 'provincial', school: 'school', college: 'college' };

/* 赛事等价的常见口语 → 库里可能出现的写法 */
const COMPETITION_HINTS = [
  { test: /apmcm|亚太.{0,6}(数学建模|数模)|asia.?pacific/i, names: ['亚太地区大学生数学建模竞赛', '亚太杯', '数学建模竞赛'] },
  { test: /cmc|数学竞赛/i, names: ['中国大学生数学竞赛', '全国大学生数学竞赛'] },
  { test: /蓝桥/, names: ['蓝桥杯'] },
  { test: /数学建模|mcm|icm|美赛/i, names: ['数学建模竞赛'] },
  { test: /计算机设计|cccc/i, names: ['计算机设计大赛'] },
  { test: /英语竞赛|neccs/i, names: ['英语竞赛'] },
  { test: /西门子/, names: ['西门子杯', '智能制造挑战赛'] },
  { test: /大创|创新创业/, names: ['创新创业训练计划'] },
  { test: /挑战杯/, names: ['挑战杯'] }
];

export const meta = {
  id: 'score_calculation',
  label: '分值计算',
  description: '用户说明了自己拿到的奖项或赛事级别，问能加多少分、怎么计分',
  examples: ['CMC 省一保研能加多少分', '我拿了蓝桥杯国二，综测加几分', '这个竞赛在推免里算几分'],
  serviceTypes: ['graduate-recommendation', 'comprehensive-assessment', 'national', 'inspirational'],
  priority: 10,
  requiredEntities: ['competition_name', 'award_level'],
  searchHints: ['赛事全称', '赛事级别', '奖项级别', '认定库', '加分'],
  tools: ['search_regulation', 'load_rule_pack', 'calculate_score'],
  maxSteps: 6,
  fallbackPath: 'rule_lookup',
  answerPrompt: '只根据 brief 的分值和公式回答，分值不得改写；未命中认定库时明确说未收录，不要用别的赛事估算。'
};


/* 「ACM」「iGEM」这类缩写，LLM1 会把 keywords 展开成「程序设计竞赛」，
   再拿去做核心词/LCS 匹配就会误配到「福建省大学生程序设计竞赛（省级）」。
   缩写一律不走认定库弱匹配，交给校级项目库按别名查。 */
const ACRONYM_CONTEST = /(^|[^a-z])(acm|icpc|igem|cupt)([^a-z]|$)|蓝桥/i;

export async function run(ctx) {
  const pack = ctx.pack;
  const text = ctx.text;
  const hours=[...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:小时|工时)/g)].at(-1);
  const volunteer=pack?.clauses?.find(c=>c.clause_id==='A-18' && /满\s*20\s*小时/.test(c.text) && /0\.05/.test(c.text) && /最高\s*3\s*分/.test(c.text));
  if(ctx.serviceId==='comprehensive-assessment' && /志愿/.test(text) && hours && volunteer && !/专项|表彰|十佳|救灾|见义勇为/.test(text)) {
    const h=Number(hours[1]),score=h<20?0:Math.min(3,Math.round(h*5)/100);
    return makeBrief({path_id:meta.id,service_id:ctx.serviceId,user_question:text,citations:[toCitation(volunteer,pack)],
      calculations:[{label:'志愿累计工时基础分（参考）',score,formula:h<20?h+'小时不足20小时，计0分':'min('+h+'×0.05,3)='+score}],
      allowed_claims:['累计工时基础分为'+score+'分','不含专项服务和表彰等其他分项；工时以志愿汇或盖章证明认定'],
      notes:'按已发布2025年修订细则参考计算，待当年文件确认；此处计算参评学年的综测工时分，不是前三学期奖学金资格工时。'});
  }
  /* 检索词 = 原话 + LLM1 解析出的关键词 */
  const kwText = [text].concat(Array.isArray(ctx.keywords) ? ctx.keywords : []).concat([ctx.searchQuery || '']).filter(Boolean).join(' ');

  /* 防守：这句话根本不是在问某个奖项值多少分（例如「保研要交什么材料」），不该给分值 */
  /* 「省一」「国二」这种省略了「奖」字的说法也要认 */
  const isLevelAsk = /级别|几级|什么级|属于哪级/.test(text);
  /* 校库能认出的赛事（如「ACM」）也算说了赛事，别因为没写「竞赛」二字就被守卫挡回去 */
  const bankEarly = matchBank(text);
  const hasAwardIntent = isLevelAsk
    /* 「加多少」「能加几分」这类口语不带「分」字，光认「加分/多少分」会把最常见问法挡回去 */
    || (/奖|竞赛|大赛|杯|赛事|比赛|挑战赛|一等奖|二等奖|三等奖|一等|二等|三等|省一|省二|省三|国一|国二|国三|金奖|银奖|铜奖/.test(text)
        && /加分|几分|多少分|加多少|能加|加几|分值|计分|算分|多少/.test(text))
    || (bankEarly.length > 0 && /加分|几分|多少分|分值|计分|算分/.test(text));
  if (!hasAwardIntent) {
    /* 综测的分项（志愿时长、宿舍内务、社会工作、论文专利）不是赛事，
       查的是分值规则本身，交给条款查询，别回「请提供赛事名称」 */
    if (ctx.pack && /志愿|工时|小时|宿舍|卫生|内务|社会工作|班委|班干部|论文|专利|软著|易班|社会实践|社团/.test(text)) {
      return ruleLookup.run(ctx);
    }
    return makeBrief({
      path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
      conclusion: null, citations: [], calculations: [],
      notes: '这句话没有具体奖项或赛事，不是分值计算问题。',
      allowed_claims: ['说明需要具体赛事与奖项等级才能算分'],
      forbidden_claims: ['不得给任何分值'],
      next_question: null,
      style: '一句话说明需要赛事名称和奖项等级；不超过 60 字'
    });
  }

  const wantRank = rankOf(text);
  const explicitLevel = guessAwardLevel(text);          /* 用户自己说的：校赛/省一/国二 */
  const acronym = ACRONYM_CONTEST.test(text) || (/^(acm|icpc|蓝桥)/i.test(String(ctx.text || '').trim()));
  /* 认定库查到的：赛事 → 级别。缩写指代直接跳过，免得被 keywords 带偏 */
  const known = acronym ? { item: null, candidates: [], level: '' } : resolveLevel(text);
  if(known.scopeGap) return makeBrief({path_id:meta.id,service_id:ctx.serviceId,user_question:text,notes:known.scopeGap,
    allowed_claims:[known.scopeGap,'未确认适用条目，暂不确定赛事级别和分值。'],next_question:{subject:'competition_name',question:'证书上的正式赛事名称和获奖年份是什么？'}});
  const inCatalog = Boolean(known.level);
  /* 「省赛银奖」「国赛金奖」这种只说了级别和奖色，guessAwardLevel 认不出来，按级别词兜一层 */
  let fallbackLevel = '';
  if (!explicitLevel) {
    if (/省赛|省级|区域赛|赛区/.test(text)) fallbackLevel = 'provincial';
    else if (/国赛|国家级|全国赛|国际赛/.test(text)) fallbackLevel = 'national';
    else if (/校赛|校级|院赛|学院赛/.test(text)) fallbackLevel = 'school';
  }
  const assessing = /comprehensive-assessment/.test(ctx.serviceId || '');
  let levelKey = explicitLevel || fallbackLevel || (!assessing && known.level ? (CATALOG_PREFIX[known.level] || '') : '');
  /* 「院赛/院级」在 guessAwardLevel 里归到 school_level，这里拆出来 */
  if (/院赛|院级|学院赛|学院级/.test(text)) levelKey = 'college';
  const levelNote = known.item
    ? '按《学业竞赛等级认定库（2025-2026）》认定为' + ({ international: '国际级', national: '国家级', provincial: '省级', regional: '区域级', school: '校级', college: '院级' })[known.level] + '赛事'
    : '';

  /* 问的是「算什么级别」而不是「加几分」：认定库有就直接报级别；认定库没有就查校级项目库 */
  if (isLevelAsk) {
    if (!known.item) {
      const bank = matchBank(text);
      if (bank.length) {
        const list = bank.slice(0, 3).map((b) => b.item.name + '：' + describeBankLevel(b.item));
        return makeBrief({
          path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
          conclusion: null, citations: bank.slice(0, 3).map((b) => ({ clause_id: '校库-' + (b.item.no || 'NA'), heading: b.item.name, quote: '校级《本科生学业竞赛项目库（2021 修订）》认定为' + describeBankLevel(b.item) })), calculations: [],
          facts: { competition: bank[0].item.name, award_level: bank[0].item.level },
          notes: '学院认定库未收录，但校级项目库有。',
          allowed_claims: ['学院《学业竞赛等级认定库（2025-2026）》未收录该赛事', '校级《本科生学业竞赛项目库》把它列为 —— ' + list.join('；'), '加分只认学院认定库，能否按该级别加分需学院评审组认定'],
          forbidden_claims: ['不得直接按校库级别给加分结论', '不得说该赛事不算竞赛'],
          next_question: null,
          style: '先说校库级别，再说加分须学院认定；不超过 130 字'
        });
      }
      return makeBrief({
        path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
        conclusion: null, citations: [], calculations: [],
        facts: { competition: '', award_level: '' },
        notes: '两库都没有这个赛事。',
        allowed_claims: ['学院认定库和校级学业竞赛项目库都没有检索到这个赛事', '需要赛事全称或主办单位才能核对'],
        forbidden_claims: ['不得断言该赛事不能加分', '不得猜级别'],
        next_question: { subject: 'competition_name', question: '赛事全称或主办单位是什么？' },
        style: '说明两库都没检索到，请补全称；不超过 90 字'
      });
    }

    const map = { international: '国际级', national: '国家级', provincial: '省级', regional: '区域级', school: '校级', college: '院级' };
    return makeBrief({
      path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
      conclusion: null,
      citations: [{ clause_id: '认定库-' + (known.item.no || 'NA'), heading: known.item.name, quote: '竞赛级别：' + (known.item.level_raw || map[known.level]) }],
      calculations: [],
      facts: { competition: known.item.name, award_level: known.level },
      notes: '按《学业竞赛等级认定库（2025-2026）》：' + known.item.name + ' 认定为' + (map[known.level] || '') + '赛事。',
      allowed_claims: [known.item.name + ' 认定为' + (map[known.level] || '') + '赛事'],
      forbidden_claims: ['不得给出加分分值以外的推断'],
      next_question: null,
      style: '直接报认定级别，并说明出自主办单位与参赛范围口径；不超过 80 字'
    });
  }

  /* A. 认定库里有多个相近赛事、级别不同：列候选让对方挑，别空问「省级还是国家级」 */
  if (!explicitLevel && !inCatalog && known.candidates.length > 1) {
    const cands = known.candidates.slice(0, 3);
    return makeBrief({
      path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
      conclusion: null, citations: [], calculations: [],
      facts: { competition: cands.map((c) => c.item.name).join(' / '), award_level: '' },
      notes: '认定库里有多个名称相近的赛事，级别不同、分值不同。',
      allowed_claims: ['说明认定库里有多个相近赛事', '请对方确认是哪一个'],
      forbidden_claims: ['不得给出任何具体分值'],
      next_question: { subject: 'competition_name', question: '认定库里有这几个相近赛事，是哪一个？', options: cands.map((c) => describeLevel(c.item)) },
      style: '列出候选赛事和级别，请对方选一个；不超过 80 字'
    });
  }

  /* B. 提到了具体赛事、但认定库查不到：按 R-18，库外赛事不予加分，不能套用别赛事分值 */
  /* 「ACM 能加多少分」里没有「竞赛/大赛」字样，但校库能认出是赛事，也要算提到了赛事 */
  const bankHit = bankEarly.length ? bankEarly : matchBank(kwText);
  const mentionsContest = (/杯|竞赛|大赛|赛事|比赛|挑战赛/.test(kwText) || bankHit.length > 0) && !/加分规则|加分上限/.test(text);
  /* 库外赛事：没说级别就拒绝（没法给分）；已说级别则照级别给，但必须提示 R-18「须在库内」 */
  const outOfCatalog = !inCatalog && !known.candidates.length && mentionsContest;
  if (outOfCatalog && !explicitLevel) {
    /* 认定库没有，但校级项目库可能有 —— 这种情况说「不予加分」会让学生以为这赛事不算数 */
    const bank = matchBank(text);
    if (bank.length) {
      const list = bank.slice(0, 3).map((b) => b.item.name + '：' + describeBankLevel(b.item));
      return makeBrief({
        path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
        conclusion: null,
        citations: bank.slice(0, 3).map((b) => ({ clause_id: '校库-' + (b.item.no || 'NA'), heading: b.item.name, quote: '校级《本科生学业竞赛项目库（2021 修订）》认定为' + describeBankLevel(b.item) })),
        calculations: [],
        facts: { competition: bank[0].item.name, award_level: bank[0].item.level },
        notes: '认定库未收录，校库有；加分须学院评审组认定。',
        allowed_claims: ['学院《学业竞赛等级认定库（2025-2026）》未收录该赛事', '校级《本科生学业竞赛项目库》把它列为 —— ' + list.join('；'), '按 R-18，加分只认学院认定库，按该级别加分需学院奖学金评审组认定', '确认是哪一档后我可以给出对应分值作参考'],
        forbidden_claims: ['不得说该赛事不予加分或不算竞赛', '不得直接按校库级别当作已认定'],
        next_question: { subject: 'competition_name', question: '要不要按校库级别先算一版分值？', options: [{ label: '按校库级别算' }, { label: '先看认定规则' }] },
        style: '先说校库级别，再说须学院认定，最后给一句可操作下一步；不超过 140 字'
      });
    }
    return makeBrief({
      path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
      conclusion: null, citations: [], calculations: [],
      facts: { competition: '', award_level: levelKey || '' },
      notes: '两个库都没有收录这个赛事。',
      allowed_claims: ['学院认定库和校级学业竞赛项目库都没有收录该赛事', '按 R-18，库外赛事不予加分', '如属库内赛事请给全称'],
      forbidden_claims: ['不得给出任何具体分值', '不得用相近赛事的分值类比'],
      next_question: { subject: 'competition_name', question: '赛事全称或主办单位是什么？' },
      style: '说明两库都未收录及 R-18 依据，再请对方给全称；不超过 110 字'
    });
  }

  /* C. 选分值表：综测用 A-15（4/1.8/1.2/0.6 那套），推免用 R-09，互联网+/挑战杯用 R-12。
     两套口径数值不同，绝不能混用。 */
  const packId = String((pack && pack.rule_id) || '') + ' ' + String(ctx.serviceId || '');
  const isAssess = /comprehensive-assessment|综合测评|综测/.test(packId);
  const special = /互联网\+|互联网大赛|创新大赛|挑战杯/.test(kwText);
  const tableIds = isAssess ? ['A-15'] : (special ? ['R-12'] : ['R-09']);
  const clauseList = (pack && pack.clauses) || [];
  const tables = tableIds.map((id) => clauseList.find((c) => c.clause_id === id)).filter(Boolean);

  const calculations = [];
  const citations = [];
  for (const clause of tables) {
    const quote = String(clause.text);
    /* 按句/分号切段拿到级别前缀，再按顿号切出每一档 */
    /* 综测表里「省市级（含区域级）一等 1.8」这种写法没有「等奖」二字，别被过滤掉 */
    const segments = quote.split(/[。；\n]/).filter((x) => /等奖|加分|分值|一等|二等|三等|优胜/.test(x));
    for (const seg of segments) {
      const scope = (seg.match(SCOPE_RE) || [''])[0];
      const sl = scopeLevel(scope);
      /* levelKey 可能是 'provincial_first' 也可能是 'provincial'，两头都对一下 */
      if (levelKey && sl && !levelKey.startsWith(sl) && !sl.startsWith(levelKey)) continue;
      for (const piece of seg.split(/[、,，]/)) {
        const rk = rankOf(piece);
        if (wantRank && rk !== wantRank) continue;
        /* 分值表里只有第一档写「分」，后面省了（「二等 1.5」），所以没有单位时取句尾数字 */
        const nums = numbersWithUnit(piece).filter((n) => n.unit === '分');
        let score = nums.length ? nums[0].value : null;
        if (score === null) {
          const tail = String(piece).match(/(\d+(?:\.\d+)?)\s*$/);
          if (!tail) continue;
          score = Number(tail[1]);
        }
        const label = (scope ? scope.replace(/国家/g, '全国') : '') + (rk ? rk + '等奖' : '奖项');
        calculations.push({ label, score, formula: piece.trim().slice(0, 200) });
        citations.push(toCitation(clause, pack));
      }
    }
    /* 只有第一名有档位，够用就停，别把两张表混在一起 */
    if (calculations.length) break;
  }

  const dedup = (arr, key) => arr.filter((x, i, a) => a.findIndex((y) => y[key] === x[key]) === i);
  const seenCalc = new Set();
  const calcs = calculations.filter((c) => {
    const k = c.label + '|' + c.score;
    if (seenCalc.has(k)) return false;
    seenCalc.add(k); return true;
  }).slice(0, 4);
  const cites = dedup(citations, 'clause_id').slice(0, 4);

  if (!calcs.length) {
    return makeBrief({
      path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
      conclusion: null, citations: cites, calculations: [], facts: {},
      notes: '规则里没有与这个奖项对应的分值行。',
      allowed_claims: ['说明条文里没有这一档分值'],
      forbidden_claims: ['不得给出任何具体分值'],
      next_question: null,
      style: '说明没有对应档位，请对方补充赛事全称与奖项等级；不超过 90 字'
    });
  }

  /* 级别已定就直接给一档；没定且有多档可比，就并列 + 问一句 */
  const needLevel = !levelKey && calcs.length > 1;
  const team = /团队|团体|组队/.test(text);
  const teamClause = !isAssess && team ? clauseList.find(c=>c.clause_id==='R-20') : null;
  if(teamClause)cites.push(toCitation(teamClause,pack));
  const extraClaims = ['按'+pack.version+'版文件参考；缺当年文件时待当年文件确认，推免认定库2025—2026年的条目不可自动外推。'];
  if(isAssess)extraClaims.push('综测使用综测认定档位，推免竞赛库的级别不能自动转作综测级别。');
  if(team && !isAssess)extraClaims.push('上述是个人基准分；团队总分为个人基准分乘学院认定参赛人数，再由指导教师按贡献分配并签字公示，不等于每人最终固定得该分。');
  if(team && isAssess)extraClaims.push('上述是个人奖表的档位，团体奖须再按原文比例及人数上限折算，不能直接当每个成员的最终分。');
  return makeBrief({
    path_id: 'score_calculation', service_id: ctx.serviceId, user_question: ctx.text,
    conclusion: null,
    citations: cites,
    calculations: calcs,
    facts: { competition: known.item ? known.item.name : '', award_level: levelKey || '' },
    notes: [levelNote, outOfCatalog ? '该赛事未出现在《学业竞赛等级认定库（2025-2026）》中，按 R-18 需在库内才加分，以上分值按你所说的级别给出，赛事名称请再核对。' : ''].filter(Boolean).join('；'),
    allowed_claims: calcs.map((c) => c.label + '基准 ' + c.score + ' 分').concat(extraClaims),
    forbidden_claims: ['不得改动分值', '不得累加原文未写明的项'],
    next_question: needLevel
      ? { subject: 'award_level', question: '这个奖是国际/全国级还是省级？两档分值不同。', options: calcs.slice(0, 2).map((c) => c.label + '（' + c.score + ' 分）') }
      : null,
    style: '已定级别就直接给分并说明按认定库认定的级别；给了多档就说明各自对应哪一级；不超过 160 字'
  });
}
