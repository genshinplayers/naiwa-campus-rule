/* Agent 2.0 工具白名单与 Schema。
 * Planner 只能输出这里的工具名，服务端执行前二次校验参数。
 */

export const STAGES = [
  { id: 'route', label: '识别事项' },
  { id: 'retrieve', label: '检索规则' },
  { id: 'load', label: '读取条件' },
  { id: 'facts', label: '核对事实' },
  { id: 'verify', label: '复核依据' },
  { id: 'answer', label: '生成回答' }
];

export const MAX_TOOL_CALLS = 6;
export const MAX_REPLANS = 2;

/* terminal: 结束本轮（ask_user / save_trace），不计入工具调用预算 */
export const TOOL_SPECS = {
  route_service: {
    label: '识别事项', stage: 'route', timeout_ms: 2000,
    description: '识别用户所问事项并匹配服务',
    args: { query: 'string', context: 'string?' }
  },
  read_attachment: {
    label: '读取附件', stage: 'retrieve', timeout_ms: 3000, noBudget: true,
    description: '读取用户在对话中上传的文件正文（已脱敏截断），供事实提取与问答引用',
    args: {}
  },
  search_regulation: {
    label: '检索规则', stage: 'retrieve', timeout_ms: 3000,
    description: '在已发布规则包中按问题检索候选条款，返回结构化引用',
    args: { query: 'string', service_id: 'string?', top_k: 'number?' }
  },
  load_rule_pack: {
    label: '读取条件', stage: 'load', timeout_ms: 3000,
    description: '按规则编号与版本加载已发布规则包及 Skill',
    args: { rule_id: 'string', version: 'string' }
  },
  extract_facts: {
    label: '核对事实', stage: 'facts', timeout_ms: 8000,
    description: '从对话与用户档案中提取明示事实，不推断',
    args: { messages: 'array', profile: 'object?' }
  },
  evaluate_conditions: {
    label: '核对事实', stage: 'facts', timeout_ms: 2000,
    description: '用确定性五态引擎核对规则包与事实，返回结论和缺失事实',
    args: { rule_id: 'string', version: 'string', facts: 'object' }
  },
  search_verified_case: {
    label: '检索规则', stage: 'retrieve', timeout_ms: 2000,
    description: '匹配已验证问答与已核验黄金案例',
    args: { query: 'string', rule_id: 'string?', version: 'string?', facts: 'object?' }
  },
  ask_user: {
    label: '追问', stage: 'answer', timeout_ms: 1000, terminal: true,
    description: '一次只追问一个缺失事实，并提供选项',
    args: { subject: 'string', question: 'string', options: 'array', why: 'string?' }
  },
  get_checklist: {
    label: '材料清单', stage: 'answer', timeout_ms: 1000,
    description: '返回当前规则下的申请材料并集',
    args: { rule_id: 'string?', clause_ids: 'array?' }
  },
  get_deadline: {
    label: '申请时限', stage: 'answer', timeout_ms: 1000,
    description: '返回申请窗口、地点与当前申请状态',
    args: { rule_id: 'string?' }
  },
  save_trace: {
    label: '保存记录', stage: 'answer', timeout_ms: 2000, terminal: true, risk: 'write', confirm: false,
    description: '保存脱敏执行记录',
    args: { trace: 'object' }
  },
  audit_verdict: {
    label: '双路复核', stage: 'verify', timeout_ms: 25000, terminal: true,
    description: '高风险结论（阻断 / 适用例外）触发第二路模型独立复核；不一致转人工确认。模型不可用或超时则保留引擎结论并记录',
    args: { conclusion: 'string', citations: 'array', facts: 'object', summary: 'string?', reply: 'string?' }
  }
};

/* 风险分级（对齐 Adaptive-rag 的 tools/permissions.py）：
 *   read        只读，随便调；
 *   write       有副作用，默认要 ctx.confirmed；内部落盘（save_trace）用 confirm:false 声明免确认；
 *   destructive 不可逆，必须确认。
 * 现在这一套工具全是只读，加这一层不是为了马上拦住谁，而是为了以后加
 * 「提交申请」「撤回材料」这类写工具时，不必回头改调用约定——新工具默认就是需要确认的。 */
for (const spec of Object.values(TOOL_SPECS)) {
  if (!spec.risk) spec.risk = 'read';
  if (spec.risk !== 'read' && spec.confirm === undefined) spec.confirm = true;
}

export function needsConfirmation(tool) {
  const spec = TOOL_SPECS[tool];
  if (!spec) return false;
  return spec.risk !== 'read' && spec.confirm !== false;
}

export const TOOL_NAMES = Object.keys(TOOL_SPECS);

function checkType(value, type, errors, path) {
  if (typeof value === 'string' && value.startsWith('$') && value.length > 1) return; /* 运行时占位符，如 $facts */
  if (type.endsWith('?')) {
    if (value === undefined || value === null) return;
    type = type.slice(0, -1);
  }
  const ok =
    type === 'string' ? typeof value === 'string' :
    type === 'number' ? typeof value === 'number' && Number.isFinite(value) :
    type === 'boolean' ? typeof value === 'boolean' :
    type === 'object' ? (value && typeof value === 'object' && !Array.isArray(value)) :
    type === 'array' ? Array.isArray(value) : false;
  if (!ok) errors.push({ path, expected: type });
}

export function validateArgs(tool, args) {
  const spec = TOOL_SPECS[tool];
  const errors = [];
  if (!spec) return { ok: false, errors: [{ path: 'tool', expected: 'whitelist' }] };
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, errors: [{ path: 'args', expected: 'object' }] };
  for (const [key, type] of Object.entries(spec.args)) {
    if (!type.endsWith('?') && (args[key] === undefined || args[key] === null)) {
      errors.push({ path: key, expected: type, reason: 'required' });
      continue;
    }
    checkType(args[key], type, errors, key);
  }
  for (const key of Object.keys(args)) {
    if (!(key in spec.args)) errors.push({ path: key, reason: 'additional_property' });
  }
  return { ok: errors.length === 0, errors };
}

export function validatePlan(plan) {
  const errors = [];
  if (!plan || !Array.isArray(plan.steps)) return { ok: false, errors: ['steps must be an array'] };
  if (plan.steps.length < 1) errors.push('plan needs at least 1 step');
  if (plan.steps.filter((s) => s && TOOL_SPECS[s.tool] && !TOOL_SPECS[s.tool].noBudget).length > MAX_TOOL_CALLS) errors.push('plan exceeds ' + MAX_TOOL_CALLS + ' steps');
  plan.steps.forEach((step, i) => {
    if (!step || !TOOL_SPECS[step.tool]) { errors.push('step ' + i + ': unknown tool ' + (step && step.tool)); return; }
    const v = validateArgs(step.tool, step.args || {});
    if (!v.ok) errors.push('step ' + i + ' (' + step.tool + '): invalid args ' + JSON.stringify(v.errors));
  });
  return { ok: errors.length === 0, errors };
}

/* 计划里的 '$facts' / '$rule_id' 等占位符在执行时由黑板状态替换 */
export function fillPlaceholders(args, state) {
  const out = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (typeof v === 'string' && v.startsWith('$') && v.length > 1) {
      const key = v.slice(1);
      if (state[key] === undefined) throw new Error('占位符未就绪：' + v);
      out[k] = state[key];
    } else out[k] = v;
  }
  return out;
}
