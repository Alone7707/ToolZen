import { execSync } from 'node:child_process'

/**
 * 审计「丢失字节」位置：旧版还原脚本对 `<乱码>?` 结尾的片段按 0x82 猜过字节，
 * 除 '銆?'（句号）外都可能猜错。本脚本从 git HEAD 取原始文件，列出每个此类位置，
 * 并还原出前缀，让缺失的那个字可以按上下文人工确认。
 */

const path = process.argv[2] || 'server/src/main.ts'
// 待审计文件（读取其 HEAD 版本）。

const gbkDecoder = new TextDecoder('gbk')
const charToGbk = new Map()
for (let byte = 0; byte < 0x80; byte += 1) charToGbk.set(String.fromCharCode(byte), [byte])
for (let high = 0x81; high <= 0xfe; high += 1) {
  for (let low = 0x40; low <= 0xfe; low += 1) {
    if (low === 0x7f) continue
    const char = gbkDecoder.decode(new Uint8Array([high, low]))
    if (char.length === 1 && char !== '�' && !charToGbk.has(char)) charToGbk.set(char, [high, low])
  }
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })

/** 把乱码片段还原为原文，失败返回 null。 */
function restore(text) {
  const bytes = []
  for (const char of text) {
    const mapped = charToGbk.get(char)
    if (!mapped) return null
    bytes.push(...mapped)
  }
  try {
    return strictUtf8.decode(new Uint8Array(bytes))
  } catch {
    return null
  }
}

const head = execSync(`git show HEAD:${path}`, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
// HEAD 版本内容（未被脚本改过的原始乱码）。
const lines = head.split('\n')
// 按行处理，便于报告行号。

let safe = 0
// 可安全还原的数量（句号）。
const manual = []
// 需人工确认的位置。

lines.forEach((line, index) => {
  for (const match of line.matchAll(/[^\x00-\x7f]+\?/g)) {
    const run = match[0]
    // 含丢失字节的片段。
    const segment = run.slice(0, -1)
    // 去掉尾部 '?'。
    if (segment.endsWith('銆')) {
      safe += 1
      continue
    }

    const prefix = restore(segment.slice(0, -1))
    // 丢失字节属于最后一个字符，先还原其余部分。
    manual.push({ line: index + 1, run, prefix: prefix === null ? '(前缀也无法还原)' : prefix })
  }
})

console.log(`${path}（HEAD 版本）`)
console.log(`可安全还原为句号的位置：${safe} 处`)
console.log(`需人工确认的位置：${manual.length} 处`)
for (const item of manual) {
  console.log(`  行 ${item.line}：${item.prefix}▢   ← 原文 ${item.run}`)
}
