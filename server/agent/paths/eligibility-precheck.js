/* 资格预检路径：个人资格判定，交给已上线的确定性五态主链执行。 */
export const meta = {
  id: 'eligibility_precheck',
  label: '资格预检',
  description: '用户带着自己的情况问能不能申请、够不够格',
  examples: ['我能申请国家奖学金吗', '我的排名够保研吗', '国励我符合条件吗'],
  serviceTypes: ['national', 'inspirational', 'graduate-recommendation', 'comprehensive-assessment'],
  priority: 1,
  requiredEntities: [],
  searchHints: [],
  tools: [],
  maxSteps: 8,
  fallbackPath: '',
  delegates: 'eligibility',
  answerPrompt: '解释五态结论：符合/不符合/信息缺失/适用例外/需人工判断，不能把信息缺失说成不符合。'
};

export async function run() { return null; }
