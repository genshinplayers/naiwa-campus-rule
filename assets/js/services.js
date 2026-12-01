(function(){var NW=window.NW=window.NW||{};NW.Services={
  "version": "0.1",
  "updated_at": "2026-11-26",
  "groups": [
    { "id": "award", "name": "奖学金", "order": 1, "icon": "award" },
    { "id": "assessment", "name": "综合素质测评", "order": 2, "icon": "chart" },
    { "id": "graduate", "name": "保研加分", "order": 3, "icon": "book" },
    { "id": "honor", "name": "荣誉称号", "order": 4, "icon": "medal" }
  ],
  "prompt_bar": {
    "max": 4,
    "defaults": ["national-scholarship", "comprehensive-assessment", "inspirational-scholarship", "graduate-recommendation"],
    "more_label": "查看全部服务"
  },
  "services": [
    {
      "id": "scholarship",
      "group": "award",
      "name": "奖学金",
      "status": "active",
      "audience": "本科生",
      "summary": "国家奖学金、国家励志奖学金、优秀学生奖学金、校级奖学金与助学金，先核对条件再分流到具体奖项。",
      "scope": { "level": "college", "college": "航空航天学院", "cohort": "2020级及以后" },
      "keywords": ["奖学金", "国奖", "国励", "励志", "优秀学生", "校级", "助学金", "困难认定", "评奖"],
      "season": { "months": [9, 10], "note": "每年 9 月启动" },
      "rule_refs": [{ "rule_id": "xmu-national-scholarship-2026", "version": "2026.2" }],
      "prompt": { "title": "奖学金：我能申请哪一项？", "sub": "排名、课程、兼得与困难认定" },
      "route": "#/service/scholarship",
      "page": { "tabs": ["资格预检", "规则与依据", "材料与时限"], "related": ["comprehensive-assessment", "honor-title"] }
    },
    {
      "id": "national-scholarship",
      "group": "award-archived",
      "name": "国家奖学金",
      "status": "active",
      "audience": "本科生（二年级及以上）",
      "summary": "奖励特别优秀的本科生，需核对排名、课程与兼得限制。",
      "scope": { "level": "college", "college": "航空航天学院", "cohort": "2020级及以后" },
      "keywords": ["国奖", "国家奖学金", "1万", "一万元"],
      "season": { "months": [9, 10], "note": "每年 9 月启动" },
      "rule_refs": [{ "rule_id": "xmu-national-scholarship-2026", "version": "2026.2" }],
      "prompt": { "title": "国家奖学金：我能申请吗？", "sub": "看排名、课程、兼得限制" },
      "route": "#/service/national-scholarship",
      "page": { "tabs": ["资格预检", "规则与依据", "材料与时限"], "related": ["inspirational-scholarship", "financial-aid", "excellent-student-scholarship"] }
    },
    {
      "id": "inspirational-scholarship",
      "group": "award-archived",
      "name": "国家励志奖学金",
      "status": "active",
      "audience": "本科生（二年级及以上，家庭经济困难）",
      "summary": "面向品学兼优的家庭经济困难学生，需先通过困难认定。",
      "scope": { "level": "college", "college": "航空航天学院", "cohort": "2020级及以后" },
      "keywords": ["国励", "励志", "国家励志奖学金"],
      "season": { "months": [9, 10], "note": "每年 9 月启动" },
      "rule_refs": [{ "rule_id": "xmu-national-scholarship-2026", "version": "2026.2" }],
      "prompt": { "title": "国家励志奖学金：我符合吗？", "sub": "需困难认定 + 排名前 50%" },
      "route": "#/service/inspirational-scholarship",
      "page": { "tabs": ["资格预检", "规则与依据", "材料与时限"], "related": ["financial-aid", "national-scholarship"] }
    },
    {
      "id": "excellent-student-scholarship",
      "group": "award-archived",
      "name": "优秀学生奖学金",
      "status": "planned",
      "audience": "全日制本科生（第二学士可，外籍/交流生不可）",
      "summary": "含学业优秀、学业进步、学术创新、社会实践、志愿服务、社会工作、文体优秀 7 类。",
      "scope": { "level": "school", "college": null, "cohort": "在校本科生" },
      "keywords": ["优秀学生奖学金", "学业优秀", "学业进步", "学术创新", "社会实践", "志愿服务", "社会工作", "文体优秀"],
      "season": { "months": [6, 10], "note": "毕业班 6 月、其他年级 10 月" },
      "rule_refs": [],
      "prompt": { "title": "优秀学生奖学金：哪类适合我？", "sub": "学业/进步/创新/实践/志愿/工作/文体" },
      "route": "#/service/excellent-student-scholarship",
      "page": { "tabs": ["服务说明", "规则与依据", "材料与时限"], "related": ["national-scholarship", "honor-title"] }
    },
    {
      "id": "school-scholarship",
      "group": "award-archived",
      "name": "校级奖学金",
      "status": "planned",
      "audience": "本科生 / 研究生（按项目）",
      "summary": "校级奖学金项目与三大奖（文庆、本栋、亚南）的兼得规则。",
      "scope": { "level": "school", "college": null, "cohort": "在校生" },
      "keywords": ["校级奖学金", "三大奖", "文庆", "本栋", "亚南"],
      "season": { "months": [3, 9], "note": "校庆期间 / 下半年" },
      "rule_refs": [],
      "prompt": { "title": "校级奖学金：有哪些项目？", "sub": "项目、名额与兼得限制" },
      "route": "#/service/school-scholarship",
      "page": { "tabs": ["服务说明", "规则与依据"], "related": ["national-scholarship"] }
    },
    {
      "id": "financial-aid",
      "group": "award-archived",
      "name": "助学金与家庭经济困难认定",
      "status": "planned",
      "audience": "全日制本科生（含第二学士）、研究生",
      "summary": "困难等级认定、材料与流程；是国励、助学金的前置条件。",
      "scope": { "level": "school", "college": null, "cohort": "在校生" },
      "keywords": ["助学金", "困难认定", "家庭经济困难", "资助"],
      "season": { "months": [7, 8, 9], "note": "在校生 7–8 月、新生 9 月" },
      "rule_refs": [],
      "prompt": { "title": "家庭经济困难认定：要交什么？", "sub": "申请材料与时间节点" },
      "route": "#/service/financial-aid",
      "page": { "tabs": ["服务说明", "规则与依据", "材料与时限"], "related": ["inspirational-scholarship"] }
    },
    {
      "id": "comprehensive-assessment",
      "group": "assessment",
      "name": "综合素质测评",
      "status": "planned",
      "audience": "本科生（按学院细则）",
      "summary": "按学院综测细则核算基本素质、课程成绩、创新实践加分。",
      "scope": { "level": "college", "college": "按用户学院", "cohort": "在校本科生" },
      "keywords": ["综测", "综合素质测评", "加分", "测评", "德育", "智育", "文体"],
      "season": { "months": [9, 10], "note": "学年测评与评奖同步" },
      "rule_refs": [],
      "prompt": { "title": "综合素质测评：加分怎么算？", "sub": "按学院细则核对加分项" },
      "route": "#/service/comprehensive-assessment",
      "page": { "tabs": ["测评规则", "加分项说明", "我的综测"], "related": ["excellent-student-scholarship", "honor-title"] }
    },
    {
      "id": "honor-title",
      "group": "honor",
      "name": "荣誉称号",
      "status": "planned",
      "audience": "本科生 / 研究生 / 集体",
      "summary": "三好学生、优秀学生干部、优秀毕业生、嘉庚奖章、先进班集体等。",
      "scope": { "level": "school", "college": null, "cohort": "在校生" },
      "keywords": ["三好学生", "优秀学生干部", "优秀毕业生", "嘉庚奖章", "先进班集体", "文明宿舍"],
      "season": { "months": [6, 10], "note": "与评奖评优同步" },
      "rule_refs": [],
      "prompt": { "title": "荣誉称号：三好/优干怎么评？", "sub": "基本条件、名额与公示" },
      "route": "#/service/honor-title",
      "page": { "tabs": ["服务说明", "规则与依据"], "related": ["excellent-student-scholarship"] }
    },
    {
      "id": "graduate-recommendation",
      "group": "graduate",
      "name": "保研推免",
      "status": "planned",
      "audience": "航空航天学院本科生 · 竞赛库与推荐、接收资料",
      "summary": "核对竞赛入库及年度立项，查找校内推荐、研究生接收、支教团和科研活动依据。",
      "scope": {
        "level": "college",
        "college": "航空航天学院"
      },
      "keywords": [
        "保研",
        "推免",
        "学业竞赛",
        "竞赛库",
        "支教团"
      ],
      "rule_refs": [],
      "prompt": {
        "title": "保研可以参考哪些竞赛和活动？",
        "sub": "查学校竞赛库、年度立项和推免文件"
      },
      "route": "#/service/graduate-recommendation",
      "page": {
        "tabs": [
          "资格预检",
          "规则与依据",
          "材料与时限"
        ],
        "related": [
          "comprehensive-assessment",
          "credit-transfer"
        ]
      }
    },
    {
      "id": "transfer-major",
      "group": "academic",
      "name": "转专业 / 专业分流",
      "status": "planned",
      "audience": "本科生",
      "summary": "转专业申请、分流规则；评奖时转专业学生回原单位参评。",
      "scope": { "level": "school", "college": null, "cohort": "在校本科生" },
      "keywords": ["转专业", "分流", "原单位参评"],
      "season": { "months": [5, 6, 7], "note": "按教务通知" },
      "rule_refs": [],
      "prompt": { "title": "转专业：我该在哪参评？", "sub": "原单位参评与时间要求" },
      "route": "#/service/transfer-major",
      "page": { "tabs": ["服务说明", "办理流程"], "related": ["national-scholarship"] }
    },
    {
      "id": "exam-adjustment",
      "group": "academic",
      "name": "缓考 / 重修 / 免修",
      "status": "planned",
      "audience": "本科生",
      "summary": "缓考、重修、免修的申请条件与办理路径。",
      "scope": { "level": "school", "college": null, "cohort": "在校本科生" },
      "keywords": ["缓考", "重修", "免修"],
      "season": { "months": [1, 6, 9], "note": "学期节点" },
      "rule_refs": [],
      "prompt": { "title": "缓考/重修/免修：怎么申请？", "sub": "条件与办理路径" },
      "route": "#/service/exam-adjustment",
      "page": { "tabs": ["服务说明", "办理流程"], "related": [] }
    },
    {
      "id": "credit-transfer",
      "group": "credit",
      "name": "学分认定",
      "status": "planned",
      "audience": "本科生",
      "summary": "校外课程、竞赛与成果的学分折算与认定。",
      "scope": { "level": "school", "college": null, "cohort": "在校本科生" },
      "keywords": ["学分认定", "课程抵免", "竞赛折算", "创新学分"],
      "season": { "months": [3, 9], "note": "学期初" },
      "rule_refs": [],
      "prompt": { "title": "学分认定：我的课程能抵吗？", "sub": "校外课程/竞赛成果折算" },
      "route": "#/service/credit-transfer",
      "page": { "tabs": ["服务说明", "材料与时限"], "related": [] }
    },
    {
      "id": "reimbursement",
      "group": "finance",
      "name": "差旅与耗材报销",
      "status": "planned",
      "audience": "本科生 / 研究生",
      "summary": "差旅、耗材报销的票据、标准与审批层级。",
      "scope": { "level": "school", "college": null, "cohort": "在校生" },
      "keywords": ["报销", "差旅", "耗材", "票据"],
      "season": { "months": [], "note": "全年" },
      "rule_refs": [],
      "prompt": { "title": "报销：需要哪些票据？", "sub": "标准、票据与审批层级" },
      "route": "#/service/reimbursement",
      "page": { "tabs": ["服务说明", "材料与时限"], "related": [] }
    }
  ]
};
})();
