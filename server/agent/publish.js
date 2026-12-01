/* 发布绑定闭环：管理员核验规则包 → 绑定到服务 → Agent 只读取已发布绑定。
 * 写入 data/published-rules.json，结构与 /api/published-rules 兼容（entry.pack）。
 * 回滚 = 重新发布旧版本，或 unpublish 解除绑定。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { validatePack } from './pack-lint.js';

export function createPublisher({ root, dataDir, rulesIndexFile, servicesFile, audit }) {
  const publishedFile = path.join(dataDir, 'published-rules.json');
  const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } };
  const writeJson = (file, obj) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  };
  const packPath = (entry) => {
    let file = entry.path || '';
    if (!file) return '';
    if (!path.isAbsolute(file)) file = path.join(root, file);
    if (!fs.existsSync(file) && String(entry.path).startsWith('rules/')) file = path.join(root, String(entry.path).replace(/^rules\//, 'rule-files/'));
    return file;
  };

  function list() {
    const stored = readJson(publishedFile, {});
    return Object.fromEntries(Object.entries(stored).map(([id, e]) => [id, {
      rule_id: e.rule_id || (e.pack && e.pack.rule_id), version: e.version || (e.pack && e.pack.version),
      title: e.pack && e.pack.title, status: e.pack && e.pack.status, published_at: e.published_at || null,
      published_by: e.published_by || null, source: e.source || 'submission_review', submission_id: e.submission_id || null
    }]));
  }

  function publish({ rule_id, version, service_id, by, confirmed }) {
    if (confirmed !== true) return { ok: false, message: '请确认已核验原文、条款和适用批次' };
    const index = readJson(rulesIndexFile, { rules: [] });
    const entry = (index.rules || []).find((r) => r.rule_id === rule_id && r.version === version);
    if (!entry) return { ok: false, message: '规则索引中不存在该版本' };
    if (entry.status !== 'active') return { ok: false, message: '规则索引状态为 ' + entry.status + '，未经核验不得发布' };
    const file = packPath(entry);
    if (!file || !fs.existsSync(file)) return { ok: false, message: '规则包文件不存在：' + (entry.path || '') };
    const pack = readJson(file, null);
    if (!pack || pack.status !== 'active' || pack.rule_id !== rule_id || pack.version !== version || !Array.isArray(pack.clauses)) {
      return { ok: false, message: '规则包内容与索引不一致，或状态不是 active' };
    }
    /* 发布前体检：结构对得上不代表内容可用。
     * 重复的 clause_id 会让后一条静默覆盖前一条，空的 text 会让这条永远查不到——
     * 这类问题发布后表现为「用户问某个规定，助手说没收录」，而日志全绿。
     * 只拦 error，warn 放行（warn 多半是标题缺失这类可接受的瑕疵）。 */
    const lint = validatePack(pack, { expectRuleId: rule_id, expectVersion: version });
    if (!lint.ok) {
      return {
        ok: false,
        message: '规则包体检未通过：' + lint.errors.slice(0, 3).map((e) => (e.where ? e.where + ' ' : '') + e.message).join('；'),
        errors: lint.errors, warns: lint.warns
      };
    }
    const service = ((readJson(servicesFile, { services: [] }).services) || []).find((s) => s.id === service_id);
    if (!service) return { ok: false, message: '服务不存在：' + service_id };

    const stored = readJson(publishedFile, {});
    const previous = stored[service_id] ? { rule_id: stored[service_id].rule_id || stored[service_id].pack?.rule_id, version: stored[service_id].version || stored[service_id].pack?.version } : null;
    stored[service_id] = {
      rule_id, version, service_id, source: 'admin-publish', submission_id: null,
      published_at: new Date().toISOString(), published_by: by || '', pack
    };
    writeJson(publishedFile, stored);
    if (audit) audit(by, 'publish_binding', rule_id + '/' + version, service_id + (previous && previous.version !== version ? ' (替换 ' + previous.version + ')' : ''));
    return { ok: true, service_id, rule_id, version, previous };
  }

  function unpublish({ service_id, by }) {
    const stored = readJson(publishedFile, {});
    if (!stored[service_id]) return { ok: false, message: '该服务没有发布绑定' };
    const removed = stored[service_id];
    delete stored[service_id];
    writeJson(publishedFile, stored);
    if (audit) audit(by, 'unpublish_binding', removed.rule_id || removed.pack?.rule_id || '', service_id);
    return { ok: true, service_id, removed: { rule_id: removed.rule_id || removed.pack?.rule_id, version: removed.version || removed.pack?.version } };
  }

  return { list, publish, unpublish, publishedFile };
}
