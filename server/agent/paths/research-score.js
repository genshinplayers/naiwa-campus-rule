/* 科研成果分值：论文、专利、软著能加几分。
 * 学院推免细则（R-13 / R-14）和综测细则（A-16 / A-17）是两套完全不同的数，
 * 和竞赛分一样按当前 pack 判断口径，绝不混用。
 */
import { makeBrief } from '../brief.js';
import { toCitation } from './_shared.js';

export const meta = {
  id: 'research_score',
  label: '科研成果分值',
  description: '用户问论文（SCI/EI/核心）、专利、软著能加多少分',
  examples: ['我发了一篇 SCI 二区一作能加多少分', '发明专利授权加几分', 'EI 会议论文算几分'],
  serviceTypes: ['graduate-recommendation', 'comprehensive-assessment'],
  priority: 15,
  requiredEntities: [],
  searchHints: ['论文', 'SCI', 'EI', '核心期刊', '专利', '软著', '科研成果'],
  tools: ['load_rule_pack', 'calculate_score'],
  maxSteps: 3,
  fallbackPath: 'rule_lookup',
  answerPrompt: '先说这一项值几分，再说位次怎么折算，最后点明是哪套口径（推免 / 综测）。'
};

const SCI = /sci|科学引文/i;
const EI = /(^|[^a-z])ei([^a-z]|$)/i;
const ZONE = /([一二三四1-4])\s*区/;
const CORE = /北大核心|一类核心|二类核心|核心期刊/;
const PATENT = /专利|软著|软件著作权|著作权/;

function zoneOf(t) {
  const m = t.match(ZONE);
  if (!m) return 0;
  return ({ 一: 1, 二: 2, 三: 3, 四: 4, 1: 1, 2: 2, 3: 3, 4: 4 })[m[1]] || 0;
}
function rankOf(t) {
  if (/共同一作|并列一作|共一/.test(t)) return 'co';
  if (/第一作者|一作|排名第一/.test(t)) return 1;
  if (/第二作者|二作|排名第二/.test(t)) return 2;
  if (/第三作者|三作|排名第三/.test(t)) return 3;
  if (/第四作者|四作/.test(t)) return 4;
  if (/第五作者|五作|以后|之后/.test(t)) return 5;
  return 0;
}

