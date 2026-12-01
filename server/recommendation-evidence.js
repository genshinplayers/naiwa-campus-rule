import fs from 'node:fs';

const catalog = JSON.parse(fs.readFileSync(new URL('../assets/data/recommendation-competitions.json', import.meta.url), 'utf8'));
const gradDocs = JSON.parse(fs.readFileSync(new URL('./official-sources.json', import.meta.url), 'utf8'));
const gradTopic = /保研|推免|免试(?:攻读|研究生)|学业竞赛(?:项目)?库|人工智能挑战赛/;
const normalize = (text) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
const normalizeEvent = (name) => normalize(name).replace(/^20\d{2}年(第[一二三四五六七八九十百\d]+届)?/, '');
const selectedYear = (text) => text.match(/(20\d{2})(?=\s*(?:年|版|届|学年))/)?.[1];

function queriesFor(text) {
  const aliases = [
    [/人工智能挑战赛/, /冰壶/.test(text) ? '冰壶人工智能挑战赛' : '厦门大学人工智能挑战赛'],
    [/飞行器设计创新大赛/, '飞行器设计创新大赛'],
    [/robomaster|机甲大师/i, 'robomaster'],
    [/robocon/i, 'robocon'],
    [/互联网\+|中国国际大学生创新大赛/, '中国国际大学生创新大赛'],
    [/工程实践与创新能力大赛|工创赛|工程训练综合能力竞赛/, '工程实践与创新能力大赛'],
    [/挑战杯/, '挑战杯'],
    [/数学建模|数模/, '数学建模'],
    [/蓝桥杯/, '蓝桥杯'],
    [/西门子杯/, '西门子杯'],
    [/智能汽车竞赛|智能车竞赛|智能车大赛/, '智能汽车竞赛']
  ];
  const explicit = [...text.matchAll(/[《“「]([^》”」]{3,100})[》”」]/g)].map((match) => normalizeEvent(match[1]));
  const known = aliases.filter(([re]) => re.test(text)).map(([, value]) => normalizeEvent(value));
  const stripped = text.replace(/20\d{2}\s*年/g, '').replace(/厦大的|厦门大学的|航院的|航空航天学院的|的名单|竞赛库里|在不在|有没有|是否|请问|帮我查|查询|查一下|有没有|能不能|能否|可以|能|算不算|保研|推免|加分|计分|入库|算分|认可|含金量|参赛|获奖|我参加的|了|吗/g, '').trim();
  const simple = normalizeEvent(stripped);
  return [...new Set([...explicit, ...known, ...(simple.length >= 5 ? [simple] : [])])];
}

function competitionMatches(text) {
  const query = normalize(text);
  const year = selectedYear(text);
  const searches = queriesFor(text);
  const matches = catalog.entries.filter((item) => {
    const name = normalizeEvent(item.name);
    const source = catalog.sources[item.source];
    if (year && source.kind === '年度竞赛立项' && source.versionYear !== year) return false;
    return (name.length >= 5 && query.includes(name)) || searches.some((search) => name.includes(search));
  });
  return matches.sort((a, b) => {
    const priority = (item) => {
      const doc = catalog.sources[item.source];
      return (year && doc.versionYear === year ? 10 : 0) + (doc.kind === '学业竞赛库' && item.source === 'grad-catalog-2024' ? 6 : 0);
    };
    return priority(b) - priority(a) || catalog.sources[b.source].date.localeCompare(catalog.sources[a.source].date);
  });
}

function gradSource(id, label, phrases) {
  const doc = gradDocs.find((item) => item.id === id);
  if (!doc) return null;
  const lines = doc.text.split('\n').filter((line) => phrases.some((term) => line.includes(term))).slice(0, 3);
  return {
    label, title: doc.title, date: doc.date, level: doc.level, audience: doc.audience,
    url: doc.url, attachmentUrl: doc.attachmentUrl, excerpts: (lines.length ? lines : [doc.text.slice(0, 700)]).filter(Boolean).map((text) => ({ text }))
  };
}

