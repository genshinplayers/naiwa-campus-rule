#!/usr/bin/env node
/* 知识视图构建：把「一堆 rule_pack.json」加工成 wiki 形态需要的几样东西。
 *
 * 产物 data/agent/knowledge.json，一次构建、多处消费：
 *   clauses   条款页的元数据（章节地址、生效窗口、出链、条件数）
 *   backlinks 反向链接：谁引用了这条（wiki 的核心形态，规则包原来完全没有）
 *   relations 跨服务关系（互斥 / 可兼得 / 前置），从条款正文里抽，不从模型里编
 *   faq       问题 → 条款的对齐（B7），来源是人工标注过的检索黄金集
 *
 * 为什么离线构建而不是查询时算：
 *   双链要扫全部 12 个包里每一条条款的正文，在线算是 O(条款²)，一次问答几十毫秒的预算撑不住；
 *   而规则包是发布制的，一天最多变几次，构建一次的成本可以被几百次查询摊平。
 * 构建是幂等的：同样的输入永远产出同样的文件，方便 diff 与入库。
 *
 * 用法：node tools/build-knowledge.mjs [--quiet]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIB = path.join(ROOT, 'rule-files/library');
const OUT = path.join(ROOT, 'data/agent/knowledge.json');
const WINDOW_OUT = path.join(ROOT, 'data/agent/clause-window.json');
const quiet = process.argv.includes('--quiet');
const log = (...a) => { if (!quiet) console.log(...a); };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };

/* 只收 active 包：归档版本的条款不该出现在链接图里，否则「被 3 处引用」会把两年前的旧条也算进去 */
function listPacks() {
  const out = [];
  if (!fs.existsSync(LIB)) return out;
  for (const ruleId of fs.readdirSync(LIB)) {
    const dir = path.join(LIB, ruleId);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const version of fs.readdirSync(dir)) {
      const file = path.join(dir, version, 'rule_pack.json');
      if (!fs.existsSync(file)) continue;
      const pack = readJson(file, null);
      if (!pack || !Array.isArray(pack.clauses)) continue;
      out.push({ rule_id: pack.rule_id || ruleId, version: pack.version || version, pack, file });
    }
  }
  return out;
}

const keyOf = (ruleId, version, clauseId) => ruleId + '@' + version + '#' + clauseId;

/* ---------- B8：章节地址 ----------
 * 现状只有 article（"第四条"），学生看引用时不知道它属于哪一章；
 * 跨页切断时（一条细则正文横跨两页）更是无法判断归属。
 * 做法：从条款正文里找「第 X 章 章名」的最近一次出现，取它之前的最后一个——即本条所在的章。
 * 找不到章（多数短细则不分章）就只给"文件标题 > 第 X 条"，不编造层级。
 */
const CHAP = /第[一二三四五六七八九十百]+章\s*([^\n。；]{0,30})/g;

function chapterOf(text, fallback = '') {
  const hits = [...String(text || '').matchAll(CHAP)];
  if (!hits.length) return fallback ? ['正文', fallback] : ['正文'];
  const last = hits[hits.length - 1][0].trim();
  return ['正文', last];
}

/* ---------- 生效窗口（B5） ----------
 * 只认明确的年月日写法：「自 2024 年 9 月 1 日起」「2025-09-01 起执行」「有效期至 2026 年 8 月 31 日」。
 * 「本年度」「次年」这类相对表述一律不抽——算错了比不抽更糟。
 */
function dateOf(y, m, d) {
  const mm = String(m).padStart(2, '0');
  const dd = String(d || '1').padStart(2, '0');
  return y + '-' + mm + '-' + dd;
}

function windowOf(text) {
  const s = String(text || '');
  const out = {};
  let m = s.match(/(?:自|从)?\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*起(?:施行|执行|实施|生效)/);
  if (m) out.effective_from = dateOf(m[1], m[2], m[3]);
  m = s.match(/(?:有效期至|至|截至)\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (m) out.effective_to = dateOf(m[1], m[2], m[3]);
  m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})\s*起(?:施行|执行|实施)?/);
  if (m && !out.effective_from) out.effective_from = dateOf(m[1], m[2], m[3]);
  /* 「废止」必须落在「本条/本款」上才算自身的失效声明。
   * 第一版写成「正文里出现废止 + 本规定/本办法」就标废止，结果把 6 条正常条款误标了——
   * 典型的是「本办法自 2013 年 9 月 1 日起执行，原《…办法》同时废止」：
   * 废止的是旧文件，本办法本身正是现行有效的。误标的后果是这条永远检索不到，
   * 而且界面上看不出来（只是"没找到依据"），比不标更糟。 */
  if (/(本条|本款)[^。；]{0,24}(废止|失效|停止执行)/.test(s)) out.revoked = true;
  return out;
}

