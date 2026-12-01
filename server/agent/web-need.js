/* 什么时候值得联网看一眼官网。
 *
 * 起因：规则库只覆盖 9 个事项，学生问的很多问题（某个通知在哪发、今年名单出了没、
 * 报销找谁）本来就不在库里。站外线索是这些问题的唯一出口，但每次联网要 2~3 秒，
 * 所以不能无条件查，按「问题类型 + 已有依据条数」分档。
 *
 * 三档，环境变量 WEB_SEARCH_MODE 控制：
 *   off    完全关闭
 *   narrow 只查「找渠道」和「涉及时效」两类（旧行为）
 *   wide   默认。再加一档：规则问答且依据少于 5 条时也补一次线索
 *
 * 判据顺序有意义：先看问题要什么，再看手里有多少依据。
 */

const FIND_CHANNEL = /在哪|哪里|哪儿|网址|官网|网站|链接|电话|联系|找谁|哪个部门|什么部门|办公室|地址|咨询|教务处|学工|辅导员|后勤|校医院|图书馆/;
const TIMELY = /最新|今年|明年|去年|这学期|本学期|截止|什么时候|何时|几号|公布|名单|发布|通知|安排|日程|几月/;
const RULE_ASK = /哪些|什么|怎么|如何|多少|几项|条件|要求|标准|材料|流程|区别|能不能|可以吗|是否|规定/;

export function webMode() {
  const raw = String(process.env.WEB_SEARCH_MODE || 'wide').trim().toLowerCase();
  return ['off', 'narrow', 'wide'].includes(raw) ? raw : 'wide';
}

/**
 * @param {string} question 用户问句
 * @param {{citations?: number}} [opts] 当前已经拿到的条款条数；不知道就别传
 * @returns {{need: boolean, reason: string}}
 */
export function wantsWeb(question, opts = {}) {
  const mode = webMode();
  if (mode === 'off') return { need: false, reason: '开关关闭' };
  const q = String(question || '');
  if (!q.trim()) return { need: false, reason: '空问句' };

  if (FIND_CHANNEL.test(q)) return { need: true, reason: '找渠道' };
  if (TIMELY.test(q)) return { need: true, reason: '涉及时效' };

  const n = Number(opts.citations);
  const known = Number.isFinite(n);
  if (known && n < 3) return { need: true, reason: '依据不足(' + n + '条)' };

  if (mode === 'wide' && RULE_ASK.test(q) && (!known || n < 5)) {
    return { need: true, reason: '规则问答补线索' };
  }
  return { need: false, reason: known ? '依据充分(' + n + '条)' : '不满足条件' };
}
