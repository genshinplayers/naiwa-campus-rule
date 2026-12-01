/* 脱敏执行记录：按天追加到 data/agent/traces/YYYY-MM-DD.jsonl。
 * 记录工具输入输出与依据，但姓名/学号/手机号/邮箱/Token 必须脱敏；不记录完整聊天原文。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SENSITIVE_KEY = /^(token|password|api_key|apikey|authorization|cookie|secret|llm_api_key|atomgit_token)$/i;

export function redactText(text) {
  let s = String(text ?? '');
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]');
  s = s.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]');
  s = s.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[PHONE]');
  s = s.replace(/(?<!\d)\d{10,}(?!\d)/g, '[ID]');
  return s;
}

export function redact(value, depth = 0) {
  if (depth > 6) return '[DEPTH]';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return typeof value === 'string' ? redactText(value) : value;
}

export function hashId(id) {
  return crypto.createHash('sha256').update(String(id ?? '')).digest('hex').slice(0, 12);
}

export function newTraceId(now = new Date()) {
  const d = now.toISOString().slice(0, 10).replace(/-/g, '');
  return 'tr_' + d + '_' + crypto.randomBytes(4).toString('hex');
}

export function createTraceStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const fileFor = (iso) => path.join(dir, iso.slice(0, 10) + '.jsonl');

  function start(meta = {}) {
    const now = new Date();
    return {
      trace_id: newTraceId(now),
      started_at: now.toISOString(),
      mode: meta.mode || 'legacy',
      user_hash: hashId(meta.userId),
      user_role: meta.userRole || '',
      service_id: meta.serviceId || '',
      question: redactText(String(meta.question || '')).slice(0, 200),
      route: null,
      plan: null,
      steps: [],
      result: null,
      verifier: null,
      fallback: null,
      shadow: null
    };
  }

  function record(trace, step) {
    trace.steps.push(redact({
      seq: trace.steps.length + 1,
      tool: step.tool,
      label: step.label || step.tool,
      stage: step.stage || '',
      args: step.args || {},
      ok: step.ok !== false,
      status: step.status || (step.ok !== false ? 'ok' : 'error'),
      summary: step.summary || '',
      error: step.error || null,
      latency_ms: step.latency_ms || 0
    }));
  }

  function finish(trace, extra = {}) {
    Object.assign(trace, extra, { finished_at: new Date().toISOString() });
    trace.duration_ms = Date.parse(trace.finished_at) - Date.parse(trace.started_at);
    const line = JSON.stringify(redact(trace));
    fs.appendFileSync(fileFor(trace.finished_at), line + '\n', 'utf8');
    return trace.trace_id;
  }

  function* iterateFiles() {
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().reverse() : [];
    for (const f of files) yield path.join(dir, f);
  }

  function get(traceId) {
    if (!/^tr_\d{8}_[a-f0-9]{8}$/.test(traceId || '')) return null;
    for (const file of iterateFiles()) {
      const text = fs.readFileSync(file, 'utf8');
      const idx = text.indexOf('"' + traceId + '"');
      if (idx === -1) continue;
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        const obj = JSON.parse(line);
        if (obj.trace_id === traceId) return obj;
      }
    }
    return null;
  }

  function list(limit = 50) {
    const out = [];
    for (const file of iterateFiles()) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        const obj = JSON.parse(lines[i]);
        out.push({
          trace_id: obj.trace_id, started_at: obj.started_at, mode: obj.mode, service_id: obj.service_id,
          question: obj.question, route: obj.route, conclusion: obj.result && obj.result.conclusion,
          fallback: obj.fallback, verifier_ok: obj.verifier ? obj.verifier.ok : null, audit_agree: obj.result && obj.result.audit ? obj.result.audit.agree : null, shadow: obj.shadow || null, duration_ms: obj.duration_ms
        });
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  return { start, record, finish, get, list, dir };
}
