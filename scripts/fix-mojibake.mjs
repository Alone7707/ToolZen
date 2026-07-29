import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

/**
 * 还原「UTF-8 字节被按 GBK 解码」产生的乱码。
 * 原理：把乱码字符重新编回 GBK 字节，再按 UTF-8 严格解码即可复原；
 * 正常中文按 GBK 编码后几乎不可能构成合法 UTF-8，因此解码成功即可判定为乱码。
 * Node 内置 TextDecoder 只能解 GBK 不能编，故先遍历全部合法双字节构造反查表。
 */

const gbkDecoder = new TextDecoder('gbk')
// GBK 解码器（Node 18+ 自带完整 ICU）。
const charToGbk = new Map()
// 字符 → GBK 字节序列。

for (let byte = 0; byte < 0x80; byte += 1) {
  charToGbk.set(String.fromCharCode(byte), [byte])
}
// CP936 中 0x80 单独映射为欧元符，既不在 ASCII 段也不是双字节首字节，必须单独补上。
charToGbk.set('€', [0x80])
for (let high = 0x81; high <= 0xfe; high += 1) {
  for (let low = 0x40; low <= 0xfe; low += 1) {
    if (low === 0x7f) continue
    const char = gbkDecoder.decode(new Uint8Array([high, low]))
    // 该字节对对应的字符。
    if (char.length === 1 && char !== '�' && !charToGbk.has(char)) {
      charToGbk.set(char, [high, low])
    }
  }
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })
// 严格 UTF-8 解码器：非法序列直接抛错。
const REASONABLE = /^[ -~·—‘’“”…　-〿一-鿿＀-￯\s]+$/
// 合理的还原结果：ASCII 可打印字符、中文、中文标点、全角符号。

/**
 * 尝试把乱码还原为原始 UTF-8 文本，失败返回 null。
 * 丢失字节（存盘时写成字面 '?'）只处理唯一安全的一种：'銆?' → '。'。
 * 其余缺字节情况有多个候选都能解出合法字符（如 '浠?' 可能是 件/仂/…），猜错会写入错字，因此一律放弃。
 */
function restore(text) {
  return restoreWithLostByte(text, null)
}

/** 还原乱码片段；lostByte 非空时在末尾补一个丢失的字节。 */
function restoreWithLostByte(text, lostByte) {
  const bytes = []
  // 重新编码得到的 GBK 字节。
  for (const char of text) {
    const mapped = charToGbk.get(char)
    if (!mapped) return null
    bytes.push(...mapped)
  }
  if (lostByte !== null) bytes.push(lostByte)

  try {
    return strictUtf8.decode(new Uint8Array(bytes))
  } catch {
    return null
  }
}

/**
 * 从 git HEAD 构建「中文 → 原始乱码」映射。
 * 用于修复被旧版脚本搅乱的混合片段：旧版在整段还原失败时会替换其内部的短片段，
 * 导致字节流从中间断开。把这些中文换回乱码形态，整段就能重新还原。
 */
