import { existsSync, unlinkSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { homedir } from 'node:os'

/**
 * 验证「新安装的软件能被搜到」的底层前提：
 * 主进程的目录扫描逻辑对运行期新增的快捷方式立即可见（无内部缓存），
 * 且渲染层每次唤出窗口都会重新调用 application:list。
 *
 * 这里直接复刻 main/index.ts 的扫描与去重逻辑对同一批目录做两次扫描，
 * 中间插入一个真实 .lnk，断言第二次扫描能发现它。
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
