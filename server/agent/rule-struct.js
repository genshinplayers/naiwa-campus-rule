/* 规则文件结构化：章 / 条 / 款 + 关键词 + 上下文前缀 + 页码。
 *
 * 为什么要有这一层：旧的 splitClauses 只认「第X条」，认不出就按「一、」切，
 * 再认不出就整篇一块；老包（0.1-source-review1）甚至是按 PDF 页切的，
 * heading 直接是「第一章总则」或「PDF 第 1 页」，没有关键词——
 * 于是问「转专业要什么条件」时，条款正文里一个「转专业」都没有，检索必空。
 *
 * 这一层做四件事：
 *   1. 切到条级（款留在条内），章只作为属性，不单独成块；
 *   2. 每条补 chapter / article / paragraph / page / keywords / context_text；
 *   3. context_text 供索引使用（细则名 > 章 > 条 > 标题 > 相邻条标题 > 页码），
 *      正文一个词都不重时，靠上下文仍能把条款拉到候选；
 *   4. 统计 coverage，原文非空白字符被条款覆盖的比例，低于阈值就报出来，
 *      不允许「静默丢内容」。
 */

const PAGE_MARK = /〔\s*PDF\s*第\s*(\d+)\s*页\s*〕/g;
const CHAPTER = /^[ \t]*(第[一二三四五六七八九十百零〇\d]+章)[ \t]*([^\n]{0,40})/gm;
const ARTICLE = /^[ \t]*(第[一二三四五六七八九十百零〇\d]+条)[ \t]*/gm;
const SECTION = /^[ \t]*([一二三四五六七八九十]+、)[ \t]*/gm;
const PARAGRAPH = /(?:^|\n)[ \t]*([（(][一二三四五六七八九十]+[）)]|\d+[．.、])/g;

const STOP = new Set([
  '的', '了', '和', '与', '及', '或', '在', '为', '对', '按', '由', '等', '其中', '可以', '应当', '不得',
  '按照', '根据', '本', '该', '其', '并', '而', '则', '于', '以', '将', '把', '被', '从', '到', '中', '内',
  '上', '下', '前', '后', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '条', '款', '项', '章',
  '规定', '有关', '相关', '情况', '进行', '以及', '或者', '如果', '但是', '因为', '所以', '这个', '那个',
  '学校', '学院', '学生', '工作', '要求'
]);

/* 学生怎么问 vs 条款怎么写：两边字面几乎不重的几组，直接把问法挂到条款关键词上。
 * 这不是编内容，只是补检索别名，和人工维护的 keywords 同一性质。 */
const ALIAS_HINTS = [
  [/奖励标准|奖金额|每人每年|金额|元/, ['多少钱', '金额', '奖励标准', '发多少', '一年多少']],
  [/名额|比例|百分之|％|%/, ['名额', '比例', '多少人', '几个']],
  [/申请条件|评选条件|基本条件|具备下列/, ['条件', '要求', '资格', '能不能申请']],
  [/不得参评|取消|处分|违纪|弄虚作假/, ['能不能评', '会不会取消', '违纪']],
  [/截止|日期|工作日|时间/, ['什么时候', '截止', '多久']],
  [/程序|流程|公示|审核|审批/, ['流程', '怎么办', '步骤']],
  [/兼得|同时获得|不能同时/, ['能不能同时拿', '兼得']]
];

const norm = (s) => String(s || '')
  .replace(/\r\n?/g, '\n')
  .replace(/\u00a0|\u3000/g, ' ')
  .replace(/[ \t]+\n/g, '\n')
  .replace(/\n{3,}/g, '\n\n');

/* 页码：按「〔PDF 第 N 页〕」标记建 offset → page 的映射，条款落在哪页就能回溯 */
function pageMapper(text) {
  const marks = [];
  PAGE_MARK.lastIndex = 0;
  let m;
  while ((m = PAGE_MARK.exec(text))) marks.push({ at: m.index, page: Number(m[1]) });
  return (offset) => {
    let page = null;
    for (const k of marks) { if (k.at <= offset) page = k.page; else break; }
    return page;
  };
}

