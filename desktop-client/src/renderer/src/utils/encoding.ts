import type { EncodingOperation, EncodingOperationDefinition } from '../types/ui'

/** 编码助手哈希计算能力。 */
export type EncodingHashExecutor = (payload: { algorithm: string; text: string }) => Promise<string>

export const encodingOperations: EncodingOperationDefinition[] = [
  { code: 'date', label: 'Date time(日期时间转换)', keywords: ['date', 'time', 'timestamp', '时间戳', '日期', '编码助手'], inputPlaceholder: '输入日期、秒时间戳或毫秒时间戳', outputPlaceholder: '转换结果' },
  { code: 'uuid', label: 'UUID generate(UUID生成)', keywords: ['uuid', 'random', '唯一值', '生成', '编码助手'], inputPlaceholder: '无需输入，直接生成 UUID', outputPlaceholder: 'UUID 结果' },
  { code: 'guid', label: 'GUID generate(GUID生成)', keywords: ['guid', 'random', '唯一值', '生成', '编码助手'], inputPlaceholder: '无需输入，直接生成 GUID', outputPlaceholder: 'GUID 结果' },
  { code: 'md5', label: 'MD5 encrypt(MD5加密)', keywords: ['md5', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 MD5 的字符串', outputPlaceholder: 'MD5 结果' },
  { code: 'sha1', label: 'SHA1 encrypt(SHA1加密)', keywords: ['sha1', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA1 的字符串', outputPlaceholder: 'SHA1 结果' },
  { code: 'sha224', label: 'SHA224 encrypt(SHA224加密)', keywords: ['sha224', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA224 的字符串', outputPlaceholder: 'SHA224 结果' },
  { code: 'sha256', label: 'SHA256 encrypt(SHA256加密)', keywords: ['sha256', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA256 的字符串', outputPlaceholder: 'SHA256 结果' },
  { code: 'sha384', label: 'SHA384 encrypt(SHA384加密)', keywords: ['sha384', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA384 的字符串', outputPlaceholder: 'SHA384 结果' },
  { code: 'sha512', label: 'SHA512 encrypt(SHA512加密)', keywords: ['sha512', 'hash', '哈希', '加密', '编码助手'], inputPlaceholder: '输入需要计算 SHA512 的字符串', outputPlaceholder: 'SHA512 结果' },
  { code: 'base64_encode', label: 'Base64 encode(编码)', keywords: ['base64', 'encode', '编码', '编码助手'], inputPlaceholder: '输入需要进行 Base64 编码的字符串', outputPlaceholder: 'Base64 编码结果' },
  { code: 'base64_decode', label: 'Base64 decode(解码)', keywords: ['base64', 'decode', '解码', '编码助手'], inputPlaceholder: '输入需要进行 Base64 解码的字符串', outputPlaceholder: 'Base64 解码结果' },
  { code: 'url_encode', label: 'URL encode(编码)', keywords: ['url', 'encode', 'uri', '网址编码', '编码助手'], inputPlaceholder: '输入需要进行 URL 编码的字符串', outputPlaceholder: 'URL 编码结果' },
  { code: 'url_decode', label: 'URL decode(解码)', keywords: ['url', 'decode', 'uri', '网址解码', '编码助手'], inputPlaceholder: '输入需要进行 URL 解码的字符串', outputPlaceholder: 'URL 解码结果' },
  { code: 'unicode_encode', label: 'Unicode encode(编码)', keywords: ['unicode', 'encode', '万国码', '编码助手'], inputPlaceholder: '输入需要转换为 Unicode 的字符串', outputPlaceholder: 'Unicode 编码结果' },
  { code: 'unicode_decode', label: 'Unicode decode(解码)', keywords: ['unicode', 'decode', '万国码', '编码助手'], inputPlaceholder: '输入需要还原的 Unicode 转义字符串', outputPlaceholder: 'Unicode 解码结果' },
  { code: 'number_convert', label: 'Number convert(进制转换)', keywords: ['number', 'binary', 'hex', '进制', '二进制', '十六进制', '编码助手'], inputPlaceholder: '输入整数或带 0x、0o、0b 前缀的数字', outputPlaceholder: '进制转换结果' },
  { code: 'html_encode', label: 'HTML entity encode(实体编码)', keywords: ['html', 'entity', 'encode', '实体编码', '编码助手'], inputPlaceholder: '输入需要转换为 HTML 实体的字符串', outputPlaceholder: 'HTML 实体编码结果' },
  { code: 'html_decode', label: 'HTML entity decode(实体解码)', keywords: ['html', 'entity', 'decode', '实体解码', '编码助手'], inputPlaceholder: '输入需要还原的 HTML 实体字符串', outputPlaceholder: 'HTML 实体解码结果' }
]
// 编码助手支持的功能定义。

const hashOperations = new Set<EncodingOperation>(['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512'])
// 需要交由主进程计算的哈希操作。

/**
 * 使用 UTF-8 规则编码 Base64 文本。
 */
export function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  // UTF-8 字节数组。
  const chunks: string[] = []
  // 分块组装二进制字符串，避免长文本展开参数过多。
  let offset = 0
  // 当前读取偏移。
  while (offset < bytes.length) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)))
    offset += 0x8000
  }
  return btoa(chunks.join(''))
}

/**
 * 使用 UTF-8 规则解码 Base64 文本。
 */
export function decodeBase64(value: string): string {
  const binary = atob(value)
  // Base64 解码后的二进制字符串。
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  // UTF-8 字节数组。
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/**
 * 将文本转换为 Unicode 转义序列。
 */
function encodeUnicode(value: string): string {
  const codeUnits = Array.from(value, (_, index) => value.charCodeAt(index))
  // 按 UTF-16 代码单元读取字符，兼容补充平面字符。
  return codeUnits.map((codeUnit) => `\\u${codeUnit.toString(16).padStart(4, '0')}`).join('')
}

/**
 * 解码 Unicode 转义序列。
 */
function decodeUnicode(value: string): string {
  return value.replace(/\\u([0-9a-f]{4})/gi, (_match, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
}

/**
 * 将文本编码为 HTML 实体。
 */
function encodeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character] || character))
}

/**
 * 将 HTML 实体还原为普通文本。
 */
function decodeHtml(value: string): string {
  const element = document.createElement('textarea')
  // 用于解析 HTML 实体的临时元素。
  element.innerHTML = value
  return element.value
}

/**
 * 将常见进制数字转换为二、八、十、十六进制。
 */
function convertNumberBases(value: string): string {
  const normalizedValue = value.trim().replace(/_/g, '')
  // 标准化后的数字输入。
  const numberValue = Number(normalizedValue)
  // 解析后的数字值。
  if (!normalizedValue || !Number.isInteger(numberValue) || !Number.isSafeInteger(numberValue)) throw new Error('请输入有效的整数或 0x、0o、0b 前缀数字')
  return [`二进制：${numberValue.toString(2)}`, `八进制：${numberValue.toString(8)}`, `十进制：${numberValue}`, `十六进制：${numberValue.toString(16).toUpperCase()}`].join('\n')
}

/**
 * 判断字符串是否包含可读文本。
 */
function isReadableDecodedText(value: string): boolean {
  if (!value || value.length > 10000) return false
  const controlCharacterCount = Array.from(value).filter((character) => character.charCodeAt(0) < 9 || (character.charCodeAt(0) > 13 && character.charCodeAt(0) < 32)).length
  // 解码结果中的控制字符数量。
  return controlCharacterCount <= Math.max(1, Math.floor(value.length * 0.02))
}

/**
 * 识别输入内容对应的编码助手快捷操作。
 */
export function detectEncodingOperation(value: string): { operation: EncodingOperation; title: string; description: string } | null {
  const trimmedValue = value.trim()
  // 去除首尾空白后的输入。
  if (!trimmedValue) return null
  if (/\\u[0-9a-f]{4}/i.test(trimmedValue)) return { operation: 'unicode_decode', title: 'Unicode 解码', description: '识别到 Unicode 转义字符串' }
  if (/&#(?:x[0-9a-f]+|[0-9]+);|&(amp|lt|gt|quot|apos|nbsp);/i.test(trimmedValue)) return { operation: 'html_decode', title: 'HTML 实体解码', description: '识别到 HTML 实体字符串' }
  if (/%[0-9a-f]{2}/i.test(trimmedValue)) {
    try {
      const decodedValue = decodeURIComponent(trimmedValue)
      // URL 解码后的文本。
      if (decodedValue !== trimmedValue) return { operation: 'url_decode', title: 'URL 解码', description: '识别到 URL 编码字符串' }
    } catch {
      return null
    }
  }
  if (trimmedValue.length >= 8 && trimmedValue.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(trimmedValue)) {
    try {
      const decodedValue = decodeBase64(trimmedValue)
      // Base64 解码后的文本。
      if (isReadableDecodedText(decodedValue) && decodedValue !== trimmedValue) return { operation: 'base64_decode', title: 'Base64 解码', description: '识别到 Base64 编码字符串' }
    } catch {
      return null
    }
  }
  return null
}

/**
 * 执行指定编码操作并返回转换结果。
 */
export async function executeEncodingOperation(operation: EncodingOperation, input: string, hashExecutor: EncodingHashExecutor): Promise<string> {
  if (!input && !['uuid', 'guid', 'date'].includes(operation)) throw new Error('请输入要处理的内容')
  if (hashOperations.has(operation)) return hashExecutor({ algorithm: operation, text: input })
  switch (operation) {
    case 'date': {
      const numericValue = Number(input.trim())
      // 可能存在的时间戳。
      const dateValue = input.trim() && Number.isFinite(numericValue) ? new Date(numericValue > 9999999999 ? numericValue : numericValue * 1000) : new Date(input || Date.now())
      // 转换后的日期对象。
      if (Number.isNaN(dateValue.getTime())) throw new Error('无法识别日期或时间戳')
      return [`本地时间：${dateValue.toLocaleString()}`, `ISO：${dateValue.toISOString()}`, `Unix 秒：${Math.floor(dateValue.getTime() / 1000)}`, `Unix 毫秒：${dateValue.getTime()}`].join('\n')
    }
    case 'uuid':
    case 'guid':
      return crypto.randomUUID()
    case 'base64_encode':
      return encodeBase64(input)
    case 'base64_decode':
      return decodeBase64(input.trim())
    case 'url_encode':
      return encodeURIComponent(input)
    case 'url_decode':
      return decodeURIComponent(input)
    case 'unicode_encode':
      return encodeUnicode(input)
    case 'unicode_decode':
      return decodeUnicode(input)
    case 'number_convert':
      return convertNumberBases(input)
    case 'html_encode':
      return encodeHtml(input)
    case 'html_decode':
      return decodeHtml(input)
    default:
      throw new Error('不支持的编码操作')
  }
}
