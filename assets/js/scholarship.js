/* 奖学金问答的事实识别和窗口状态，与表单使用同一套规则。 */
(function () {
  var NW = window.NW;
  var ids = { national: 'national-scholarship', inspirational: 'inspirational-scholarship', hub: 'scholarship' };
  NW.scholarshipIds = Object.values(ids);

  NW.chatGreeting = function (message) {
    if (/^(?:你好|您好|哈[喽啰]|嗨|在吗|hello|hi)[。！!？?~～]*$/i.test(message.normalize('NFKC').trim())) {
      return '你好，我是奶蛙。你想查哪件校园事务？可以直接告诉我事项或问题。';
    }
  };

  NW.scholarshipQuestion = function (verdict, pack) {
    var next = verdict?.missing_facts[0];
    if (next?.subject !== 'college') return next;
    return Object.assign({}, next, { options: [{ label: '我是' + pack.scope.college + '本科生', value: pack.scope.college }, { label: '其他学院', value: '其他学院' }] });
  };

  NW.applicationWindowLabel = function (deadline, now) {
    if (!deadline) return '';
    var opens = Date.parse(deadline.opens_at);
    var closes = Date.parse(deadline.closes_at);
    if (!Number.isFinite(opens) || !Number.isFinite(closes) || opens > closes) return '';
    if (now > closes) return '本期已截止';
    if (now < opens) return '本期未开始';
    return '本期开放';
  };

  NW.asksScholarshipRule = function (message) {
    var text = message.normalize('NFKC').trim();
    if (/志愿|义工|工时/.test(text)) return true;
    if (/(?:我|本人).{0,12}(?:能|可|符合|有资格|申请|参评|申报|评上|拿到)|(?:还能|还可以|是否可以|能否|可以|能不能|可不可以).{0,6}(?:申请|申报|参评|评上)|预检|帮我判断|帮我看看|帮我核对|我符合|我有资格|我够不够|够不够格|(?:为什么|哪[条项]).{0,8}(?:不符合|未满足|没通过)/.test(text)) return false;
    var asksQuestion = /[?？]|吗[。！!]?$|么[。！!]?$|什么|哪些|多少|几|怎么|如何|是否|有无|有没有/.test(text);
    return asksQuestion && /要求|条件|门槛|标准|排名|绩点|挂科|不及格|年级|截止|时间|材料|流程|怎么申请|如何申请|兼得|冲突|金额|多少钱|比例|加分|计分|构成|名额|怎么算|如何算|计算方法|评审对象|对象|范围|资格|谁能|哪些人|覆盖/.test(text) &&
      !/(?:我有|我没有|我已|我是|本人|我目前)|(?:前|排名)\s*\d+(?:\.\d+)?\s*%/.test(text);
  };

  NW.scholarshipIntent = function (message, serviceId, accountCollege, previous, next) {
    var award = Object.keys(ids).find(function (key) { return ids[key] === serviceId; }) ||
      (previous && previous.facts.target_award);
    var knownFacts = previous && previous.facts;
    var facts = {};
    var batchYear = previous && previous.batchYear;
    var batchHalf = previous && previous.batchHalf;
    var text = message.normalize('NFKC').trim();
    var national = /国家奖学金|国奖/.test(text);
    var inspirational = /国家励志奖学金|国励|励志奖学金/.test(text);
    if (!serviceId && national && inspirational) return { clarification: '你想预检国家奖学金，还是国家励志奖学金？请先选择一项。' };
    /* 明确点名了某一项就按它判：在国奖页面问国励，不能拿国奖的「前 10%」去卡 35% */
    if (national || inspirational) {
      var nextAward = inspirational ? 'inspirational' : 'national';
      if (award && award !== nextAward) {
        knownFacts = null;
        batchYear = null;
        batchHalf = null;
      }
      award = nextAward;
    }
    var batch = text.match(/(20\d{2})\s*年?\s*(?:的)?\s*(上半年|下半年|(?:国家|国)(?:励志)?奖学金|国奖|国励)/);
    if (batch) {
      batchYear = Number(batch[1]);
      batchHalf = /半年/.test(batch[2]) ? batch[2] : null;
    }
    if (/航空航天学院|航院/.test(text)) facts.college = '航空航天学院';
    else {
      /* 通用形式必须带第一人称/归属前缀，避免把“学院审查证明”“所在学院”误识别为学院名 */
      var college = text.match(/(管理学院|经济学院|法学院|新闻传播学院|其他学院|(?:我是|我来自|来自|就读于|属于|现在是|院系[:：]?)([一-龥]{2,12}学院))/);
      if (college) facts.college = college[2] || college[1];
    }

    if (/(?:没有|没|从未)挂(?:过)?科|无挂科|没(?:有)?不及格|(?:应修)?课程(?:全过|全部合格)/.test(text)) facts.failed_courses_count = 0;
    else if (/挂(?:过)?科|有(?:课程)?不及格|补考/.test(text)) facts.failed_courses_count = 1;

    var grade = text.match(/(?:大|本科|[为是读])\s*([一二三四五六1-6])(?:年级)?|([一二三四五六1-6])年级/);
    if (grade) {
      var year = grade[1] || grade[2];
      facts.grade_year = Number(year) || '一二三四五六'.indexOf(year) + 1;
    } else if (/本科新生|大一新生/.test(text)) facts.grade_year = 1;
    var mine = text.match(/(?:我|本人)[^。？?！!]{0,10}?(?:排名|排|前)\s*(?:在|为|是|前|约)?\s*(\d+(?:\.\d+)?)\s*%/);
    var rank = mine ? [null, mine[1]] : text.match(/(?:排名|排|前)\s*(?:在|为|是|前|约)?\s*(\d+(?:\.\d+)?)\s*%|^(\d+(?:\.\d+)?)\s*%[。！!]?$/);
    if (rank && Number(rank[1] || rank[2]) <= 100) facts.academic_rank_percentile = Number(rank[1] || rank[2]);

    var failed = text.match(/(\d{1,2})\s*门(?:课)?(?:挂科|不及格)|(?:挂了|挂科|不及格)\s*(\d{1,2})\s*门/);
    if (failed) facts.failed_courses_count = Number(failed[1] || failed[2]);
    else if (/(?:没(?:有)?|无)(?:任何)?(?:挂科|不及格(?:科目)?)|(?:应修)?课程(?:全过|全部合格)|0\s*门(?:挂科|不及格)/.test(text)) facts.failed_courses_count = 0;
    else if (/有(?:课)?挂科|挂过科|挂了一门|有不及格/.test(text)) facts.failed_courses_count = 1;

    if (/(?:没(?:有)?|无|未)(?:获得|拿|获|领)?(?:其他|别的|冲突的)?(?:校级)?奖学金/.test(text)) facts.other_scholarship = 'none';
    else if (/(?:已|曾)(?:获得|拿到|获评)(?:了)?(?:其他|别的)校级奖学金/.test(text)) facts.other_scholarship = 'other';
    else if (/(?:已|曾)(?:获得|拿到|获评)(?:了)?(?:文庆|本栋|亚南)/.test(text)) facts.other_scholarship = 'wenqing';

    var evidenceQuestion = /(?:有没有|是否有|有无)突出表现证明|(?:有|提供)突出表现证明(?:吗|么)/.test(text);
    if (evidenceQuestion || /(?:不确定|不清楚|不知(?:道)?)(?:是否)?(?:有|能提供)(?:突出表现|学院审查)证明/.test(text)) facts.has_exceptional_evidence = null;
    else if (/(?:没(?:有)?|无|无法提供)(?:突出表现|学院审查)(?:的)?证明/.test(text)) facts.has_exceptional_evidence = false;
    else if (/(?:有|能提供|已取得)(?:经学院审核的)?(?:突出表现|学院审查)(?:的)?证明/.test(text)) facts.has_exceptional_evidence = true;
    if (/(?:没有|未|没)通过(?:家庭经济)?困难认定/.test(text)) facts.family_financial_hardship = false;
    else if (/通过(?:了)?(?:家庭经济)?困难认定/.test(text)) facts.family_financial_hardship = true;
    if (/没有转专业|未转专业|没转专业/.test(text)) facts.is_transfer_student = false;
    else if (/2026\s*年\s*7\s*月.*转专业/.test(text)) facts.is_transfer_student = true;
    if (!award) return null;
    if (next && previous?.facts.target_award === award) {
      var selected = next.options.find(function (option) { return option.label.normalize('NFKC') === text; });
      if (selected) facts[next.subject] = selected.value;
      else if (next.subject === 'college' && /^(是|是的|不是|否)[。！!]*$/.test(text)) facts.college = text.startsWith('是') ? next.options[0].value : '其他学院';
      else if (next.subject === 'grade_year' && /^[1-6]$/.test(text)) facts.grade_year = Number(text);
      else if (next.subject === 'failed_courses_count' && /^\d{1,2}\s*门?$/.test(text)) facts.failed_courses_count = Number.parseInt(text, 10);
    }
    var engaged = Boolean(national || inspirational || batch || Object.keys(facts).length ||
      /还缺|需要.{0,5}(?:信息|补充)|补充什么|预检|继续核对|^(?:然后|接下来)(?:呢|怎么办)[?!。！]*$|(?:能否|我能|可以|能不能)申请[吗么?？。！!]*$|(?:为什么|哪[条项]).{0,8}(?:不符合|未满足|条件|没通过)/.test(text));
    facts = Object.assign({ college: accountCollege ? accountCollege : null }, knownFacts, facts, { target_award: award });
    return { serviceId: ids[award], facts: facts, batchYear: batchYear, batchHalf: batchHalf, engaged: engaged };
  };

  /* ---------- 资助类四项的资格预检 ----------
   * 国家助学金 / 临时困难补助 / 国家助学贷款 / 勤工助学在 2026-12-03 补了结构化 conditions，
   * 但只有条件字段没有「从对话里抽事实」的域，服务页点「资格预检」永远不会出结论。
   * 这里只抽四个能问清楚、且条款写死了判据的事实：学历层次、困难认定、突发事件、年级。
   * 国籍/守法/学有余力这些无法在线核验的，交给材料清单，不在这里猜。 */
  NW.aidIds = ['national-grant', 'relief-aid', 'student-loan', 'work-study', 'special-scholarship'];

  /* 追问文案与选项：不注册的话，引擎只能给「请补充：全日制本科生（含预科…）」这种
   * 把条款标签当问题的句子，选项也只有「已填写」一个。 */
  NW.questions = NW.questions || {};
  NW.questions.degree_level = {
    subject: 'degree_level',
    question: '你现在是本科生还是研究生？',
    options: [{ label: '本科生（含预科、第二学士学位）', value: 'undergrad' }, { label: '研究生', value: 'master' }]
  };
  NW.questions.family_financial_hardship = NW.questions.family_financial_hardship || {
    subject: 'family_financial_hardship',
    question: '你有没有通过学校的家庭经济困难认定？',
    options: [{ label: '已通过困难认定', value: true }, { label: '没有通过 / 还没认定', value: false }, { label: '不清楚', value: null }]
  };
  NW.questions.grade_year = {
    subject: 'grade_year',
    question: '你现在大几？（燕宝奖学金要求大二及以上）',
    options: [{ label: '大一', value: 1 }, { label: '大二', value: 2 }, { label: '大三', value: 3 }, { label: '大四', value: 4 }]
  };
  NW.questions.failed_courses_count = {
    subject: 'failed_courses_count',
    question: '你到现在有没有挂过科（应修课程不合格）？',
    options: [{ label: '没有挂过科', value: 0 }, { label: '有挂过科', value: 1 }]
  };
  NW.questions.emergency_event = {
    subject: 'emergency_event',
    question: '在校期间，你或家里有没有遇到突发情况（家庭变故、意外受伤、重病、灾害等）？',
    options: [{ label: '有，属于突发情况', value: true }, { label: '没有', value: false }]
  };

  NW.aidIntent = function (message, serviceId, accountCollege, previous, next) {
    var text = String(message || '').normalize('NFKC').trim();
    if (!text) return null;
    var sid = serviceId;
    if (/国家助学金|国助/.test(text)) sid = 'national-grant';
    else if (/急助金|临时困难补助|困难补助|受灾|台风/.test(text)) sid = 'relief-aid';
    else if (/助学贷款|贷款/.test(text)) sid = 'student-loan';
    else if (/勤工助学|勤工|管理助理/.test(text)) sid = 'work-study';
    else if (/燕宝/.test(text)) sid = 'special-scholarship';
    if (!NW.aidIds.includes(sid)) return null;
    /* 问「什么时候发、要什么材料、多少钱」是规则问题，别拖进资格预检 */
    if (NW.asksScholarshipRule(text) && !/(?:我|本人).{0,10}(?:能|可|符合|申请|够不够)/.test(text)) return null;

    var known = previous && previous.facts;
    var facts = {};

    if (/研究生|硕士|博士/.test(text)) facts.degree_level = 'master';
    else if (/本科|预科|第二学士|大[一二三四五六]/.test(text)) facts.degree_level = 'undergrad';

    if (/(?:没有|未|没)通过(?:家庭经济)?困难认定|未认定|不属于(?:家庭经济)?困难/.test(text)) facts.family_financial_hardship = false;
    else if (/通过(?:了)?(?:家庭经济)?困难认定|是困难生|家庭经济困难|家里困难/.test(text)) facts.family_financial_hardship = true;

    if (/(?:没有|没遇到|无)(?:什么)?(?:突发|变故|受灾)/.test(text)) facts.emergency_event = false;
    else if (/突发|变故|受灾|台风|意外|重病|住院|火灾|家人去世/.test(text)) facts.emergency_event = true;

    if (/(?:没有|没|从未)挂(?:过)?科|无挂科|没(?:有)?不及格|(?:应修)?课程(?:全过|全部合格)/.test(text)) facts.failed_courses_count = 0;
    else if (/挂(?:过)?科|有(?:课程)?不及格|补考/.test(text)) facts.failed_courses_count = 1;

    var grade = text.match(/(?:大|本科|[为是读])\s*([一二三四五六1-6])(?:年级)?|([一二三四五六1-6])年级/);
    if (grade) {
      var y = grade[1] || grade[2];
      facts.grade_year = Number(y) || '一二三四五六'.indexOf(y) + 1;
    }

    /* 回答上一轮的追问：优先按选项标签匹配，其次认「是 / 不是」 */
    if (next && next.subject && next.subject !== 'college') {
      var opts = next.options || [];
      /* 学生不会照抄选项全称：「本科生」要能命中「本科生（含预科、第二学士学位）」 */
      var hit = opts.filter(function (o) {
        var label = String(o.label || '').normalize('NFKC');
        return label === text || (text.length >= 2 && (label.indexOf(text) >= 0 || text.indexOf(label.slice(0, 3)) >= 0));
      })[0];
      if (hit) facts[next.subject] = hit.value;
      else if (/^(?:是|是的|对|符合)[。！!]*$/.test(text) && opts.length) facts[next.subject] = opts[0].value;
      else if (/^(?:不是|否|没有|不符合)[。！!]*$/.test(text) && opts.length) facts[next.subject] = opts[opts.length - 1].value;
    }

    facts = Object.assign({ target_award: sid, college: accountCollege || null }, known, facts, { target_award: sid });
    var engaged = /能申请|可以申请|能不能|够不够|符合|预检|帮我(?:看|核对)|我(?:想|要)申请/.test(text) || Object.keys(facts).length > 1;
    if (!engaged) return null;
    return { serviceId: sid, facts: facts, engaged: true, batchYear: null, batchHalf: null };
  };

})();

