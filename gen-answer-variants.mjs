/* 对抗测试集生成器：让模型批量产出真实大学生的刁钻回答变体 + 标准答案。
   用法（服务器）：set -a; . ./.env; set +a; node tools/gen-answer-variants.mjs > /tmp/variants.json */
import { chatCompletion } from '../server/llm.js';

const SLOTS = [
  { subject: 'college', type: 'bool' },
  { subject: 'grade_year', type: 'year' },
  { subject: 'academic_rank_percentile', type: 'percent' },
  { subject: 'failed_courses_count', type: 'number' },
  { subject: 'other_scholarship', type: 'option', options: ['没有其他奖学金'] },
];
const BASES = [
  '是 34级 35% 没有 没有',
  '是，大三，前20%，没挂过科，没得过别的奖学金',
  '对 大二 10 0 none',
  '不是外院的，大四了，排名大概前8，一门都没挂，也没有其他奖',
];

const sys = [
  '你是槽位抽取的对抗测试集生成器。',
  '给定 5 个槽位（college 布尔 / grade_year 1-6 / academic_rank_percentile 0-100 / failed_courses_count 非负整数 / other_scholarship "none" 或奖学金名称）和一句参考回答。',
  '生成真实大学生在聊天框里可能打出的变体：简答、口语、错别字（如 34级=大三）、顺序颠倒、标点混用、中英文混排（Top 15%、0门、none）、带语气词、部分省略（只答其中 3-4 项）、把「没有」写成「无」「没」「木有」「no」。',
  '每条输出 {"text": "...", "expect": {<只含该变体真正回答的槽位，数字用数字，布尔用 true/false，other_scholarship 用 "none" 或名称>}}。',
  'expect 必须是 text 的唯一合理解读，有歧义的变体不要生成。',
  '只输出 JSON 数组，不要解释。',
].join('\n');

const all = [];
for (const base of BASES) {
  const r = await chatCompletion({ messages: [{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify({ slots: SLOTS, base, n: 18 }) }], temperature: 1.0, max_tokens: 4000 });
  const arr = JSON.parse(r.content.replace(/^```(?:json)?\s*/m, '').replace(/```\s*$/m, ''));
  for (const x of arr) if (x && x.text && x.expect) all.push({ base, text: String(x.text), expect: x.expect });
}
console.log(JSON.stringify(all, null, 0));
