/* 改口纠正路径：用户否定上一轮的事实，需要覆盖档案重判（交回主链）。 */
export const meta = {
  id: 'correction',
  label: '改口纠正',
  description: '用户说前面说错了、要改一个事实（不对，是大三）',
  examples: ['不对，我是大三', '刚才排名说错了，是 20%', '我没有挂科，是说错了'],
  serviceTypes: ['national', 'inspirational', 'graduate-recommendation', 'comprehensive-assessment'],
  priority: 6,
  requiredEntities: [],
  searchHints: [],
  tools: [],
  maxSteps: 6,
  fallbackPath: 'eligibility_precheck',
  delegates: 'eligibility',
  answerPrompt: '先确认改成了什么，再按新事实重判；不要重复确认已确认过的事实。'
};

export async function run() { return null; }
