/* 稳定错误码：让「出问题了」这句话变成可检索的一行。
 *
 * 原来失败了就是 { ok:false, message:'…' }，message 是给人看的，前后端都拿它做判断：
 * 前端比字符串「未登录」，运维统计靠日志 grep 中文。文案一改，判断全断。
 *
 * 错误码是接口契约的一部分：码不变、文案可以变、HTTP 码跟着码走。
 * retryable 单独标出来——「再试一次可能好」和「再试一百次也一样」必须能区分，
 * 否则前端要么一律重试（打爆模型），要么一律不重试（一次超时就让学生重问）。
 */

export const ERRORS = {
  /* 请求侧 */
  QUERY_EMPTY: { http: 400, retryable: false, message: '没有收到问题内容' },
  QUERY_TOO_LONG: { http: 413, retryable: false, message: '问题过长，请分段提问' },
  CONTEXT_OVERFLOW: { http: 413, retryable: false, message: '这轮上下文超过模型上限，已压缩仍放不下，请开新对话' },
  QUERY_OUT_OF_SCOPE: { http: 200, retryable: false, message: '这个问题不在校园规则范围内' },

  /* 认证与权限 */
  AUTH_REQUIRED: { http: 401, retryable: false, message: '需要先登录' },
  AUTH_FAILED: { http: 401, retryable: false, message: '账号或密码不正确' },
  FORBIDDEN: { http: 403, retryable: false, message: '当前账号没有这个权限' },

  /* 规则与检索 */
  RULE_NOT_FOUND: { http: 200, retryable: false, message: '规则库里没有收录这一条的原文' },
  SERVICE_NOT_PUBLISHED: { http: 404, retryable: false, message: '这个事项还没有发布规则包' },
  VERSION_MISMATCH: { http: 409, retryable: false, message: '规则版本与提问年度不一致' },
  RETRIEVAL_EMPTY: { http: 200, retryable: false, message: '检索没有命中任何条款' },
  RETRIEVAL_TIMEOUT: { http: 200, retryable: true, message: '检索超时，答案可能不完整' },

  /* 模型侧 */
  LLM_TIMEOUT: { http: 200, retryable: true, message: '模型响应超时，已用本地条文排版' },
  LLM_OUTPUT_INVALID: { http: 200, retryable: true, message: '模型输出没有通过校验，已降级' },
  LLM_UNAVAILABLE: { http: 503, retryable: true, message: '模型服务暂不可用' },

  /* 工具侧 */
  TOOL_FAILED: { http: 200, retryable: true, message: '工具执行失败' },
  TOOL_NOT_ALLOWED: { http: 200, retryable: false, message: '这个操作需要先确认，未执行' },
  TOOL_TIMEOUT: { http: 200, retryable: true, message: '工具执行超时' },

  /* 流量与内部 */
  RATE_LIMITED: { http: 429, retryable: true, message: '请求太频繁，稍后再试' },
  BUDGET_EXCEEDED: { http: 429, retryable: false, message: '本轮工具调用次数已用完' },
  PUBLISH_CONFLICT: { http: 409, retryable: false, message: '发布冲突：版本已被他人更新' },
  INTERNAL: { http: 500, retryable: true, message: '服务器内部错误' }
};

export const ERROR_CODES = Object.keys(ERRORS);

export function isErrorCode(code) {
  return Boolean(code && ERRORS[code]);
}

export function statusFor(code, fallback = 500) {
  const e = ERRORS[code];
  return e ? e.http : fallback;
}

export function messageFor(code, fallback = '') {
  const e = ERRORS[code];
  return (e && e.message) || fallback || '未知错误';
}

export function retryable(code) {
  const e = ERRORS[code];
  return e ? e.retryable : false;
}

/* 失败响应体：error_code 一定在，message 可被更具体的文案覆盖，但码不变 */
export function fail(code, message = '', extra = {}) {
  const c = isErrorCode(code) ? code : 'INTERNAL';
  return Object.assign({ ok: false, error_code: c, message: messageFor(c, message), retryable: retryable(c) }, extra);
}

/* 工具实现里抛出的老式字符串码 → 标准码。映射表集中在这里，
 * 避免每个工具各写一套 if，也避免同一个意思出现三种拼法。 */
const LEGACY_MAP = {
  TIMEOUT: 'TOOL_TIMEOUT',
  UNKNOWN_TOOL: 'TOOL_NOT_ALLOWED',
  INVALID_ARGS: 'TOOL_FAILED',
  TOOL_ERROR: 'TOOL_FAILED',
  SERVICE_NOT_PUBLISHED: 'SERVICE_NOT_PUBLISHED',
  VERSION_MISMATCH: 'VERSION_MISMATCH',
  AUDIT_FAILED: 'TOOL_FAILED'
};

export function fromLegacy(code) {
  if (isErrorCode(code)) return code;
  return LEGACY_MAP[String(code || '')] || 'TOOL_FAILED';
}