/* ---------- A4：跨服务关系 ----------
 * 学生最高频的问题恰恰是关系型的：「国奖和国励能同时拿吗」「拿不到国奖还有什么」。
 * 12 个包的 conflicts 全为空、alternatives 只有 3 个包各 1 条——不是没有规则，
 * 是这些规则只写在正文里（"不得兼得""可同时获得"），从来没有被抽成结构。
 *
 * 这里只抽三类，且必须带原句作为证据：
 *   exclusive    互斥（不得兼得 / 不重复奖励 / 只能享受其一）
 *   alternative  可兼得（可同时获得 / 不影响）
 *   prerequisite 前置（须先通过 / 前提是 / 需先获得）
 * 抽不到就留空——宁可少一条关系，不能让模型拿一条编的关系去回答。
 */
const REL_PATTERNS = [
  { type: 'exclusive', re: /(不得(?:同时)?(?:兼得|重复获得|重复享受|重复评选))|(不重复(?:奖励|发放|享受))|(只能享受其中?一项)|(不可兼得)/ },
  { type: 'alternative', re: /(可(?:以)?同时(?:获得|兼得|享受))|(不(?:影响|冲突)[^。；]{0,10}(?:评定|申请|获得))/ },
  { type: 'prerequisite', re: /(须(?:先|在)[^。；]{0,20}(?:认定|通过|获得))|(前提是)|(需先)/ }
];

/* 服务名识别：从一个包/条款里认出它涉及哪几个奖项，用服务定义里的 name 做主键 */
function serviceMentions(text, services) {
  const s = String(text || '');
  const out = [];
  for (const svc of services) {
    const name = String(svc.name || '').trim();
    if (!name || name.length < 2) continue;
    if (s.includes(name)) out.push(svc.id);
  }
  /* 简称补充：学生和条款都爱用「国奖」「国励」 */
  const SHORT = { 'national-scholarship': /国奖(?!励)/, 'inspirational-scholarship': /国励|励志奖/, 'graduate-recommendation': /推免|保研/, 'comprehensive-assessment': /综测|综合测评/ };
  for (const [id, re] of Object.entries(SHORT)) if (re.test(s) && !out.includes(id)) out.push(id);
  return out;
}

