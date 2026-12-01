import fs from 'node:fs';

const files = JSON.parse(fs.readFileSync(new URL('./official-sources.json', import.meta.url), 'utf8'));
const topics = [
  ['保研推免', /保研|推免|推荐免试|免试攻读/],
  ['学业竞赛', /学业竞赛|竞赛库/],
  ['综合素质测评', /综测|综合素质|综合测评|志愿.{0,6}加分|竞赛.{0,6}加分/],
  ['优秀学生奖学金', /优秀学生奖学金|优秀奖学金|学业优秀|学业进步/],
  ['国家励志奖学金', /国家励志奖学金|国励|励志奖学金/],
  ['国家奖学金', /国家奖学金|国奖/],
  ['校级奖学金', /校级奖学金|校奖|校庆|院级奖学金/],
  ['荣誉称号', /评优|评先|荣誉称号|三好学生|优秀学生干部|优秀毕业生|优秀班集体|航院之星/],
  ['家庭经济困难认定', /困难认定|助学金/],
  ['专项奖项', /比亚迪|燕宝|黎阳|专项奖/],
  ['奖助学金', /奖学金|奖助学金/],
];
const serviceTopics = {
  'comprehensive-assessment': '综合素质测评',
  'graduate-recommendation': '保研推免',
  'excellent-student-scholarship': '优秀学生奖学金',
  'national-scholarship': '国家奖学金',
  'inspirational-scholarship': '国家励志奖学金',
  'school-scholarship': '校级奖学金',
  'honor-title': '荣誉称号',
  'financial-aid': '家庭经济困难认定'
  , 'credit-transfer': '学分认定', 'transfer-major': '转专业', 'exam-adjustment': '考试与重修'
};

function searchPhrases(query) {
  const specific = ['加分', '扣分', '志愿服务', '志愿', '竞赛', '科研', '论文', '绩点', '公式', '计算', '学业成绩', '金额', '奖励标准', '二年级', '排名', '挂科', '不及格', '重修', '第二学士', '交流生', '困难认定',
    '综合表现', '兼得', '截止', '材料', '流程', '条件', '推荐', '名额', '优秀毕业生',
    '优秀学生干部', '三好学生', '学业进步', '学业优秀', '比亚迪', '燕宝', '黎阳', '公示'];
  const found = specific.filter((term) => query.includes(term));
  for (const [re, terms] of [
    [/多少钱|金额|奖励标准/, ['奖励金额', '奖励标准']],
    [/大一|新生|年级|第二学士|交流生/, ['二年级', '参评对象', '第二学士']],
    [/挂科|补考|重修|不及格/, ['挂科', '重修', '合格']],
    [/论文|专利/, ['论文', '专利']],
    [/学生会|干部|任职/, ['社会工作', '任职']],
    [/志愿|工时/, ['志愿服务']],
    [/社会实践/, ['社会实践']],
    [/比赛|竞赛|团队|三等奖|二等奖|叠加/, ['竞赛', '团队', '累加']],
    [/有哪些种类|哪些类别|哪种/, ['学业优秀', '文体优秀']],
    [/四六级|外语|英语/, ['外语水平', '500', '425']],
    [/推免成绩|组成|比例/, ['82%', '18%', '第十五条']],
  ]) if (re.test(query)) found.push(...terms);
  return [...new Set(found)];
}

