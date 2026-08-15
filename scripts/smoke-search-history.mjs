import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 搜索历史只收「应用」的回归冒烟。
 *
 * 历史上这里收了所有类型，带来三种一眼可见的毛病：
 * 1. 插件、编码功能本身就是搜索结果里的独立条目，历史再记一笔只会重复出一张
 *    没有图标、点了仅回填输入框的卡片；
 * 2. 这类记录的 keyword 存的往往不是搜索词而是被处理的原文——真机上抓到过
 *    Base64 密文和带 token 的长 URL，既是垃圾也是隐私风险，搜 api / qq 都会撞上；
 * 3. 历史项被点开时会把自己按「历史」再存一遍，同一条记录每点一次复制一条，
 *    真机上 gpt→ChatGPT 复制了 10 条，把有用的历史挤出了 100 条上限。
 *
 * 断言三层闸门都在：渲染层提前拦、主进程权威拦、读取时清理存量。
 */

/** 断言失败时抛出可读错误。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 从主进程源码里取出指定函数的实现来跑，避免把规则复刻一遍。 */
function extractFunction(mainSource, name) {
  const startIndex = mainSource.indexOf(`function ${name}(`)
  assert(startIndex >= 0, `未找到 ${name}，冒烟需同步更新`)
  const braceStart = mainSource.indexOf('{', startIndex)
  let depth = 0
  let endIndex = -1
  for (let position = braceStart; position < mainSource.length; position += 1) {
    if (mainSource[position] === '{') depth += 1
    if (mainSource[position] === '}') {
      depth -= 1
      if (depth === 0) { endIndex = position + 1; break }
    }
  }
  assert(endIndex > 0, `${name} 花括号未配对`)
  return mainSource.slice(startIndex, endIndex).replace(/:\s*SearchHistoryRecord\[\]/g, '').replace(/:\s*string/g, '').replace(/:\s*boolean/g, '')
}

function run() {
  const mainSource = readFileSync(join(process.cwd(), 'desktop-client', 'src', 'main', 'index.ts'), 'utf8')
  const rendererSource = readFileSync(join(process.cwd(), 'desktop-client', 'src', 'renderer', 'src', 'App.vue'), 'utf8')

  // ---- 第一层：渲染层不再把非应用结果发给主进程 ----
  const rendererGuard = rendererSource.split(/\r?\n/).find((line) => line.includes("if (result.type !== '应用') return"))
  assert(rendererGuard, '渲染层缺少「只有应用写入搜索历史」的拦截，插件调用记录仍会进历史')

  // ---- 第二层：主进程写入侧的权威闸门 ----
  const writeGuard = mainSource.split(/\r?\n/).find((line) => line.includes('if (!isSearchHistoryEligible(payload.resultType)) return'))
  assert(writeGuard, '主进程 addSearchHistoryRecord 缺少类型闸门，绕过渲染层就能写入脏记录')

  // ---- 第三层：读取时清理存量 ----
  const runtime = new Function(`
    ${extractFunction(mainSource, 'isSearchHistoryEligible').replace('function isSearchHistoryEligible', 'const searchHistoryEligibleTypes = new Set(["应用"]); function isSearchHistoryEligible')}
    ${extractFunction(mainSource, 'normalizeSearchHistory')}
    return { isSearchHistoryEligible, normalizeSearchHistory }
  `)()

  const dirty = [
    // 真机上抓到的各类脏记录。
    { id: 152, keyword: 'api', title: '打开网址', description: 'https://open.weixin.qq.com/...', resultType: '历史' },
    { id: 143, keyword: 'https://open.weixin.qq.com/connect/oauth2/authorize?appid=x', title: '打开网址', description: '同上', resultType: '历史' },
    { id: 136, keyword: 'https://open.weixin.qq.com/connect/oauth2/authorize?appid=x', title: '打开网址', description: '同上', resultType: '网页' },
    { id: 130, keyword: 'X19SQU5EX189MTk5OCZfX1RJ', title: 'Base64 decode(解码)', description: '', resultType: '快捷解码' },
    { id: 129, keyword: '__RAND__=5395&__TIME__=1', title: 'URL decode(解码)', description: '', resultType: '快捷解码' },
    { id: 128, keyword: 'uuid', title: 'UUID generate(UUID生成)', description: '', resultType: '编码助手' },
    { id: 127, keyword: 'json', title: 'JSON 美化', description: '', resultType: '插件指令' },
    { id: 126, keyword: '悬浮', title: '悬浮图片', description: '', resultType: '插件' },
    { id: 125, keyword: '一整段隐私原文', title: '快捷识别', description: '', resultType: '快捷识别' },
    { id: 119, keyword: 'json', title: 'JSON 工具箱', description: '', resultType: '历史' },
    // 正常记录：必须原样保留。
    { id: 20, keyword: 'code', title: 'Visual Studio Code', description: 'C:/Code.exe', resultType: '应用' },
    { id: 21, keyword: 'qq', title: 'QQ', description: 'C:/QQ.exe', resultType: '应用' }
  ]

  const cleaned = runtime.normalizeSearchHistory(dirty)
  const cleanedIds = cleaned.map((item) => item.id)

  // 逐类断言，失败时能直接看出是哪种记录漏网。
  for (const badType of ['历史', '网页', '快捷解码', '编码助手', '插件指令', '插件', '快捷识别']) {
    assert(!cleaned.some((item) => item.resultType === badType), `「${badType}」类记录未被清理：${JSON.stringify(cleanedIds)}`)
  }
  assert(!cleaned.some((item) => item.title === '打开网址'), `「打开网址」卡片未被清理：${JSON.stringify(cleanedIds)}`)

  // 正常记录一条都不能少——清理规则误伤真实历史，比留着脏数据更糟。
  for (const keptId of [20, 21]) {
    assert(cleanedIds.includes(keptId), `正常应用历史被误删：id=${keptId}，剩余=${JSON.stringify(cleanedIds)}`)
  }
  assert(cleaned.length === 2, `清理结果数量异常：期望 2 条，实际 ${cleaned.length} 条 ${JSON.stringify(cleanedIds)}`)

  // 闸门本身的直接断言。
  assert(runtime.isSearchHistoryEligible('应用'), '应用类结果应当可以写入搜索历史')
  for (const badType of ['插件', '插件指令', '编码助手', '快捷解码', '快捷识别', '快捷指令', '网页', '历史']) {
    assert(!runtime.isSearchHistoryEligible(badType), `「${badType}」不应写入搜索历史`)
  }

  console.log(`smoke-search-history: ok (清理 ${dirty.length - cleaned.length} 条脏记录，保留 ${cleaned.length} 条应用记录)`)
}

try {
  run()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