function evidenceForMatches(matches) {
  const sources = new Map();
  for (const item of matches) {
    const doc = catalog.sources[item.source];
    if (!sources.has(item.source)) {
      sources.set(item.source, {
        label: '资料' + (sources.size + 1), title: doc.title, date: doc.date,
        level: '校级参考', audience: '本科生', url: doc.url,
        attachmentUrl: doc.attachments[0]?.mirrorUrl || doc.attachments[0]?.url, excerpts: []
      });
    }
    const result = sources.get(item.source);
    result.excerpts.push({ page: item.page, text: [item.name, item.category, item.unit, item.change].filter(Boolean).join(' · ') });
  }
  return sources;
}

const competitionLanguage = /竞赛|比赛|赛事|项目库/;
const overviewLanguage = /哪些|哪几|有什么|各类|分类|类别|种类|类型|方向|什么(?:竞赛|比赛|赛事)|列举|举例|一览|目录|名单/;
const topicQuestions = /加分|计分|竞赛库|赛事目录|入库|活动|参军|服兵役|志愿|支教|科研|论文|专利|国际组织|大创|贡献/;
const contestName = /[《“「][^》”」]{3,100}[》”」]|(?:全国|中国|厦门大学|福建省)[^\n。？！?]{2,45}(?:竞赛|比赛|大赛|挑战赛)/;
const schoolCatalogId = 'grad-catalog-2024';
const annualId = 'grad-projects-2026';
const directoryLink = '[打开保研推免竞赛目录](#/service/graduate-recommendation/rules)';

function mathorCupAnswer(question = '') {
  const rule = gradDocs.find((item) => item.id === 'aero-recommend-2025');
  const catalog = gradDocs.find((item) => item.id === 'aero-competition-library-2025');
  const recommendation = gradDocs.find((item) => item.id === 'grad-recommend-2026');
  const sources = [];
  if (rule) sources.push({
    label: '资料1', title: rule.title, date: rule.date, level: rule.level, audience: rule.audience,
    url: rule.url, attachmentUrl: rule.attachmentUrl,
    excerpts: [{ page: 8, text: '普通竞赛个人基准分：国际/全国赛一等奖5分、二等奖4分、三等奖3分。另表仅适用于中国国际大学生创新大赛及两项挑战杯；MathorCup不能套用另表三等奖5分。' }, { page: 9, text: '团队总分由个人基准分乘实际参赛人数计算，再由指导教师根据成员贡献认定并公示个人最终分数。单项竞赛各级别获奖不累计，取最高级别计算。' }]
  });
  if (catalog) sources.push({
    label: '资料2', title: catalog.title, date: catalog.date, level: catalog.level, audience: catalog.audience,
    url: catalog.url, attachmentUrl: catalog.attachmentUrl,
    excerpts: [{ page: 4, text: '竞赛等级认定库列明 MathorCup 高校数学建模挑战赛（2023 年及之前）和 MathorCup 数学应用挑战赛，主办单位为中国优选法统筹法与经济数学研究会，竞赛级别为国家级。' }]
  });
  if (recommendation) sources.push({
    label: '资料' + (sources.length + 1), title: recommendation.title, date: recommendation.date, level: recommendation.level,
    audience: recommendation.audience, url: recommendation.url, attachmentUrl: recommendation.attachmentUrl,
    excerpts: [{ text: '学校 2026 年推免通知：本科阶段学业综合成绩是基础指标，学院制定综合成绩构成和比例，并审核竞赛获奖成果。' }]
  });
  return {
    reply: [
      '**按2025年修订办法参考，MathorCup全国三等奖的个人基准分为3分，不能套用特定竞赛另表中的5分。** 团队三等奖也以3分作为个人基准，团队总分为3分×认定参赛人数，再由指导教师按贡献分配并公示。例如认定3人参赛，团队总分为9分，不代表每人最终都得3分。[资料1，PDF第8—9页]',
      '适用前提：证书赛事对应认定库的“MathorCup高校数学建模挑战赛（2023年及之前）”或“MathorCup数学应用挑战赛”，且奖项、年度和级别经学院确认。旧名称条目的2023年限制不能直接外推到2024年以后。[资料2，PDF第4页]',
      '2025修订实施办法适用于2025—2027年推免工作；竞赛认定库标题为2025—2026年，后续年度须核对更新认定。缺少当年加分文件时，上述为按2025年往年文件参考计算，待当年文件确认。这里是推免学业竞赛项目分，不能当作综测加分，也不是最终推免综合成绩直接加3分。综合排名成绩由学业成绩82%和考核成绩18%组成。[资料1，PDF第3、6、12页]'
    ].join('\n\n'),
    sources
  };
}