function excerpts(doc, phrases) {
  if (!doc.passages?.length) {
    if (!doc.text) return [];
    if (!doc.kind.includes('推免')) return [{ text: doc.text.slice(0, 2400) }];
    const lines = doc.text.split('\n');
    const relevant = lines.filter((line) => phrases.some((term) => line.includes(term)));
    if (/接收推免/.test(doc.kind)) {
      relevant.unshift(...lines.filter((line) => /申请流程|申请程序|预报名|^1[.．、].{0,16}日|申请条件|申请材料/.test(line)));
    }
    const text = [...new Set(relevant)].join('\n') || doc.text;
    return [{ text: text.slice(0, 3200) }];
  }
  const score = (text) => phrases.reduce((n, term) => n + Math.min(3, text.split(term).length - 1), 0);
  const formula = doc.title.includes('本科生综合素质测评细则') &&
    phrases.some((term) => ['公式', '计算', '学业成绩', '综合表现'].includes(term));
  const pageScore = (item) => score(item.text) +
    (formula && /第七条\s*学业成绩/.test(item.text) && /第八条\s*综合表现/.test(item.text) ? 20 : 0);
  return [...doc.passages].sort((a, b) => pageScore(b) - pageScore(a) || (a.page || 0) - (b.page || 0)).slice(0, doc.id?.startsWith('public-') || doc.id === 'imported-aero-national-2026' ? 4 : 2);
}

export function officialEvidence(query, serviceId) {
  const input = query.normalize('NFKC');
  const mentioned = topics.filter(([, pattern]) => pattern.test(input)).map(([name]) => name);
  if (mentioned.length > 1) {
    const generic = mentioned.indexOf('奖助学金');
    if (generic !== -1) mentioned.splice(generic, 1);
  }
  if (serviceTopics[serviceId] && !mentioned.includes(serviceTopics[serviceId])) mentioned.unshift(serviceTopics[serviceId]);
  if (!mentioned.length) return [];
  const years = new Set(Array.from(input.matchAll(/(20\d{2})(?=\s*(?:年|版|学年|上半年|下半年))/g), (m) => m[1]));
  const currentYear = String(new Date(Date.now() + 8 * 3600_000).getUTCFullYear());
  if (!years.size && /今年|本年/.test(input)) years.add(currentYear);
  const postgrad = /研究生|硕士|博士/.test(input) && !/本科/.test(input);
  const undergrad = !postgrad;
  const phrases = searchPhrases(input);
  const half = input.match(/上半年|下半年/)?.[0];
  const policyQuestion = /综测|综合素质|细则|办法|条件|排名|多少钱|多少分|能.{0,8}申请|怎么.{0,3}(?:算|加分)|如何.{0,3}(?:算|加分)/.test(input);
  const noticeQuestion = /截止|什么时候|几号|批次|材料|报名/.test(input) && !policyQuestion;
  const hasTopic = (doc) => doc.serviceIds?.includes(serviceId) || (mentioned.includes('奖助学金') ?
    doc.tags.some((tag) => tag.includes('奖学金') || tag === '专项奖项') :
    doc.tags.some((tag) => mentioned.includes(tag)));
  const eligible = files.filter((doc) => hasTopic(doc) &&
    !(postgrad && doc.audience === '本科生') && !(undergrad && doc.audience === '研究生') &&
    !(half && doc.title.includes(half === '上半年' ? '下半年' : '上半年')));
  const exactYear = (doc) => !years.size || years.has(doc.date.slice(0, 4)) || years.has(doc.versionYear);
  const exact = eligible.filter((doc) => exactYear(doc) || (doc.kind === '政策细则' && years.size && doc.date.slice(0, 4) <= [...years].sort().at(-1)));
  // Historical scoring references may fill a missing policy year, never a future application deadline.
  const historical = /加分|计分|估算|参考|往年|计算|怎么算/.test(input) && !/截止|几号/.test(input);
  const candidates = exact.length ? exact : historical ? eligible.filter((doc) => doc.date.slice(0, 4) <= [...years].sort().at(-1)) : [];
  const sortScore = (doc) =>
    (doc.level === '院级' ? 7 : 0) +
    (serviceTopics[serviceId] && doc.tags.includes(serviceTopics[serviceId]) ? 12 : 0) +
    (doc.id === 'imported-aero-national-2026' && /national-scholarship|inspirational-scholarship/.test(serviceId) ? 30 : 0) +
    (doc.kind === '政策细则' && !noticeQuestion ? 16 : 0) +
    (serviceId === 'graduate-recommendation' && doc.id === 'aero-recommend-2025' && !/接收|预报名|招收/.test(input) ? 40 : 0) +
    (mentioned.includes('保研推免') && /预报名|接收|录取|招收|申请材料|报名时间/.test(input) &&
      /接收推免/.test(doc.kind) ? 22 : 0) +
    (years.has(doc.versionYear) ? 8 : 0) +
    (doc.kind === '政策细则' ? (policyQuestion ? 14 : noticeQuestion ? -8 : 0) : (noticeQuestion ? 10 : 0)) +
    (mentioned[0] && doc.tags[0] === mentioned[0] ? 6 : 0) +
    (postgrad && doc.audience === '研究生' || undergrad && doc.audience === '本科生' ? 4 : 0) +
    (half && doc.title.includes(half) ? 8 : 0) +
    (doc.title.includes('修订版') && /2025.{0,3}(?:版|修订)/.test(input) ? 9 : 0) +
    phrases.reduce((n, term) => n + (doc.title.includes(term) ? 5 : 0) + (doc.text?.includes(term) ? 1 : 0), 0);
  candidates.sort((a, b) => sortScore(b) - sortScore(a) || b.date.localeCompare(a.date));

  return candidates.slice(0, 4).map((doc, index) => ({
    label: '资料' + (index + 1),
    title: doc.title,
    date: doc.date,
    referenceNote: !exactYear(doc) ? '按 ' + (doc.versionYear || doc.date.slice(0, 4)) + ' 年往年文件参考计算，待当年文件确认' : '',
    level: doc.level,
    audience: doc.audience,
    scopeNote: doc.scopeNote || '',
    url: doc.url,
    attachmentUrl: doc.attachmentUrl,
    excerpts: excerpts(doc, phrases)
  }));
}

