/* 提示词外置与热重载的回归测试。
 *
 * 要守住三件事：
 *   一 顶部备注区不进提示词（那是给人看的，混进去等于多了几十个无效词元）；
 *   二 改文件后不用重启就生效；
 *   三 文件坏掉/删掉时回落到内置常量，回答链路不能因此中断。
 *
 * 跑法：node tools/test-prompt-hotload.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'prompts/composer/answer.system.md');
const BACKUP = FILE + '.testbak';

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

/* 先备份，任何情况下都要还原——这个文件是生产在用的提示词 */
const original = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : null;
const { promptState } = await import('../server/agent/composer.js');

try {
  console.log('\n[1] 外置与剥离');

  ok('默认从外置文件读取', () => {
    const st = promptState();
    assert.strictEqual(st.external, true, '未读到外置文件，检查路径 ' + st.file);
  });

  ok('顶部备注区被剥掉', () => {
    const st = promptState();
    const raw = fs.readFileSync(FILE, 'utf8');
    assert.ok(st.chars < raw.length, '注入长度 ' + st.chars + ' 不应等于文件长度 ' + raw.length);
  });

  console.log('\n[2] 热重载');

  ok('改了文件立刻生效（无需重启）', () => {
    const before = promptState().chars;
    fs.writeFileSync(FILE, original + '\n\n十五、测试用规则：这一行只在测试期间存在。\n', 'utf8');
    const after = promptState().chars;
    assert.ok(after > before, '改动后应更长：' + before + ' → ' + after);
  });

  console.log('\n[3] 故障回落');

  ok('文件被删时回落到内置常量', () => {
    fs.rmSync(FILE, { force: true });
    const st = promptState();
    assert.strictEqual(st.external, false, '删文件后应回落到内置常量');
    assert.ok(st.chars > 100, '内置常量应有实质内容，实际 ' + st.chars);
  });

  ok('文件内容为空时回落到内置常量', () => {
    fs.writeFileSync(FILE, '   \n\n---\n\n   ', 'utf8');
    const st = promptState();
    assert.strictEqual(st.external, false);
  });
} finally {
  if (original !== null) fs.writeFileSync(FILE, original, 'utf8');
  console.log('\n（已还原提示词文件）');
}

ok('还原后恢复外置模式', () => {
  const st = promptState();
  assert.strictEqual(st.external, true);
});

console.log('\n' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
