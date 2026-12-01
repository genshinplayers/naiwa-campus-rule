/* Planner：按意图生成 3–6 步白名单工具计划（JSON），执行前由 schemas.validatePlan 校验。
 * P1 采用确定性规划器：同一意图得到同一计划，可审计、可回放；LLM 规划留作 P2 增强。
 */
import { validatePlan } from './schemas.js';

const step = (tool, args, why, optional = false) => ({ tool, args, why, optional });

export function buildPlan({ intent, attachments = [] }) {
  const readFile = attachments.length ? [step('read_attachment', {}, '读取用户上传的附件：' + attachments.map((a) => a.name).join('、'))] : [];
  if (intent.kind === 'ambiguous') {
    return {
      intent: 'ambiguous', service_id: intent.service_id || '',
      steps: [
        step('route_service', { query: '$query', context: '$context' }, '确认事项并检测歧义'),
        step('ask_user', { subject: 'target_award', question: '$question', options: '$options', why: '同时提到国家奖学金与国家励志奖学金，需先选择一项' }, '请用户选择要预检的奖项')
      ]
    };
  }
  if (intent.kind === 'eligibility') {
    const asksDeadline = /截止|时限|时间|多久|来得及|还能申请|现在(?:能|可以|还)|申请状态|窗口/.test(intent.query || '');
    return {
      intent: 'eligibility', service_id: intent.service_id,
      steps: [
        step('route_service', { query: '$query', context: '$context' }, '识别事项并匹配已发布服务'),
        ...readFile,
        step('search_regulation', { query: '$query', service_id: '$service_id', top_k: 5 }, '在已发布规则包中检索与问题相关的条款'),
        step('load_rule_pack', { rule_id: '$rule_id', version: '$version' }, '加载当前发布版本的规则包与 Skill'),
        step('extract_facts', { messages: '$messages', profile: '$profile' }, '从对话与用户档案提取明确说过的事实'),
        step('evaluate_conditions', { rule_id: '$rule_id', version: '$version', facts: '$facts' }, '调用确定性五态引擎核对条件'),
        step(asksDeadline ? 'get_deadline' : 'get_checklist', { rule_id: '$rule_id' }, asksDeadline ? '读取申请窗口与状态' : '读取申请材料清单', true)
      ]
    };
  }
  return { intent: 'legacy', service_id: intent.service_id || '', steps: [step('route_service', { query: '$query' }, '事项不在 Agent 预检范围，转旧链路问答')] };
}

export function planOrThrow(intent) {
  const plan = buildPlan({ intent });
  const v = validatePlan(plan);
  if (!v.ok) throw new Error('计划校验失败：' + v.errors.join('; '));
  return plan;
}
