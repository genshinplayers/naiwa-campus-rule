/* 暂不支持路径：用户要求调用某个外部系统 / 接口 / 工具，而本助手没接。
 *
 * 为什么必须明确说「不支持」，而不是含糊过去：
 * 含糊的说法（「我看看」「稍等」）会被当成本系统真在调，用户会等、会据此安排事情；
 * 更糟的是有人会顺着话头把账号密码发过来——那才是真正的损失。
 * 所以这里只做一件事：一句话说清能力边界，再给一个能帮上的方向。
 */
import { makeBrief } from '../brief.js';

export const meta = {
  id: 'unsupported',
  label: '暂不支持',
  description: '要求调用外部系统、接口、工具或需要账号权限的操作（教务系统、成绩查询、企业微信等）',
  examples: ['帮我调用教务系统查一下我的成绩', '接入一下学工系统拉名单', '登录学校平台帮我导出课表'],
  serviceTypes: [],
  priority: 20,
  requiredEntities: [],
  searchHints: [],
  tools: [],
  maxSteps: 1,
  fallbackPath: 'out_of_scope',
  answerPrompt: '两句话：第一句明确说这项服务暂不支持（不要用「稍等」「我看看」这类会让人以为正在处理的说法）；第二句说明本助手只答已收录的校园规则，并给出可以自己查的入口。'
};

export async function run(ctx) {
  return makeBrief({
    path_id: 'unsupported', service_id: ctx.serviceId, user_question: ctx.text,
    conclusion: '这项服务暂不支持：我没有接入教务、学工等学校业务系统，也拿不到需要账号权限的数据',
    fallback_text: '这项服务暂不支持——我没有接入教务、学工这类学校业务系统，也拿不到需要账号权限的数据。'
      + '如果你要查的是成绩、课表或名单，在对应系统里查完把文字或截图发我，我可以帮你对着规则判断（比如这门课算不算、这次排名能不能评奖学金）。',
    notes: '',
    allowed_claims: ['我能做的是按已收录的条款回答奖学金、保研、综测、荣誉称号这类规则问题', '要查成绩、课表或名单，请在对应系统里自己查；把页面文字或截图发我，我可以帮你对着规则判断'],
    forbidden_claims: [
      '不要说正在查询、稍等、马上帮你查',
      '不要编造任何查询结果或名单',
      '不要索要账号、密码、验证码'
    ],
    style: '两句话，不超过 60 字，明确说暂不支持'
  });
}
