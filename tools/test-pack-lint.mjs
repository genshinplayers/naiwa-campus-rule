#!/usr/bin/env node
/* 规则包体检与发布拦截测试
 *
 * 两层：
 *   1 纯校验函数：每类坏包都要被判 error，良性包不能被误判
 *   2 发布入口：把坏包放进真实的 publish 流程，确认它真的被拒绝、且没有写入发布记录
 * 第 2 层是重点——校验函数写得再对，只要没接进 publish，坏包照样能上线。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validatePack, diffPack } from '../server/agent/pack-lint.js';
import { createPublisher } from '../server/agent/publish.js';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '\n        ' + extra : '')); }
}
const hasCode = (r, code) => r.errors.some((e) => e.code === code);

function basePack(over) {
  return Object.assign({
    rule_id: 'test-rule',
    version: '2026.1',
    status: 'active',
    title: '测试办法',
    clauses: [
      { clause_id: 'C-01', article: '第一条', heading: '评审对象', text: '全日制本科二年级以上学生。' },
      { clause_id: 'C-02', article: '第二条', heading: '奖励标准', text: '每人每年 8000 元。' }
    ]
  }, over || {});
}

console.log('\n-- 良性包不得误判 --');
{
  const r = validatePack(basePack(), { expectRuleId: 'test-rule', expectVersion: '2026.1' });
  ok('正常包通过', r.ok && r.errors.length === 0, JSON.stringify(r.errors));
  ok('正常包无提醒', r.warns.length === 0, JSON.stringify(r.warns));
}

console.log('\n-- 必须拦下的 error --');
ok('重复 clause_id', hasCode(validatePack(basePack({ clauses: [
  { clause_id: 'C-01', text: 'a' }, { clause_id: 'C-01', text: 'b' }
] })), 'DUPLICATE_CLAUSE_ID'));

ok('空正文', hasCode(validatePack(basePack({ clauses: [{ clause_id: 'C-01', text: '   ' }] })), 'EMPTY_TEXT'));
ok('缺 clause_id', hasCode(validatePack(basePack({ clauses: [{ text: 'x' }] })), 'NO_CLAUSE_ID'));
ok('非法 op', hasCode(validatePack(basePack({ clauses: [
  { clause_id: 'C-01', text: 'x', conditions: [{ subject: 'rank', op: 'greater', value: 1 }] }
] })), 'CONDITION_BAD_OP'));
ok('条件缺 subject', hasCode(validatePack(basePack({ clauses: [
  { clause_id: 'C-01', text: 'x', conditions: [{ op: 'eq', value: 1 }] }
] })), 'CONDITION_NO_SUBJECT'));
ok('clauses 为空', hasCode(validatePack(basePack({ clauses: [] })), 'NO_CLAUSES'));
ok('rule_id 不符', hasCode(validatePack(basePack(), { expectRuleId: 'other' }), 'RULE_ID_MISMATCH'));
ok('version 不符', hasCode(validatePack(basePack(), { expectVersion: '2026.9' }), 'VERSION_MISMATCH'));
ok('keywords 不是数组', hasCode(validatePack(basePack({ clauses: [
  { clause_id: 'C-01', text: 'x', keywords: '挂科' }
] })), 'KEYWORDS_NOT_ARRAY'));

console.log('\n-- 只提醒不拦的 warn --');
{
  const r = validatePack(basePack({ clauses: [
    { clause_id: 'C-01', text: 'x', keywords: ['挂科', ''] },
    { clause_id: 'C-02', text: 'y', deadline: { window: '' } }
  ] }));
  ok('空关键词是 warn 不是 error', r.ok && r.warns.some((w) => w.code === 'EMPTY_KEYWORD'));
  ok('空 deadline 是 warn', r.warns.some((w) => w.code === 'EMPTY_DEADLINE'));
}

console.log('\n-- 版本差异 --');
{
  const a = basePack();
  const b = basePack({
    version: '2026.2',
    clauses: [
      { clause_id: 'C-01', article: '第一条', heading: '评审对象', text: '全日制本科二年级以上学生。', keywords: ['大一', '新生'] },
      { clause_id: 'C-02', article: '第二条', heading: '奖励标准', text: '每人每年 10000 元。' },
      { clause_id: 'C-03', article: '第三条', heading: '时限', text: '9 月 22 日截止。' }
    ]
  });
  const d = diffPack(a, b);
  ok('识别新增', d.added.length === 1 && d.added[0] === 'C-03', JSON.stringify(d.added));
  ok('识别修改', d.changed.length === 2, JSON.stringify(d.changed.map((c) => c.clause_id)));
  ok('C-02 改的是正文', d.changed.find((c) => c.clause_id === 'C-02').fields.includes('text'));
  ok('C-01 只改 keywords', d.changed.find((c) => c.clause_id === 'C-01').fields.join() === 'keywords');
  ok('整体不是仅别名', d.aliasOnly === false);

  const onlyAlias = diffPack(a, basePack({ clauses: [
    { clause_id: 'C-01', article: '第一条', heading: '评审对象', text: '全日制本科二年级以上学生。', keywords: ['大一'] },
    { clause_id: 'C-02', article: '第二条', heading: '奖励标准', text: '每人每年 8000 元。' }
  ] }));
  ok('仅别名改动可识别', onlyAlias.aliasOnly === true, JSON.stringify(onlyAlias.changed));
  ok('完全相同可识别', diffPack(a, basePack()).identical === true);
}

console.log('\n-- 发布入口真的拦住坏包 --');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naiwa-pack-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const badFile = path.join(dir, 'bad.json');
  /* 坏在重复 clause_id + 空正文：这类包上线后表现为「某条规定查不到」 */
  fs.writeFileSync(badFile, JSON.stringify({ rule_id: 'test-rule', version: '2026.1', status: 'active', title: 't', clauses: [
    { clause_id: 'C-01', article: '一', text: '正常内容' },
    { clause_id: 'C-01', article: '二', text: '' }
  ] }));
  const rulesIndex = path.join(dir, 'rules-index.json');
  fs.writeFileSync(rulesIndex, JSON.stringify({ rules: [{ rule_id: 'test-rule', version: '2026.1', status: 'active', path: badFile }] }));
  const servicesFile = path.join(dir, 'services.json');
  fs.writeFileSync(servicesFile, JSON.stringify({ services: [{ id: 'test-service' }] }));

  const pub = createPublisher({ root: dir, dataDir, rulesIndexFile: rulesIndex, servicesFile, audit: () => {} });
  const r = pub.publish({ rule_id: 'test-rule', version: '2026.1', service_id: 'test-service', by: 'test', confirmed: true });
  ok('坏包被拒绝', r.ok === false, JSON.stringify(r));
  ok('拒绝理由指向体检', /体检未通过/.test(r.message || ''), r.message);
  ok('拒绝时返回具体错误码', Array.isArray(r.errors) && r.errors.some((e) => e.code === 'DUPLICATE_CLAUSE_ID' || e.code === 'EMPTY_TEXT'));

  const publishedFile = path.join(dataDir, 'published-rules.json');
  const written = fs.existsSync(publishedFile) ? JSON.parse(fs.readFileSync(publishedFile, 'utf8')) : {};
  ok('拒绝后没有写入发布记录', !written['test-service'], JSON.stringify(written['test-service'] || null));

  /* 换成好包，同一入口必须放行，否则说明拦得太宽 */
  fs.writeFileSync(badFile, JSON.stringify({ rule_id: 'test-rule', version: '2026.1', status: 'active', title: 't', clauses: [
    { clause_id: 'C-01', article: '一', text: '正常内容' }
  ] }));
  const good = pub.publish({ rule_id: 'test-rule', version: '2026.1', service_id: 'test-service', by: 'test', confirmed: true });
  ok('好包正常发布', good.ok === true, JSON.stringify(good));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
