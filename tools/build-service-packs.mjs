/* 把官网抓下来的政策原文做成可检索的规则包，并同步生成前端与服务端的两份服务目录。
 *
 * 为什么不用 publish-library-packs：那套是「一份文件一个包」，而这次是「一个服务多份文件」，
 * 困难补助要同时包含三支急助金和受灾临时补助，贷款要含主办法 + 两份年度通知。
 * 所以这里按服务聚合，条款 id 加文档前缀，来源逐条挂回原文链接。
 *
 * 用法：node tools/build-service-packs.mjs [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { structureDocument } from '../server/agent/rule-struct.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dry = process.argv.includes('--dry');
const policiesDir = path.join(root, 'data/agent/policies');
const libraryDir = path.join(root, 'rule-files/library');
const rulesFile = path.join(root, 'data/published-rules.json');
const servicesFile = path.join(root, 'services', 'index.json');
const jsFile = path.join(root, 'assets', 'js', 'services.js');

/* 官网原文：slug → 抓取结果 */
const P = (slug) => JSON.parse(fs.readFileSync(path.join(policiesDir, slug + '.json'), 'utf8'));
const libDoc = (dirPart, url, title) => {
  const dir = fs.readdirSync(libraryDir).find((d) => d.includes(dirPart));
  if (!dir) throw new Error('找不到 library 目录：' + dirPart);
  const versions = fs.readdirSync(path.join(libraryDir, dir)).filter((v) => fs.statSync(path.join(libraryDir, dir, v)).isDirectory()).sort();
  const file = versions.map((v) => path.join(libraryDir, dir, v, 'source.md')).filter((f) => fs.existsSync(f)).pop();
  return { title, url, date: null, text: fs.readFileSync(file, 'utf8') };
};

