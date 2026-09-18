import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createProbeServer } from 'node:net'
import { resolve } from 'node:path'

/**
 * 打赏配置与收款码的本地缓存冒烟。
 *
 * 起真实构建产物、指一个隔离的 userData，然后数假服务端到底被敲了几次。
 * 值得单独一个脚本，是因为「少发请求」这件事只能靠计数证明：代码看起来缓存了、
 * 实际每次启动照样拉图，从界面上是看不出来的——图照样显示，只是每台客户端每次开机
 * 都去图床要一遍。
 *
 * 六轮各自钉住一条承诺：
 * - 冷启动：配置拉一次、两张收款码各拉一次，落盘的缓存里存的是 data URL（真字节，不是地址）；
 * - 再启动：配置与图床都是零请求——这就是「降低请求频率」本身；
 * - 缓存过期：配置重新拉一次，但图床仍是零请求（图按远程地址存，地址没变就不必再下）；
 * - 后台换码：地址变了必然落空，只重下变了的那一张，另一张继续吃缓存；
 * - 开关关掉：负结果只压 60 秒就重新确认，后台再打开时客户端能立刻拿回入口；
 * - 换了服务端：缓存只对自己那台有效（开发态与安装版共用一份 userData，认错服务端等于把入口藏起来）。
 *
 * 第四条同时是安全线：换码就是换地址，所以「打赏打到已废弃账户」不会因为这层缓存发生。
 * 后两条防的是另一类事故：这层缓存一旦把「没有入口」当成事实，用户就没有任何自救手段——
 * 那个能强制刷新的按钮，恰恰在进不去的页面上。
 *
 * 没覆盖的一段：界面上那两张图到底渲染出来没有。那需要驱动渲染层，成本高得多；
 * 而头像走的是同一套 data URL 显示路径，早就在用了。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录。
const mainBundle = resolve(desktopDir, 'out', 'main', 'index.js')
// 主进程构建产物。
const sandboxDir = resolve(process.cwd(), 'data', 'smoke-donation-cache')
// 与真实环境隔离的冒烟沙盒。
const userDataDir = resolve(sandboxDir, 'user-data')
// 冒充 userData 的目录，通过 TOOLZEN_USER_DATA_PATH 注入，缓存文件就落在这里面。
// 不能用 Chromium 的 --user-data-dir：主进程会 app.setPath 把它盖掉，于是冒烟读写的是用户真实的
// 那份目录——既读不到自己铺的样本，还会把假收款码写进真缓存里。
const cachePath = resolve(userDataDir, 'donation-cache.json')
// 被测的打赏缓存文件。
const smokeDataPath = resolve(sandboxDir, 'toolzen-data.json')
// 隔离的应用数据文件。
const launchTimeoutMs = 60000
// 单轮启动的等待上限。
const settleMs = 2500
// 判定「这一轮不会再发请求」之前的静默观察窗口。
const onePixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
// 冒充收款码的最小合法 PNG。
const startedAt = Date.now()
// 起始时刻，用于日志里的相对耗时。

/** 断言条件成立，否则终止冒烟。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 带相对耗时的进度日志。 */
function log(message) {
  console.log(`[${String(Date.now() - startedAt).padStart(6)}ms] ${message}`)
}

/** 等待指定毫秒数。 */
async function delay(ms) {
  await new Promise((done) => setTimeout(done, ms))
}

/** 探测端口是否可绑定。 */
function canListen(candidate) {
  return new Promise((done) => {
    const tester = createProbeServer()
    // 临时端口探测服务。
    tester.once('error', () => done(false))
    tester.once('listening', () => tester.close(() => done(true)))
    tester.listen(candidate, '127.0.0.1')
  })
}

/** 从首选端口开始挑一个能用的。 */
async function selectPort(preferred) {
  for (let candidate = preferred; candidate < preferred + 200; candidate += 1) {
    if (await canListen(candidate)) return candidate
  }
  throw new Error(`${preferred} 起连续 200 个端口都不可用`)
}

/** 回一条 JSON。Content-Length 按字节算，中文消息不能按字符数发。 */
function sendJson(response, status, body) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  // 序列化后的响应体。
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length })
  response.end(payload)
}

/**
 * 起一个同时冒充服务端与图床的假服务。
 *
 * 收款码地址可以中途换（模拟后台重新上传），换的是路径而不是字节：真实场景里
 * 重新上传拿到的就是一个新地址，这层缓存正是按地址失效的。
 * 其余接口一律回 200 空数据：启动路上还有开发者身份、反馈红点等请求，
 * 让它们正常收场，计数里才只剩被测的那两类。
 */
