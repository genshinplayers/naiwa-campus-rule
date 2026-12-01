/* 模型输出 JSON 的容错解析。
 *
 * 为什么需要：模型即使被要求「只输出 JSON」，仍会给出代码块围栏、前后解释、
 * 尾随逗号、或者把对象包在数组里。直接 JSON.parse 的后果不是「解析失败」这么温和——
 * 在 enrichPack 里它会让整份规则包退回规则抽取，前面几千字的条款全部丢掉；
 * 在关键词解析里会让这一问直接答不上。
 *
 * 五级回退，越靠前越保真：
 *   一 原文直解（本来就是合法 JSON 时不做任何改写）
 *   二 剥掉 ```json 围栏与首尾说明
 *   三 去尾逗号——注意先确认确实存在 `,}` 或 `,]`，否则会误伤字符串里的逗号
 *   四 截取第一个成对的对象或数组（模型常在 JSON 后再加一句「以上」）
 *   五 逐行 NDJSON（少数模型会一行一个对象）
 *
 * 全部失败返回 null，由调用方决定是重试还是降级。本模块不抛异常：
 * 「解析不出来」是一个需要处理的正常分支，不是程序错误。
 */

/* 只处理真正的围栏与首尾噪声，不做全文改写 */
function stripFence(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json|JSON)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
  return s;
}

/* 去掉 JSON 对象/数组里紧挨着括号的尾逗号。
 * 关键前置判断：没有 `,\s*[}\]]` 就直接返回，避免对字符串内容造成任何改动。 */
function dropTrailingCommas(s) {
  if (!/,\s*[}\]]/.test(s)) return s;
  return s.replace(/,\s*([}\]])/g, '$1');
}

/* 找出第一个括号配平的片段，忽略字符串内的括号 */
function sliceBalanced(s) {
  const startObj = s.indexOf('{');
  const startArr = s.indexOf('[');
  let start = -1;
  let open = '';
  let close = '';
  if (startObj >= 0 && (startArr < 0 || startObj < startArr)) { start = startObj; open = '{'; close = '}'; }
  else if (startArr >= 0) { start = startArr; open = '['; close = ']'; }
  if (start < 0) return '';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return '';
}

function tryParse(s) {
  try { return { ok: true, value: JSON.parse(s) }; } catch { return { ok: false }; }
}

export function parseJsonLoose(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = String(raw || '').trim();
  if (!text) return null;

  let r = tryParse(text);
  if (r.ok) return r.value;

  const fenced = stripFence(text);
  r = tryParse(fenced);
  if (r.ok) return r.value;

  const noComma = dropTrailingCommas(fenced);
  r = tryParse(noComma);
  if (r.ok) return r.value;

  /* NDJSON 必须排在「截取成对片段」之前：否则第一行 {"a":8} 会被当成完整对象返回，
     后面几行直接丢掉。这里要求每一行都能独立解析成功才算 NDJSON，
     正常的格式化 JSON（跨行缩进）会逐行失败，自然不会走这条分支。 */
  const lines = noComma.split('\n').map((x) => x.trim()).filter(Boolean);
  if (lines.length > 1) {
    const items = [];
    let allOk = true;
    for (const line of lines) {
      const one = tryParse(dropTrailingCommas(line));
      if (!one.ok) { allOk = false; break; }
      items.push(one.value);
    }
    if (allOk && items.length) return items;
  }

  const balanced = sliceBalanced(noComma);
  if (balanced) {
    r = tryParse(dropTrailingCommas(balanced));
    if (r.ok) return r.value;
  }

  return null;
}

/* 只要对象：模型有时会返回 [{...}] 包一层，需要时由调用方决定是否拆 */
export function parseJsonObject(raw) {
  const v = parseJsonLoose(raw);
  if (Array.isArray(v)) {
    const obj = v.find((x) => x && typeof x === 'object' && !Array.isArray(x));
    return obj || null;
  }
  return v && typeof v === 'object' ? v : null;
}