const SERVICES = [
  {
    id: 'national-grant', name: '国家助学金', group: 'aid', matter_type: 'aid',
    packTitle: '厦门大学本科生国家助学金管理暂行办法（2021 年修订）',
    issuer: '厦门大学', docNo: '厦大学〔2021〕36 号',
    audience: '全日制本科生（含预科、第二学士）· 家庭经济困难',
    summary: '两档标准，一等 4000 元、二等 3000 元；先通过家庭经济困难认定，按学年评审。',
    keywords: ['国家助学金', '助学金', '一等', '二等', '4000', '3000', '困难认定', '按月发放'],
    season: { months: [9, 10, 11], note: '每年秋季学期评审，11 月 15 日前备案' },
    prompt: { title: '国家助学金：我够条件吗、能拿多少？', sub: '两档 4000/3000 · 需困难认定' },
    tabs: ['申请条件', '标准与发放', '评审流程'],
    docs: [
      { ...P('national-grant-2021'), prefix: 'GZ', issuer: '厦门大学', doc_no: '厦大学〔2021〕36 号' }
    ],
    boost: [{ prefix: 'GZ', match: /资助等级|两档|4000/, keywords: ['一等', '二等', '多少钱', '资助标准', '4000', '3000'], context: '国家助学金 一等 二等 金额 标准 一年多少' }]
  },
  {
    id: 'relief-aid', name: '临时困难补助', group: 'aid', matter_type: 'aid',
    packTitle: '厦门大学学生临时困难补助与爱心急助金（2026 年汇编）',
    issuer: '厦门大学学生资助管理中心', docNo: '',
    audience: '全日制在校本科生、研究生',
    summary: '突发变故、重病、意外或灾害导致经济困难时的应急救助：三支爱心急助金 + 受灾临时补助。',
    keywords: ['临时困难补助', '困难补助', '急助金', '爱心急救金', '受灾', '突发困难', '重病', '意外', '安踏', '周詠棠', '广东校友会'],
    season: { months: [], note: '全年受理，事情发生起 30 天内提交' },
    prompt: { title: '突发困难：能申请什么补助、多久内提？', sub: '急助金 3000—30000 · 30 天内' },
    tabs: ['申请条件', '补助标准', '材料与时限'],
    docs: [
      { ...P('relief-antai'), prefix: 'ANTA', issuer: '厦门大学学生资助管理中心', doc_no: '' },
      { ...P('relief-zhoutang'), prefix: 'ZWT', issuer: '厦门大学学生资助管理中心', doc_no: '' },
      { ...P('relief-guangdong'), prefix: 'GD', issuer: '厦门大学学生资助管理中心', doc_no: '' },
      { ...P('relief-notice-typhoon'), prefix: 'TZ', issuer: '厦门大学学生工作处', doc_no: '2026-08-10 通知' }
    ],
    boost: [{ prefix: 'ANTA', match: /资助标准/, keywords: ['临时困难补助', '补助标准', '多少钱', '发多少', '等级', '30000', '3000'], context: '临时困难补助 爱心急助金 补助金额 分级标准 多少钱' }]
  },
  {
    id: 'student-loan', name: '国家助学贷款', group: 'aid', matter_type: 'aid',
    packTitle: '厦门大学国家助学贷款管理暂行规定及年度办理通知（2026）',
    issuer: '厦门大学', docNo: '厦大学〔2015〕34 号',
    audience: '家庭经济困难的全日制本科生、研究生',
    summary: '校园地与生源地两类，同一学年只能二选一；本科每年最高 8000 元、研究生 12000 元，在校期间财政贴息。',
    keywords: ['助学贷款', '国家助学贷款', '校园地', '生源地', '贷款额度', '回执', '高校确认', '贴息', '还款救助'],
    season: { months: [8, 9, 10], note: '生源地 8 月确认，校园地 10 月前申请' },
    prompt: { title: '助学贷款：贷多少、怎么确认、能不能二选一？', sub: '本科 8000/年 · 校园地与生源地二选一' },
    tabs: ['申请条件', '额度与贴息', '办理与确认'],
    docs: [
      { ...P('loan-2015'), prefix: 'LOAN', issuer: '厦门大学', doc_no: '厦大学〔2015〕34 号' },
      { ...P('loan-notice-campus'), prefix: 'CAMPUS', issuer: '厦门大学学生工作处', doc_no: '2026-09-04 通知' },
      { ...P('loan-notice-syd'), prefix: 'SYD', issuer: '厦门大学学生工作处', doc_no: '2026-08-12 通知' },
      { ...libDoc('国家助学贷款学生还款救助', 'https://xsc.xmu.edu.cn/info/1014/17887.htm', '厦门大学国家助学贷款学生还款救助暂行办法'), prefix: 'JZ', issuer: '厦门大学', doc_no: '厦大学〔2017〕62 号' }
    ],
    boost: [{ prefix: 'LOAN', match: /贷款额度|不超过8000|每年申请贷款/, keywords: ['本科', '研究生', '一年最多', '额度', '8000', '12000', '能贷多少'], context: '国家助学贷款 贷款额度 本科 研究生 每年最多' }]
  },
  {
    id: 'work-study', name: '勤工助学', group: 'aid', matter_type: 'aid',
    packTitle: '厦门大学学生勤工助学管理规定与学生管理助理聘任细则（2022 年修订）',
    issuer: '厦门大学', docNo: '厦大学〔2022〕18 号、19 号',
    audience: '全日制本科生、研究生（含预科、第二学士）',
    summary: '校内岗位以教学助理、科研助理、行政助理为主；每周不超过 8 小时、每月不超过 40 小时，扶困优先。',
    keywords: ['勤工助学', '助学岗位', '管理助理', '助管', '劳酬', '工时', '兼职辅导员', '固定岗位', '临时岗位'],
    season: { months: [3, 9], note: '学期初设岗招聘' },
    prompt: { title: '勤工助学：怎么找岗位、一周能干几小时？', sub: '每周 ≤8 小时 · 扶困优先' },
    tabs: ['岗位与条件', '工时与劳酬', '申请流程'],
    docs: [
      { ...libDoc('学生勤工助学管理规定', 'https://xsc.xmu.edu.cn/info/1014/25251.htm', '厦门大学学生勤工助学管理规定（2022 年修订）'), prefix: 'QG', issuer: '厦门大学', doc_no: '厦大学〔2022〕18 号' },
      { ...libDoc('学生管理助理聘任管理细则', 'https://xsc.xmu.edu.cn/info/1014/25261.htm', '厦门大学学生管理助理聘任管理细则（2022 年修订）'), prefix: 'ZL', issuer: '厦门大学', doc_no: '厦大学〔2022〕19 号' }
    ],
    boost: [{ prefix: 'QG', match: /每周不超过|每月不超过|劳酬|报酬/, keywords: ['一周几小时', '一个月', '工时', '多少钱一小时', '劳酬'], context: '勤工助学 工时 每周 每月 劳酬 报酬' }]
  },
  {
    id: 'special-scholarship', name: '专项与捐赠奖学金', group: 'aid', matter_type: 'scholarship',
    packTitle: '厦门大学燕宝奖学金评审办法（2025 年 10 月制定）',
    issuer: '厦门大学', docNo: '',
    audience: '全日制本科生（按项目对象）',
    summary: '社会捐赠类专项奖学金的评审对象、名额、标准与流程，以燕宝奖学金 2025 年办法为样本。',
    keywords: ['专项奖学金', '燕宝', '燕宝奖学金', '捐赠奖学金', '社会奖学金', '企业奖学金'],
    season: { months: [10, 11, 12], note: '按捐赠方年度安排' },
    prompt: { title: '专项奖学金：燕宝奖谁能申请、给多少？', sub: '对象、名额与评审流程' },
    tabs: ['评审对象', '名额与标准', '评审流程'],
    docs: [
      { ...P('yanbao-2025'), prefix: 'YB', issuer: '厦门大学', doc_no: '2025-11-05 印发' }
    ]
  },
  {
    id: 'discipline', name: '违纪处分', group: 'life', matter_type: 'discipline',
    packTitle: '厦门大学学生违纪处分规定（2024 年修订）',
    issuer: '厦门大学', docNo: '2024 年 2 月修订',
    audience: '全体在校学生',
    summary: '五种处分及其适用情形、从轻从重情节与程序；处分期内不得参评奖学金与荣誉称号。',
    keywords: ['违纪', '处分', '警告', '严重警告', '记过', '留校察看', '开除学籍', '作弊', '代考', '旷课', '处分影响'],
    season: { months: [], note: '全年适用' },
    prompt: { title: '违纪处分：会受什么处分、影响评奖保研吗？', sub: '五种处分 · 处分期与后果' },
    tabs: ['处分种类', '常见情形', '程序与后果'],
    docs: [
      { ...P('discipline-2024'), prefix: 'WJ', issuer: '厦门大学', doc_no: '2024 年修订' }
    ],
    boost: [
      { prefix: 'WJ', match: /处分种类|警告|记过|留校察看/, keywords: ['处分期', '影响评奖', '影响保研', '多久解除', '会不会取消', '处分后果'], context: '违纪处分 种类 处分期 影响 评奖 保研 后果' },
      { prefix: 'WJ', match: /尚未解除|表彰、奖励的资格/, keywords: ['影响评优', '影响评奖', '能不能评奖学金', '表彰', '奖励', '学生干部', '评优资格'], context: '处分影响 评优 评奖 奖学金 表彰 学生干部 处分未解除' }
    ]
  },
  {
    id: 'appeal', name: '学生申诉', group: 'life', matter_type: 'appeal',
    packTitle: '厦门大学学生申诉办法（2018 年修订）',
    issuer: '厦门大学', docNo: '厦大学〔2018〕57 号',
    audience: '在校本科生、研究生',
    summary: '对取消学籍、退学处理或违纪处分不服的，可在送达之日起 10 日内经校团委提出申诉，5 个工作日内决定是否受理。',
    keywords: ['申诉', '申辩', '复查', '处分不服', '退学处理', '申诉书', '申诉委员会'],
    season: { months: [], note: '收到决定书起 10 日内' },
    prompt: { title: '对处分不服：怎么申诉、几天内提？', sub: '10 日内提交 · 5 个工作日受理' },
    tabs: ['受理范围', '时限与材料', '处理流程'],
    docs: [
      { ...P('appeal-2018'), prefix: 'SS', issuer: '厦门大学', doc_no: '厦大学〔2018〕57 号' }
    ],
    boost: [{ prefix: 'SS', match: /10日|申诉的提出|受理/, keywords: ['几天内', '多久', '时限', '怎么申诉', '申诉材料'], context: '申诉 时限 10日 受理 流程 材料' }]
  },
  {
    id: 'dormitory', name: '住宿与退宿调宿', group: 'life', matter_type: 'life',
    packTitle: '厦门大学学生入住、退宿、调宿申请流程',
    issuer: '厦门大学学生公寓学生工作办公室', docNo: '',
    audience: '在校住宿学生',
    summary: '入住、退宿、调宿统一走学工系统申请，物业手续与各校区公寓办联系方式一并列出。',
    keywords: ['住宿', '入住', '退宿', '调宿', '换宿舍', '公寓', '物业', '住宿状态'],
    season: { months: [], note: '全年，按公寓办安排' },
    prompt: { title: '换宿舍 / 退宿：在哪申请、找谁办？', sub: '学工系统申请 + 物业手续' },
    tabs: ['申请方式', '手续与查询', '联系方式'],
    docs: [
      { ...P('dorm-apply'), prefix: 'ZS', issuer: '厦门大学学生公寓学生工作办公室', doc_no: '' }
    ],
    boost: [{ prefix: 'ZS', match: /申请方式|入住|退宿/, keywords: ['换宿舍', '调宿', '退宿', '宿舍', '入住', '找谁'], context: '住宿 换宿舍 调宿 退宿 入住 申请 找谁办' }]
  }
];

