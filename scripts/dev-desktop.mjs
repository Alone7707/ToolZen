import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * 桌面端开发启动器：electron-vite dev 的一层包装，专为解决 Windows 控制台中文乱码。
 *
 * 病根不在代码里的字符串，而在「谁来把字节译回文字」：
 * - Electron 主进程的 console.log / console.error 不走 Node 的 process.stdout，
 *   而是由 Chromium 直接 WriteFile 一串 UTF-8 字节；
 * - electron-vite 拉起 electron 用的是 stdio: 'inherit'，那串字节于是原样落到终端；
 * - Windows 控制台按当前代码页解码，简体中文机器上默认是 936（GBK），
 *   于是「登录状态已过期」被念成「鐧诲綍鐘舵€佸凡杩囨湡」。
 *
 * 这里的办法是把子进程的 stdout / stderr 接成管道，再由本进程转写一次。Node 往
 * Windows 控制台写 Buffer 时走的是 libuv 的 uv_tty_write，它固定按 UTF-8 解码再调
 * WriteConsoleW（宽字符 API，根本不经过代码页），所以中文不再受终端代码页影响。
 *
 * 相比让用户每次先敲一遍 chcp 65001：不改用户终端的全局状态，换个终端、换台机器都成立。
 * 代价是子进程那侧 isTTY 变成 false，vite 的彩色输出会被判成「不支持颜色」，
 * 所以下面在确认自己接的是真终端时补一个 FORCE_COLOR。
 */

const scriptDir = dirname(fileURLToPath(import.meta.url))
// 本脚本所在目录。
const repoRoot = resolve(scriptDir, '..')
// 仓库根目录。按脚本自身位置推，不看 cwd——根目录和 desktop-client 里都能启动。
const desktopDir = join(repoRoot, 'desktop-client')
// 桌面端工程目录，electron-vite 要在这里才找得到 electron.vite.config.ts。

/**
 * 找到 electron-vite 的 CLI 入口。
 *
 * 不直接 spawn node_modules/.bin/electron-vite：Windows 上那是一个 .CMD 外壳，
 * 得开 shell 才能跑，还会多插一层进程。而 electron-vite 的 exports 又不放行
 * bin/ 子路径，所以从它的 package.json 位置拼过去。
 */
function resolveElectronViteCli() {
  const require = createRequire(pathToFileURL(join(desktopDir, 'package.json')))
  // 以桌面端工程为基准的解析器，拿到的是它自己依赖的那份 electron-vite。
  return join(dirname(require.resolve('electron-vite/package.json')), 'bin', 'electron-vite.js')
}

const cliPath = resolveElectronViteCli()
// electron-vite 的 CLI 入口。
const forwardedArgs = process.argv.slice(2)
// 透传给 electron-vite 的额外参数，例如 --sourcemap、-d。
const childEnv = { ...process.env }
// 子进程环境变量。

/*
 * 开发态默认使用独立的用户数据目录，不再和已安装的正式版共用。
 *
 * 病根是 Chromium 的磁盘缓存（Cache / GPUCache / Code Cache）在同一个 userData 下
 * **同一时刻只允许一个进程独占**。正式版常驻后台时再起 `pnpm dev`，开发进程抢不到，
 * 启动日志就会刷一串：
 *     Unable to move the cache: 拒绝访问 (0x5) / Unable to create cache
 *     Gpu Cache Creation failed: -2
 * 它不是故障（拿不到磁盘缓存就退化成不用缓存），但会持续刷屏并**盖住真正的报错**——
 * 这是最坏的一点：真出问题时人已经习惯了这一屏红字。
 *
 * 为什么是「默认」而不是「强制」：共用一份 userData 本来是有用的
 * （见主进程 resolveDefaultApiBaseUrl 那一带——同一份配置在 dev 与安装版之间来回切，
 * 各自解析各自的服务端地址）。所以想临时看正式版那份登录态与配置时，显式指回去即可：
 *     TOOLZEN_USER_DATA_PATH="%APPDATA%\ToolZen" pnpm dev
 *
 * 目录放在 data/ 下：它已在 .gitignore 里，也不会污染 %APPDATA%。
 */
const sharedUserDataPath = join(process.env.APPDATA || '', 'ToolZen')
// 正式版用的是这个目录。
const explicitUserDataPath = childEnv.TOOLZEN_USER_DATA_PATH
// 用户显式指定的数据目录（没指定则 undefined）。
if (!explicitUserDataPath) {
  childEnv.TOOLZEN_USER_DATA_PATH = join(repoRoot, 'data', 'dev-userdata')
}

// 把数据目录打出来：换了目录之后，登录态与已装插件都是新的，
// 不说一句的话「我的账号怎么没了」会变成下一个困惑。
console.log(`[ToolZen] 用户数据目录：${childEnv.TOOLZEN_USER_DATA_PATH}`)
if (childEnv.TOOLZEN_USER_DATA_PATH === sharedUserDataPath) {
  console.log('[ToolZen] 与已安装的正式版共用同一份数据（可能与其缓存争用，见上方注释）。')
} else if (!explicitUserDataPath) {
  console.log('[ToolZen] 与已安装的正式版相互隔离，因此不含正式版的登录态与已装插件。')
  console.log('[ToolZen] 想临时改用正式版那份配置：')
  console.log('[ToolZen]   PowerShell: $env:TOOLZEN_USER_DATA_PATH="$env:APPDATA\\ToolZen"; pnpm dev')
}

// 只在自己接的确实是终端、且用户没有显式要求无色时才补 FORCE_COLOR，
// 免得把颜色转义码写进重定向出去的日志文件里。
if (process.stdout.isTTY && !process.env.NO_COLOR && !process.env.FORCE_COLOR) {
  childEnv.FORCE_COLOR = '1'
}

const child = spawn(process.execPath, [cliPath, 'dev', ...forwardedArgs], {
  cwd: desktopDir,
  env: childEnv,
  // stdin 保持 inherit：Ctrl+C 要能照旧送到控制台里的整组进程。
  stdio: ['inherit', 'pipe', 'pipe']
})
// electron-vite 子进程。

// 原样转写字节，不做 toString：解码交给下游那一次 uv_tty_write，
// 中途按 UTF-8 切成字符串反而会在多字节汉字跨 chunk 边界时切出半个字。
child.stdout.on('data', (chunk) => process.stdout.write(chunk))
child.stderr.on('data', (chunk) => process.stderr.write(chunk))

child.on('error', (error) => {
  console.error('[ToolZen] 启动 electron-vite 失败：', error)
  process.exit(1)
})

// 中断转交给子进程，自己等它收摊：直接退会把 electron-vite 和它拉起的 electron
// 一起丢成孤儿进程，Vite 的端口和 out/ 里的文件句柄都不会释放。
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  })
}

child.on('close', (code, signal) => {
  process.exit(signal ? 1 : code ?? 0)
})
