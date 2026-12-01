/* 三级跑道：把「能不能答」显式分成三档，而不是靠检索失败去猜。
 *
 * L1 库内直答   条款命中，给结论 + 条款编号
 * L2 库内缺料   事项属于本库，但这版材料没写；追问补事实，或明说没收录
 * L3 封闭清单   明确不归这套资料管（报销、宿舍、医保…），直接说不管，不去别的文件里硬凑依据
 *
 * L3 用清单维护而不是靠模型判断：清单是白名单，只有写进来的才判范围外。
 * 这样漏写一条的最坏结果是「试了一下没查到」，而不是「把别的制度条文当依据端上去」。
 * 清单随业务扩展而增长，改这里即可，不用动检索代码。
 */

export const L3_TOPICS = [
  { key: 'reimburse', label: '报销与经费', re: /报销|发票|经费|差旅|补助发放/ },
  { key: 'dorm', label: '住宿与宿舍', re: /宿舍|住宿|寝室|床位/ },
  { key: 'insurance', label: '医保与社保', re: /医保|社保|商业保险|意外险/ },
  { key: 'hukou', label: '户口与档案', re: /户口|户籍|档案/ },
  { key: 'status', label: '心理与学籍异动', re: /心理咨询|退学|休学|转学|复学/ },
  { key: 'campus', label: '校园生活服务', re: /停车|门禁|快递|食堂|校园卡/ }
];

export function matchL3(text) {
  const t = String(text || '');
  if (!t) return null;
  for (const item of L3_TOPICS) if (item.re.test(t)) return item;
  return null;
}

/* 给 trace / 前端执行记录用的跑道标记 */
export function runwayOf({ l3 = null, citations = 0 } = {}) {
  if (l3) return { level: 'L3', label: 'L3 封闭清单：' + l3.label, key: l3.key };
  if (!citations) return { level: 'L2', label: 'L2 库内缺料：无条款命中' };
  return { level: 'L1', label: 'L1 库内直答' };
}