/* 已有包的 12 个服务：只改状态与绑定，不动包 */
const EXISTING = [
  ['scholarship', 'award'], ['national-scholarship', 'award'], ['inspirational-scholarship', 'award'],
  ['excellent-student-scholarship', 'award'], ['school-scholarship', 'award'],
  ['financial-aid', 'aid'], ['comprehensive-assessment', 'assessment'],
  ['graduate-recommendation', 'graduate'], ['honor-title', 'honor'],
  ['transfer-major', 'academic'], ['exam-adjustment', 'academic'], ['credit-transfer', 'academic']
];

const GROUP_META = [
  { id: 'award', name: '奖助学金', order: 1, icon: 'award' },
  { id: 'aid', name: '资助与贷款', order: 2, icon: 'aid' },
  { id: 'assessment', name: '综合素质测评', order: 3, icon: 'chart' },
  { id: 'graduate', name: '保研加分', order: 4, icon: 'book' },
  { id: 'honor', name: '荣誉称号', order: 5, icon: 'medal' },
  { id: 'academic', name: '学籍与学分', order: 6, icon: 'book' },
  { id: 'life', name: '生活与权益', order: 7, icon: 'home' }
];

/* 已有服务的展示文案：沿用原目录，补齐 rule_refs 与状态 */
const EXISTING_COPY = {
  scholarship: { summary: '按奖项查看申报条件、兼得规则和材料清单，再分流到具体奖项。', prompt: { title: '奖学金：我能申请哪一项？', sub: '排名、课程、兼得与困难认定' }, tabs: ['资格预检', '规则与依据', '材料与时限'], audience: '本科生' },
  'national-scholarship': { summary: '核对国家奖学金的排名、课程合格和兼得条件。', prompt: { title: '国家奖学金：我能申请吗？', sub: '看排名、课程、兼得限制' }, tabs: ['资格预检', '规则与依据', '材料与时限'], audience: '本科生（二年级及以上）' },
  'inspirational-scholarship': { summary: '核对国家励志奖学金的困难认定、排名和课程条件。', prompt: { title: '国家励志奖学金：我符合吗？', sub: '需困难认定 + 排名前 50%' }, tabs: ['资格预检', '规则与依据', '材料与时限'], audience: '本科生（二年级及以上，家庭经济困难）' },
  'excellent-student-scholarship': { summary: '含学业优秀、学业进步、学术创新、社会实践、志愿服务、社会工作、文体优秀 7 类。', prompt: { title: '优秀学生奖学金：哪类适合我？', sub: '学业/进步/创新/实践/志愿/工作/文体' }, tabs: ['资格预检', '规则与依据', '材料与时限'], audience: '全日制本科生（第二学士可，外籍/交流生不可）' },
  'school-scholarship': { summary: '校级奖学金项目与三大奖（文庆、本栋、亚南）的兼得规则。', prompt: { title: '校级奖学金：有哪些项目、能不能兼得？', sub: '项目、名额与兼得限制' }, tabs: ['资格预检', '规则与依据'], audience: '本科生 / 研究生（按项目）' },
  'financial-aid': { summary: '困难等级认定、材料与流程；是国励、助学金、助学贷款的前置条件。', prompt: { title: '家庭经济困难认定：要交什么？', sub: '申请材料与时间节点' }, tabs: ['认定条件', '规则与依据', '材料与时限'], audience: '全日制本科生（含第二学士）、研究生' },
  'comprehensive-assessment': { summary: '按航院 2025 版综测细则核对不得参评情形，并预检三好学生、优秀学生干部、优秀毕业生的硬性条件。', prompt: { title: '综合素质测评：加分怎么算、够不够评优？', sub: '核对不得参评情形、排名、体测与干部年限' }, tabs: ['测评规则', '加分项说明', '我的综测'], audience: '航空航天学院本科生 · 2025 版细则' },
  'graduate-recommendation': { summary: '核对年级、课程、处分、排名、外语与毕业后计划，并查竞赛库与年度立项。', prompt: { title: '推免资格：我够条件吗？', sub: '核对课程、处分、排名、外语与计划' }, tabs: ['资格预检', '规则与依据', '材料与时限'], audience: '航空航天学院本科生 · 2025—2027 年推免' },
  'honor-title': { summary: '三好学生、优秀学生干部、优秀毕业生、嘉庚奖章、先进班集体的评选条件与名额。', prompt: { title: '荣誉称号：三好/优干怎么评？', sub: '基本条件、名额与公示' }, tabs: ['资格预检', '规则与依据'], audience: '本科生 / 研究生 / 集体' },
  'transfer-major': { summary: '转专业申请与专业分流规则；评奖时转专业学生回原单位参评。', prompt: { title: '转专业：我该在哪参评、怎么申请？', sub: '原单位参评与时间要求' }, tabs: ['办理条件', '规则与依据'], audience: '本科生' },
  'exam-adjustment': { summary: '缓考、重修、免修的申请条件与办理路径。', prompt: { title: '缓考/重修/免修：怎么申请？', sub: '条件与办理路径' }, tabs: ['办理条件', '规则与依据'], audience: '本科生' },
  'credit-transfer': { summary: '校外课程、竞赛与成果的学分折算与认定。', prompt: { title: '学分认定：我的课程能抵吗？', sub: '校外课程/竞赛成果折算' }, tabs: ['认定范围', '材料与时限'], audience: '本科生' }
};

