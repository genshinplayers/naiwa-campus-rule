(function(){var NW=window.NW=window.NW||{};NW.Services={
  "version": "0.2",
  "updated_at": "2026-12-03",
  "groups": [
    {
      "id": "award",
      "name": "奖助学金",
      "order": 1,
      "icon": "award"
    },
    {
      "id": "aid",
      "name": "资助与贷款",
      "order": 2,
      "icon": "aid"
    },
    {
      "id": "assessment",
      "name": "综合素质测评",
      "order": 3,
      "icon": "chart"
    },
    {
      "id": "graduate",
      "name": "保研加分",
      "order": 4,
      "icon": "book"
    },
    {
      "id": "honor",
      "name": "荣誉称号",
      "order": 5,
      "icon": "medal"
    },
    {
      "id": "academic",
      "name": "学籍与学分",
      "order": 6,
      "icon": "book"
    },
    {
      "id": "life",
      "name": "生活与权益",
      "order": 7,
      "icon": "home"
    }
  ],
  "prompt_bar": {
    "max": 4,
    "defaults": [
      "scholarship",
      "comprehensive-assessment",
      "graduate-recommendation",
      "relief-aid"
    ],
    "more_label": "查看全部服务"
  },
  "services": [
    {
      "id": "scholarship",
      "group": "award",
      "name": "奖学金",
      "status": "active",
      "audience": "本科生",
      "summary": "按奖项查看申报条件、兼得规则和材料清单，再分流到具体奖项。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "奖学金",
        "国奖",
        "国励",
        "励志",
        "优秀学生",
        "校级",
        "助学金",
        "困难认定",
        "评奖"
      ],
      "season": {
        "months": [
          9,
          10
        ],
        "note": "每年 9 月启动"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-national-scholarship-2026",
          "version": "2026.2-struct"
        }
      ],
      "prompt": {
        "title": "奖学金：我能申请哪一项？",
        "sub": "排名、课程、兼得与困难认定"
      },
      "route": "#/service/scholarship",
      "page": {
        "tabs": [
          "资格预检",
          "规则与依据",
          "材料与时限"
        ],
        "related": [
          "national-scholarship",
          "inspirational-scholarship",
          "school-scholarship"
        ]
      }
    },
    {
      "id": "national-scholarship",
      "group": "award",
      "name": "国家奖学金",
      "status": "active",
      "audience": "本科生（二年级及以上）",
      "summary": "核对国家奖学金的排名、课程合格和兼得条件。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "国奖",
        "国家奖学金",
        "1万",
        "一万元"
      ],
      "season": {
        "months": [
          9,
          10
        ],
        "note": "每年 9 月启动"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-national-scholarship-2026",
          "version": "2026.2-struct"
        }
      ],
      "prompt": {
        "title": "国家奖学金：我能申请吗？",
        "sub": "看排名、课程、兼得限制"
      },
      "route": "#/service/national-scholarship",
      "page": {
        "tabs": [
          "资格预检",
          "规则与依据",
          "材料与时限"
        ],
        "related": [
          "inspirational-scholarship",
          "financial-aid",
          "excellent-student-scholarship"
        ]
      }
    },
    {
      "id": "inspirational-scholarship",
      "group": "award",
      "name": "国家励志奖学金",
      "status": "active",
      "audience": "本科生（二年级及以上，家庭经济困难）",
      "summary": "核对国家励志奖学金的困难认定、排名和课程条件。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "国励",
        "励志",
        "国家励志奖学金"
      ],
      "season": {
        "months": [
          9,
          10
        ],
        "note": "每年 9 月启动"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-national-scholarship-2026",
          "version": "2026.2-struct"
        }
      ],
      "prompt": {
        "title": "国家励志奖学金：我符合吗？",
        "sub": "需困难认定 + 排名前 50%"
      },
      "route": "#/service/inspirational-scholarship",
      "page": {
        "tabs": [
          "资格预检",
          "规则与依据",
          "材料与时限"
        ],
        "related": [
          "financial-aid",
          "national-grant",
          "relief-aid"
        ]
      }
    },
    {
      "id": "excellent-student-scholarship",
      "group": "award",
      "name": "优秀学生奖学金",
      "status": "active",
      "audience": "全日制本科生（第二学士可，外籍/交流生不可）",
      "summary": "含学业优秀、学业进步、学术创新、社会实践、志愿服务、社会工作、文体优秀 7 类。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "优秀学生奖学金",
        "学业优秀",
        "学业进步",
        "学术创新",
        "社会实践",
        "志愿服务",
        "社会工作",
        "文体优秀"
      ],
      "season": {
        "months": [
          6,
          10
        ],
        "note": "毕业班 6 月、其他年级 10 月"
      },
      "rule_refs": [
        {
          "rule_id": "厦门大学本科生优秀学生奖学金评定暂行管理办法-厦大学-2013-19-号-802755",
          "version": "0.1-source-review1-struct"
        }
      ],
      "prompt": {
        "title": "优秀学生奖学金：哪类适合我？",
        "sub": "学业/进步/创新/实践/志愿/工作/文体"
      },
      "route": "#/service/excellent-student-scholarship",
      "page": {
        "tabs": [
          "资格预检",
          "规则与依据",
          "材料与时限"
        ],
        "related": [
          "national-scholarship",
          "honor-title"
        ]
      }
    },
    {
      "id": "school-scholarship",
      "group": "award",
      "name": "校级奖学金",
      "status": "active",
      "audience": "本科生 / 研究生（按项目）",
      "summary": "校级奖学金项目与三大奖（文庆、本栋、亚南）的兼得规则。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "校级奖学金",
        "三大奖",
        "文庆",
        "本栋",
        "亚南"
      ],
      "season": {
        "months": [
          3,
          9
        ],
        "note": "校庆期间 / 下半年"
      },
      "rule_refs": [
        {
          "rule_id": "厦门大学校级奖学金-本科生-评审办法-2022-修订-厦大学-2022-99-号-572859",
          "version": "0.1-source-review1-struct"
        }
      ],
      "prompt": {
        "title": "校级奖学金：有哪些项目、能不能兼得？",
        "sub": "项目、名额与兼得限制"
      },
      "route": "#/service/school-scholarship",
      "page": {
        "tabs": [
          "资格预检",
          "规则与依据"
        ],
        "related": [
          "national-scholarship",
          "special-scholarship"
        ]
      }
    },
    {
      "id": "financial-aid",
      "group": "aid",
      "name": "家庭经济困难认定",
      "status": "active",
      "audience": "全日制本科生（含第二学士）、研究生",
      "summary": "困难等级认定、材料与流程；是国励、助学金、助学贷款的前置条件。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "助学金",
        "困难认定",
        "家庭经济困难",
        "资助",
        "困难等级"
      ],
      "season": {
        "months": [
          7,
          8,
          9
        ],
        "note": "在校生 7–8 月、新生 9 月"
      },
      "rule_refs": [
        {
          "rule_id": "厦门大学家庭经济困难学生认定和资助工作实施暂行办法-2019-修订-厦大学-20-9a5b3f",
          "version": "0.1-source-review1-struct"
        }
      ],
      "prompt": {
        "title": "家庭经济困难认定：要交什么？",
        "sub": "申请材料与时间节点"
      },
      "route": "#/service/financial-aid",
      "page": {
        "tabs": [
          "认定条件",
          "规则与依据",
          "材料与时限"
        ],
        "related": [
          "inspirational-scholarship",
          "national-grant",
          "relief-aid",
          "student-loan"
        ]
      }
    },
    {
      "id": "national-grant",
      "group": "aid",
      "name": "国家助学金",
      "status": "active",
      "audience": "全日制本科生（含预科、第二学士）· 家庭经济困难",
      "summary": "两档标准，一等 4000 元、二等 3000 元；先通过家庭经济困难认定，按学年评审。",
      "scope": {
        "level": "school",
        "college": "厦门大学",
        "cohort": "全日制在校学生"
      },
      "keywords": [
        "国家助学金",
        "助学金",
        "一等",
        "二等",
        "4000",
        "3000",
        "困难认定",
        "按月发放"
      ],
      "season": {
        "months": [
          9,
          10,
          11
        ],
        "note": "每年秋季学期评审，11 月 15 日前备案"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-national-grant-2026",
          "version": "2026.12"
        }
      ],
      "prompt": {
        "title": "国家助学金：我够条件吗、能拿多少？",
        "sub": "两档 4000/3000 · 需困难认定"
      },
      "route": "#/service/national-grant",
      "page": {
        "tabs": [
          "申请条件",
          "标准与发放",
          "评审流程"
        ],
        "related": [
          "financial-aid",
          "inspirational-scholarship",
          "student-loan"
        ]
      }
    },
    {
      "id": "relief-aid",
      "group": "aid",
      "name": "临时困难补助",
      "status": "active",
      "audience": "全日制在校本科生、研究生",
      "summary": "突发变故、重病、意外或灾害导致经济困难时的应急救助：三支爱心急助金 + 受灾临时补助。",
      "scope": {
        "level": "school",
        "college": "厦门大学",
        "cohort": "全日制在校学生"
      },
      "keywords": [
        "临时困难补助",
        "困难补助",
        "急助金",
        "爱心急救金",
        "受灾",
        "突发困难",
        "重病",
        "意外",
        "安踏",
        "周詠棠",
        "广东校友会"
      ],
      "season": {
        "months": [],
        "note": "全年受理，事情发生起 30 天内提交"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-relief-aid-2026",
          "version": "2026.12"
        }
      ],
      "prompt": {
        "title": "突发困难：能申请什么补助、多久内提？",
        "sub": "急助金 3000—30000 · 30 天内"
      },
      "route": "#/service/relief-aid",
      "page": {
        "tabs": [
          "申请条件",
          "补助标准",
          "材料与时限"
        ],
        "related": [
          "financial-aid",
          "national-grant",
          "student-loan"
        ]
      }
    },
    {
      "id": "student-loan",
      "group": "aid",
      "name": "国家助学贷款",
      "status": "active",
      "audience": "家庭经济困难的全日制本科生、研究生",
      "summary": "校园地与生源地两类，同一学年只能二选一；本科每年最高 8000 元、研究生 12000 元，在校期间财政贴息。",
      "scope": {
        "level": "school",
        "college": "厦门大学",
        "cohort": "全日制在校学生"
      },
      "keywords": [
        "助学贷款",
        "国家助学贷款",
        "校园地",
        "生源地",
        "贷款额度",
        "回执",
        "高校确认",
        "贴息",
        "还款救助"
      ],
      "season": {
        "months": [
          8,
          9,
          10
        ],
        "note": "生源地 8 月确认，校园地 10 月前申请"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-student-loan-2026",
          "version": "2026.12"
        }
      ],
      "prompt": {
        "title": "助学贷款：贷多少、怎么确认、能不能二选一？",
        "sub": "本科 8000/年 · 校园地与生源地二选一"
      },
      "route": "#/service/student-loan",
      "page": {
        "tabs": [
          "申请条件",
          "额度与贴息",
          "办理与确认"
        ],
        "related": [
          "financial-aid",
          "national-grant",
          "work-study"
        ]
      }
    },
    {
      "id": "work-study",
      "group": "aid",
      "name": "勤工助学",
      "status": "active",
      "audience": "全日制本科生、研究生（含预科、第二学士）",
      "summary": "校内岗位以教学助理、科研助理、行政助理为主；每周不超过 8 小时、每月不超过 40 小时，扶困优先。",
      "scope": {
        "level": "school",
        "college": "厦门大学",
        "cohort": "全日制在校学生"
      },
      "keywords": [
        "勤工助学",
        "助学岗位",
        "管理助理",
        "助管",
        "劳酬",
        "工时",
        "兼职辅导员",
        "固定岗位",
        "临时岗位"
      ],
      "season": {
        "months": [
          3,
          9
        ],
        "note": "学期初设岗招聘"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-work-study-2026",
          "version": "2026.12"
        }
      ],
      "prompt": {
        "title": "勤工助学：怎么找岗位、一周能干几小时？",
        "sub": "每周 ≤8 小时 · 扶困优先"
      },
      "route": "#/service/work-study",
      "page": {
        "tabs": [
          "岗位与条件",
          "工时与劳酬",
          "申请流程"
        ],
        "related": [
          "financial-aid",
          "student-loan",
          "relief-aid"
        ]
      }
    },
    {
      "id": "special-scholarship",
      "group": "aid",
      "name": "专项与捐赠奖学金",
      "status": "active",
      "audience": "全日制本科生（按项目对象）",
      "summary": "社会捐赠类专项奖学金的评审对象、名额、标准与流程，以燕宝奖学金 2025 年办法为样本。",
      "scope": {
        "level": "school",
        "college": "厦门大学",
        "cohort": "全日制在校学生"
      },
      "keywords": [
        "专项奖学金",
        "燕宝",
        "燕宝奖学金",
        "捐赠奖学金",
        "社会奖学金",
        "企业奖学金"
      ],
      "season": {
        "months": [
          10,
          11,
          12
        ],
        "note": "按捐赠方年度安排"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-special-scholarship-2026",
          "version": "2026.12"
        }
      ],
      "prompt": {
        "title": "专项奖学金：燕宝奖谁能申请、给多少？",
        "sub": "对象、名额与评审流程"
      },
      "route": "#/service/special-scholarship",
      "page": {
        "tabs": [
          "评审对象",
          "名额与标准",
          "评审流程"
        ],
        "related": [
          "school-scholarship",
          "national-scholarship"
        ]
      }
    },
    {
      "id": "comprehensive-assessment",
      "group": "assessment",
      "name": "综合素质测评",
      "status": "active",
      "audience": "航空航天学院本科生 · 2025 版细则",
      "summary": "按航院 2025 版综测细则核对不得参评情形，并预检三好学生、优秀学生干部、优秀毕业生的硬性条件。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "综测",
        "综合素质测评",
        "三好学生",
        "优秀学生干部",
        "优秀毕业生",
        "加分",
        "测评"
      ],
      "season": {
        "months": [
          9,
          10
        ],
        "note": "学年测评与评奖同步"
      },
      "rule_refs": [
        {
          "rule_id": "aero-comprehensive-assessment-2025",
          "version": "2025.10-struct"
        }
      ],
      "prompt": {
        "title": "综合素质测评：加分怎么算、够不够评优？",
        "sub": "核对不得参评情形、排名、体测与干部年限"
      },
      "route": "#/service/comprehensive-assessment",
      "page": {
        "tabs": [
          "测评规则",
          "加分项说明",
          "我的综测"
        ],
        "related": [
          "excellent-student-scholarship",
          "honor-title"
        ]
      }
    },
    {
      "id": "graduate-recommendation",
      "group": "graduate",
      "name": "保研推免",
      "status": "active",
      "audience": "航空航天学院本科生 · 2025—2027 年推免",
      "summary": "核对年级、课程、处分、排名、外语与毕业后计划，并查竞赛库与年度立项。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "保研",
        "推免",
        "推荐免试",
        "竞赛库",
        "支教团"
      ],
      "season": {
        "months": [
          7,
          8,
          9
        ],
        "note": "每年 7—9 月"
      },
      "rule_refs": [
        {
          "rule_id": "aero-graduate-recommendation-2025",
          "version": "2025.9-struct"
        }
      ],
      "prompt": {
        "title": "推免资格：我够条件吗？",
        "sub": "核对课程、处分、排名、外语与计划"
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
          "credit-transfer",
          "discipline"
        ]
      }
    },
    {
      "id": "honor-title",
      "group": "honor",
      "name": "荣誉称号",
      "status": "active",
      "audience": "本科生 / 研究生 / 集体",
      "summary": "三好学生、优秀学生干部、优秀毕业生、嘉庚奖章、先进班集体的评选条件与名额。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "三好学生",
        "优秀学生干部",
        "优秀毕业生",
        "嘉庚奖章",
        "先进班集体",
        "文明宿舍"
      ],
      "season": {
        "months": [
          6,
          10
        ],
        "note": "与评奖评优同步"
      },
      "rule_refs": [
        {
          "rule_id": "厦门大学-优秀毕业生-优秀三好学生-三好学生-优秀学生干部-评选办法-厦大学-2-ffd70e",
          "version": "20261130041921-c0a3ec-struct"
        }
      ],
      "prompt": {
        "title": "荣誉称号：三好/优干怎么评？",
        "sub": "基本条件、名额与公示"
      },
      "route": "#/service/honor-title",
      "page": {
        "tabs": [
          "资格预检",
          "规则与依据"
        ],
        "related": [
          "excellent-student-scholarship",
          "discipline"
        ]
      }
    },
    {
      "id": "transfer-major",
      "group": "academic",
      "name": "转专业 / 专业分流",
      "status": "active",
      "audience": "本科生",
      "summary": "转专业申请与专业分流规则；评奖时转专业学生回原单位参评。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "转专业",
        "分流",
        "原单位参评"
      ],
      "season": {
        "months": [
          5,
          6,
          7
        ],
        "note": "按教务通知"
      },
      "rule_refs": [
        {
          "rule_id": "厦门大学本科生学籍管理规定-含转专业-缓考-重修-免修-746027",
          "version": "0.1-source-review1-struct"
        }
      ],
      "prompt": {
        "title": "转专业：我该在哪参评、怎么申请？",
        "sub": "原单位参评与时间要求"
      },
      "route": "#/service/transfer-major",
      "page": {
        "tabs": [
          "办理条件",
          "规则与依据"
        ],
        "related": [
          "national-scholarship",
          "exam-adjustment"
        ]
      }
    },
    {
      "id": "exam-adjustment",
      "group": "academic",
      "name": "缓考 / 重修 / 免修",
      "status": "active",
      "audience": "本科生",
      "summary": "缓考、重修、免修的申请条件与办理路径。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "缓考",
        "重修",
        "免修"
      ],
      "season": {
        "months": [
          1,
          6,
          9
        ],
        "note": "学期节点"
      },
      "rule_refs": [
        {
          "rule_id": "厦门大学本科生学籍管理规定-含转专业-缓考-重修-免修-746027",
          "version": "0.1-source-review1-struct"
        }
      ],
      "prompt": {
        "title": "缓考/重修/免修：怎么申请？",
        "sub": "条件与办理路径"
      },
      "route": "#/service/exam-adjustment",
      "page": {
        "tabs": [
          "办理条件",
          "规则与依据"
        ],
        "related": [
          "transfer-major",
          "credit-transfer"
        ]
      }
    },
    {
      "id": "credit-transfer",
      "group": "academic",
      "name": "学分认定",
      "status": "active",
      "audience": "本科生",
      "summary": "校外课程、竞赛与成果的学分折算与认定。",
      "scope": {
        "level": "school",
        "college": null,
        "cohort": "在校学生"
      },
      "keywords": [
        "学分认定",
        "课程抵免",
        "竞赛折算",
        "创新学分"
      ],
      "season": {
        "months": [
          3,
          9
        ],
        "note": "学期初"
      },
      "rule_refs": [
        {
          "rule_id": "厦门大学本科生学分认定和转换管理办法-厦大教-2022-23-号-b85d89",
          "version": "0.1-source-review1-struct"
        }
      ],
      "prompt": {
        "title": "学分认定：我的课程能抵吗？",
        "sub": "校外课程/竞赛成果折算"
      },
      "route": "#/service/credit-transfer",
      "page": {
        "tabs": [
          "认定范围",
          "材料与时限"
        ],
        "related": [
          "exam-adjustment",
          "graduate-recommendation"
        ]
      }
    },
    {
      "id": "discipline",
      "group": "life",
      "name": "违纪处分",
      "status": "active",
      "audience": "全体在校学生",
      "summary": "五种处分及其适用情形、从轻从重情节与程序；处分期内不得参评奖学金与荣誉称号。",
      "scope": {
        "level": "school",
        "college": "厦门大学",
        "cohort": "全日制在校学生"
      },
      "keywords": [
        "违纪",
        "处分",
        "警告",
        "严重警告",
        "记过",
        "留校察看",
        "开除学籍",
        "作弊",
        "代考",
        "旷课",
        "处分影响"
      ],
      "season": {
        "months": [],
        "note": "全年适用"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-discipline-2026",
          "version": "2026.12"
        }
      ],
      "prompt": {
        "title": "违纪处分：会受什么处分、影响评奖保研吗？",
        "sub": "五种处分 · 处分期与后果"
      },
      "route": "#/service/discipline",
      "page": {
        "tabs": [
          "处分种类",
          "常见情形",
          "程序与后果"
        ],
        "related": [
          "appeal",
          "honor-title",
          "graduate-recommendation"
        ]
      }
    },
    {
      "id": "appeal",
      "group": "life",
      "name": "学生申诉",
      "status": "active",
      "audience": "在校本科生、研究生",
      "summary": "对取消学籍、退学处理或违纪处分不服的，可在送达之日起 10 日内经校团委提出申诉，5 个工作日内决定是否受理。",
      "scope": {
        "level": "school",
        "college": "厦门大学",
        "cohort": "全日制在校学生"
      },
      "keywords": [
        "申诉",
        "申辩",
        "复查",
        "处分不服",
        "退学处理",
        "申诉书",
        "申诉委员会"
      ],
      "season": {
        "months": [],
        "note": "收到决定书起 10 日内"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-appeal-2026",
          "version": "2026.12"
        }
      ],
      "prompt": {
        "title": "对处分不服：怎么申诉、几天内提？",
        "sub": "10 日内提交 · 5 个工作日受理"
      },
      "route": "#/service/appeal",
      "page": {
        "tabs": [
          "受理范围",
          "时限与材料",
          "处理流程"
        ],
        "related": [
          "discipline"
        ]
      }
    },
    {
      "id": "dormitory",
      "group": "life",
      "name": "住宿与退宿调宿",
      "status": "active",
      "audience": "在校住宿学生",
      "summary": "入住、退宿、调宿统一走学工系统申请，物业手续与各校区公寓办联系方式一并列出。",
      "scope": {
        "level": "school",
        "college": "厦门大学",
        "cohort": "全日制在校学生"
      },
      "keywords": [
        "住宿",
        "入住",
        "退宿",
        "调宿",
        "换宿舍",
        "公寓",
        "物业",
        "住宿状态"
      ],
      "season": {
        "months": [],
        "note": "全年，按公寓办安排"
      },
      "rule_refs": [
        {
          "rule_id": "xmu-dormitory-2026",
          "version": "2026.12"
        }
      ],
      "prompt": {
        "title": "换宿舍 / 退宿：在哪申请、找谁办？",
        "sub": "学工系统申请 + 物业手续"
      },
      "route": "#/service/dormitory",
      "page": {
        "tabs": [
          "申请方式",
          "手续与查询",
          "联系方式"
        ],
        "related": [
          "financial-aid",
          "discipline"
        ]
      }
    }
  ]
};
})();
