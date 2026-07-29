/**
 * 从完整 URL、带问号查询串或原始参数串中提取 URL Params。
 */
function extractUrlParams(text) {
  const raw = String(text || '').trim()
  // 待解析文本。
  if (!raw) return null
  const questionIndex = raw.indexOf('?')
  // 查询参数起始位置。
  const hasQueryMarker = questionIndex >= 0
  // 文本是否明确包含查询参数标记。
  if (!hasQueryMarker && !raw.includes('=') && !raw.includes('&')) return null
  const queryWithFragment = hasQueryMarker ? raw.slice(questionIndex + 1) : raw.replace(/^\?/, '')
  // 去掉 URL 路径后的查询串。
  const query = queryWithFragment.split('#', 1)[0].trim()
  // 去掉哈希片段后的查询参数。
  if (!query) return null
  const params = new URLSearchParams(query)
  // 标准 URL Params 解析器。
  const result = Object.create(null)
  // 保留参数键值且避免特殊属性名污染原型。
  let entryCount = 0
  // 成功读取的参数数量。
  for (const [key, value] of params.entries()) {
    if (!key) continue
    entryCount += 1
    if (!Object.prototype.hasOwnProperty.call(result, key)) {
      result[key] = value
      continue
    }
    const previousValue = result[key]
    // 同名参数之前保存的值。
    result[key] = Array.isArray(previousValue) ? [...previousValue, value] : [previousValue, value]
  }
  return entryCount > 0 ? result : null
}

/**
 * 将 URL Params 转换为格式化 JSON；无法识别时返回 null。
 */
export function convertUrlParamsToJson(text) {
  const params = extractUrlParams(text)
  // 解析后的参数对象。
  return params ? JSON.stringify(params, null, 2) : null
}