function startFakeServer(port) {
  const counts = { donation: 0, images: {}, other: 0 }
  // 各类请求的累计次数。
  const state = { alipayPath: '/qr/alipay-v1.png', wechatPath: '/qr/wechat-v1.png', donationEnabled: true }
  // 当前对外公布的收款码地址与打赏开关。
  const base = `http://127.0.0.1:${port}`
  // 假服务端根地址。
  const server = createServer((request, response) => {
    const path = (request.url || '').split('?')[0]
    // 去掉查询串的请求路径。
    if (path === '/api/app/donation') {
      counts.donation += 1
      sendJson(response, 200, {
        code: 0,
        message: 'ok',
        // 关掉时连地址一起清空，与真服务端一致：开关关了还把图床外链交出去，等于关不掉。
        data: state.donationEnabled
          ? { enabled: true, alipayQr: base + state.alipayPath, wechatQr: base + state.wechatPath }
          : { enabled: false, alipayQr: '', wechatQr: '' }
      })
      return
    }
    if (path.startsWith('/qr/')) {
      counts.images[path] = (counts.images[path] || 0) + 1
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': onePixelPng.length })
      response.end(onePixelPng)
      return
    }
    counts.other += 1
    sendJson(response, 200, { code: 0, message: 'ok', data: null })
  })
  return new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => done({ server, counts, state, base }))
  })
}

