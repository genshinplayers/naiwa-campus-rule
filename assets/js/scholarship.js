/* 奖学金问答的事实识别和窗口状态，与表单使用同一套规则。 */
(function () {
  var NW = window.NW;
  var ids = { national: 'national-scholarship', inspirational: 'inspirational-scholarship', hub: 'scholarship' };
  NW.scholarshipIds = Object.values(ids);

  NW.applicationWindowLabel = function (deadline, now) {
    if (!deadline) return '';
    var opens = Date.parse(deadline.opens_at);
    var closes = Date.parse(deadline.closes_at);
    if (!Number.isFinite(opens) || !Number.isFinite(closes) || opens > closes) return '';
    if (now > closes) return '本期已截止';
    if (now < opens) return '本期未开始';
    return '本期开放';
  };

  NW.scholarshipIntent = function (message, serviceId, accountCollege, previous) {
    var award = Object.keys(ids).find(function (key) { return ids[key] === serviceId; }) ||
      (previous && previous.facts.target_award);
    var facts = Object.assign({ college: accountCollege || null }, previous && previous.facts);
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
        facts = { college: accountCollege || null };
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
    facts.target_award = award;
    return { serviceId: ids[award], facts: facts, batchYear: batchYear, batchHalf: batchHalf };
  };
})();