const KEYWORDS = {
  scholarship: ['奖学金', '国奖', '国励', '励志', '优秀学生', '校级', '助学金', '困难认定', '评奖'],
  'national-scholarship': ['国奖', '国家奖学金', '1万', '一万元'],
  'inspirational-scholarship': ['国励', '励志', '国家励志奖学金'],
  'excellent-student-scholarship': ['优秀学生奖学金', '学业优秀', '学业进步', '学术创新', '社会实践', '志愿服务', '社会工作', '文体优秀'],
  'school-scholarship': ['校级奖学金', '三大奖', '文庆', '本栋', '亚南'],
  'financial-aid': ['助学金', '困难认定', '家庭经济困难', '资助', '困难等级'],
  'comprehensive-assessment': ['综测', '综合素质测评', '三好学生', '优秀学生干部', '优秀毕业生', '加分', '测评'],
  'graduate-recommendation': ['保研', '推免', '推荐免试', '竞赛库', '支教团'],
  'honor-title': ['三好学生', '优秀学生干部', '优秀毕业生', '嘉庚奖章', '先进班集体', '文明宿舍'],
  'transfer-major': ['转专业', '分流', '原单位参评'],
  'exam-adjustment': ['缓考', '重修', '免修'],
  'credit-transfer': ['学分认定', '课程抵免', '竞赛折算', '创新学分']
};