export function formatOfficialEvidence(sources) {
  return sources.map((source) => {
    const heading = '[' + source.label + '] ' + source.title + '（' + source.level + '，' + source.audience + '，来源日期 ' + source.date + '）';
    const body = source.excerpts.map((item) => (item.page ? 'PDF 第 ' + item.page + ' 页：\n' : '') + item.text.slice(0, 3200)).join('\n\n');
    return heading + (source.scopeNote ? '\n适用范围：' + source.scopeNote : '') + (source.referenceNote ? '\n' + source.referenceNote : '') + '\n' + body;
  }).join('\n\n').slice(0, 10800);
}


export function officialScholarshipVolunteer(query, serviceId) {
  const input = query.normalize('NFKC');
  if (!/志愿|义工|工时/.test(input) || /研究生|硕士|博士|校级奖学金|校奖|保研|推免/.test(input)) return null;
  if (!/国家奖学金|国奖|国家励志奖学金|国励/.test(input) && !['national-scholarship','inspirational-scholarship'].includes(serviceId)) return null;
  const year = input.match(/(20\d{2})\s*年/)?.[1];
  if (year && year !== '2026') return null;
  if (/学院/.test(input.replace(/航空航天学院/g, ''))) return null;

  const notice = files.find((doc) => doc.id === 'aero-64884');
  const assessment = files.find((doc) => doc.id === 'aero-61224-pdf-1');
  const page = assessment?.passages.find((part) => /本项\s*最高加3\s*分/.test(part.text) && /每小时按0\.05\s*分计/.test(part.text));
  const minimumPage = assessment?.passages.find((part) => /前三个学期参与志愿服务累计最低为20个工时/.test(part.text.replace(/\s+/g,'')));
  if (!notice || !page || !minimumPage) return null;

  const source = (doc, label, excerpt) => ({
    label, title: doc.title, date: doc.date, level: doc.level, audience: doc.audience,
    url: doc.url, attachmentUrl: doc.attachmentUrl, excerpts: [excerpt]
  });
  const announcement = notice.text.split('\n').filter((line) => /院级细化通知将由|采用2025版/.test(line)).join('\n');
  const volunteering = page.text.slice(page.text.indexOf('（三）志愿服务分')).split(/\n\s*2\./)[0].trim();
  return {
    reply: '按航院2025修订综测细则第14页，参评国奖或国励的学生，**前三个学期志愿服务累计最低为20个工时**；这是申报要求。2026年批次通知要求采用2025版细则，院级具体报送安排另见班级通知。[资料1，PDF第14页]\n\n' +
      '**志愿时长会影响航院综测分。** 学院通知采用 2025 版评奖评优细则。按 PDF 第 ' + page.page +
      ' 页，参评学年累计满 **20 小时**后，每小时计 **0.05 分**，这一项最高 **3 分**。不足 20 小时，这一项计 0 分。[资料2，PDF 第 ' + page.page + ' 页]',
    sources: [source(assessment, '资料1', { page: minimumPage.page, text: minimumPage.text }), source(assessment, '资料2', { page: page.page, text: volunteering })]
  };
}

