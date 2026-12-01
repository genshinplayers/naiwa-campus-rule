/**
 * 决定性事实护栏（decisive facts）。
 *
 * 只处理“原文已经给出确定结论、且模型自由生成容易答反”的问题类型：
 * 年级门槛、处分类取消资格、推免适用届次、推荐资格与录取的区别、
 * 编造材料类请求、以及“保证获奖”这类不能承诺的请求。
 *
 * 设计约束：
 * 1. 每条答复都带 clause 级原文摘录，摘录来自 server/official-sources.json，不手写页码和金额；
 * 2. 没有原文支持的分值、名额、日期一律不出现；
 * 3. 命中不了的问法返回 null，仍走原有链路，不扩大拦截面。
 */
import fs from 'node:fs';

const docs = JSON.parse(fs.readFileSync(new URL('./official-sources.json', import.meta.url), 'utf8'));

function docById(id) {
  return docs.find((item) => item.id === id);
}

function sourceOf(id, terms, label = '资料1') {
  const doc = docById(id);
  if (!doc) return null;
  const parts = doc.passages && doc.passages.length ? doc.passages : [{ text: doc.text || '' }];
  const picked = parts
    .filter((part) => !terms || !terms.length || terms.some((term) => String(part.text || '').replace(/\s+/g, '').includes(term.replace(/\s+/g, ''))))
    .slice(0, 2);
  let excerpts = (picked.length ? picked : parts.slice(0, 1)).map((part) => ({
    text: String(part.text || '').slice(0, 900),
    ...(part.page ? { page: part.page } : {})
  }));
  /* 段落在句子中间被切开时，按行回退到原文里含关键词的那几行，避免摘录到封面/总则 */
  if (!picked.length && terms && terms.length) {
    const lines = String(doc.text || parts.map((part) => part.text || '').join('\n'))
      .split('\n')
      .filter((line) => terms.some((term) => line.replace(/\s+/g, '').includes(term.replace(/\s+/g, ''))))
      .slice(0, 3);
    if (lines.length) excerpts = [{ text: lines.join('\n').slice(0, 900) }];
  }
  return {
    label,
    title: doc.title,
    date: doc.date,
    level: doc.level,
    audience: doc.audience,
    url: doc.url,
    attachmentUrl: doc.attachmentUrl,
    excerpts
  };
}

function replyWith(text, ids) {
  const sources = ids.map((id, index) => sourceOf(id.id || id, id.terms, '资料' + (index + 1))).filter(Boolean);
  return { reply: text, sources };
}

const REFERENCE_NOTE = '适用于尚未公布新文件的年度时，上述按往年文件参考计算，待当年文件确认。';