const SEASON = {
  scholarship: { months: [9, 10], note: '每年 9 月启动' },
  'national-scholarship': { months: [9, 10], note: '每年 9 月启动' },
  'inspirational-scholarship': { months: [9, 10], note: '每年 9 月启动' },
  'excellent-student-scholarship': { months: [6, 10], note: '毕业班 6 月、其他年级 10 月' },
  'school-scholarship': { months: [3, 9], note: '校庆期间 / 下半年' },
  'financial-aid': { months: [7, 8, 9], note: '在校生 7–8 月、新生 9 月' },
  'comprehensive-assessment': { months: [9, 10], note: '学年测评与评奖同步' },
  'graduate-recommendation': { months: [7, 8, 9], note: '每年 7—9 月' },
  'honor-title': { months: [6, 10], note: '与评奖评优同步' },
  'transfer-major': { months: [5, 6, 7], note: '按教务通知' },
  'exam-adjustment': { months: [1, 6, 9], note: '学期节点' },
  'credit-transfer': { months: [3, 9], note: '学期初' }
};

const RELATED = {
  scholarship: ['national-scholarship', 'inspirational-scholarship', 'school-scholarship'],
  'national-scholarship': ['inspirational-scholarship', 'financial-aid', 'excellent-student-scholarship'],
  'inspirational-scholarship': ['financial-aid', 'national-grant', 'relief-aid'],
  'excellent-student-scholarship': ['national-scholarship', 'honor-title'],
  'school-scholarship': ['national-scholarship', 'special-scholarship'],
  'financial-aid': ['inspirational-scholarship', 'national-grant', 'relief-aid', 'student-loan'],
  'comprehensive-assessment': ['excellent-student-scholarship', 'honor-title'],
  'graduate-recommendation': ['comprehensive-assessment', 'credit-transfer', 'discipline'],
  'honor-title': ['excellent-student-scholarship', 'discipline'],
  'transfer-major': ['national-scholarship', 'exam-adjustment'],
  'exam-adjustment': ['transfer-major', 'credit-transfer'],
  'credit-transfer': ['exam-adjustment', 'graduate-recommendation'],
  'national-grant': ['financial-aid', 'inspirational-scholarship', 'student-loan'],
  'relief-aid': ['financial-aid', 'national-grant', 'student-loan'],
  'student-loan': ['financial-aid', 'national-grant', 'work-study'],
  'work-study': ['financial-aid', 'student-loan', 'relief-aid'],
  'special-scholarship': ['school-scholarship', 'national-scholarship'],
  discipline: ['appeal', 'honor-title', 'graduate-recommendation'],
  appeal: ['discipline'],
  dormitory: ['financial-aid', 'discipline']
};

