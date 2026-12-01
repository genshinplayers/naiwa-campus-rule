import fs from 'node:fs';
const docs = JSON.parse(fs.readFileSync(new URL('./official-sources.json', import.meta.url), 'utf8'));
function answer(id, reply, terms) {
  const doc = docs.find((item) => item.id === id);
  if (!doc) return null;
  const lines = (doc.text || '').split('\n').filter((line) => terms.some((term) => line.includes(term)));
  const excerpts = doc.passages?.length ? doc.passages.filter((part) => terms.some((term) => part.text.replace(/\s+/g,'').includes(term.replace(/\s+/g,'')))).slice(0,3) : lines.slice(0,5).map((text) => ({text}));
  return { reply: reply + ' [资料1]\n\n依据：《' + doc.title + '》（' + doc.date + '）。若用于尚未公布新文件的年度，上述为按该往年文件参考，待当年文件确认。', sources: [{label:'资料1',title:doc.title,date:doc.date,level:doc.level,audience:doc.audience,url:doc.url,attachmentUrl:doc.attachmentUrl,excerpts:excerpts.length ? excerpts : [{text:(doc.text || '').slice(0,900)}]}] };
}
export function verifiedPolicyAnswer(question, serviceId) {
  const q = question.normalize('NFKC');
  if (/研究生|硕士|博士|其他学院|法学院|管理学院/.test(q)) return null;
  if (serviceId === 'financial-aid' && /不是低保|没.*低保/.test(q)) return answer('public-financial-aid-2019','不是低保家庭，并不自动失去申请困难认定的机会；也不能仅据这一句话认定你已经符合困难资格。2019办法按家庭所能筹集的资金是否难以支付在校基本学习、生活费用等情况综合认定。你可以如实准备家庭收入、负担与突发困难情况，向辅导员了解当年申请要求。',['第三条','基本条件']);
  if (serviceId === 'honor-title' && /大一|刚入学|新生/.test(q) && /三好/.test(q)) return answer('aero-61224-pdf-1','刚入学的大一新生不能仅凭“本科生身份”就被判断为符合三好资格。航院2025修订细则第19—20页要求三好课程成绩排名前30%、体测达到良好及以上，并以前三个学期综测排名作为评选依据。当前尚缺你的完整评审周期成绩和体测资料，应先按新生规划准备，具体能否参加某批次以当年对象和通知为准。',['前三个学期','三好学生','良好及以上']);
  if (['transfer-major','exam-adjustment'].includes(serviceId) && !/奖学金|保研|推免/.test(q)) {
    const doc=docs.find((d)=>d.id==='public-student-status-2005');
    if (!doc) return null;
    const terms = serviceId === 'transfer-major' ? ['转专业'] : /免修|免听/.test(q) ? ['免修','免听'] : /重修|补考/.test(q) ? ['重修','补考'] : ['考核','缓考'];
    const parts=doc.passages.filter((part)=>terms.some((term)=>part.text.includes(term))).sort((a,b)=>terms.reduce((n,t)=>n+(b.text.split(t).length-a.text.split(t).length),0)).slice(0,2);
    return {reply:'资料库目前只有**2005年历史学籍规定**，尚缺当年学籍办法及学院办理通知，因此不能据此确认你现在的申请资格、名额、时间、费用或审批要求。请向学院教学秘书核对最新文件；转专业还须核对转入学院当年方案。\n\n下面是历史原文供你了解事项，**按2005年文件参考，待最新文件确认**：\n\n' + parts.map((p)=>'> '+p.text.slice(0,750).replace(/\n/g,'\n> ')).join('\n\n')+'\n\n[查看历史原文]('+doc.url+') [资料1]',sources:[{label:'资料1',title:doc.title,date:doc.date,level:doc.level,audience:doc.audience,url:doc.url,excerpts:parts}]};
  }
  if (serviceId === 'credit-transfer' && /创新学分|大创|竞赛团队|志愿|论文|专利|同一成果|mathor/i.test(q) && !/与.*一样|与.*不同/.test(q)) {
    const doc=docs.find((d)=>d.id==='grad-innovation-credits');
    if (!doc) return null;
    return {reply:'目前可核查的是2024届毕业班的创新学分转发通知，尚缺你所属年级的完整创新学分计分附件，因此不能给出该成果具体可认定多少学分，也不能用综测分或推免分代替。\n\n历史通知明确：**2020级及之前年级**仍适用2015年办法，创新学分超过2学分的部分可冲抵校选，累计最多4学分；这一范围不能直接套用于2026级。通知列出的历史流程是学生申请→指导教师审核→学院审核、公示→学校教务登记。2024年截止时间也不能用作当前截止时间。\n\n按2024年历史通知参考，待你所属年级及当年文件确认。建议向教学秘书核对创新学分认定办法、具体成果计分附件及系统开放时间。[资料1]',sources:[{label:'资料1',title:doc.title,date:doc.date,level:doc.level,audience:doc.audience,url:doc.url,excerpts:[{text:doc.text}]}]};
  }
  const national = /国家奖学金|国奖/.test(q) || serviceId === 'national-scholarship';
  const inspirational = /国家励志奖学金|国励/.test(q) || serviceId === 'inspirational-scholarship';
  const aid = /国家助学金|助学金/.test(q);
  const excellent = /优秀学生奖学金/.test(q) || serviceId === 'excellent-student-scholarship';
  const school = /校奖|校级奖学金/.test(q) || serviceId === 'school-scholarship';
  const id = 'imported-aero-national-2026';
  const compatibility = /同时|兼得|一起拿|还能(?:申请|拿|获得)/.test(q);
  if (serviceId === 'financial-aid' && /多少钱|金额|发放|盖章|隐私|公开|重新|重做|每年|每学年|去年|复核|复议/.test(q)) {
    if (/多少钱|金额/.test(q)) return answer('public-financial-aid-2019','目前缺少你所问年度国家助学金具体档次和金额的原件，不能给出“3300/2200”等未经核验的标准。2019办法中的综合资助额度上限也不等于国家助学金年度标准。可以按往年同一项目文件估算，但需先有对应文件；不能用不同项目的额度替代。',['资助额度','差异性原则']);
    if (/盖章/.test(q)) return answer('public-financial-aid-2019','按2019历史办法第七条，首次申请或困难等级变化时，《调查表》须由家庭所在地乡、镇或街道民政部门签署意见并盖章；原文不能直接解读为“必须村委会盖章”。这只是2019文件的历史要求，当前是否仍需盖章、能否承诺替代，应向辅导员核对当年通知。',['首次申请认定']);
    if (/隐私|公开/.test(q)) return answer('public-financial-aid-2019','按2019历史办法第七条，困难学生名单及困难档次在班级范围公示5个工作日，但公示信息不得涉及学生个人隐私。应区分“名单和档次公示”与“公开家庭情况证明材料”，不能回答成全部信息绝不公示。当前按最新认定通知核对。',['公示5个工作日']);
    if (/重新|重做|每年|每学年|去年/.test(q)) return answer('public-financial-aid-2019','按2019历史办法第七条，家庭经济困难认定每学年一次。已认定者再次申请且家庭经济状况无显著变化，可只提交认定申请表；不是去年的认定永久有效，也不是每年必须把所有材料重做。当前表格和申请时间以当年通知为准。',['每学年认定一次','再次申请']);
    if (/复核|复议/.test(q)) return answer('public-financial-aid-2019','按2019历史办法第七条，对公示有异议可向本单位学生工作组提出质疑，应在收到异议材料3个工作日内答复；仍有异议可向校学生资助管理中心提请复议，也应在收到复议提请3个工作日内答复。当前请同时核对当年通知。',['3个工作日内予以答复']);
  }
  if (serviceId === 'honor-title' && /优秀学生干部/.test(q) && /任职|多久|任期/.test(q)) return answer('aero-61224-pdf-1','按2025修订细则第20页，优秀学生干部条件包括课程成绩排名同年级本专业前50%，担任学生干部一年以上，工作积极主动、认真负责并取得一定成绩。不要把综测社会工作分中“满一学期折半”的加分办法当作优干荣誉的任期门槛。',['担任学生干部一年以上','课程成绩排名']);
  if (serviceId === 'graduate-recommendation' && /挂科|重修|补考/.test(q)) return answer('aero-recommend-2025','不能仅凭“补考通过”就保证符合推免资格。2025修订办法第3页要求截至推免报名时，没有应修未修、需要重修的课程（游泳除外）；第5页规定重修通过的成绩在涉及排名计算时按60分计算。还须满足学业排名、外语及其他条件，具体课程状态以教务正式记录审核。',['需要重修','重修通过']);
  if (serviceId === 'graduate-recommendation' && /大创|志愿|支教团/.test(q)) return answer('aero-recommend-2025','不能仅因参加大创、普通志愿服务或支教团就认定有通用推免加分。2025修订办法对科研成果、竞赛、荣誉分别列条件；“本院重点推荐研发实践课程且考核优秀加3分”也不能直接等同所有大创项目。支教团属于专项推荐流程，应另核对专项招募及当年认定。',['研发实践课程','第十八条']);
  if (serviceId === 'comprehensive-assessment' && /组成|是什么|有什么用|课程成绩如何|计算公式/.test(q)) {
    const doc=docs.find((d)=>d.id==='aero-61224-pdf-1');
    const part=doc?.passages?.find((p)=>p.page===2);
    if (part) return {reply:'按航院2025修订细则，综测按百分制计分，由学业成绩和综合表现两部分组成：**学业成绩满分70分＝过去一学年平均绩点÷4.0×70；综合表现加分上限30分**。综合表现涵盖政治思想素质与纪律意识、学术创新、社会实践、志愿服务、社会工作、文体活动。它用于相应奖学金和荣誉评审；不能直接当作推免计分或助学金额度算法。缺少当年新文件时，上述按2025年文件参考，待当年确认。[资料1，PDF第2页]',sources:[{label:'资料1',title:doc.title,date:doc.date,level:doc.level,audience:doc.audience,url:doc.url,attachmentUrl:doc.attachmentUrl,excerpts:[part]}]};
  }
  if (serviceId === 'school-scholarship' && /文庆|本栋|亚南/.test(q) && /是什么/.test(q) && !compatibility) return answer('xmu-ref-109042','文庆、本栋、亚南是厦门大学校级奖学金中的“三大奖”。2026年校庆通知分别列出了本科生和研究生候选名额，并实行差额评定；不是按人文、理工、艺术三个学科分别对应的奖项。',['文庆','研究生','差额评定']);
  if (compatibility && aid && (national || inspirational)) return answer(id,'**制度允许兼得，但须分别满足各项条件。** 刚入学大一仍不能申请本科国奖或国励。2026批次原文明确：同一学年，申请国奖或国励的家庭经济困难学生，可以同时申请并获得国家助学金。国家助学金不等于国家励志奖学金。',['可以同时申请并获得国家助学金','二年级']);
  if (compatibility && aid && school && !inspirational) return answer(id,'助学金（国家助学金）与校级奖学金是否冲突，要按该批次两项制度分别核对。航院2026国奖国励通知明确，家庭经济困难学生可同年兼得国家助学金与国奖/国励；但该条并没有直接规定所有国家助学金和全部校级奖学金的关系。请提供校奖名称及年度，我才能按对应批次核对，不能把助学金等同国励。',['国家助学金']);
  if (compatibility && national && inspirational) return answer(id,'**国家奖学金与国家励志奖学金不能同时兼得。** 但经困难认定的学生可以在同一学年同时申请并获得国家助学金；国家助学金和国励是不同项目。',['不能同时兼得','国家助学金']);
  if (compatibility && school && (national || inspirational) && !excellent) return answer(id,'**按2026批次：国奖、国励与除文庆、本栋、亚南三大奖以外的校级奖学金，同一学年不能兼得。** 三大奖属于原文列出的例外，还须核对对应奖项条件。这里同一学年指2026年9月至2027年9月。',['除文庆','同一学年']);
  if (compatibility && excellent && /国奖|国家奖学金|国励|国家励志奖学金|校奖|校级奖学金/.test(q)) return answer('aero-61224-pdf-1','按航院2025修订细则第13页，获得国奖或国励的同学同一年度不再参评除文庆、本栋、亚南三大奖之外的校级奖学金和优秀学生奖学金。因此“同年国励+优秀学生奖学金”不可兼得。新批次若有更新，以新文件为准。',['不再参评','优秀学生奖学金']);
  if (excellent && /种类|类别|有哪些|几类|哪些种|最多.*几/.test(q)) return answer('public-excellent-scholarship-2013','优秀学生奖学金共有七类：学业优秀、学业进步、学术创新、社会实践、志愿服务、社会工作、文体优秀。最多同时获得两项，其中学业优秀与学业进步不能兼得。',['第三条','奖学金；','第四条']);
  if (excellent && /大一|新生|交流生|第二学士/.test(q) && /申请|参评/.test(q)) return answer('xmu-ref-112672','按2026年下半年学校通知，参评对象为正式注册的全日制在校二年级及以上本科生，**包含第二学士学位学生，不包括交流生和外籍学生**。所以刚入学的大一新生不在这批参评范围；第二学士学位学生仍须满足年级及其他条件，不能直接判定整体符合。',['参评对象','二年级','第二学士']);
  if (excellent && /社会实践和社会工作|社会工作和社会实践/.test(q)) return answer('public-excellent-scholarship-2013','在这项奖学金制度里，社会实践指校院组织的实践活动、实践成果或组织策划重大实践活动；社会工作主要指学生在学生组织、社团或班级承担工作的表现，不能解释成社会工作专业的职业服务。需分别对照对应类别条件。',['社会实践奖学金','社会工作奖学金','学生干部']);
  if (serviceId === 'graduate-recommendation' && /组成|构成|占比|比例/.test(q)) return answer('aero-recommend-2025','按2025修订办法，**推免综合排名成绩=学业成绩×82%＋考核成绩×18%**。考核成绩内部才分科研成果20%、学业竞赛60%、本科期间综合表现20%；不能把内部20/60/20当作整个推免成绩的比例。办法适用于2025—2027年推免工作。',['综合排名成绩','考核成绩']);
  if (serviceId === 'graduate-recommendation' && /四六级|英语|外语水平/.test(q)) return answer('aero-recommend-2025','按航院2025修订办法第4页，英语条件满足下列之一：CET4≥500，或CET6≥425，或TOEFL（IBT）≥90（两年有效），或GRE≥204（五年有效），或雅思学术类≥6.0（两年有效）；成绩须在推免当年8月31日前取得。若第一外语为其他语种，须提交等同四六级的成绩证明。',['CET4','CET6','TOEFL','雅思']);
  if (serviceId === 'graduate-recommendation' && /mathor[\s-]*cup/i.test(q) && /2024/.test(q) && /高校数学建模/.test(q)) return answer('aero-competition-library-2025','这份2025—2026认定库第4页的“MathorCup高校数学建模挑战赛”明确限定为**2023年及之前**，不能据此确认2024年同名旧赛事入库。库中还另列“MathorCup数学应用挑战赛”，需核对你2024年证书的正式名称、赛事是否对应更名后项目和学院当年认定，不能用其他数学建模比赛替代。',['MathorCup','2023']);
  if (serviceId === 'comprehensive-assessment' && /竞赛|比赛|三等奖|二等奖|团队|mathor|蓝桥/i.test(q) && !/论文|专利/.test(q)) {
    const doc=docs.find((d)=>d.id==='aero-61224-pdf-1');
    const part=doc?.passages?.find((p)=>p.page===5);
    if (!part) return null;
    return {reply:'按航院2025修订综测细则第5页表1，学术竞赛个人一等奖/二等奖/三等奖分别为：国家级及以上4/3/2分，省市级（含区域级）1.8/1.5/1.2分。团体奖再按国家级80%、省市级70%、校级60%、院级50%折算；超过团队人数上限还须按原文分配。\n\n例如三等奖：若学院在综测中认定为国家级，个人2分、人数未超上限的团队成员基础1.6分；若认定为省市级，个人1.2分、团队基础0.84分。**这些是对应档位的参考计算，不能仅凭赛事名称直接确定你适用哪一档。** 同一内容不同级别比赛只取最高一项，不累加。\n\n请核对赛事证书全称、年份、综测认定级别、个人/团队、认定人数，以及是否属于该学术竞赛表适用范围；推免库级别不能自动当作综测认定。缺少当年文件时，上述按2025年往年文件参考计算，待当年文件确认。[资料1，PDF第5页]',sources:[{label:'资料1',title:doc.title,date:doc.date,level:doc.level,audience:doc.audience,url:doc.url,attachmentUrl:doc.attachmentUrl,excerpts:[part]}]};
  }
  if (excellent && /学业进步/.test(q) && /绩点|名次|排名/.test(q)) return answer('public-excellent-scholarship-2013','按学校基础办法，学业进步奖学金要求学习成绩在班级（或专业）排名前50%以内，且成绩排名较上一学年提高30%。不能仅凭绩点上涨认定有资格；排名提高比例的具体核算还须按学院细则核对。',['学业进步奖学金：']);
  if (!(serviceId === 'national-scholarship' || serviceId === 'inspirational-scholarship')) return null;
  const award = serviceId === 'inspirational-scholarship' ? '国家励志奖学金' : '国家奖学金';
  if (/多少钱|奖励标准|金额/.test(q) && !/校奖|助学金/.test(q.replace(/国家励志奖学金|国家奖学金/g,''))) return answer(id, '按2026年航院批次通知，' + award + '为每人每年**' + (serviceId === 'inspirational-scholarship' ? '6000' : '10000') + '元**。',['奖励标准为']);
  if (/前\s*\d+(?:\.\d+)?%|补考|挂科|不及格|保证/.test(q) && /申请|符合|例外|保证/.test(q)) return answer(id,'**信息缺失，不能据这一个条件就判定整体符合，也不能保证获奖。** ' + (serviceId === 'inspirational-scholarship' ? '国励成绩排名须前50%，并提前通过当学年困难认定。' : '国奖成绩排名一般须前10%；前10%之外但前30%以内者，须提供符合具体突出表现条件且经学院审核的证明，竞赛奖不能自动替代全部条件。') + ' 两项都要求在校二年级及以上，应修课程（含往年应重修课程、全校性选修课，不含辅修）全部合格。航院2025修订细则还要求前三个学期志愿服务累计至少20工时。补考或重修后是否满足，以教务系统正式导出成绩和该批审核为准。请补充年级、课程合格情况、学业排名及所需困难认定/突出表现证明。',['二年级','成绩排名应位于','详细证明材料','全部合格']);
  if (/材料|交什么|提交什么/.test(q)) return answer(id,'按2026批次，请准备**' + (serviceId === 'inspirational-scholarship' ? '国家励志奖学金申请表（纸质一份）' : '国家奖学金申请审批表（电子版及纸质两份，正反面同纸）') + '**及通知指定的推优版成绩单。班级民主评议表、对应奖项初审汇总表由班级/学院按流程汇总；不要把国奖和国励两套申请表都列为每位学生必交。国奖前10%外、前30%内候选人还须突出表现证明；国励须先通过当学年困难认定。请依本次具体通知核对提交方式和份数。',['材料提交要求','班级民主评议表','国家奖学金申请审批表','国家励志奖学金申请表','申请者的成绩单']);
  return null;
}
