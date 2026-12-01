/* 诊断 Agent 的工具集。
 *
 * 读为主，写只有一个出口（补丁由主循环收集，不在这里落盘），
 * 所有返回值都裁剪过长度——工具输出动辄几万字，不裁会把上下文吃光。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fetchOfficial } from './policy.js';
import * as feedback from '../feedback.js';
import { webSearch } from '../websearch.js';

const MAX_CLAUSE = 420;

function readJson(p, d) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; }
}

export function createTools(root) {
  const rulesDir = path.join(root, 'rules');
  const pathsDir = path.join(root, 'server/agent/paths');
  /* 生产实际在用的包在这里：data/published-rules.json 的绑定关系。
   * 规则库里 status=review 的包压根不参与检索，诊断时必须分清这两者，
   * 否则会把「库里某个没发布的旧版有这条」误判成「包里有但没召回」（retrieval_miss），
   * 实际是 rule_missing——上一轮「国奖多少钱」就是这么判错的。 */
  const publishedFile = path.join(root, 'data/published-rules.json');
  const publishedAll = () => readJson(publishedFile, {});

  const indexEntries = () => readJson(path.join(rulesDir, 'index.json'), { rules: [] }).rules || [];

  /* 模型经常把 service_id 当 rule_id 传，也可能只记得标题关键词，三种都认 */
  function findEntry(ruleId, version) {
    const list = indexEntries();
    const key = String(ruleId || '').trim();
    if (!key) return null;
    let pool = list.filter((r) => r.rule_id === key || r.service_id === key);
    if (!pool.length) pool = list.filter((r) => String(r.title || '').includes(key));
    if (version) pool = pool.filter((r) => r.version === version);
    return pool.sort((a, b) => {
      const act = (x) => (x.status === 'active' ? 1 : 0);
      return act(b) - act(a) || String(b.version).localeCompare(String(a.version));
    })[0];
  }

  /* index.json 里的 path 相对项目根（rule-files/...），不是相对 rules/，两个基准都试 */
  function loadPack(entry) {
    if (!entry) return null;
    const rel = entry.path || '';
    const cands = [];
    if (rel) {
      cands.push(path.resolve(root, rel), path.resolve(rulesDir, rel));
    }
    cands.push(path.join(rulesDir, entry.rule_id + '.json'));
    for (const f of cands) {
      if (fs.existsSync(f)) {
        const pack = readJson(f, null);
        if (pack) return pack;
      }
    }
    return null;
  }

  const tools = {
    /* 模型不知道包叫什么时必须先查表，否则会一直猜规则名空转 */
    list_rules({ keyword = '' } = {}) {
      const k = String(keyword || '').trim();
      const pub = publishedAll();
      /* 反查：这个 rule_id 现在被哪些服务绑定 */
      const boundTo = (ruleId) => Object.entries(pub)
        .filter(([, e]) => e && e.pack && (e.rule_id || e.pack.rule_id) === ruleId)
        .map(([svc, e]) => ({ service_id: svc, version: e.version || e.pack.version }));
      const list = indexEntries()
        .filter((r) => !k || String(r.title || '').includes(k) || String(r.rule_id || '').includes(k) || String(r.service_id || '').includes(k))
        .map((r) => ({
          rule_id: r.rule_id, service_id: r.service_id || '', title: String(r.title || '').slice(0, 60),
          version: String(r.version), status: r.status || '', clauses: r.clause_count || 0,
          /* 关键字段：没被绑定的包不参与生产检索 */
          published_to: boundTo(r.rule_id), in_production: boundTo(r.rule_id).length > 0
        }));
      return { total: list.length, rules: list.slice(0, 30) };
    },
    list_tickets({ reason = '', limit = 10 } = {}) {
      const all = feedback.list(500);
      const rows = all
        .filter((t) => !reason || t.reason === reason)
        .slice(0, Math.min(Number(limit) || 10, 50))
        .map((t) => ({ id: t.id, at: t.at, reason: t.reason, service_id: t.service_id, question: t.question, path_id: t.path_id }));
      return { total_all: all.length, returned: rows.length, tickets: rows };
    },

    read_ticket({ id } = {}) {
      const t = feedback.list(2000).find((x) => x.id === id);
      if (!t) return { error: '工单不存在：' + id };
      return {
        id: t.id, at: t.at, reason: t.reason, service_id: t.service_id,
        question: t.question, reply: t.reply, note: t.note,
        path_id: t.path_id, conclusion: t.conclusion, trace_id: t.trace_id, citations: t.citations
      };
    },

    read_pack({ rule_id, version = '' } = {}) {
      const entry = findEntry(rule_id, version);
      if (!entry) {
        return {
          error: '规则索引中没有 ' + rule_id + (version ? ' @ ' + version : ''),
          hint: '先用 list_rules 拿准确 rule_id 或 service_id',
          candidates: indexEntries().slice(0, 12).map((r) => ({ rule_id: r.rule_id, service_id: r.service_id || '', title: String(r.title || '').slice(0, 40) }))
        };
      }
      const pack = loadPack(entry);
      if (!pack) return { error: '规则包文件读取失败：' + (entry.path || rule_id) };
      const boundTo = Object.entries(publishedAll())
        .filter(([, e]) => e && e.pack && (e.rule_id || e.pack.rule_id) === pack.rule_id && (e.version || e.pack.version) === pack.version)
        .map(([svc]) => svc);
      return {
        rule_id: pack.rule_id, version: pack.version, title: pack.title,
        status: pack.status, effective_from: pack.effective_from, scope: pack.scope || null,
        /* 有这个字段才能判断「规则里到底有没有」：未绑定的包不算数 */
        published_to: boundTo,
        in_production: boundTo.length > 0,
        ...(boundTo.length ? {} : { warning: '该版本没有发布到任何服务，生产检索不会用到它。不要据此认定「包里有这条」——要判断现网有没有，用 read_published。' }),
        clause_count: (pack.clauses || []).length,
        clauses: (pack.clauses || []).map((c) => ({
          clause_id: c.clause_id || c.article, article: c.article, heading: c.heading,
          text: String(c.text || '').slice(0, MAX_CLAUSE),
          keywords: c.keywords || c.alias || [],
          conditions: c.conditions || [], page: c.page || null, source_url: c.source_url || null
        }))
      };
    },

    /* 生产生效的包：诊断「现网到底有没有这条」必须用这个，而不是规则库里翻到的任一版本 */
    read_published({ service_id = '' } = {}) {
      const all = publishedAll();
      const ids = Object.keys(all).filter((k) => all[k] && all[k].pack);
      const target = String(service_id || '').trim();
      if (target && !ids.includes(target)) {
        return { error: '服务 ' + target + ' 没有发布绑定', services: ids };
      }
      const pick = target ? [target] : ids;
      return {
        services: pick.map((svc) => {
          const e = all[svc];
          const p = e.pack;
          return {
            service_id: svc, rule_id: e.rule_id || p.rule_id, version: e.version || p.version,
            title: p.title, published_at: e.published_at || null, published_by: e.published_by || null,
            clause_count: (p.clauses || []).length,
            clauses: (p.clauses || []).map((c) => ({
              clause_id: c.clause_id || c.article, heading: c.heading,
              text: String(c.text || '').slice(0, 300), keywords: c.keywords || c.alias || []
            }))
          };
        })
      };
    },

    search_clauses({ rule_id, query = '', version = '' } = {}) {
      const entry = findEntry(rule_id, version);
      const pack = entry && loadPack(entry);
      if (!pack) {
        return {
          error: '规则包不存在：' + rule_id,
          hint: '先用 list_rules 拿准确 rule_id 或 service_id',
          candidates: indexEntries().slice(0, 12).map((r) => ({ rule_id: r.rule_id, service_id: r.service_id || '', title: String(r.title || '').slice(0, 40) }))
        };
      }
      /* 整串包含几乎不可能命中，按词拆开，任一命中即算（中文按 2 字以上切） */
      const words = String(query || '').split(/[\s,，、;；]+/).map((w) => w.trim()).filter((w) => w.length >= 2);
      const hits = (pack.clauses || [])
        .filter((c) => {
          if (!words.length) return false;
          const hay = [c.article, c.heading, c.text].join(' ');
          return words.some((w) => hay.includes(w));
        })
        .slice(0, 8)
        .map((c) => ({ clause_id: c.clause_id || c.article, heading: c.heading, text: String(c.text || '').slice(0, 260) }));
      return { query: String(query || ''), matched: hits.length, hits };
    },

    fetch_official({ url } = {}) {
      return fetchOfficial(url);
    },

    /* 厦大官网索引优先，不够才补站外；站外结果标「需核实」 */
    async web_search({ query = '', k = 5 } = {}) {
      const r = await webSearch(root, query, { k: Math.min(Number(k) || 5, 8) });
      return { source: r.source, note: r.note, count: (r.items || []).length, items: r.items };
    },

    read_path_source({ path_id } = {}) {
      const id = String(path_id || '').replace(/[^a-z0-9_-]/gi, '');
      if (!id) return { error: 'path_id 为空' };
      for (const cand of [id + '.js', '_shared.js']) {
        const f = path.join(pathsDir, cand);
        if (fs.existsSync(f)) {
          /* 只给源码片段，够判断逻辑，不把整个文件塞进去 */
          return { file: 'server/agent/paths/' + cand, source: fs.readFileSync(f, 'utf8').slice(0, 9000) };
        }
      }
      return { error: '路径源码不存在：' + id };
    }
  };

  const describe = () => [
    'list_rules    {"keyword":"可选关键词"}  列出所有规则包（rule_id / service_id / 标题）——定位包先调这个',
    'list_tickets  {"reason":"wrong|not_found|off_topic|outdated|other 或空","limit":10}  列工单',
    'read_ticket   {"id":"fb_xxx"}  读单条工单全文',
    'read_pack     {"rule_id":"...","version":"可选"}  读规则包里某个版本的条款（会标注是否已发布）',
    'read_published{"service_id":"可选"}  读生产环境真正生效的包——判断「现网有没有这条」只看这个',
    'search_clauses{"rule_id":"...","query":"关键词"}  在包内找条款',
    'fetch_official{"url":"https://xxx.xmu.edu.cn/..."}  抓官网页面（仅 *.xmu.edu.cn）',
    'web_search    {"query":"关键词","k":5}  查厦大官网最新通知索引（优先），不够才补站外',
    'read_path_source{"path_id":"rule_lookup"}  读该路径源码片段'
  ].join('\n');

  return { tools, describe };
}
