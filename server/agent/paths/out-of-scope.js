/* 范围外路径：问的事项资料库里没有，明确说不覆盖并给核对部门。 */
import { makeBrief } from '../brief.js';
import * as ruleLookup from './rule-lookup.js';

/* 兜底检索：LLM1 判「范围外」不等于库里真没有。
 * 「宿舍卫生差会扣分吗」A-14 写着宿舍内务扣分，「文庆本栋亚南」校级奖学金办法里就有。
 * 做法：把问题切成二元词片段，统计在规则包里的命中数，≥2 就交给条款查询。 */
const STOP = new Set(['什么','怎么','多少','可以','是否','哪一','哪些','这个','那个','请问','我们','你们','能不','不能','要是','如果','如何','有没','没有','的关','关于']);
function bigrams(text) {
  const t = String(text || '').replace(/[\s，。？！、；：""''（）()《》【】\-—\/.,?!:;"'|]/g, '');
  const out = new Set();
  for (let i = 0; i + 2 <= t.length; i += 1) {
    const g = t.slice(i, i + 2);
    if (!STOP.has(g)) out.add(g);
  }
  return [...out];
}
function packHits(pack, text) {
  if (!pack || !Array.isArray(pack.clauses) || !pack.clauses.length) return 0;
  const body = pack.clauses.map((c) => String(c.text || '') + String(c.title || c.heading || '')).join('\n');
  let n = 0;
  for (const g of bigrams(text)) if (body.indexOf(g) >= 0) n += 1;
  return n;
}

export const meta = {
  id: 'out_of_scope',
  label: '范围外',
  description: '不属于本资料库收录的校园规则，或资料库未收录该事项原文',
  examples: ['报销怎么弄', '宿舍能换吗', '医保怎么报'],
  serviceTypes: [],
  priority: 90,
  requiredEntities: [],
  searchHints: [],
  tools: [],
  maxSteps: 1,
  fallbackPath: '',
  answerPrompt: '说明本资料库不覆盖该事项，给出去问谁；不要用其他文件类推。'
};

const DEPT = [
  { test: /报销|经费|发票|财务/, who: '项目经费负责人和学院财务经办老师' },
  { test: /转专业|缓考|学分|课程|成绩|学籍|考试/, who: '学院教学秘书或教务处' },
  { test: /宿舍|住宿|医保|心理|档案|户口/, who: '学院辅导员或学生工作部门' }
];

export async function run(ctx) {
  /* 先查再判：库里有对应条款就不算范围外 */
  if (packHits(ctx.pack, ctx.text) >= 2) {
    const out = await ruleLookup.run(ctx);
    if (out && Array.isArray(out.citations) && out.citations.length) {
      out.notes = '该问题在已入库规则里有对应条款，按条款回答。';
      return out;
    }
  }
  const hit = DEPT.find((d) => d.test.test(ctx.text));
  return makeBrief({
    path_id: 'out_of_scope', service_id: ctx.serviceId, user_question: ctx.text,
    notes: '本资料库没有该事项的可核查原文。',
    allowed_claims: ['说明未收录该事项原文', '建议向' + (hit ? hit.who : '学院辅导员或对应职能部门') + '核对'],
    forbidden_claims: ['不得用奖学金/保研文件类推该事项', '不得给出金额或期限'],
    style: '先说没收录，再给核对部门，不超过 100 字'
  });
}
