/* 追问回答路径：用户在回答上一轮的追问，需要接着跑资格引擎（交回主链）。 */
export const meta = {
  id: 'followup_answer',
  label: '追问回答',
  description: '用户正在回答上一轮提出的追问（是/没有/大三/前 15% 这类短回答）',
  examples: ['是', '大三', '排名 35%', '没有挂科'],
  serviceTypes: ['national', 'inspirational', 'graduate-recommendation', 'comprehensive-assessment'],
  priority: 5,
  requiredEntities: [],
  searchHints: [],
  tools: [],
  maxSteps: 6,
  fallbackPath: 'eligibility_precheck',
  delegates: 'eligibility',
  answerPrompt: '延续资格预检，按五态说明；只问下一项缺的事实。'
};

export async function run() { return null; }