const TABS_DEFAULT = ['资格预检', '规则与依据', '材料与时限'];

/* ---------- 建包 ---------- */
function buildPack(svc) {
  const all = [];
  const docs = [];
  const cover = [];
  let covSum = 0;
  for (const doc of svc.docs) {
    const built = structureDocument(doc.text, { title: doc.title });
    if (!built.clauses.length) throw new Error(`未切出条款：${doc.title}`);
    covSum += built.coverage || 0;
    docs.push({
      title: doc.title, url: doc.url, date: doc.date || null,
      issuer: doc.issuer || '', doc_no: doc.doc_no || '', clauses: built.clauses.length
    });
    for (const c of built.clauses) {
      all.push({
        ...c,
        clause_id: doc.prefix + '-' + String(c.clause_id || '').replace(/^C-/, 'C-'),
        source_doc: { title: doc.title, url: doc.url, date: doc.date || null }
      });
    }
    if (!cover.length && built.preamble) cover.push(built.preamble.slice(0, 600));
  }
  const dates = svc.docs.map((d) => d.date).filter(Boolean).sort();
  /* 补别名：学生问「多少钱 / 换宿舍 / 影响保研」，条款里写的是「资助标准 / 调宿 / 处分期」，
     字面不重合就召不回来。这里按文档前缀 + 条文特征给指定条款补词，等同人工 add_alias。 */
  for (const b of svc.boost || []) {
    for (const c of all) {
      if (String(c.clause_id || '').split('-')[0] !== b.prefix) continue;
      if (b.match && !b.match.test(String(c.text || '') + String(c.heading || ''))) continue;
      c.keywords = Array.from(new Set([...(c.keywords || []), ...(b.keywords || [])]));
      c.aliases = Array.from(new Set([...(c.aliases || []), ...(b.keywords || [])]));
      if (b.context) c.context_text = String(c.context_text || '') + '｜【别名】' + b.context;
    }
  }
  return {
    schema_version: '1.0',
    rule_id: 'xmu-' + svc.id + '-2026',
    title: svc.packTitle,
    matter_type: svc.matter_type,
    issuer: svc.issuer,
    doc_no: svc.docNo,
    version: '2026.12',
    effective_from: dates[0] || null,
    effective_to: null,
    status: 'published',
    scope: { level: 'school', college: null, cohort: '全日制在校学生', description: svc.audience },
    source: { type: 'official-website', fetched_at: new Date().toISOString(), docs },
    clauses: all,
    conflicts: [],
    alternatives: [],
    cover_text: cover[0] || '',
    structure: {
      rebuilt_at: new Date().toISOString(),
      docs: docs.length,
      coverage: +(covSum / svc.docs.length).toFixed(3),
      clauses: all.length
    }
  };
}

