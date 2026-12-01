/* 可插拔路径注册表。
 * 目录下每个 *.js（下划线开头除外）就是一个路径模块，导出 meta 与 run。
 * 新增路径 = 加一个文件，不改 orchestrator、不改 LLM1 提示词、不改工具表。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateBrief } from '../brief.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/* 全局工具白名单：路径 meta.tools 只能从这里取，防止某个路径偷偷声明不存在的工具 */
export const GLOBAL_TOOLS = new Set([
  'search_regulation', 'load_rule_pack', 'extract_facts', 'evaluate_conditions',
  'get_checklist', 'get_deadline', 'calculate_score', 'ask_user', 'route_service',
  'read_attachment', 'search_verified_case'
]);

const REQUIRED_META = ['id', 'label', 'description', 'examples', 'answerPrompt', 'run'];

/* 单条校验，返回错误字符串数组；启动日志直接点名文件与字段 */
function checkMeta(meta, file) {
  const errors = [];
  for (const key of REQUIRED_META) {
    if (key === 'run') { if (typeof meta.run !== 'function') errors.push('缺少 run() 导出'); continue; }
    if (meta[key] === undefined || meta[key] === null || meta[key] === '') errors.push('缺少字段 ' + key);
  }
  if (meta.id && !/^[a-z][a-z0-9_]{1,39}$/.test(meta.id)) errors.push('id 必须是小写蛇形（' + meta.id + '）');
  if (Array.isArray(meta.examples) && meta.examples.length === 0) errors.push('examples 不能为空');
  if (meta.tools) for (const t of meta.tools) if (!GLOBAL_TOOLS.has(t)) errors.push('tools 里的 ' + t + ' 不在全局白名单');
  if (meta.maxSteps !== undefined && !(Number(meta.maxSteps) > 0)) errors.push('maxSteps 必须是正数');
  return errors;
}

/* 扫描并注册。返回 { paths, byId, errors, promptBlock, validate } */
export async function createPathRegistry({ root = HERE, log = console } = {}) {
  const files = fs.readdirSync(root)
    /* 路径模块必须导出 meta；competition-catalog 这类纯工具模块放在这里会被误当路径 */
    .filter((f) => f.endsWith('.js') && f !== 'index.js' && !f.startsWith('_') && f !== 'competition-catalog.js')
    .sort();
  const paths = [];
  const errors = [];
  const seen = new Set();

  for (const file of files) {
    let mod;
    try {
      mod = await import(pathToFileURL(path.join(root, file)).href + '?t=' + Date.now());
    } catch (e) {
      errors.push(file + '：模块加载失败 → ' + e.message);
      continue;
    }
    const meta = mod.meta || {};
    const run = typeof mod.run === 'function' ? mod.run : meta.run;
    const problems = checkMeta(Object.assign({}, meta, { run }), file);
    if (problems.length) { errors.push(file + '：' + problems.join('；')); continue; }
    if (seen.has(meta.id)) { errors.push(file + '：id 重复 ' + meta.id); continue; }
    seen.add(meta.id);
    paths.push({
      id: meta.id,
      label: meta.label,
      description: meta.description,
      examples: meta.examples,
      serviceTypes: meta.serviceTypes || [],
      priority: Number(meta.priority) || 50,
      enabled: meta.enabled !== false,
      requiredEntities: meta.requiredEntities || [],
      searchHints: meta.searchHints || [],
      tools: meta.tools || [],
      maxSteps: Number(meta.maxSteps) || 6,
      fallbackPath: meta.fallbackPath || '',
      answerPrompt: meta.answerPrompt,
      delegates: meta.delegates || '',      /* 'eligibility'：交给资格预检主链执行 */
      run: run.bind(null)
    });
  }

  /* fallbackPath 必须存在（自引用允许） */
  for (const p of paths) {
    if (p.fallbackPath && !seen.has(p.fallbackPath)) errors.push(p.id + '：fallbackPath ' + p.fallbackPath + ' 不存在');
  }

  paths.sort((a, b) => a.priority - b.priority);
  const byId = new Map(paths.map((p) => [p.id, p]));

  if (errors.length) for (const e of errors) log.error('[paths] 注册失败 → ' + e);
  log.log('[paths] 已注册 ' + paths.length + ' 条路径：' + paths.map((p) => p.id).join(', ') + (errors.length ? '（' + errors.length + ' 条失败）' : ''));

  /* 给 LLM1 的动态提示词：路径自己声明 examples / requiredEntities / searchHints */
  const promptBlock = paths.filter((p) => p.enabled).map((p) => {
    const L = ['- ' + p.id + '（' + p.label + '）：' + p.description];
    if (p.examples.length) L.push('  例：' + p.examples.slice(0, 3).map((x) => '「' + x + '」').join(' '));
    if (p.requiredEntities.length) L.push('  需要实体：' + p.requiredEntities.join('、'));
    if (p.searchHints.length) L.push('  检索方向：' + p.searchHints.join('、'));
    if (p.serviceTypes.length) L.push('  适用服务：' + p.serviceTypes.join('、'));
    return L.join('\n');
  }).join('\n');

  return {
    paths, byId, errors, promptBlock,
    get: (id) => byId.get(id) || null,
    ids: () => paths.filter((p) => p.enabled).map((p) => p.id),
    /* 运行一条路径并做 brief 自检 */
    async run(id, ctx) {
      const p = byId.get(id);
      if (!p || !p.enabled) return { ok: false, error: 'PATH_NOT_FOUND:' + id };
      const brief = await p.run(ctx);
      if (!brief) return { ok: false, error: 'EMPTY_BRIEF:' + id };
      const v = validateBrief(brief, p);
      return { ok: v.ok, brief, errors: v.errors, path: p };
    }
  };
}