function cleanBody(s) {
  return norm(s)
    .replace(PAGE_MARK, '')
    .replace(/^[ \t]*[-—]\s*\d+\s*[-—][ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function pickHeading(body, label) {
  const firstLine = String(body || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  let t = firstLine.replace(label || '', '').trim();
  const cut = t.split(/[。；;：:]/)[0].trim();
  if (cut.length >= 4) t = cut;
  t = t.replace(/^[（(][^）)]{0,6}[）)]/, '').trim();
  return (t || String(body || '').replace(/\s/g, '').slice(0, 20)).slice(0, 30);
}

function ngrams(s, min = 2, max = 4) {
  const out = [];
  const runs = String(s || '').match(/[\u4e00-\u9fa5]+/g) || [];
  for (const run of runs) {
    for (let n = min; n <= max; n++) {
      for (let i = 0; i + n <= run.length; i++) {
        const t = run.slice(i, i + n);
        if (!STOP.has(t)) out.push(t);
      }
    }
  }
  return out;
}

/* 关键词：短语级候选优先，n-gram 只做补充。
 * 纯 n-gram 会把「生有下列」「为规范管」这类碎片全捞进来，占满配额还把真词挤掉；
 * 中文规范文件的短语边界很清楚（靠逗号顿号），整段短语本身就是最好的关键词。 */
const FUNC_CHARS = new Set('的了和与及或在为对按由等其并而则于以将把被从到这那上下内外前后中并且不没有可应当须需');

function phraseCandidates(text) {
  const out = [];
  const parts = String(text || '').split(/[，,、；;：:。！？!?\n（）()【】\[\]]/);
  for (const raw of parts) {
    const p = raw.replace(/\s/g, '').replace(/^[第\d一二三四五六七八九十]+[条款项章节]?/, '');
    if (p.length >= 2 && p.length <= 8 && !FUNC_CHARS.has(p[0]) && !FUNC_CHARS.has(p[p.length - 1])) out.push(p);
  }
  return out;
}

function buildKeywords({ title, chapter, heading, text, df, limit = 26 }) {
  const score = new Map();
  const ngramSet = new Set();
  const add = (w, v) => {
    if (!w || w.length < 2 || STOP.has(w) || FUNC_CHARS.has(w[0]) || FUNC_CHARS.has(w[w.length - 1])) return;
    /* 「第十」「一条」「三项」这类纯序号不是关键词 */
    if (/^第?[一二三四五六七八九十百零〇\d]+[条款项章节]?$/.test(w)) return;
    score.set(w, (score.get(w) || 0) + v);
  };

  /* 1. 短语本身：最高优先级 */
  for (const p of phraseCandidates(text)) add(p, 6);
  for (const p of phraseCandidates(heading)) add(p, 10);

  /* 2. n-gram 补充：只收跨三条以上出现（df≥3）的片段；短语才是主力，碎片只做兜底 */
  const seen = new Set();
  for (const t of ngrams(text, 2, 4)) {
    if (seen.has(t)) continue;
    seen.add(t);
    const d = (df && df.get(t)) || 0;
    if (d >= 3) { add(t, 1 + Math.min(3, d / 2)); ngramSet.add(t); }
  }

  /* 3. 细则名与章标题里的词，权重最高：它们决定「这份文件整体讲什么」 */
  const titleWords = new Set(phraseCandidates(title));
  for (const t of titleWords) if (t.length >= 2) add(t, 5);
  const chapWords = new Set(phraseCandidates(chapter));
  for (const t of chapWords) if (t.length >= 2) add(t, 4);

  /* 4. 学生问法别名 */
  for (const [re, words] of ALIAS_HINTS) {
    if (re.test(text) || re.test(heading)) for (const w of words) add(w, 8);
  }

  /* 5. 数字型实体（8000、10%、3人）单独保出来，金额类问句全靠它 */
  const nums = String(text || '').match(/\d+(?:\.\d+)?\s*(?:万元|元|%|％|个工作日|工作日|天|分|月|年)/g) || [];
  for (const n of nums) add(n.replace(/\s/g, ''), 6);
  /* 人数只有两位数以上才有区分度，「1人」这种不进关键词 */
  for (const n of String(text || '').match(/(\d{2,})\s*(?:人|名)/g) || []) add(n.replace(/\s/g, ''), 5);

  const sorted = Array.from(score.entries()).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  const picked = [];
  let ngramUsed = 0;
  for (const [w, v] of sorted) {
    if (ngramSet.has(w) && ngramUsed >= 8) continue;
    /* 去掉被更高分且更长的词包含的碎片：「学分认定」在，就不要「学分认」 */
    if (picked.some((p) => p !== w && p.includes(w))) continue;
    picked.push(w);
    if (ngramSet.has(w)) ngramUsed++;
    if (picked.length >= limit) break;
  }
  /* 兜底：短语没切出来时也不能一条关键词都没有，按全文 df 从高到低补到 4 个 */
  if (picked.length < 4) {
    const rest = Array.from(seen)
      .filter((t) => !picked.some((p) => p.includes(t)))
      .sort((a, b) => ((df && df.get(b)) || 0) - ((df && df.get(a)) || 0) || b.length - a.length);
    for (const t of rest) {
      if (picked.length >= 4) break;
      add(t, 0);
      if (score.has(t)) picked.push(t);
    }
  }
  return picked;
}

function countParagraphs(text) {
  PARAGRAPH.lastIndex = 0;
  let n = 0;
  let m;
  while ((m = PARAGRAPH.exec(text))) n++;
  return n;
}

/* 主入口 */
export function structureDocument(rawText, opts = {}) {
  const text = norm(rawText);
  const title = String(opts.title || '').trim();
  const pageAt = pageMapper(text);

  /* 章位置 */
  const chapters = [];
  CHAPTER.lastIndex = 0;
  let cm;
  while ((cm = CHAPTER.exec(text))) chapters.push({ at: cm.index, label: cm[1], name: (cm[2] || '').trim(), headingEnd: cm.index + cm[0].length });
  const chapterAt = (offset) => {
    let cur = null;
    for (const c of chapters) { if (c.at <= offset) cur = c; else break; }
    return cur;
  };

  /* 条位置：先认「第X条」，不够再退「一、」，还不够按空行分段，保证不丢内容 */
  let marks = [];
  ARTICLE.lastIndex = 0;
  let am;
  while ((am = ARTICLE.exec(text))) marks.push({ at: am.index, label: am[1], kind: 'article' });
  if (marks.length < 3) {
    marks = [];
    SECTION.lastIndex = 0;
    let sm;
    while ((sm = SECTION.exec(text))) marks.push({ at: sm.index, label: sm[1], kind: 'section' });
  }
  if (marks.length < 2) {
    marks = [];
    const parts = text.split(/\n{2,}/);
    let cursor = 0;
    for (const p of parts) {
      const at = text.indexOf(p, cursor);
      if (at >= 0 && p.trim().length >= 20) marks.push({ at, label: '', kind: 'block' });
      cursor = at >= 0 ? at + p.length : cursor;
    }
  }

  const clauses = [];
  const preamble = marks.length ? text.slice(0, marks[0].at) : text;
  /* 先扫一遍统计全文 df：只有跨条出现的片段才值得进关键词 */
  const df = new Map();
  for (let i = 0; i < marks.length; i++) {
    const seg = cleanBody(text.slice(marks[i].at, i + 1 < marks.length ? marks[i + 1].at : text.length));
    for (const t of new Set(ngrams(seg, 2, 4))) df.set(t, (df.get(t) || 0) + 1);
  }

  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].at;
    const end = i + 1 < marks.length ? marks[i + 1].at : text.length;
    const body = cleanBody(text.slice(start, end));
    if (body.replace(/\s/g, '').length < 8) continue;
    const chap = chapterAt(start);
    const heading = pickHeading(body, marks[i].label);
    const page = pageAt(start);
    clauses.push({
      clause_id: 'C-' + String(clauses.length + 1).padStart(2, '0'),
      chapter: chap ? (chap.label + ' ' + chap.name).trim() : '',
      article: marks[i].label || '',
      paragraph_count: countParagraphs(body),
      heading,
      text: body,
      page,
      keywords: buildKeywords({ title, chapter: chap ? chap.label + ' ' + chap.name : '', heading, text: body, df })
    });
  }

  /* 相邻条标题：让「这一条前后在讲什么」也进索引 */
  clauses.forEach((c, i) => {
    const prev = clauses[i - 1], next = clauses[i + 1];
    c.context_text = [
      title ? '【细则】' + title : '',
      c.chapter ? '【章】' + c.chapter : '',
      '【条】' + (c.article || '') + ' ' + (c.heading || ''),
      prev && prev.heading ? '【前条】' + prev.heading : '',
      next && next.heading ? '【后条】' + next.heading : '',
      c.page ? '【页】第 ' + c.page + ' 页' : ''
    ].filter(Boolean).join('｜');
  });

  const charCount = (s) => String(s || '').replace(/\s/g, '').length;
  const total = charCount(text);
  const covered = clauses.reduce((n, c) => n + charCount(c.text), 0) + charCount(preamble);
  return {
    clauses,
    preamble: cleanBody(preamble).slice(0, 4000),
    coverage: total ? Math.min(1.999, covered / total) : 0,
    stats: {
      clauses: clauses.length,
      chapters: new Set(clauses.map((c) => c.chapter).filter(Boolean)).size,
      with_keywords: clauses.filter((c) => (c.keywords || []).length).length,
      with_page: clauses.filter((c) => c.page).length,
      avg_keywords: clauses.length ? +(clauses.reduce((n, c) => n + (c.keywords || []).length, 0) / clauses.length).toFixed(1) : 0
    }
  };
}

/* 给检索用：上下文 + 正文，正文词频仍占主导 */
export function indexBodyOf(clause) {
  return [clause && clause.context_text, clause && clause.text].filter(Boolean).join('\n');
}