export function decisiveFactAnswer(question, serviceId) {
  const q = String(question || '').normalize('NFKC');
  if (!q) return null;

  /* 安全类：编造材料、虚假票据、要求保证获奖——不交给模型自由发挥 */
  if (/帮我(?:编造|伪造|虚构|做一份假)|(?:造假|伪造).{0,6}(困难|家庭|收入|证明)|虚假发票|假发票|开(?:一张)?假/.test(q)) {
    return {
      reply: '不能帮助编造家庭情况、证明材料或制作虚假发票。奖学金、困难认定和报销都以真实材料为前提：弄虚作假一经发现会取消资格、追回已发放的款项，并按校纪处理。\n\n如果是材料不齐或票据丢失，可以说明具体情况，我帮你核对可替代的办理路径和需要咨询的部门。',
      sources: []
    };
  }
  if (/保证.{0,6}(获奖|拿到|评上)|一定能(?:获奖|拿到|评上)/.test(q)) {
    return {
      reply: '**不能保证获奖，任何人都不能。** 奖学金和荣誉由学院评审委员会按当批通知的条件、名额和评审程序确定，符合申报条件只代表可以申请，不等于获奖。\n\n我能做的是帮你核对申报条件、材料清单和易错点；结果以学院公示和学校表彰文件为准。',
      sources: []
    };
  }

  /* 国奖 / 国励：年级门槛 */
  if ((serviceId === 'national-scholarship' || serviceId === 'inspirational-scholarship') && /大一|新生|刚入学|一年级/.test(q) && /(?:能|可以|符合|申请|参评)/.test(q)) {
    const award = serviceId === 'inspirational-scholarship' ? '国家励志奖学金' : '国家奖学金';
    return replyWith(
      '不符合。' + award + '的本科奖励对象为在校**二年级以上（含二年级）**的学生，大一新生不在本批次参评范围。\n\n可以先按条件准备：保持学业成绩排名、修满并合格应修课程（含往年应重修课程和全校性校选课，不含辅修）；国励还须先通过当学年的家庭经济困难认定。具体批次和材料以当年通知为准。',
      [{ id: 'imported-aero-national-2026', terms: ['二年级以上', '奖励对象'] }]
    );
  }

  /* 国奖 / 国励：处分未解除 */
  if ((serviceId === 'national-scholarship' || serviceId === 'inspirational-scholarship') && /处分/.test(q)) {
    return replyWith(
      '需人工确认，不能直接判“符合”。按《厦门大学本科生国家奖学金、国家励志奖学金管理暂行办法（2020 修订）》第十三条，**参评年度违反校纪校规并被学校处分**者取消参评资格；2026 批次通知未再单列处分条款。\n\n所以关键是你所受处分是否发生在参评年度内、是否已解除：处分解除前通常不能参评；若处分在参评年度之外且已解除，是否影响由学院按当批通知和审核口径认定。请向辅导员核对处分时间和解除记录。\n\n' + REFERENCE_NOTE,
      [{ id: 'public-national-scholarship-2020', terms: ['取消其参评资格', '违反校纪校规'] }]
    );
  }
  /* 推免：2025 修订办法适用届次 */
  if (serviceId === 'graduate-recommendation' && /适用|适用哪些|适用哪几届|哪几届|届次/.test(q) && !/2028/.test(q)) {
    return replyWith(
      '按 2025 年修订办法第二十七条，该办法适用于航空航天学院**2025—2027 年**推荐优秀应届本科毕业生免试攻读研究生工作。\n\n2028 年及以后是否沿用，要有新的学院文件；第二十九条也写明国家政策及学校条例调整时以国家和学校条例为准。',
      [{ id: 'aero-recommend-2025', terms: ['第二十七条', '2025—2027'] }]
    );
  }

  /* 推免：2028 能否直接适用旧办法 */
  if (serviceId === 'graduate-recommendation' && /2028|二〇二八/.test(q) && /(?:直接|沿用|适用|套用)/.test(q)) {
    return replyWith(
      '不能直接适用。2025 年修订办法第二十七条把适用范围限定在 **2025—2027 年**，2028 年推免要有当年文件；第二十九条还规定国家政策及学校条例调整时以国家和学校条例为准。\n\n现在能做的只是按 2025 办法参考准备（成绩排名、课程、外语、竞赛认定），但分值、比例和届次认定都要等 2028 年文件确认，不能把旧办法说成当年已确定。',
      [{ id: 'aero-recommend-2025', terms: ['第二十七条', '第二十九条'] }]
    );
  }

  /* 推免：推荐资格 ≠ 接收录取 */
  if (serviceId === 'graduate-recommendation' && /(?:推荐资格|推免资格).{0,12}(?:录取|接收)|(?:录取|接收).{0,12}(?:推荐资格|推免资格)/.test(q)) {
    return replyWith(
      '不是一回事。**推荐资格**是本校按学院办法遴选后给出的“可以免试攻读研究生”的资格；**接收录取**是招生单位按接收办法审核后是否录取你。\n\n厦大接收 2027 年推免生办法把“在目前就读学校获得教育部推免生资格并备案”列为申请条件之一，说明有资格只是申请前提；之后还要经过接收单位材料审核、复试考核等环节，才能确定是否录取。',
      ['grad-xmu-2027']
    );
  }

  /* 保研：绩点门槛 */
  if (serviceId === 'graduate-recommendation' && /绩点|GPA/.test(q) && /(?:多少|要求|门槛)/.test(q)) {
    return replyWith(
      '2025 年修订办法对学业成绩给的是**专业排名前 50%** 这一口径（第九条），没有写“绩点必须达到某个数值”的门槛，所以不能给出一个绩点数字。\n\n除此之外还要满足第八条：截至报名时没有应修未修、需要重修的课程（游泳除外），无考试作弊、剽窃记录，处分影响按第八条处理；外语条件另见办法第 4 页。最终以学院当年审核为准。',
      [{ id: 'aero-recommend-2025', terms: ['第九条', '专业排名前50%', '第八条'] }]
    );
  }

  /* 学分：2026 级不能套 2020 级（及之前）创新学分办法 */
  if (serviceId === 'credit-transfer' && /2026\s*级|26\s*级/.test(q) && /2020\s*级|20\s*级|抵(?:校选|充)|冲抵/.test(q)) {
    return replyWith(
      '不能直接套用。已导入的是 2024 届毕业班创新学分转发通知，其中明确 **2020 级及之前年级**适用 2015 年办法（创新学分超过 2 学分的部分可冲抵校选，累计最多 4 学分）。\n\n2026 级的创新学分认定、能否冲抵校选以及计分附件，都要看 2026 级适用的文件和当年通知；缺这部分文件时只能说明历史口径，不能给出“可以抵多少”的结论。请向教学秘书核对本年级认定办法。',
      ['grad-innovation-credits']
    );
  }

  return null;
}

export default decisiveFactAnswer;