/** 铺一份「看着已登录」的本地数据，启动路上的辅助请求才会照常发出来。 */
function seedData(apiBaseUrl) {
  // users 里刻意不放 passwordHash / salt，否则会被 readData 当成旧版本地账号直接丢弃。
  writeFileSync(smokeDataPath, JSON.stringify({
    users: [{ id: 1, username: 'donation_smoke', nickname: '打赏冒烟', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' }],
    currentUserId: 1,
    plugins: [],
    // autoUpdate 关掉：更新检查会往假服务端再打一路请求，与被测的计数无关。
    settings: { theme: 'light', autoUpdate: false, apiBaseUrl, serverToken: 'donation_smoke_token', syncEnabled: true }
  }, null, 2), 'utf8')
}

/** 结束子进程及其子孙进程。 */
function stop(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

/**
 * 跑一轮启动，等到「渲染层确实走到了拉打赏那一步」再静默观察一段，然后返回这一轮的输出。
 *
 * 等待条件是 expectDonationRequest 决定的：
 * 该发请求的轮次直接等那条请求到达；不该发的轮次退而等任意一条别的启动请求
 * ——onMounted 里打赏是排在开发者身份、反馈红点之后的，那些请求到了就说明这一步没被跳过。
 */
async function runLaunch(apiBaseUrl, counts, expectDonationRequest, label) {
  seedData(apiBaseUrl)
  const before = { donation: counts.donation, other: counts.other }
  // 本轮开始前的计数基线。
  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), desktopDir], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TOOLZEN_DATA_PATH: smokeDataPath,
      TOOLZEN_USER_DATA_PATH: userDataDir,
      TOOLZEN_API_BASE_URL: apiBaseUrl,
      // 别抢用户真实的全局快捷键。
      TOOLZEN_SMOKE_SHORTCUT: process.env.SMOKE_DONATION_CACHE_SHORTCUT || 'CommandOrControl+Alt+Shift+F8'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 桌面端子进程。
  let output = ''
  // 子进程输出，失败时一起打出来。
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  child.on('exit', (code) => { output += `\n[exit ${code}]` })

  try {
    const deadline = Date.now() + launchTimeoutMs
    // 放弃时刻。
    let reached = false
    // 是否等到了本轮的启动信号。
    while (Date.now() < deadline) {
      if (expectDonationRequest ? counts.donation > before.donation : counts.other > before.other) { reached = true; break }
      await delay(200)
    }
    assert(reached, `${label}：等到超时也没看到${expectDonationRequest ? '打赏配置请求' : '任何启动请求'}，客户端可能压根没起来。输出：\n` + output)
    // 静默观察：缓存命中时「没有请求」才是结论，必须给足时间让迟到的请求暴露出来。
    await delay(settleMs)
    return output
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    stop(child)
  }
}

/** 读取落盘的打赏缓存。 */
function readCache() {
  assert(existsSync(cachePath), '打赏缓存文件没落盘：' + cachePath)
  return JSON.parse(readFileSync(cachePath, 'utf8'))
}

/** 统计图床各地址被请求的总次数。 */
function totalImageHits(counts) {
  return Object.values(counts.images).reduce((sum, value) => sum + value, 0)
}

async function run() {
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)
  rmSync(sandboxDir, { recursive: true, force: true })
  mkdirSync(userDataDir, { recursive: true })

  const port = await selectPort(Number(process.env.SMOKE_DONATION_CACHE_PORT || 3961))
  // 假服务端端口。
  const { server, counts, state, base } = await startFakeServer(port)
  // 假服务端与它的计数器。
  log(`假服务端已就绪：${base}`)

  try {
    // 第一轮：冷启动。配置和两张图都必须真去拉一次，缓存里存下来的必须是字节而不是地址。
    await runLaunch(base, counts, true, '冷启动')
    assert(counts.donation === 1, `冷启动应当只拉一次打赏配置，实际 ${counts.donation} 次`)
    assert(totalImageHits(counts) === 2, `冷启动应当把两张收款码各拉一次，实际 ${JSON.stringify(counts.images)}`)
    const cold = readCache()
    // 冷启动后落盘的缓存。
    assert(cold.enabled === true, `缓存里的开关应当是开着的，实际 ${JSON.stringify(cold.enabled)}`)
    assert(cold.alipayQr === base + state.alipayPath, `缓存里的支付宝地址不对：${cold.alipayQr}`)
    assert(cold.wechatQr === base + state.wechatPath, `缓存里的微信地址不对：${cold.wechatQr}`)
    for (const key of [cold.alipayQr, cold.wechatQr]) {
      assert(String(cold.images?.[key] || '').startsWith('data:image/png;base64,'), `${key} 没被缓存成 data URL，缓存的只是地址的话下次启动还得再拉一遍`)
    }
    assert(typeof cold.fetchedAt === 'number' && cold.fetchedAt > 0, '缓存里没有可用的抓取时刻，TTL 无从判断')
    log('冷启动：配置 1 次、收款码各 1 次，两张都以 data URL 落盘')

    // 第二轮：缓存期内再启动。这一条就是「降低请求频率」本身，两类请求都必须是零。
    await runLaunch(base, counts, false, '缓存期内再启动')
    assert(counts.donation === 1, `缓存期内不该再拉打赏配置，实际累计 ${counts.donation} 次`)
    assert(totalImageHits(counts) === 2, `缓存期内不该再碰图床，实际累计 ${JSON.stringify(counts.images)}`)
    assert(readCache().fetchedAt === cold.fetchedAt, '缓存期内的启动重写了抓取时刻，说明它其实又拉了一次')
    log('缓存期内再启动：配置与图床都是零请求')

    // 第三轮：把抓取时刻改成 7 小时前（TTL 是 6 小时），配置该重新拉，图床不该再碰。
    const stale = { ...readCache(), fetchedAt: Date.now() - 7 * 60 * 60 * 1000 }
    // 人为过期的缓存。
    writeFileSync(cachePath, JSON.stringify(stale, null, 2), 'utf8')
    await runLaunch(base, counts, true, '缓存过期后启动')
    assert(counts.donation === 2, `缓存过期后应当重新拉一次配置，实际累计 ${counts.donation} 次`)
    assert(totalImageHits(counts) === 2, `地址没变就不该重下收款码，实际累计 ${JSON.stringify(counts.images)}`)
    const refreshed = readCache()
    // 过期刷新后的缓存。
    assert(refreshed.fetchedAt > stale.fetchedAt, '缓存过期后没有更新抓取时刻，下次启动会再拉一遍')
    for (const key of [refreshed.alipayQr, refreshed.wechatQr]) {
      assert(String(refreshed.images?.[key] || '').startsWith('data:image/png;base64,'), `${key} 在刷新后丢了缓存字节`)
    }
    log('缓存过期后启动：配置重拉 1 次，图床仍是零请求')

    // 第四轮：后台换掉支付宝收款码（新地址），且缓存已过期。只该重下换掉的那一张。
    state.alipayPath = '/qr/alipay-v2.png'
    writeFileSync(cachePath, JSON.stringify({ ...readCache(), fetchedAt: Date.now() - 7 * 60 * 60 * 1000 }, null, 2), 'utf8')
    await runLaunch(base, counts, true, '后台换码后启动')
    assert(counts.donation === 3, `换码后应当再拉一次配置，实际累计 ${counts.donation} 次`)
    assert(counts.images['/qr/alipay-v2.png'] === 1, `换掉的那张收款码必须立刻重下一次，实际 ${JSON.stringify(counts.images)}`)
    assert(counts.images['/qr/wechat-v1.png'] === 1, `没换的那张不该重下，实际 ${JSON.stringify(counts.images)}`)
    const swapped = readCache()
    // 换码后的缓存。
    assert(swapped.alipayQr === base + '/qr/alipay-v2.png', `换码后缓存里的支付宝地址没跟着变：${swapped.alipayQr}`)
    assert(String(swapped.images?.[swapped.alipayQr] || '').startsWith('data:image/png;base64,'), '换码后的新收款码没被缓存下来')
    log('后台换码后启动：只重下了换掉的那一张，另一张继续吃缓存')

    // 第五轮：后台把开关关掉。负结果只压 60 秒——关着的时候侧栏没有入口，能强制刷新的按钮
    // 就在那个进不去的页面里，压满 6 小时等于用户只能干等，重开软件读的还是这份缓存。
    state.donationEnabled = false
    writeFileSync(cachePath, JSON.stringify({ ...readCache(), fetchedAt: Date.now() - 7 * 60 * 60 * 1000 }, null, 2), 'utf8')
    await runLaunch(base, counts, true, '后台关掉打赏后启动')
    assert(counts.donation === 4, `开关的行为变了就该重新确认，实际累计 ${counts.donation} 次`)
    const disabled = readCache()
    // 关掉之后的缓存。
    assert(disabled.enabled === false, `缓存里的开关应当是关着的，实际 ${JSON.stringify(disabled.enabled)}`)
    assert(disabled.alipayQr === '' && disabled.wechatQr === '', '开关关掉时不该把收款码地址留在缓存里')
    assert(Object.keys(disabled.images || {}).length === 0, '开关关掉时不该继续留着收款码字节')

    // 紧接着再启动一次：这条负结果压 60 秒，缓存期内不该重复问。
    await runLaunch(base, counts, false, '关掉后缓存期内再启动')
    assert(counts.donation === 4, `负结果的 60 秒缓存期内不该再问，实际累计 ${counts.donation} 次`)
    log('后台关掉打赏：负结果落盘，60 秒内不重复问')

    // 负结果过期 + 后台又把开关打开：必须拿到新的「开着」，而不是一直捧着那句「没开」。
    state.donationEnabled = true
    writeFileSync(cachePath, JSON.stringify({ ...readCache(), fetchedAt: Date.now() - 2 * 60 * 1000 }, null, 2), 'utf8')
    await runLaunch(base, counts, true, '后台重新打开打赏后启动')
    assert(counts.donation === 5, `负结果过期后应当重新确认，实际累计 ${counts.donation} 次`)
    const reopened = readCache()
    // 重新打开后的缓存。
    assert(reopened.enabled === true, `后台已重新打开开关，缓存里还是关着的：${JSON.stringify(reopened.enabled)}`)
    assert(counts.images['/qr/alipay-v2.png'] === 2, `重新打开后支付宝收款码要重新下，实际 ${JSON.stringify(counts.images)}`)
    assert(counts.images['/qr/wechat-v1.png'] === 2, `重新打开后微信收款码要重新下，实际 ${JSON.stringify(counts.images)}`)
    log('后台重新打开打赏：负结果过期即重新确认，入口与两张码一起回来')

    // 第六轮：缓存只认自己那台服务端。开发态与安装版共用一份 userData，内置地址在两边解析出的默认值不同，
    // 认错服务端的「没开」正是把线上开着的入口藏起来的那条路。
    writeFileSync(cachePath, JSON.stringify({ ...readCache(), baseUrl: 'http://127.0.0.1:1' }, null, 2), 'utf8')
    await runLaunch(base, counts, true, '缓存来自别的服务端时启动')
    assert(counts.donation === 6, `缓存属于别的服务端时应当重新问一次，实际累计 ${counts.donation} 次`)
    assert(counts.images['/qr/alipay-v2.png'] === 3, `换了服务端就该重新下那张支付宝码，实际 ${JSON.stringify(counts.images)}`)
    assert(counts.images['/qr/wechat-v1.png'] === 3, `换了服务端就该重新下那张微信码，实际 ${JSON.stringify(counts.images)}`)
    assert(readCache().baseUrl === base, `缓存里没记住自己是问哪台服务端要来的：${readCache().baseUrl}`)
    log('缓存只对自己那台服务端有效：地址对不上就整份重新拉')

    // 缓存文件不该无限长胖：换过一次码之后，废弃地址不必留着。
    log(`缓存文件 ${statSync(cachePath).size} 字节，images 键数 ${Object.keys(swapped.images || {}).length}`)

    console.log('smoke-donation-cache: ok')
  } finally {
    server.close()
    rmSync(sandboxDir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