function competitionOverview() {
  const sampleGroups = [
    ['人工智能与计算机', [annualId, '2026年第六届厦门大学人工智能挑战赛'], [schoolCatalogId, '中国大学生计算机设计大赛']],
    ['航空航天与机器人', [schoolCatalogId, '中国大学生飞行器设计创新大赛'], [schoolCatalogId, '全国大学生机器人大赛RoboMaster、RoboCon、RoboTaC']],
    ['数学建模', [schoolCatalogId, '全国大学生数学建模竞赛'], [schoolCatalogId, '美国大学生数学建模竞赛']],
    ['电子与机械设计', [schoolCatalogId, '全国大学生电子设计竞赛'], [schoolCatalogId, '全国大学生机械创新设计大赛']],
    ['创新创业与学术作品', [schoolCatalogId, '中国国际大学生创新大赛（原名：中国国际“互联网+”大学生创新创业大赛）'], [schoolCatalogId, '“挑战杯”全国大学生课外学术科技作品竞赛']],
    ['外语', [schoolCatalogId, '全国大学生英语竞赛']]
  ];
  const groups = sampleGroups.map(([heading, ...keys]) => [
    heading, keys.map(([source, name]) => catalog.entries.find((item) => item.source === source && item.name === name)).filter(Boolean)
  ]);
  const examples = groups.flatMap(([, items]) => items);
  const evidence = evidenceForMatches(examples.sort((a, b) => Number(b.source === schoolCatalogId) - Number(a.source === schoolCatalogId)));
  const levels = ['国际级顶级赛事', '国际级赛事', '国家级顶级赛事', '国家级赛事'];
  const schoolCounts = levels.map((label) => label + ' ' + catalog.entries.filter((item) =>
    item.source === schoolCatalogId && item.category === label).length + ' 项');
  const lines = [
    '### 具体竞赛方向与例子',
    '',
    ...groups.filter(([, items]) => items.length).map(([heading, items]) => '- **' + heading + '**：' + items.map((item) =>
      item.name + '（' + item.category + '）［' + evidence.get(item.source).label + '，PDF 第 ' + item.page + ' 页］'
    ).join('；')),
    '',
    '**官方名单怎么分**：2024 修订版学校竞赛库分为' + schoolCounts.join('、') +
      '［' + evidence.get(schoolCatalogId).label + '］。2026 年度立项另分校内竞赛和校外竞赛［' + evidence.get(annualId).label + '］。',
    '',
    '航院当届本科推免的赛事认定和分值仍需核对学院细则。' + directoryLink + '可按名称、来源文件和官方分类筛选。'
  ];
  return { lines, sources: [...evidence.values()] };
}

