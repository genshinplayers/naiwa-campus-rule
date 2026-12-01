import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = 'C:/milk folk';
const code = fs.readFileSync(path.join(root, 'assets/js/data.js'), 'utf8');
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const NW = sandbox.window.NW;
const pack = NW.pack;

const verDir = path.join(root, 'rules/library', pack.rule_id, pack.version);
fs.mkdirSync(verDir, { recursive: true });
fs.writeFileSync(path.join(verDir, 'rule_pack.json'), JSON.stringify(pack, null, 2), 'utf8');

const notice = fs.readFileSync(path.join(root, 'refs/notice.txt'), 'utf8').replace(/^\uFEFF/, '');
fs.writeFileSync(path.join(verDir, 'source.md'), notice, 'utf8');
if (fs.existsSync(path.join(root, 'refs/notice.docx'))) {
  fs.copyFileSync(path.join(root, 'refs/notice.docx'), path.join(verDir, 'source.docx'));
}

const index = {
  updated_at: new Date().toISOString(),
  rules: [{
    rule_id: pack.rule_id,
    title: pack.title,
    version: pack.version,
    status: 'active',
    matter_type: pack.matter_type,
    clause_count: pack.clauses.length,
    path: `rules/library/${pack.rule_id}/${pack.version}/rule_pack.json`,
    skill_path: `skills/${pack.rule_id}/SKILL.md`,
    source: pack.source.file
  }]
};
fs.mkdirSync(path.join(root, 'rules'), { recursive: true });
fs.writeFileSync(path.join(root, 'rules/index.json'), JSON.stringify(index, null, 2), 'utf8');
console.log('exported', pack.rule_id, verDir);