export function officialAssessmentFormula(query, sources) {
  const input = query.normalize('NFKC');
  const asksWeights = /各占|占比|权重|总分|计算公式|计算方法|怎么(?:计算|算)|如何(?:计算|算)/.test(input);
  if (!asksWeights || !/综测|综合素质测评|学业成绩.{0,12}综合表现/.test(input)) return '';
  if (/志愿|竞赛|论文|加分细则|体育|文体|社会工作|社会实践/.test(input)) return '';
  for (const source of sources) {
    if (!source.attachmentUrl || !source.title.includes('本科生综合素质测评细则')) continue;
    for (const excerpt of source.excerpts) {
      const text = excerpt.text.replace(/\s+/g, '');
      const academics = text.match(/第七条学业成绩[（(]总(\d+(?:\.\d+)?)分[）)]/);
      const performance = text.match(/第八条综合表现[（(]加分上限为(\d+(?:\.\d+)?)分[）)]/);
      const formula = text.match(/学业成绩=过去一学年平均绩点成绩[\/／](\d+(?:\.\d+)?)×(\d+(?:\.\d+)?)/);
      if (!academics || !performance || !formula || academics[1] !== formula[2]) continue;
      return '按《' + source.title + '》（来源日期 ' + source.date + '），学业成绩满分 ' + academics[1] +
        ' 分，综合表现加分上限 ' + performance[1] + ' 分。[' + source.label + '，PDF 第 ' + excerpt.page + ' 页，第七、八条]\n\n' +
        '学业成绩＝过去一学年平均绩点 ÷ ' + formula[1] + ' × ' + formula[2] + '。' +
        '具体项目的加分和上限请逐项核对第八条。';
    }
  }
  return '';
}

export function officialVolunteerScore(query, serviceId) {
  if (serviceId !== 'comprehensive-assessment' || !/志愿|工时/.test(query) || /奖学金|支教团|推免|保研/.test(query)) return null;
  const doc = files.find((item) => item.id === 'aero-61224-pdf-1');
  const part = doc?.passages?.find((item) => /每小时按0\.05\s*分计/.test(item.text) && /最高加3\s*分/.test(item.text));
  if (!part) return null;
  const hours = [...query.matchAll(/(\d+(?:\.\d+)?)\s*(?:个)?小时/g)].at(-1);
  const value = hours ? Number(hours[1]) : null;
  const score = value === null ? '' : '你提供的' + value + '小时，对应时长基础分 **' + (value < 20 ? 0 : Math.min(3, value * 0.05)) + '分**。';
  return {reply: '按航院《2025修订版》综测细则，参评学年累计志愿服务满20小时（含）才计时长分；达到门槛后按全部认定时长×0.05分/小时计算，这一项最高3分，不足20小时计0分。' + score + '[资料1，PDF第' + part.page + '页]\n\n这是志愿时长基础分；其他志愿荣誉另按原文条件核对，不能把荣誉加分当作时长算法。若未找到你所问年度的新文件，上述为按2025年往年文件参考计算，待当年文件确认。', sources:[{label:'资料1',title:doc.title,date:doc.date,level:doc.level,audience:doc.audience,url:doc.url,attachmentUrl:doc.attachmentUrl,excerpts:[part]}]};
}
