/**
 * 3 级新增能力的**真实 Electron 端到端**验证。
 *
 * 前面那些烟测（scripts/smoke-plugin-file-api.ts、主进程的 runPluginFileApiSmoke）验的是判定逻辑：
 * 权限门、偏移语义、报文过滤。它们都不启动真实窗口，因此回答不了最要紧的那个问题——
 * **插件从渲染层经 preload bridge 走 IPC 打到主进程，这条链路真的通吗？**
 *
 * 这一份就是来回答它的：起一个真的 BrowserWindow，装上真的 preload，
 * 用 executeJavaScript 在渲染层里调 window.toolzen 的每一个新通道，把结果带回来比对。
 * 走的是与插件**完全同一条路**（渲染层 → contextBridge → ipcRenderer.invoke → ipcMain.handle），
 * 不是复刻一份逻辑。
 *
 * 用法：node scripts/verify-lan-file-apis.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const timeoutMs = Number(process.env.SMOKE_LAN_VERIFY_TIMEOUT || 180000)
// 等状态行的超时。
const smokeDir = mkdtempSync(join(tmpdir(), 'toolzen-lan-verify-'))
// 这一趟隔离出来的数据目录，跑完整棵删掉。

/** 断言失败即中断。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 结束子进程及其子进程树。 */
function stop(child) {
  if (!child || !child.pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGKILL')
  child.unref()
}

/**
 * 起一个「对端」进程：普通 Node，加入同一组播组并周期性播报。
 *
 * 为什么必须有它：宿主刻意不把自己播的广告记成对端（否则插件界面上会出现「自己连自己」），
 * 所以单进程里 `discover` 永远搜不到东西。要真验这条链路，就得有一个**别的进程**在组播组里说话。
 *
 * 它同时从外部证实宿主的 `advertise` 真的把包发出去了——那是「另一个进程在网络上收到了」，
 * 比宿主自报「我播报了」有力得多。
 */
function startAnnouncer() {
  const child = spawn(process.execPath, [resolve(process.cwd(), 'scripts', 'lan-announcer.mjs')], {
    cwd: process.cwd(),
    env: { ...process.env, LAN_ANNOUNCER_SERVICE: 'lan-verify' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 对端进程的输出，用来判断它有没有就绪、以及有没有听到宿主的播报。
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  /** 等对端报 READY（已加入组播组）。 */
  const ready = new Promise((resolveReady, rejectReady) => {
    const deadline = Date.now() + 8000
    const poll = setInterval(() => {
      if (output.includes('ANNOUNCER_READY')) {
        clearInterval(poll)
        resolveReady(true)
        return
      }
      if (Date.now() > deadline) {
        clearInterval(poll)
        rejectReady(new Error('对端进程没能在 8 秒内就绪：\n' + output))
      }
    }, 100)
  })
  return { child, ready, output: () => output }
}

/**
 * 起一趟客户端，等它在状态行里给出 lanFileApiVerify。
 *
 * 验证脚本由主进程的 TOOLZEN_SMOKE 分支执行（见 runLanFileApiVerify）。
 */
function run() {
  return new Promise((resolveRun, rejectRun) => {
    /*
     * 环境变量要**删掉** ELECTRON_RUN_AS_NODE，不能只置空串。
     *
     * Electron 判断的是「这个变量存不存在」，不是「值是不是空」——置成 '' 它照样把自己当纯 Node 跑，
     * 于是 require('electron').app 是 undefined，主进程第一行 app.setName 就炸。
     * 某些宿主（含本仓库的 DSH 环境）默认注入了这个变量，必须显式清掉。
     */
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), desktopDir], {
      cwd: process.cwd(),
      env: {
        ...env,
        TOOLZEN_SMOKE: '1',
        TOOLZEN_SMOKE_LAN_VERIFY: '1',
        TOOLZEN_DATA_PATH: join(smokeDir, 'toolzen-data.json'),
        TOOLZEN_USER_DATA_PATH: join(smokeDir, 'user-data'),
        TOOLZEN_API_BASE_URL: 'http://127.0.0.1:1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    // 子进程累计输出，失败时一起打出来。
    let output = ''
    // 已经拿到的状态对象。
    let status = null
    /** 读一段子进程输出，找状态行。 */
    const consume = (chunk) => {
      output += chunk.toString()
      if (status) return
      // 状态行是一整行 JSON。
      const match = output.match(/TOOLZEN_SMOKE_STATUS (\{[^\n]+\})/)
      if (!match) return
      try {
        status = JSON.parse(match[1])
      } catch (error) {
        rejectRun(new Error('状态行不是合法 JSON：' + (error instanceof Error ? error.message : String(error))))
        return
      }
      resolveRun({ status, output: () => output, child })
    }
    child.stdout.on('data', consume)
    child.stderr.on('data', consume)
    child.on('exit', (code) => {
      if (status) return
      rejectRun(new Error(`客户端在给出状态行之前退出了（exit ${code}）：\n` + output))
    })
    // 超时兜底。
    setTimeout(() => {
      if (status) return
      rejectRun(new Error('等状态行等到超时：\n' + output))
    }, timeoutMs).unref()
  })
}

/**
 * 跑完整趟验证：先起对端进程，再起客户端，最后比对结果。
 *
 * 顺序不能反：客户端一跑起来就会做那一轮 discover（只等 3 秒），对端必须先加入组播组并开始播报。
 */
async function main() {
  // 对端进程：普通 Node，代表「同网段另一台电脑」。
  const announcer = startAnnouncer()
  try {
    await announcer.ready
    console.log('  · 对端进程已就绪（scripts/lan-announcer.mjs 已加入组播组）')
    const outcome = await run()
    // 客户端这一趟的验证结果。
    const result = outcome.status.lanFileApiVerify
    stop(outcome.child)
    assert(result, '状态行里没有 lanFileApiVerify（主进程验证没被调用？）：' + JSON.stringify(Object.keys(outcome.status)))

    /*
     * 从**对端进程**这一侧取证：宿主的 advertise 有没有真的把包发到网络上。
     *
     * 这一条独立于宿主的自报——是另一个进程在网络上真的收到了那个包。
     * 宿主不自己记自己的广告（设计如此），所以这条证据只能从外部拿。
     */
    const heard = /ANNOUNCER_HEARD/.test(announcer.output())
    // 从对端日志里取出最后一次听到的载荷。
    const heardMatch = announcer.output().match(/ANNOUNCER_HEARD (\{[^\n]+\})/g)
    // 最后一条 ANNOUNCER_HEARD。
    const lastHeard = heardMatch && heardMatch.length ? JSON.parse(heardMatch[heardMatch.length - 1].replace('ANNOUNCER_HEARD ', '')) : null

    console.log('lanFileApiVerify: ' + JSON.stringify(result, null, 2))
    // 对端地址的诊断值：这一项挂掉时得能一眼看出拿到的是什么。
    if (result.externalPeerAddressSeen) console.log(`  · 搜到的对端地址：${result.externalPeerAddressSeen}`)
    console.log('\n  各通道端到端结果：')
    for (const [name, value] of Object.entries(result.checks || {})) {
      console.log(`  ${value === true ? '✅' : '❌'} ${name}`)
    }
    // 外部取证单独列出来：它不在 result.checks 里，因为它来自另一个进程。
    const externalProof = Boolean(lastHeard) && lastHeard.payload === 'TZLAN1:payload' && lastHeard.name === 'VERIFY-HOST'
    console.log(`  ${externalProof ? '✅' : '❌'} lan.externalProof（对端进程真的收到了宿主的播报：${JSON.stringify(lastHeard)}）`)

    assert(result.passed === true, '3 级能力端到端验证没通过：' + JSON.stringify(result.failed || result.error))
    assert(heard, '对端进程一次都没收到宿主的播报——advertise 可能没真的发包')
    assert(externalProof, '对端进程收到的播报内容不对：' + JSON.stringify(lastHeard))
    console.log('\nlan file api verify: 真实 Electron 端到端验证通过（含跨进程组播取证）')
  } finally {
    stop(announcer.child)
  }
}

main()
  .catch((error) => {
    console.error('\n  ❌ ' + (error instanceof Error ? error.message : String(error)))
    process.exitCode = 1
  })
  .finally(() => {
    /*
     * 清理临时目录，但不要让它决定退出码。
     *
     * 客户端刚被 taskkill 掉，Chromium 可能还占着 user-data 下的词典文件，这时 rmSync 会抛 EBUSY。
     * 退出码是这套脚本唯一的机器可读信号，被清理噪音污染之后就没法当门禁用了。
     */
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(smokeDir, { recursive: true, force: true })
        return
      } catch {
        // 等客户端进程真正退出、文件句柄释放。
        spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},250)'], { stdio: 'ignore' })
      }
    }
    console.warn('  · 临时目录未能清理（文件仍被占用），跳过：' + smokeDir)
  })
