/* 事项域公共抽取：排名 / 年级 / 学院。只识别明示说法，不做推断。 */

const CN = '一二三四五六';

export function extractRank(text) {
  /* 优先取第一人称陈述的排名（“我排名前30%”），避免把问题里的假设数字当成用户事实 */
  const mine = text.match(/(?:我|本人)[^。？?！!]{0,10}?(?:排名|排|前)\s*(?:在|为|是|前|约)?\s*(\d+(?:\.\d+)?)\s*%/);
  if (mine && Number(mine[1]) <= 100) return Number(mine[1]);
  const m = text.match(/(?:排名|排|前)\s*(?:在|为|是|前|约)?\s*(\d+(?:\.\d+)?)\s*%|^(\d+(?:\.\d+)?)\s*%[。！!]?$/);
  if (m && Number(m[1] || m[2]) <= 100) return Number(m[1] || m[2]);
  return undefined;
}

export function extractGrade(text) {
  const g = text.match(/(?:大|本科|[为是读])\s*([一二三四五六1-6])(?:年级)?|([一二三四五六1-6])年级/);
  if (g) {
    const y = g[1] || g[2];
    return Number(y) || CN.indexOf(y) + 1;
  }
  if (/本科新生|大一新生/.test(text)) return 1;
  if (/应届(?:本科)?毕业生|毕业班|大四/.test(text)) return 4;
  return undefined;
}

export function extractCollege(text, accountCollege) {
  if (/航空航天学院|航院/.test(text)) return '航空航天学院';
  /* 通用形式必须带第一人称/归属前缀，避免把“学院审查证明”“所在学院”误识别为学院名 */
  const m = text.match(/(管理学院|经济学院|法学院|新闻传播学院|其他学院|(?:我是|我来自|来自|就读于|属于|现在是|院系[:：]?)([一-龥]{2,12}学院))/);
  if (m) return m[2] || m[1];
  return accountCollege || null;
}

export function text(text) { return String(text || '').normalize('NFKC').trim(); }
