/* 规则包修复提案 CLI：扫描全部已发布包，生成「可以自动修的问题」候选补丁，只提议不落盘。
 *
 * 借自 Wiki.js 3 的 Check & Fix Content（backend/helpers/contentFixes.ts）三点做法：
 *   1. 修复是纯函数——同一份输入永远得到同一份输出，所以可以先算出来给你看；
 *   2. 先预览后保存——浏览器拿到的是「改完长什么样」，不是「已经改了」；
 *   3. 保存时用内容哈希复核——期间源文件被别人改过就拒绝写入。
 * 奶蛙已经有第 2、3 点的骨架（server/agent/repair/apply.js：备份、原子写、409 冲突），
 * 缺的是第一层：谁来发现问题、并把它翻译成补丁。
 *
 * 本脚本只输出候选，不写任何文件。真正落地走 apply.js，仍受备份与冲突检查保护。
 *
 * 扫描逻辑统一放在 server/agent/repair/propose.js，后台「规则体检」面板调的是同一份，
 * 这里只做命令行外壳——否则两边各写一遍，规则一改就必然对不上。
 *
 * 用法：
 *   node tools/pack-fix-propose.mjs                 输出候选（人读）
 *   node tools/pack-fix-propose.mjs --json          输出候选（机器读，可直接喂给 apply.js）
 *   node tools/pack-fix-propose.mjs --service 国奖   只看某个服务
 */
import { scanProposals } from '../server/agent/repair/propose.js';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const only = (() => { const i = args.indexOf('--service'); return i >= 0 ? args[i + 1] : ''; })();

const { summary, proposals } = scanProposals(ROOT, { service: only });

if (asJson) {
  console.log(JSON.stringify({ summary, proposals }, null, 1));
} else {
  console.log('扫描 ' + summary.bindings + ' 个服务、' + summary.rules + ' 份规则、' + summary.clauses + ' 条条款');
  console.log('缺别名 ' + summary.alias_missing + ' 条，缺标题 ' + summary.heading_missing + ' 条，正文过短 ' + summary.empty_text + ' 条');
  console.log('\n可自动修复的提案 ' + summary.applicable + ' 条，需人工处理 ' + summary.manual + ' 条');
  for (const p of proposals.slice(0, 12)) {
    const shared = p.services && p.services.length > 1 ? '（' + p.services.length + ' 个服务共用）' : '';
    console.log(' · [' + p.type + '] ' + p.service_id + ' / ' + p.clause + ' — ' + p.heading + shared);
    if (p.patch) console.log('   建议：' + JSON.stringify(p.patch.content));
  }
  if (proposals.length > 12) console.log(' … 另有 ' + (proposals.length - 12) + ' 条，用 --json 看全量');
}