function buildRepairMap(path) {
  const head = execSync(`git show HEAD:${path}`, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  // HEAD 版本内容（未被脚本改过的原始乱码）。
  const map = new Map()
  // 中文 → 乱码。

  for (const match of head.matchAll(/[^\x00-\x7f]+\??/g)) {
    const segment = match[0].endsWith('?') ? match[0].slice(0, -1) : match[0]
    const direct = restore(segment)
    if (direct !== null && REASONABLE.test(direct) && direct !== segment) map.set(direct, segment)
  }
  return map
}

/** 把片段内被误替换成中文的部分换回乱码形态，然后重试还原。 */
function repairMixed(segment, repairMap, lostByte) {
  if (!repairMap) return null
  let candidate = segment
  // 逆替换后的片段。
  for (const chinese of Array.from(repairMap.keys()).sort((a, b) => b.length - a.length)) {
    if (candidate.includes(chinese)) candidate = candidate.split(chinese).join(repairMap.get(chinese))
  }
  if (candidate === segment) return null

  const direct = lostByte === null ? restore(candidate) : restoreWithLostByte(candidate, lostByte)
  if (direct !== null && REASONABLE.test(direct)) return direct

  // 尾部句号是旧脚本已经还原过的，剥掉再试，还原后补回。
  if (candidate.endsWith('。')) {
    const head = restore(candidate.slice(0, -1))
    if (head !== null && REASONABLE.test(head)) return head + '。'
  }
  return null
}

/** 高频乱码字符，用于判断残留片段是否仍需处理（正常中文注释里几乎不会出现）。 */
const MOJIBAKE_HINT = /[鍒鏄閿鎻鐢鏈鍚鐨浠淇缂绫鎺鏍鐘鎬鏁鎹妯鎵鍝璇鏀鏋鏌鑾閫闂鍔鍥鎼鏃鏉鍦鎴瀹灏寮宸褰鑷璁閰鍐鍓銆€]/

/**
 * 行中间丢字节的显式修订表。
 * 这些位置 '?' 后面还有内容，丢的不是句号末字节，候选字节有多个都能解出合法字符，
 * 只能按上下文确定，不做猜测。键为原始乱码片段（不含尾部 '?'）。
 */
const MANUAL_OVERRIDES = new Map([
  ['涓嬩竴涓彲鐢ㄦ彃浠', '下一个可用插件'],
  ['涓嬩竴涓敤鎴锋彃浠剁姸鎬', '下一个用户插件状态'],
  ['浠庤姹傚ご涓彁鍙', '从请求头中提取'],
  ['灏嗗畬鏁存暟鎹揩鐓ф寔涔呭寲鍒', '将完整数据快照持久化到'],
  ['鑾峰彇璇锋眰瀵瑰簲鐨勮璇佺敤鎴', '获取请求对应的认证用户'],
  ['鍓创鏉胯褰', '剪贴板记录'],
  ['鏈€杩戜竴娆', '最近一次'],
  ['褰撳墠鏈€澶', '当前最大'],
  ['鍒濆鍖', '初始化'],
  ['灏', '将'],
  ['浠', '从']
])

/**
 * 还原单个文件。
 * 关键：以「整段」为单位替换。若整段还原失败，绝不退而替换它内部的短片段——
 * 那会把一整条注释搅成乱码与中文混杂，且不可逆。
 */
function fixFile(path, verbose) {
  const original = readFileSync(path, 'utf8')
  // 原始内容。
  const repairMap = buildRepairMap(path)
  // 中文 → 乱码，用于修复旧版脚本造成的混合片段。
  const restored = []
  // 成功还原的明细。
  const repaired = []
  // 由混合状态修复回来的明细。
  const skipped = []
  // 未能还原、需人工处理的片段。

  const content = original.split('\n').map((line) => line.replace(/[^\x00-\x7f]+\??/g, (matched, offset) => {
    const trailingQuestion = matched.endsWith('?')
    // 丢失字节在存盘时被写成字面 '?'。
    const segment = trailingQuestion ? matched.slice(0, -1) : matched
    const tail = line.slice(offset + matched.length).trim()
    // '?' 之后的剩余内容；为空或仅剩注释收尾时，丢的必然是句号末字节 0x82。
    const atLineEnd = tail === '' || tail === '*/'

    const direct = restore(segment)
    // 优先按原片段还原，避免误吞真实的问号。
    if (direct !== null && REASONABLE.test(direct)) {
      const next = direct + (trailingQuestion ? '?' : '')
      if (next !== matched) restored.push([matched, next])
      return next
    }

    if (trailingQuestion) {
      const override = MANUAL_OVERRIDES.get(segment)
      // 行中间丢字节，按修订表处理。
      if (override) {
        restored.push([matched, override])
        return override
      }

      if (atLineEnd) {
        const withPeriod = restoreWithLostByte(segment, 0x82)
        if (withPeriod !== null && REASONABLE.test(withPeriod) && withPeriod.endsWith('。')) {
          restored.push([matched, withPeriod])
          return withPeriod
        }
      }
    }

    const fixed = repairMixed(segment, repairMap, trailingQuestion && atLineEnd ? 0x82 : null)
    // 混合片段修复：先把误替换进去的中文换回乱码，再整段还原。
    // fixed === segment 说明本就是正确中文，逆替换后原样转回来，不算修复。
    if (fixed !== null && fixed !== segment) {
      const next = fixed + (trailingQuestion && !atLineEnd ? '?' : '')
      repaired.push([matched, next])
      return next
    }

    // 正常中文无法反向还原属正常现象，只上报仍含高频乱码字符的片段。
    if (trailingQuestion || MOJIBAKE_HINT.test(segment)) skipped.push(matched)
    return matched
  })).join('\n')

  if (content !== original) writeFileSync(path, content, 'utf8')
  console.log(`${path}: 还原 ${restored.length} 处，修复混合 ${repaired.length} 处，待人工 ${skipped.length} 处`)
  if (verbose) {
    for (const [from, to] of restored.slice(0, 8)) console.log(`    ${from}  →  ${to}`)
    for (const [from, to] of repaired.slice(0, 8)) console.log(`    [修复] ${from}  →  ${to}`)
    for (const item of skipped.slice(0, 20)) console.log(`    [需人工] ${item}`)
  }
  return restored.length + repaired.length
}

const verbose = process.argv.includes('--verbose')
// 是否打印逐条还原明细。
const targets = process.argv.slice(2).filter((item) => item !== '--verbose')
// 待处理文件列表。
let total = 0
for (const path of targets) {
  total += fixFile(path, verbose)
}
console.log(`共还原 ${total} 处乱码片段，扫描 ${targets.length} 个文件。`)