export async function run(ctx) {
  const pack = ctx.pack;
  const text = [ctx.text].concat(ctx.keywords || []).filter(Boolean).join(' ');
  const packId = String((pack && pack.rule_id) || '') + ' ' + String(ctx.serviceId || '');
  const isAssess = /comprehensive-assessment|综测/.test(packId);
  const isPatent = PATENT.test(text);
  const rank = rankOf(text);

  const calc = [];
  const claims = [];
  const cites = [];
  const cite = (id) => (pack.clauses || []).find((c) => c.clause_id === id);

  /* 问「最高能加多少」但没给具体成果：这是问上限，不是算某一项。
     原来会掉进「没说论文级别或专利类型」的追问里，学生看到的就是一堆条款原文（线上被标答非所问）。
     上限的数是写死的（R-13 满分 20 分、R-14 专利累计 10 分、R-15 成果奖累计 6 分），直接给结论再列分项。
     只对推免口径生效：综测是另一套数（A-16/A-17），不能混。 */
  /* 判「是不是在问总上限」只看用户原话：ctx.keywords 里常被补上「专利」「软著」这类词，
     用合并后的 text 判会把「科研分最高多少」误当成本问专利的题，分支就永远进不来。 */
  const rawQ = String(ctx.text || '');
  const asksCap = /最高|上限|最多|封顶|顶格/.test(rawQ) && !/专利|软著|著作权|论文|sci|ei|核心|期刊/i.test(rawQ);
  if (!isAssess && asksCap) {
    const cap = (cid, pat) => {
      const c = cite(cid);
      const m = c ? String(c.text || '').match(pat) : null;
      return m ? m[1] : '';
    };
    const total = cap('R-13', /满分\s*(\d+)\s*分/);
    const patentCap = cap('R-14', /累计加分上限为?\s*(\d+)\s*分/);
    const awardCap = cap('R-15', /累计上限\s*(\d+)\s*分/);
    if (total) {
      const parts = [];
      if (patentCap) parts.push('专利与软著累计上限 ' + patentCap + ' 分（R-14）');
      if (awardCap) parts.push('省部级科研成果奖累计上限 ' + awardCap + ' 分（R-15）');
      const cs = ['R-13', 'R-14', 'R-15'].map(cite).filter(Boolean);
      return makeBrief({
        path_id: 'research_score', service_id: ctx.serviceId, user_question: ctx.text,
        conclusion: '科研分最高 ' + total + ' 分：科研成果占考核成绩 20%，满分 ' + total + ' 分（R-13）'
          + (parts.length ? '；' + parts.join('；') : '') + '。',
        citations: cs.map((c) => toCitation(c, pack, text)),
        facts: {},
        allowed_claims: ['科研分上限：' + total + ' 分（R-13）'].concat(parts),
        forbidden_claims: ['不得把某一项的分值说成总上限', '不得判断该用户能拿多少'],
        next_question: null,
        style: '先用一句话给出上限分数，再列出分项上限，最后说明是推免口径；不超过 120 字'
      });
    }
  }

  if (!isPatent) {
    /* ---------------- 论文 ---------------- */
    const zone = zoneOf(text);
    let kind = '';
    if (SCI.test(text)) kind = 'SCI';
    else if (EI.test(text)) kind = /会议|conference/i.test(text) ? 'EI会议' : 'EI期刊';
    else if (CORE.test(text)) kind = /二类/.test(text) ? '二类核心' : (/一类/.test(text) ? '一类核心' : '北大核心');

    if (!kind) {
      const c = cite(isAssess ? 'A-16' : 'R-13');
      return makeBrief({
        path_id: 'research_score', service_id: ctx.serviceId, user_question: ctx.text,
        citations: c ? [toCitation(c, pack, text)] : [],
        notes: '问的是科研成果但没说论文级别或专利类型。',
        allowed_claims: ['需要先确认是哪一类成果才能给分值']
          .concat(isAssess
            ? ['综测口径：SCI 5 分/篇、EI 期刊 3 分、EI 会议及一类核心 2 分、二类核心 1 分']
            : ['推免口径：SCI 一至三区 10 分、SCI 四区或 EI 期刊 5 分、其他北大核心 3 分']),
        forbidden_claims: ['不得替用户假定论文级别'],
        next_question: { question: '是哪一类？', options: [{ label: 'SCI 一至三区' }, { label: 'SCI 四区' }, { label: 'EI 期刊' }, { label: '北大核心 / 核心期刊' }] },
        style: '先问清级别，同时把两三种常见档位报出来；不超过 110 字'
      });
    }

    if (isAssess) {
      const c = cite('A-16');
      if (c) cites.push(toCitation(c, pack, text));
      const base = kind === 'SCI' ? 5 : (kind === 'EI期刊' ? 3 : (kind === 'EI会议' || kind === '一类核心' ? 2 : 1));
      const factor = rank === 1 || rank === 0 ? 1 : (rank === 2 ? 0.6 : (rank === 3 || rank === 4 ? 0.4 : 0.1));
      const score = Math.round(base * factor * 100) / 100;
      calc.push({ label: (kind === 'SCI' ? 'SCI 论文' : kind) + (rank && rank !== 'co' ? '（第' + rank + '作者）' : ''), score, formula: '基准 ' + base + ' 分 × 作者系数 ' + factor });
      claims.push(kind + '每篇基准 ' + base + ' 分；作者分摊为第一作者 100%、第二作者 60%、第三及第四作者 40%、第五及以后 10%');
      claims.push('按这个位次算，本篇计 ' + score + ' 分');
      claims.push('综测里科研成果与学术竞赛合计上限 6 分');
    } else {
      const c = cite('R-13');
      if (c) cites.push(toCitation(c, pack, text));
      let base = 0, note = '';
      if (kind === 'SCI') {
        if (zone && zone <= 3) { base = 10; note = 'SCI 一至三区'; }
        else if (zone === 4) { base = 5; note = 'SCI 四区'; }
        else { base = 10; note = 'SCI（未说分区时按最高档 10 分，四区为 5 分）'; }
      } else if (kind === 'EI期刊') { base = 5; note = 'EI 期刊'; }
      else if (kind === 'EI会议') { base = 5; note = 'EI 会议（细则未单列，按 EI 认定，最终以专家考核小组为准）'; }
      else { base = 3; note = '其他北大核心期刊'; }
      calc.push({ label: note, score: base, formula: '第一作者单篇 ' + base + ' 分' });
      claims.push(note + '以第一作者计 ' + base + ' 分');
      claims.push('推免只认第一作者；共同一作（不含导师）按总加分除以共同作者人数');
      claims.push('论文所属权须为厦门大学，成果截止推免当年 8 月 31 日，且须经专家考核小组认定');
      if (rank === 'co') claims.push('共同一作需要告诉我共同作者有几人，才能算出每人分值');
      if (rank === 2 || rank === 3 || rank === 4 || rank === 5) claims.push('你不是第一作者，按 R-13 这篇通常不计分');
    }
  } else {
    /* ---------------- 专利 / 软著 ---------------- */
    const granted = /授权|已授权|拿到证书/.test(text);
    const isInvention = /发明/.test(text);
    const isUtility = /实用新型/.test(text);
    const isSoftware = /软著|软件著作权/.test(text);
    const kind = isInvention ? '发明专利' : (isUtility ? '实用新型' : (isSoftware ? '软件著作权' : ''));
    if (!kind) {
      const c = cite(isAssess ? 'A-17' : 'R-14');
      return makeBrief({
        path_id: 'research_score', service_id: ctx.serviceId, user_question: ctx.text,
        citations: c ? [toCitation(c, pack, text)] : [],
        allowed_claims: ['需要确认是发明专利、实用新型还是软件著作权'],
        forbidden_claims: ['不得猜类型'],
        next_question: { question: '是哪一种？', options: [{ label: '发明专利' }, { label: '实用新型' }, { label: '软件著作权' }] },
        style: '一句话问清类型；不超过 70 字'
      });
    }
    const r = rank === 0 || rank === 'co' ? 1 : rank;
    if (isAssess) {
      const c = cite('A-17');
      if (c) cites.push(toCitation(c, pack, text));
      const table = isInvention ? { 1: 2.5, 2: 2, 3: 1.5 } : { 1: 1, 2: 0.6, 3: 0.2 };
      const base = table[r] !== undefined ? table[r] : (r >= 4 ? Math.round((table[3] * Math.pow(0.5, r - 3)) * 100) / 100 : 0);
      let score = base;
      if (isInvention && granted) score = Math.round((score + 1) * 100) / 100;
      calc.push({ label: kind + (granted && isInvention ? '（已授权）' : '') + ' 第' + r + '申请人', score, formula: '基准 ' + base + ' 分' + (isInvention && granted ? ' + 授权 1 分' : '') });
      claims.push(kind + '第一申请人 ' + table[1] + ' 分、第二 ' + (table[2] || '—') + ' 分、第三 ' + (table[3] || '—') + ' 分，之后按 50% 递减');
      if (isInvention) claims.push('发明专利获授权另加 1 分；以公开号为准的按未授权档计');
      claims.push('按第 ' + r + ' 申请人算，本项 ' + score + ' 分');
    } else {
      const c = cite('R-14');
      if (c) cites.push(toCitation(c, pack, text));
      const score = isInvention && granted ? 5 : 1;
      calc.push({ label: kind + (granted ? '（授权）' : '') + ' 第一作者', score, formula: score === 5 ? '发明专利授权 5 分' : '公开号 / 实用新型 / 软著 1 分' });
      claims.push('推免口径：发明专利获授权第一作者 5 分；发明专利获公开号、实用新型授权、软著授权第一作者 1 分');
      claims.push('专利（著作权）所有权须为厦门大学；此项累计上限 10 分');
      if (!(isInvention && granted)) claims.push('你这条按 ' + score + ' 分计；若发明专利已实际授权，可改按 5 分');
      if (rank >= 2) claims.push('推免细则只写明第一作者分值，非第一作者需由专家考核小组认定');
    }
  }

  return makeBrief({
    path_id: 'research_score', service_id: ctx.serviceId, user_question: ctx.text,
    citations: cites,
    calculations: calc,
    allowed_claims: claims,
    forbidden_claims: ['不得把综测口径和推免口径混用', '不得编造细则没写的档位'],
    next_question: null,
    style: '先给分值，再说位次折算与适用范围，' + (isAssess ? '点明这是综测口径' : '点明这是推免考核成绩里的科研成果分') + '；不超过 180 字'
  });
}
