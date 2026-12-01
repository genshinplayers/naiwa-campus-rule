/* 闲聊路径：不接话茬，一句话把人带回校园规则咨询。 */
import { makeBrief } from '../brief.js';

export const meta = {
  id: 'chitchat',
  label: '闲聊',
  description: '打招呼、寒暄、与校园事务无关的聊天',
  examples: ['你好', '你是谁', '在吗', '今天天气不错'],
  serviceTypes: [],
  priority: 80,
  requiredEntities: [],
  searchHints: [],
  tools: [],
  maxSteps: 1,
  fallbackPath: 'out_of_scope',
  answerPrompt: '一句话回应，然后把话题带回奖学金、保研、综测等可以查规则的事项。不要展开闲聊。'
};

export async function run(ctx) {
  const services = (ctx.services || []).map((s) => s.name).filter(Boolean).slice(0, 4);
  return makeBrief({
    path_id: 'chitchat', service_id: ctx.serviceId, user_question: ctx.text,
    notes: '这是一句寒暄，不是规则咨询。',
    allowed_claims: ['可以问' + (services.length ? services.join('、') : '奖学金、保研、综测').replace(/国家/g, '国') + '的规则'],
    forbidden_claims: ['不要展开闲聊', '不要编造能力介绍'],
    style: '一句话，不超过 50 字'
  });
}