export function recommendationAnswer(question, serviceId) {
  const text = question.normalize('NFKC');
  if (/综测|综合素质测评|创新学分/.test(text) && !/保研|推免/.test(text)) return null;
  if (!gradTopic.test(text) && serviceId !== 'graduate-recommendation') return null;
  if (/预报名|接收推免|录取|招收|报名时间|申请材料/.test(text) && !/加分|竞赛库/.test(text)) return null;
  if (/mathor[\s-]*cup/i.test(text)) {
    if (/三等奖|3等奖/.test(text) && !/2024.{0,15}高校数学建模/.test(text)) return mathorCupAnswer(text);
    // Other award levels and event years need the actual college catalog, not a broad math-modeling alias.
    return null;
  }
  if (!/有哪些|种类|方向|名单|目录|列举|举例|人工智能挑战赛/.test(text)) return null;
  const matches = competitionMatches(text).slice(0, 8);
  const overview = !matches.length && competitionLanguage.test(text) &&
    (overviewLanguage.test(text) || (!contestName.test(text) && /参考|推荐|能参加|可以参加|竞赛库/.test(text)));
  if (matches.length) {
    const sources = evidenceForMatches(matches);
    const reply = matches.map((item) => {
      const pub = catalog.sources[item.source];
      const citation = sources.get(item.source).label + (item.page ? '，PDF 第 ' + item.page + ' 页' : '');
      return '• ' + item.name + ' · ' + item.category + (item.unit ? ' · ' + item.unit : '') +
        (item.change ? ' · ' + item.change : '') +
        (pub.kind === '年度竞赛立项' ? (pub.note.includes('拟立项') ? ' · 年度拟立项' : ' · 年度立项') : ' · ' + pub.kind) +
        ' [' + citation + ']';
    });
    reply.push('以上可核对赛事入库、级别或年度立项。当前公开来源未确认该奖项在航院当届本科推免中的具体分值。请按当届细则核对赛事届次、奖项等级、个人或团队贡献和审核要求。');
    return { reply: reply.join('\n'), sources: [...sources.values()] };
  }

  if (!overview && /推荐资格|学校推荐|校内推免|保研资格|推免资格/.test(text) &&
      !/加分|计分|志愿|支教|科研|论文|国际组织|服兵役/.test(text)) {
    const source = gradSource('grad-recommend-2026', '资料1', ['最基础的遴选指标', '考核综合成绩的组成及比例', '学院同意推荐']);
    return {
      reply: '航院本科生取得校内推荐资格，要核对航院当届本科推免实施细则。厦门大学 2026 年推荐推免通知将本科阶段学业综合成绩列为基础指标，综合成绩构成和比例由学院细则确定。[资料1] 航院接收推免通知用于已有或预计取得推免资格的申请人。当前资料库尚未核验航院当届完整推荐细则。',
      sources: [source].filter(Boolean)
    };
  }

  if (overview || topicQuestions.test(text) || contestName.test(text)) {
    const topics = ['科研创新成果、论文、竞赛', '参军入伍服兵役', '支教团专项'];
    const summary = overview ? competitionOverview() : { lines: [], sources: [] };
    const sources = summary.sources;
    const school = gradSource('grad-recommend-2026', '资料' + (sources.length + 1), topics);
    if (school) sources.push(school);
    const schoolCite = school ? '[' + school.label + ']' : '';
    const options = [
      ...(overview ? ['### 科研和其他活动'] : ['以下按已核验的学校 2026 年推荐文件说明。航院当届本科推免的项目认定和计分表仍需核对。']),
      '竞赛和科研：厦门大学 2026 年推荐推免通知要求对申报的科研创新成果、论文和竞赛获奖进行审核鉴定。特殊学术专长另有答辩和公示要求。' + schoolCite,
      '活动：学校文件列出参军入伍服兵役、志愿服务和国际组织实习，学院可将其纳入本院遴选指标，项目和分值须以当届细则为准。' + schoolCite
    ];
    if (/支教|志愿|活动/.test(text)) {
      const volunteer = gradSource('grad-volunteer-2026', '资料' + (sources.length + 1), ['招募对象', '较强专业能力', '同等条件下优先']);
      if (volunteer) {
        sources.push(volunteer);
        options.push('研究生支教团另有专项招募条件，志愿服务经历可用于该专项申请材料。[' + volunteer.label + ']');
      }
    }
    if (/大创|创新训练|科研项目|活动/.test(text)) {
      const project = gradSource('grad-project-training', '资料' + (sources.length + 1), ['项目类别', '申报条件', '创新训练']);
      if (project) {
        sources.push(project);
        options.push('校级、院级大创有独立申报通知，可据此查参加方式。是否可计入推免需查当届细则。[' + project.label + ']');
      }
    }
    const directory = gradSource('grad-catalog-2024', '资料' + (sources.length + 1), []);
    if (!overview && directory && /竞赛库|竞赛|赛事/.test(text)) {
      sources.push(directory);
      options.push('可在 2024 修订版学校竞赛项目库核对赛事名称及级别。也可打开「保研推免 → 规则与依据」查 2024–2026 年度名单。[' + directory.label + ']');
    }
    if (!overview && contestName.test(text)) {
      options.unshift('当前目录没有找到能与这项赛事明确对应的条目。可核对证书上的官方全称、赛事届次和举办方。');
    }
    return { reply: [...summary.lines, ...(overview ? [''] : []), options.join('\n\n')].join('\n'), sources };
  }
  return null;
}

