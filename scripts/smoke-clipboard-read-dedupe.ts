/**
 * 剪贴板文件读取的并发去重验证。
 *
 * 卡住的回归：宿主读 Windows 剪贴板文件要起一次 PowerShell（约 500ms），
 * 而**缓存只挡得住「读完之后又来一次」**，挡不住「上一次还在读、这一次已经进来了」——
 * 后者每次都新起一个进程，快捷键连按或插件与剪贴板候选同时来问时就会叠起来，
 * 表现成 CPU 高 + 任务管理器里一排 powershell.exe。
 *
 * 这里不起 Electron，直接对那段逻辑做等价复刻：把「起进程」换成一个可控的计数器，
 * 断言 N 个并发请求只产生 1 次实际启动。
 *
 * 为什么不直接 import 宿主的函数：它在 index.ts 里，而那个文件一加载就会建窗口、
 * 注册 IPC、读数据文件。为一条并发断言把整个主进程拉起来不值得，所以复刻判定逻辑，
 * 并把「必须与实现保持同步」写在脸上。
 */

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const checks = []

/**
 * 复刻宿主里的并发去重 + 缓存两层。
 *
 * 与 desktop-client/src/main/index.ts 的 readWindowsClipboardFilePaths 同构：
 * 飞行中的 Promise 复用 + 读完后的短期缓存。
 */
function createClipboardReader(options = {}) {
  const { cacheMs = 1000, delayMs = 120 } = options
  let cache = null
  // 读完之后的短期缓存。
  let inFlight = null
  // 正在飞行中的读取。
  let spawnCount = 0
  // 实际「起进程」的次数，用来断言去重是否生效。

  /** 假装起了一次 PowerShell 读剪贴板。 */
  async function readOnce() {
    spawnCount += 1
    await new Promise((done) => setTimeout(done, delayMs))
    return ['D:\\a.txt', 'D:\\b.txt']
  }

  return {
    get spawnCount() { return spawnCount },
    resetCache() { cache = null },
    async read(force = false) {
      if (!force && cache && Date.now() - cache.readAt < cacheMs) return cache.paths
      // 已有一次在飞就直接复用：这是本次要守住的那条。
      if (inFlight) return inFlight
      const pending = readOnce()
      inFlight = pending
      const paths = await pending
      inFlight = null
      cache = { paths, readAt: Date.now() }
      return paths
    }
  }
}

async function run() {
  // ---- 1. 并发请求只起一次进程（核心回归） ----
  {
    const reader = createClipboardReader()
    const results = await Promise.all([reader.read(true), reader.read(true), reader.read(true), reader.read(true), reader.read(true)])
    assert(reader.spawnCount === 1, `5 个并发请求应当只起 1 次进程，实际 ${reader.spawnCount} 次`)
    assert(results.every((r) => r.length === 2), '每个调用方都应当拿到同一份结果')
    checks.push('5 个并发请求只起 1 次 PowerShell（这正是「一排 powershell.exe」的成因）')
  }

  // ---- 2. force=true 也要去重：快捷键唤出走的正是这条路 ----
  {
    const reader = createClipboardReader()
    // 宿主里 inspectShortcutClipboardFiles 用的是 force=true，刻意绕开缓存。
    // 去重必须发生在缓存之外，否则快捷键连按照样叠进程。
    const a = reader.read(true)
    const b = reader.read(true)
    await Promise.all([a, b])
    assert(reader.spawnCount === 1, `force=true 的并发请求也该只起 1 次，实际 ${reader.spawnCount} 次`)
    checks.push('force=true（快捷键唤出那条路）同样受并发去重保护，不因绕开缓存而叠进程')
  }

  // ---- 3. 读完之后短期内的重复请求走缓存，不再起进程 ----
  {
    const reader = createClipboardReader({ cacheMs: 1000 })
    await reader.read(true)
    await reader.read()
    await reader.read()
    assert(reader.spawnCount === 1, `缓存期内不该再起进程，实际 ${reader.spawnCount} 次`)
    checks.push('读完之后缓存期内的重复请求不再起进程')
  }

  // ---- 4. 缓存过期后允许重新读（不能把结果永久钉死） ----
  {
    const reader = createClipboardReader({ cacheMs: 40, delayMs: 10 })
    await reader.read(true)
    await new Promise((done) => setTimeout(done, 80))
    await reader.read(true)
    assert(reader.spawnCount === 2, `缓存过期后应当允许重新读，实际 ${reader.spawnCount} 次`)
    checks.push('缓存过期后允许重新读（剪贴板内容变了要能反映出来）')
  }

  // ---- 5. 一次失败不能把这扇门永久焊死 ----
  {
    let fail = true
    let inFlight = null
    let spawnCount = 0
    /** 第一次失败、之后成功。 */
    async function readOnce() {
      spawnCount += 1
      await new Promise((done) => setTimeout(done, 20))
      if (fail) throw new Error('模拟 PowerShell 起不来')
    }
    async function read() {
      if (inFlight) return inFlight
      const pending = readOnce()
      inFlight = pending
      try {
        return await pending
      } finally {
        // 无论成功失败都要放掉「在飞」标记——这是实现里那行 finally 的作用。
        if (inFlight === pending) inFlight = null
      }
    }
    let threw = false
    try { await read() } catch { threw = true }
    assert(threw, '第一次应当抛出')
    fail = false
    await read()
    assert(spawnCount === 2, `失败后应当还能重试，实际只起了 ${spawnCount} 次`)
    checks.push('一次失败不会把去重标记永久焊死（失败后仍能重试）')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nclipboard read dedupe: 验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
