import { existsSync, unlinkSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { homedir } from 'node:os'

/**
 * 验证「新安装的软件能被搜到」的完整链路：
 * 1. 主进程的目录扫描对运行期新增的快捷方式立即可见（无内部缓存）；
 * 2. 主进程监听应用入口目录，装完软件会主动把新列表推给渲染层；
 * 3. 渲染层订阅了这个推送，并在窗口唤出时还有一次兜底刷新。
 *
 * 第 2、3 条是历史上真正出问题的地方：扫描逻辑一直是对的，但渲染层只在启动和
 * 登录时各拉一次列表，之后整个会话都不再更新，于是新装的软件必须重启客户端才搜得到。
 * 这个脚本原本的注释断言「渲染层每次唤出窗口都会重新调用 application:list」，
 * 而代码里并没有这回事——所以下面改成对源码的实际断言，而不是写在注释里的假设。
 */

const { readdirSync, statSync } = await import('node:fs')

const startMenuDir = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
// 用户级开始菜单目录：新装软件的快捷方式通常落在这里。
const probeName = 'ZZSmokeProbe' + Date.now()
// 探针应用名，随机后缀避免与真实软件冲突。
const probePath = join(startMenuDir, probeName + '.lnk')
// 探针快捷方式路径。

/**
 * 断言失败时抛出可读错误。
 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/**
 * 判断文件是否为可启动的应用入口（与主进程逻辑一致）。
 */
function isLaunchableApplicationFile(fileName) {
  const normalized = fileName.toLowerCase()
  return normalized.endsWith('.lnk') || normalized.endsWith('.appref-ms')
}

/**
 * 递归扫描快捷方式文件（与主进程 scanShortcutFiles 逻辑一致）。
 */
function scanShortcutFiles(directory, files = []) {
  if (!existsSync(directory)) return files
  try {
    for (const entry of readdirSync(directory)) {
      const entryPath = join(directory, entry)
      const entryStat = statSync(entryPath)
      if (entryStat.isDirectory()) scanShortcutFiles(entryPath, files)
      if (entryStat.isFile() && isLaunchableApplicationFile(entry)) files.push(entryPath)
    }
  } catch { return files }
  return files
}

/**
 * 扫描主进程使用的全部应用入口目录。
 */
function scanAll() {
  const directories = [
    startMenuDir,
    join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
    join(homedir(), 'Desktop'),
    join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop')
  ]
  return Array.from(new Set(directories.flatMap((directory) => scanShortcutFiles(directory))))
}

/**
 * 通过 PowerShell 创建指向 notepad.exe 的真实快捷方式。
 */
function createProbeShortcut() {
  const script = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${probePath}');$s.TargetPath='C:\\Windows\\System32\\notepad.exe';$s.Save()`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf-8', windowsHide: true, timeout: 20000 })
  assert(result.status === 0, '创建探针快捷方式失败：' + (result.stderr || result.status))
}

function run() {
  assert(process.platform === 'win32', '该冒烟仅适用于 Windows')
  assert(!existsSync(probePath), '探针快捷方式已存在，请重试：' + probePath)

  const before = scanAll()
  // 新增前的扫描结果。
  assert(!before.some((p) => p.includes(probeName)), '探针在创建前就被扫描到，测试前提不成立')

  createProbeShortcut()
  assert(existsSync(probePath), '探针快捷方式创建后不存在')

  const after = scanAll()
  // 新增后的扫描结果：不重启进程、不清缓存，直接再扫一次。
  assert(after.some((p) => p.includes(probeName)), '运行期新增的快捷方式未被扫描到（扫描逻辑存在缓存）')
  assert(after.length === before.length + 1, `扫描数量异常：before=${before.length} after=${after.length}`)

  // 路径不再截断：历史实现对快捷方式路径 slice(0, 500)，超限时新装软件会按遍历顺序被静默丢弃。
  const mainSource = readFileSync(join(process.cwd(), 'desktop-client', 'src', 'main', 'index.ts'), 'utf8')
  const scanLoopLine = mainSource.split(/\r?\n/).find((line) => line.includes('for (const filePath of shortcutPaths'))
  assert(scanLoopLine, '未找到快捷方式扫描循环，冒烟需同步更新')
  assert(!/slice\(\s*0\s*,\s*\d+\s*\)/.test(scanLoopLine), '快捷方式扫描仍存在路径截断，超限时新装软件会被丢弃：' + scanLoopLine.trim())

  // 主进程必须监听应用入口目录并把变更推给渲染层，否则装完软件只能等下次唤出。
  assert(/function watchApplicationDirectories\(/.test(mainSource), '主进程缺少应用目录监听，新装软件无法即时出现')
  assert(mainSource.includes("watchApplicationDirectories()"), '应用目录监听未在启动时挂载')
  assert(mainSource.includes("'application:changed'"), '主进程未推送 application:changed 事件')
  assert(/recursive:\s*true/.test(mainSource), '目录监听未开启递归，子目录里的新快捷方式不会被发现')

  // 图标提取不能再有数量上限：应用多于上限时，超出的部分会一直退到系统通用图标。
  assert(!/applicationIconExtractionBudget/.test(mainSource), '图标提取仍存在单次数量上限，超限的应用会显示通用图标')

  // 去重键必须带上快捷方式参数，否则同一个宿主程序的不同入口会互相吃掉。
  const dedupeSignature = mainSource.split(/\r?\n/).find((line) => line.includes('function getApplicationDedupeKey('))
  assert(dedupeSignature, '未找到应用去重函数，冒烟需同步更新')
  assert(/args/.test(dedupeSignature), '应用去重键未纳入启动参数，便笺/PyDoc 这类入口会被同目标的应用吃掉：' + dedupeSignature.trim())

  // 渲染层必须订阅推送，并在唤出时兜底刷新——历史上这两条都不存在。
  const rendererSource = readFileSync(join(process.cwd(), 'desktop-client', 'src', 'renderer', 'src', 'App.vue'), 'utf8')
  assert(rendererSource.includes('onApplicationsChanged('), '渲染层未订阅应用列表变更事件')
  assert(rendererSource.includes('onApplicationIconsUpdated('), '渲染层未订阅应用图标补齐事件')
  assert(/function handleWindowShown\(\): void \{[\s\S]{0,240}?refreshApplicationsOnDemand\(\)/.test(rendererSource), '窗口唤出时未刷新应用列表，新装软件仍需重启客户端才能搜到')
  assert(/function refreshApplicationsOnDemand\(/.test(rendererSource), '渲染层缺少按需刷新应用列表的实现')

  console.log(`smoke-app-rescan: ok (before=${before.length}, after=${after.length}, probe=${probeName})`)
}

try {
  run()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  try { if (existsSync(probePath)) unlinkSync(probePath) } catch {}
}
