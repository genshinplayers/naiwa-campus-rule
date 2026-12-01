import fs from 'node:fs';

const files = [
  'C:/milk folk/refs/notice.txt',
  'C:/milk folk/refs/attachments/评审办法/附件1.评审办法/（厦大学〔2013〕18 号）厦门大学学生表彰奖励暂行规定.doc.utf8.txt.fmt.txt',
  'C:/milk folk/refs/attachments/评审办法/附件1.评审办法/（厦大学〔2013〕19 号）厦门大学本科生优秀学生奖学金评定暂行管理办法.doc.utf8.txt.fmt.txt'
];
const text = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
const terms = ['国家奖学金','国家励志奖学金','优秀学生奖学金','学业优秀奖学金','学业进步奖学金','学术创新奖学金','社会实践奖学金','志愿服务奖学金','社会工作奖学金','文体优秀奖学金','校级奖学金','荣誉称号','三好学生','优秀学生干部','嘉庚奖章','综合素质测评','综测','家庭经济困难','民主评议','公示','申诉','兼得','名额','材料','成绩排名','学分绩点','转专业','学分认定','助学金','困难认定','奖学金'];
const rows = terms.map((t) => ({ term: t, count: text.split(t).length - 1 })).filter((r) => r.count > 0).sort((a, b) => b.count - a.count);
console.log(rows.map((r) => r.term + '\t' + r.count).join('\n'));