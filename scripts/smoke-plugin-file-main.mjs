/**
 * 插件文件能力的主进程烟测跑手：直接用源码构建（out/）起客户端，抓 TOOLZEN_SMOKE_STATUS 里的
 * pluginFileApiSmoke 一位。
 *
 * 为什么单独一个跑手：桌面烟测跑的是打包产物（release/win-unpacked），改一行主进程代码就要先打一次包；
 * 这一份只要求 `pnpm --filter desktop-client build`，用来频繁验证解析 / 授权 / 扫描 / 重命名的判定。
 *
 * 需要连真剪贴板跑一遍（会起一次 PowerShell 并临时改写系统剪贴板，跑完还原）时：
 *   TOOLZEN_SMOKE_CLIPBOARD_FILES=1 node scripts/smoke-plugin-file-main.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const timeoutMs = Number(process.env.SMOKE_PLUGIN_FILE_TIMEOUT || 180000)
// 等状态行的超时。
const smokeDir = mkdtempSync(join(tmpdir(), 'toolzen-plugin-file-smoke-'))
// 本趟隔离出来的数据目录，跑完整个删掉。
const smokeDataPath = join(smokeDir, 'toolzen-data.json')
// 隔离的数据文件路径。
const smokeUserDataDir = join(smokeDir, 'user-data')
// 隔离的 userData 目录。

/** 断言失败即中断。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 结束子进程及其子孙进程。 */
function stop(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

/** 起一趟客户端，等状态行里出现 pluginFileApiSmoke。 */
function run() {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), desktopDir], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        TOOLZEN_SMOKE: '1',
        TOOLZEN_DATA_PATH: smokeDataPath,
        TOOLZEN_USER_DATA_PATH: smokeUserDataDir,
        // 别让烟测打到真接口上，也别抢用户真实的全局快捷键。
        TOOLZEN_API_BASE_URL: 'http://127.0.0.1:1',
        TOOLZEN_SMOKE_SHORTCUT: process.env.SMOKE_PLUGIN_FILE_SHORTCUT || 'CommandOrControl+Alt+Shift+F6'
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

run()
  .then(({ status, output, child }) => {
    // 本趟的插件文件能力烟测结果。
    const result = status.pluginFileApiSmoke
    // 本趟的插件网络代理烟测结果。
    const network = status.pluginNetworkFetchSmoke
    // 本趟的开机自启路径判定结果。
    const autoLaunch = status.autoLaunchPathSmoke
    // 本趟的图形后端选择判定结果。
    const ozone = status.ozonePlatformSmoke
    stop(child)
    try {
      if (result) console.log('pluginFileApiSmoke: ' + JSON.stringify(result))
      if (network) console.log('pluginNetworkFetchSmoke: ' + JSON.stringify(network))
      if (autoLaunch) console.log('autoLaunchPathSmoke: ' + JSON.stringify(autoLaunch))
      if (ozone) console.log('ozonePlatformSmoke: ' + JSON.stringify(ozone))
      assert(result, '状态行里没有 pluginFileApiSmoke（主进程烟测没被调用？）：' + JSON.stringify(Object.keys(status)))
      assert(result.passed === true, '插件文件能力烟测没通过：' + JSON.stringify(result))
      assert(network, '状态行里没有 pluginNetworkFetchSmoke：' + JSON.stringify(Object.keys(status)))
      assert(network.passed === true, '插件网络代理烟测没通过：' + JSON.stringify(network))
      /*
       * 开机自启路径判定。
       *
       * 单独断言它，是因为它只在 Linux 上才暴露错误，而 CI 的 Linux job 只打包、不跑这套
       * 桌面烟测——漏了这条，「AppImage 下写了临时挂载点」这种静默失效就没有任何一道闸。
       */
      assert(autoLaunch, '状态行里没有 autoLaunchPathSmoke：' + JSON.stringify(Object.keys(status)))
      assert(autoLaunch.passed === true, '开机自启路径判定没通过：' + JSON.stringify(autoLaunch.failed))
      /*
       * 图形后端选择判定。
       *
       * 与开机自启同理：判错只在 Linux 上才暴露，而 CI 的 Linux job 只打包、不跑这套桌面烟测。
       * 漏了这条，「Ubuntu 上悬浮球拖不动」就没有任何一道闸。
       */
      assert(ozone, '状态行里没有 ozonePlatformSmoke：' + JSON.stringify(Object.keys(status)))
      assert(ozone.passed === true, '图形后端选择判定没通过：' + JSON.stringify(ozone.failed))
      console.log('  ✅ 解析 / 授权 / 扫描 / 重命名判定通过' + (result.clipboardRead === 'passed' ? '，真剪贴板读取也通过' : '（剪贴板真读：' + result.clipboardRead + '）'))
      console.log('  ✅ 网络代理：头部先回 / 分块流式 / 中断 / 协议护栏 / 坏头不连累鉴权头 通过')
      console.log('  ✅ 开机自启路径：AppImage 取 APPIMAGE（不取临时挂载点）、deb 与 Win/macOS 退回 execPath 通过')
      console.log('  ✅ 图形后端：Linux 有 X 服务时强制走 X11（Wayland 上禁用读光标与移窗）、显式指定与环境变量逃生舱通过')
      console.log('\nplugin file api（主进程）: 验证通过')
    } catch (error) {
      console.error('\n  ❌ ' + (error instanceof Error ? error.message : String(error)))
      console.error('--- 客户端输出尾部 ---\n' + output().slice(-4000))
      process.exitCode = 1
    }
  })
  .catch((error) => {
    console.error('\n  ❌ ' + (error instanceof Error ? error.message : String(error)))
    process.exitCode = 1
  })
  .finally(() => {
    /*
     * 清理临时目录，但**不要让它决定退出码**。
     *
     * 客户端刚被 taskkill 掉，Chromium 还占着 user-data 下的词典文件（en-US-*.bdic），
     * 这时 rmSync 会抛 EBUSY。原先这行裸调，于是「所有断言都通过」的一趟也会以退出码 1 收场——
     * 退出码是这套脚本唯一的机器可读信号，被清理噪音污染之后它就没法当门禁用了。
     * 这里重试几次、仍失败就算了：临时目录由系统回收，不值得让一次成功的验证变成失败。
     */
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(smokeDir, { recursive: true, force: true })
        return
      } catch {
        // 等客户端进程真正退出、文件句柄释放。
        try {
          spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},250)'], { stdio: 'ignore' })
        } catch {
          /* 等待失败也无所谓，下一轮再试 */
        }
      }
    }
    console.warn('  · 临时目录未能清理（文件仍被占用），跳过：' + smokeDir)
  })
