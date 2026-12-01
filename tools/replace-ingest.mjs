import fs from 'node:fs';

const file = 'C:/milk folk/server/index.js';
let s = fs.readFileSync(file, 'utf8');
const start = s.indexOf('/* ---------------- 上传吸收 ---------------- */');
const end = s.indexOf('/* ---------------- 路由 ---------------- */');
if (start < 0 || end < 0 || end <= start) throw new Error('markers not found');

const block = `/* ---------------- 上传吸收 ---------------- */
async function processBuffer(buf, filename, ag) {
  const text = extractText(buf, filename);
  const clauses = splitClauses(text);
  if (!clauses.length) throw new Error('未能识别出条款；请检查文件是否为文字版');

  const title = filename.replace(/\\.[^.]+$/, '');
  let pack = buildPack(title, clauses, filename);
  const enriched = await enrichPack(pack);
  pack = enriched.pack;
  const skill = buildSkill(pack, filename);

  const originalPath = path.join(uploadsDir, Date.now() + '-' + filename.replace(/[\\\\/:*?"<>|]/g, '_'));
  fs.writeFileSync(originalPath, buf);

  const verDir = path.join(libraryDir, pack.rule_id, pack.version);
  fs.mkdirSync(verDir, { recursive: true });
  fs.writeFileSync(path.join(verDir, 'source.md'), text, 'utf8');
  writeJson(path.join(verDir, 'rule_pack.json'), pack);
  writeJson(path.join(verDir, 'meta.json'), { filename, imported_at: new Date().toISOString(), clauses: clauses.length, status: 'review', extracted_by: pack.extracted_by || 'rules', llm_error: pack.llm_error || null });
  const skillDir = path.join(skillsDir, pack.rule_id);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skill, 'utf8');
  writeJson(path.join(skillDir, 'skill.json'), { name: pack.rule_id, title: pack.title, version: pack.version, source: filename });

  const index = updateIndex({
    rule_id: pack.rule_id, title: pack.title, version: pack.version, status: 'review',
    clause_count: clauses.length, path: \`rules/library/\${pack.rule_id}/\${pack.version}/rule_pack.json\`,
    skill_path: \`skills/\${pack.rule_id}/SKILL.md\`, updated_at: new Date().toISOString()
  });

  const owner = ((ag && ag.owner) || '').trim();
  const repo = ((ag && ag.repo) || '').trim();
  const branch = ((ag && ag.branch) || 'main').trim();
  const token = ((ag && ag.token) || '').trim();
  const result = {
    ok: true, rule_id: pack.rule_id, title: pack.title, clauses: clauses.length,
    skill_path: \`skills/\${pack.rule_id}/SKILL.md\`,
    pack_path: \`rules/library/\${pack.rule_id}/\${pack.version}/rule_pack.json\`,
    local: true, commit_url: null, atomgit: null, extracted_by: pack.extracted_by || 'rules'
  };

  if (owner && repo && token) {
    try {
      const attach = await agUploadAttachment(owner, repo, token, filename, buf);
      await agPutFile(owner, repo, branch, token, \`skills/\${pack.rule_id}/SKILL.md\`, skill, 'skill: ' + pack.title);
      await agPutFile(owner, repo, branch, token, \`rules/library/\${pack.rule_id}/\${pack.version}/rule_pack.json\`, JSON.stringify(pack, null, 2), 'rule: ' + pack.title);
      await agPutFile(owner, repo, branch, token, \`rules/library/\${pack.rule_id}/\${pack.version}/source.md\`, text, 'source: ' + filename);
      await agPutFile(owner, repo, branch, token, 'rules/index.json', JSON.stringify(index, null, 2), 'index: ' + pack.rule_id);
      result.local = false;
      result.atomgit = { attachment: attach.path || attach.full_path || null };
      result.commit_url = \`https://atomgit.com/\${owner}/\${repo}/blob/\${branch}/skills/\${pack.rule_id}/SKILL.md\`;
    } catch (e) {
      result.atomgit = { error: e.message };
    }
  }
  return result;
}

async function ingest(req, res) {
  const admin = requireAdmin(req);
  if (!admin) return json(res, 403, { ok: false, message: '需要管理员权限' });
  const rawName = req.headers['x-filename'] || 'upload.txt';
  let filename = rawName;
  try { filename = decodeURIComponent(rawName); } catch (e) { /* keep */ }
  const buf = await readBody(req);
  const result = await processBuffer(buf, filename, {
    owner: req.headers['x-atomgit-owner'], repo: req.headers['x-atomgit-repo'],
    branch: req.headers['x-atomgit-branch'], token: req.headers['x-atomgit-token']
  });
  audit(admin, 'ingest', filename, '直接吸收');
  json(res, 200, result);
}

`;
s = s.slice(0, start) + block + s.slice(end);
fs.writeFileSync(file, s, 'utf8');
console.log('ingest block replaced');