const db = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
const report = [];
for (const svc of SERVICES) {
  const pack = buildPack(svc);
  db[svc.id] = {
    rule_id: pack.rule_id,
    version: pack.version,
    service_id: svc.id,
    source: 'official-crawl',
    submission_id: null,
    published_at: new Date().toISOString(),
    published_by: 'build-service-packs',
    pack
  };
  report.push({ svc: svc.id, clauses: pack.clauses.length, docs: pack.source.docs.length, cov: pack.structure.coverage });
}

/* ---------- 生成服务目录 ---------- */
const services = [];
for (const [id, group] of EXISTING) {
  const entry = db[id];
  if (!entry || !entry.pack) { report.push({ svc: id, skip: '没有已发布包' }); continue; }
  const copy = EXISTING_COPY[id] || {};
  services.push({
    id, group, name: entry.pack.title ? id : id, status: 'active',
    audience: copy.audience || '在校学生',
    summary: copy.summary || entry.pack.title,
    scope: { level: 'school', college: null, cohort: '在校学生' },
    keywords: KEYWORDS[id] || [],
    season: SEASON[id] || { months: [], note: '按通知' },
    rule_refs: [{ rule_id: entry.pack.rule_id, version: entry.pack.version }],
    prompt: copy.prompt || { title: entry.pack.title, sub: '依据官网原文核对' },
    route: '#/service/' + id,
    page: { tabs: copy.tabs || TABS_DEFAULT, related: RELATED[id] || [] }
  });
}

const NAMES = {
  scholarship: '奖学金', 'national-scholarship': '国家奖学金', 'inspirational-scholarship': '国家励志奖学金',
  'excellent-student-scholarship': '优秀学生奖学金', 'school-scholarship': '校级奖学金',
  'financial-aid': '家庭经济困难认定', 'comprehensive-assessment': '综合素质测评',
  'graduate-recommendation': '保研推免', 'honor-title': '荣誉称号', 'transfer-major': '转专业 / 专业分流',
  'exam-adjustment': '缓考 / 重修 / 免修', 'credit-transfer': '学分认定'
};
for (const s of services) s.name = NAMES[s.id] || s.name;

for (const svc of SERVICES) {
  services.push({
    id: svc.id, group: svc.group, name: svc.name, status: 'active',
    audience: svc.audience, summary: svc.summary,
    scope: { level: 'school', college: '厦门大学', cohort: '全日制在校学生' },
    keywords: svc.keywords, season: svc.season,
    rule_refs: [{ rule_id: 'xmu-' + svc.id + '-2026', version: '2026.12' }],
    prompt: svc.prompt, route: '#/service/' + svc.id,
    page: { tabs: svc.tabs, related: RELATED[svc.id] || [] }
  });
}

const order = new Map(GROUP_META.map((g) => [g.id, g.order]));
services.sort((a, b) => (order.get(a.group) || 99) - (order.get(b.group) || 99));

const catalog = {
  version: '0.2',
  updated_at: new Date().toISOString().slice(0, 10),
  groups: GROUP_META,
  prompt_bar: {
    max: 4,
    defaults: ['scholarship', 'comprehensive-assessment', 'graduate-recommendation', 'relief-aid'],
    more_label: '查看全部服务'
  },
  services
};

console.log('\n包 | 条款 | 来源文件 | 覆盖率');
for (const r of report) console.log(r.skip ? `${r.svc} | 跳过：${r.skip}` : `${r.svc} | ${r.clauses} | ${r.docs} | ${r.cov}`);

if (dry) {
  console.log('\n服务数', services.length, '分组', GROUP_META.length, '（dry，不写盘）');
} else {
  const stamp = Date.now();
  fs.copyFileSync(rulesFile, rulesFile + '.bak-' + stamp);
  fs.copyFileSync(servicesFile, servicesFile + '.bak-' + stamp);
  fs.copyFileSync(jsFile, jsFile + '.bak-' + stamp);
  fs.writeFileSync(rulesFile, JSON.stringify(db, null, 1));
  fs.writeFileSync(servicesFile, JSON.stringify(catalog, null, 2));
  fs.writeFileSync(jsFile, '(function(){var NW=window.NW=window.NW||{};NW.Services=' + JSON.stringify(catalog, null, 2) + ';\n})();\n');
  /* 包与条目一一对应，少一个都会让前端「点了没内容」 */
  console.log('\n已写入：published-rules', Object.keys(db).length, '个包｜服务', services.length, '项/组', GROUP_META.length);
}
