/**
 * JSON 文本变换：去注释与 TypeScript 类型推导。
 *
 * 放 utils 而不是组件内：两件事都是纯字符串/结构运算，与 Vue 无关，
 * 单独放能脱离渲染层直接跑断言（见 scripts/smoke-json-text.ts）。
 */

/**
 * 去掉 JSONC 风格的注释（`//` 与 `/* *\/`），返回纯 JSON 文本。
 *
 * 必须逐字符走：字符串里的 `//` 是值的一部分（`"https://a"` 就是典型），
 * 用正则替换会把这类内容切坏。
 */
export function stripJsonComments(text: string): string {
  let out = ''
  // 累积输出。
  let inString = false
  // 当前是否落在字符串字面量里。
  let escaped = false
  // 上一个字符是否为转义符。
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      out += char
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      out += char
      continue
    }
    if (char === '/' && text[index + 1] === '/') {
      // 行注释：吃到行尾。换行本身留着，否则会把注释两侧的行粘成一行。
      while (index < text.length && text[index] !== '\n') index += 1
      if (index < text.length) out += '\n'
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      // 块注释：跳到配对的 */。
      index += 2
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1
      index += 1
      continue
    }
    out += char
  }
  return out
}

/** 类型名候选：把键名收敛成合法的 TS 标识符片段。中文等非 ASCII 字母保留，TS 认。 */
function toTypeName(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[^\p{L}\p{N}_$]+/gu, ' ')
    .trim()
  // 去掉分隔符后的词。
  if (!cleaned) return ''
  const name = cleaned
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('')
  // 数字开头不合法，补个前缀。
  return /^[0-9]/.test(name) ? `T${name}` : name
}

/**
 * 成员名：合法标识符直接写，其余加引号。
 *
 * 用 Unicode 属性而不是 `[A-Za-z_]`：TS 认非 ASCII 标识符，`中文键: string` 是合法的，
 * 给它加引号属于无谓的噪音。数字开头仍要引号（`1a` 不是标识符）。
 */
function toMemberName(key: string): string {
  return /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(key) ? key : JSON.stringify(key)
}

/** 一个已登记的 interface。 */
type TsInterface = {
  /** 结构指纹（JSON 原文），用来判定两个同名对象是否可以直接复用。 */
  signature: string
  /** 花括号里的内容，含首尾换行。 */
  body: string
}

/**
 * 把 JSON 值推导成 TypeScript 类型声明文本。
 *
 * 对象一律生成 `export interface`，名字取自键名；同名但结构不同的加数字后缀，
 * 同名同结构的直接复用——所以同一份数据里重复出现的结构只声明一次。
 * 根不是对象时补一个 `export type Root = …` 别名兜住。
 */
export function buildTypeScript(value: unknown): string {
  const interfaces = new Map<string, TsInterface>()
  // 已登记的 interface：名字 → 内容。

  /** 推导一个值的类型表达式；遇到对象就顺手登记一个 interface 并返回它的名字。 */
  function typeOf(current: unknown, hint: string): string {
    if (current === null) return 'null'
    if (Array.isArray(current)) {
      if (!current.length) return 'unknown[]'
      const parts: string[] = []
      // 元素类型集合，按出现顺序去重。
      for (const item of current) {
        const part = typeOf(item, hint)
        if (!parts.includes(part)) parts.push(part)
      }
      // 多种元素类型要加括号，否则 `A | B[]` 会被读成 `A | (B[])`。
      return `${parts.length === 1 ? parts[0] : `(${parts.join(' | ')})`}[]`
    }
    if (typeof current === 'object') {
      const signature = JSON.stringify(current)
      // 结构指纹。
      const base = toTypeName(hint) || 'Root'
      let name = base
      let suffix = 2
      for (;;) {
        const existing = interfaces.get(name)
        if (!existing) break
        if (existing.signature === signature) return name
        name = `${base}${suffix}`
        suffix += 1
      }
      // 先占位再展开成员：万一值里有循环引用，占位能挡住无限递归。
      const entry: TsInterface = { signature, body: '' }
      interfaces.set(name, entry)
      const members = Object.entries(current as Record<string, unknown>).map(
        ([key, child]) => `  ${toMemberName(key)}: ${typeOf(child, key)}`
      )
      // 成员列表。
      entry.body = members.length ? `\n${members.join('\n')}\n` : ''
      return name
    }
    if (typeof current === 'string') return 'string'
    if (typeof current === 'number') return 'number'
    if (typeof current === 'boolean') return 'boolean'
    return 'unknown'
  }

  const rootType = typeOf(value, 'Root')
  // 根的类型表达式。
  const blocks: string[] = []
  for (const [name, entry] of interfaces) blocks.push(`export interface ${name} {${entry.body}}`)
  // 根不是对象时没有登记 interface，补别名兜住。
  if (!interfaces.has(rootType)) blocks.unshift(`export type Root = ${rootType}`)
  return blocks.join('\n\n')
}