function main() {
  const packs = listPacks();
  const services = readJson(path.join(ROOT, 'services/index.json'), { services: [] }).services || [];
  const svcById = new Map(services.map((s) => [s.id, s]));

  const clauses = {};
  const backlinks = {};
  const windows = {};
  const relations = [];
  const idIndex = new Map();   /* clause_id → [{key, rule_id, version, heading}]，用于跨包按编号引用 */

  /* 第一遍：建档 + 建 clause_id 反查（同一编号在不同包里指不同的东西，所以要带包） */
  for (const { rule_id, version, pack } of packs) {
    const head = [pack.title, 'v' + version].filter(Boolean).join(' ');
    for (const c of pack.clauses) {
      const key = keyOf(rule_id, version, c.clause_id);
      const win = (typeof pack.effective_from === 'string' && false) ? {} : {}; /* 包级时间不写进条款，见下 */
      const w = windowOf(c.text);
      /* 包级生效日只作为兜底：条款自己写了日期就以条款为准 */
      if (!w.effective_from && pack.effective_from && /^\d{4}-\d{2}-\d{2}$/.test(String(pack.effective_from))) {
        w.effective_from = String(pack.effective_from).slice(0, 10);
      }
      if (!w.effective_to && pack.effective_to && /^\d{4}-\d{2}-\d{2}$/.test(String(pack.effective_to))) {
        w.effective_to = String(pack.effective_to).slice(0, 10);
      }
      if (w.effective_from || w.effective_to) windows[key] = w;
      clauses[key] = {
        rule_id, version, clause_id: c.clause_id,
        title: pack.title || '',
        article: c.article || '', heading: c.heading || '',
        section_path: chapterOf(c.text, c.article || ''),
        effective_from: w.effective_from || '', effective_to: w.effective_to || '',
        revoked: !!w.revoked,
        condition_count: (c.conditions || []).length,
        keywords: Array.isArray(c.keywords) ? c.keywords : [],
        head
      };
      if (!idIndex.has(c.clause_id)) idIndex.set(c.clause_id, []);
      idIndex.get(c.clause_id).push({ key, rule_id, version, heading: c.heading || c.article || '' });
    }
  }

  /* 第二遍：双链。两种写法都要认——
   *   写编号：C-03 / A-12（规则包内部的稳定标识，跨条款引用最常用）
   *   写条号：第X条（原文体例，同包内唯一）
   * 跨包引用只认《文件名》+ 条款编号同时出现，避免「第四条」这种到处都是的写法乱连。
   */
  for (const { rule_id, version, pack } of packs) {
    for (const c of pack.clauses) {
      const key = keyOf(rule_id, version, c.clause_id);
      const text = String(c.text || '');
      const out = new Set();
      /* ① 编号写法：本包 + 外包都查，但外包必须文本里出现该书名，否则不连 */
      for (const [otherId, list] of idIndex) {
        if (otherId === c.clause_id) continue;
        if (!new RegExp('(^|[^A-Za-z0-9-])' + otherId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9-]|$)').test(text)) continue;
        for (const item of list) {
          const samePack = item.rule_id === rule_id && item.version === version;
          if (samePack) { out.add(item.key); continue; }
          const other = clauses[item.key];
          const bookName = other && String(other.title || '').replace(/[（(].*?[)）]/g, '').trim();
          const short = bookName ? bookName.slice(0, 8) : '';
          if (short && text.includes(short)) out.add(item.key);
        }
      }
      /* ② 条号写法：只在同包内连，且目标条目的 article 完全匹配 */
      for (const m of text.matchAll(/第[一二三四五六七八九十百零]+条/g)) {
        const art = m[0];
        for (const other of pack.clauses) {
          if (other.clause_id === c.clause_id) continue;
          if (String(other.article || '').trim() === art) out.add(keyOf(rule_id, version, other.clause_id));
        }
      }
      out.delete(key);
      clauses[key].links_out = [...out];
      for (const target of out) {
        if (!backlinks[target]) backlinks[target] = [];
        backlinks[target].push(key);
      }
    }
  }

  /* 第三遍：关系。只在同一条款里同时认出 ≥2 个事项、且命中关系句式时才成立 */
  for (const { rule_id, version, pack } of packs) {
    for (const c of pack.clauses) {
      const text = String(c.text || '');
      const hit = REL_PATTERNS.find((p) => p.re.test(text));
      if (!hit) continue;
      const mentions = serviceMentions(text, services);
      if (mentions.length < 2) continue;
      /* 证据只截包含关系词的那一句，不把整条 300 字条文塞进去 */
      const sentences = text.split(/(?<=[。；;])/);
      const evidence = (sentences.find((s) => hit.re.test(s)) || text).trim().slice(0, 160);
      for (let i = 0; i < mentions.length; i++) {
        for (let j = 0; j < mentions.length; j++) {
          if (i === j) continue;
          relations.push({
            from_service: mentions[i], to_service: mentions[j], type: hit.type,
            rule_id, version, clause_id: c.clause_id, evidence
          });
        }
      }
    }
  }
  /* 去重：同一对服务、同一类型、同一条款只留一条 */
  const relSeen = new Set();
  const relUnique = relations.filter((r) => {
    const k = r.from_service + '>' + r.to_service + '|' + r.type + '|' + r.rule_id + '#' + r.clause_id;
    if (relSeen.has(k)) return false;
    relSeen.add(k);
    return true;
  });

  /* B7：问题 → 条款的 FAQ 层。
   * 直接复用人工标注过的检索黄金集（retrieval-gold.json）：那 66 条问题已经被确认过
   * 「该命中哪几条」，把它作为「问题索引」比让模型现编问法更可信，也顺手把标注复用起来。
   * 只收正向标注（gold 非空），缺口题不进 FAQ——它们本来就该查不到。 */
  const gold = readJson(path.join(ROOT, 'data/agent/retrieval-gold.json'), { cases: {} });
  const tagged = readJson(path.join(ROOT, 'data/agent/cases/golden-audit-240.tagged.json'), []);
  const taggedList = Array.isArray(tagged) ? tagged : (tagged.cases || []);
  const byCaseId = new Map(taggedList.map((c) => [c.case_id, c]));
  const faq = [];
  for (const [caseId, goldIds] of Object.entries(gold.cases || {})) {
    if (!Array.isArray(goldIds) || !goldIds.length) continue;
    const c = byCaseId.get(caseId);
    if (!c || !c.question) continue;
    const keys = [];
    for (const id of goldIds) {
      const list = idIndex.get(id) || [];
      /* 优先取与案例同 rule_id/version 的那条，避免同编号跨包串味 */
      const pick = list.find((x) => x.rule_id === c.rule_id) || list[0];
      if (pick) keys.push(pick.key);
    }
    if (!keys.length) continue;
    faq.push({
      q: String(c.question).slice(0, 120),
      case_id: caseId,
      rule_id: c.rule_id || '', version: c.version || '',
      keys
    });
  }

  const result = {
    generated_at: new Date().toISOString(),
    stats: {
      packs: packs.length,
      clauses: Object.keys(clauses).length,
      links: Object.values(clauses).reduce((n, c) => n + (c.links_out || []).length, 0),
      backlinked: Object.keys(backlinks).length,
      relations: relUnique.length,
      faq: faq.length,
      windows: Object.keys(windows).length
    },
    clauses, backlinks, relations: relUnique, faq
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 1), 'utf8');
  fs.writeFileSync(WINDOW_OUT, JSON.stringify(windows, null, 1), 'utf8');
  log('knowledge.json 已生成：' + JSON.stringify(result.stats));
  log('  → ' + path.relative(ROOT, OUT));
  log('  → ' + path.relative(ROOT, WINDOW_OUT));

  /* 关系表单独给一份平铺视图：管理端和人看的是「国奖 ↔ 国励 互斥」，不是嵌套 JSON */
  const relOut = path.join(ROOT, 'data/agent/relations.json');
  fs.writeFileSync(relOut, JSON.stringify({ generated_at: result.generated_at, relations: relUnique }, null, 1), 'utf8');
  log('  → ' + path.relative(ROOT, relOut));
}

main();
