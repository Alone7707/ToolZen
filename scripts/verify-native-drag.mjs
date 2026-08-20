import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 用真实鼠标输入验一遍「按住顶部能不能把窗口拖走」。需要显式运行，不挂进默认烟测链。
 *
 * 为什么单独一个脚本：默认烟测（smoke-plugin-titlebar-drag）用 CDP 注入鼠标事件，那条路走的是
 * Chromium 输入管线，能验 DOM 侧的手势识别，但**不会移动真实光标**——而主窗体的位移是主进程
 * 按 screen.getCursorScreenPoint() 算的，光标不动，窗口就原地不动。也就是说「拖动会话开了」
 * 和「窗口真的跟着走了」之间那一段，注入输入验不到。这里改用 Win32 SetCursorPos + mouse_event
 * 直接动真光标，把最后一段接上：窗口位移读渲染层的 window.screenX / screenY。
 *
 * 顺手把系统拖动区那半边也一起验了：独立窗口的外壳标题栏走的是 -webkit-app-region: drag，
 * 位移由系统算，跟主窗体这套自绘拖动是两条完全不同的链路，注入输入同样碰不到。
 *
 * 代价（所以不挂进默认链）：
 * - 会接管鼠标，还会把本次启动的窗口抬进「置顶」层（后台起的窗口抢不到前台，不抬就会被别的窗口
 *   盖住，真实鼠标事件全落到上面那个窗口去）。跑的时候不要动鼠标，也不要去点别的窗口。
 * - 只能在有真实桌面会话的 Windows 上跑（无头 CI 里没有光标可动）。
 * 结束时会把光标放回原处。
 */

const desktopDir = resolve(process.cwd(), 'desktop-client')
// 桌面端工程目录（package.json 的 main 指向 out/main/index.js）。
const mainBundle = join(desktopDir, 'out', 'main', 'index.js')
// 构建产物入口。
const debugPort = Number(process.env.VERIFY_NATIVE_DRAG_PORT || 9337)
// CDP 调试端口。
const timeoutMs = Number(process.env.VERIFY_NATIVE_DRAG_TIMEOUT || 180000)
// 整体超时。
const startedAt = Date.now()
// 起始时刻，日志里带上耗时。
const smokeDataDir = mkdtempSync(join(tmpdir(), 'atoolbox-nativedrag-'))
// 临时数据目录。
const smokeDataPath = join(smokeDataDir, 'atoolbox-data.json')
// 临时数据文件。
const smokeUser = { id: 1, username: 'native_drag', nickname: '真实拖动', email: 'native@drag.test', createdAt: new Date().toISOString() }
// 当前登录账号缓存。
const dragStepPx = 4
// 每一步挪多少（DIP）。分成小步走更接近真人，也让窗口有机会逐帧跟上。
// 步长还决定了系统拖动那条路的精度：Windows 的窗口移动模态循环对注入的瞬跳会吞掉一步
// （起步时按当时的光标位置定锚点），步子切细，这个固有误差就跟着小。
const dragSteps = 12
// 一次拖动走几步，总位移 = dragStepPx * dragSteps。
const tolerancePx = 3
// 自绘拖动的位移容差（DIP）。窗口跟随晚一帧，最后一步之后会停一会儿等它追平，留点余量。
const systemTolerancePx = dragStepPx + tolerancePx
// 系统拖动区的位移容差：比自绘那条松一步，就是上面说的模态循环吞掉的那一步。

let cursorScale = 1
// 真实光标坐标 ÷ 渲染层 DIP 坐标。PowerShell 一般不是 DPI 感知的，看到的是虚拟化后的坐标空间
// （= 主显示器的 DIP 空间），此时是 1；万一它拿到的是物理像素，就得按缩放比换算。
// 具体是哪种不靠猜：raiseWindowFor 里拿系统报的窗口宽度除以渲染层 outerWidth 量出来。
let cursorScaleCalibrated = false
// 换算系数是否已经量过。只在第一次（系统里只有一个窗口时）量，之后一律按它认窗口。

let appPid = null
// 本次启动的 Electron 主进程 PID。开发机上常有别的实例在跑，认自己的窗口只能按它。

/** 断言失败即中断，并给出可读原因。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 等一会儿，把时间让给渲染层和系统输入队列。 */
function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/** 带耗时的进度日志。 */
function log(message) {
  console.log(`[${String(Date.now() - startedAt).padStart(6)}ms] ${message}`)
}

// 真实鼠标输入的原语。SetCursorPos 挪光标，mouse_event 按下 / 抬起（0x0002 / 0x0004）。
const nativePrelude = `$ErrorActionPreference = 'Stop'
# Node 侧按 UTF-8 解码这个进程的 stdout，这里不摆平编码的话，诊断里的中文窗口标题会是一片乱码。
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$OutputEncoding = [Console]::OutputEncoding
Add-Type -Namespace Native -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
[DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, System.IntPtr dwExtraInfo);
'@
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
// 按进程枚举顶层窗口、把指定窗口抬进「置顶」层，以及描述任意窗口（诊断用）。
// 抬 z-order 用的是 SetWindowPos + HWND_TOPMOST，不是 SetForegroundWindow：后者受前台锁限制，
// 后台进程调了也抢不到；而命中测试只看 z-order，抬上来就够真实鼠标事件落进去了。
public static class AppWin {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  // WindowFromPoint 收的是按值传的 POINT 结构，不能写成两个 int——x64 下参数寄存器对不上，
  // 拿到的 y 会是别处的残留值，问出来的永远是屏幕顶边上那个窗口。
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  public static List<string> VisibleOf(uint processId) {
    List<string> found = new List<string>();
    EnumWindows(delegate(IntPtr handle, IntPtr unused) {
      uint owner;
      GetWindowThreadProcessId(handle, out owner);
      if (owner != processId || !IsWindowVisible(handle)) return true;
      RECT rect;
      GetWindowRect(handle, out rect);
      StringBuilder title = new StringBuilder(300);
      GetWindowText(handle, title, 300);
      StringBuilder klass = new StringBuilder(300);
      GetClassName(handle, klass, 300);
      found.Add(handle.ToInt64() + "|" + rect.Left + "|" + rect.Top + "|" + (rect.Right - rect.Left) + "|" + (rect.Bottom - rect.Top) + "|" + klass.ToString() + "|" + title.ToString());
      return true;
    }, IntPtr.Zero);
    return found;
  }
  // HWND_TOPMOST = -1；SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE = 0x1 | 0x2 | 0x10。
  // 带 NOACTIVATE：只改 z-order，不去碰焦点，免得跟应用自己的失焦隐藏逻辑打架。
  public static bool Topmost(long handle) {
    return SetWindowPos(new IntPtr(handle), new IntPtr(-1), 0, 0, 0, 0, 0x0013);
  }
  // 描述一个窗口：进程 | 窗口类 | 位置尺寸 | 句柄 | 标题。标题放最后，里面带竖线也不会串位。
  public static string Describe(IntPtr handle) {
    if (handle == IntPtr.Zero) return "0|无|无|0|窗口不存在";
    uint owner;
    GetWindowThreadProcessId(handle, out owner);
    RECT rect;
    GetWindowRect(handle, out rect);
    StringBuilder title = new StringBuilder(300);
    GetWindowText(handle, title, 300);
    StringBuilder klass = new StringBuilder(300);
    GetClassName(handle, klass, 300);
    return owner + "|" + klass.ToString() + "|" + rect.Left + "," + rect.Top + " " + (rect.Right - rect.Left) + "x" + (rect.Bottom - rect.Top) + "|" + handle.ToInt64() + "|" + title.ToString();
  }
  public static string ForegroundInfo() { return Describe(GetForegroundWindow()); }
  // 光标底下压着谁。WindowFromPoint 给的是最深的子窗口（Chromium 里就是 "Chrome Legacy Window"
  // 那种内部子窗口，谁家的都长一个样），所以往上取 GA_ROOT = 2 找到真正的顶层窗口再描述。
  public static string UnderCursorInfo() {
    POINT point;
    GetCursorPos(out point);
    IntPtr hit = WindowFromPoint(point);
    IntPtr root = hit == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hit, 2);
    return point.X + "," + point.Y + "|" + Describe(root);
  }
}
'@
Add-Type -AssemblyName System.Windows.Forms
function MoveTo([int]$x, [int]$y) { [void][Native.Win]::SetCursorPos($x, $y) }
function PressLeft() { [Native.Win]::mouse_event(0x0002, 0, 0, 0, [System.IntPtr]::Zero) }
function ReleaseLeft() { [Native.Win]::mouse_event(0x0004, 0, 0, 0, [System.IntPtr]::Zero) }
function ReadCursor() { $p = [System.Windows.Forms.Cursor]::Position; "$($p.X),$($p.Y)" }
function Foreground() { [AppWin]::ForegroundInfo() }
function WindowAtCursor() { [AppWin]::UnderCursorInfo() }
function WindowsOf([uint32]$processId) { [AppWin]::VisibleOf($processId) }
function Raise([int64]$handle) { [void][AppWin]::Topmost($handle) }
`

const nativeDoneMarker = '@@ATOOLBOX-DONE@@'
// 一条命令跑完的标记。stdin 模式的 PowerShell 不回显输入，这个标记只会来自我们自己。
const nativeErrorMarker = '@@ATOOLBOX-ERR@@'
// 一条命令抛异常的标记。
let nativeShell = null
// 常驻的 PowerShell 会话。
let nativeQueue = Promise.resolve()
// 命令串行队列：同一个会话同时只能跑一条命令。

/**
 * 起一个常驻的 PowerShell 会话，前奏只编译一次。
 *
 * 为什么不用 spawnSync 一条一条起：那段 C# 是 Add-Type -TypeDefinition 现编的，每起一个进程就要
 * 重编一次，一条命令实测五秒上下。几十条下来光是等 PowerShell 就十几秒，期间应用自己该动的都动了
 * （登录态刷新、插件视图收回），验的就不再是同一个现场了。常驻之后一条命令是毫秒级。
 */
async function startNativeShell() {
  const preludePath = join(smokeDataDir, 'native-prelude.ps1')
  // 前奏脚本落盘，会话起来后点源进去——多行的 here-string 走 stdin 逐行喂容易断，落盘最省事。
  // 必须带 UTF-8 BOM：Windows PowerShell 5.1 读没有 BOM 的 .ps1 一律当系统 ANSI 码页，
  // 里面的中文注释和中文字面量会被压成乱码，那段 C# 当场编译不过。
  writeFileSync(preludePath, '﻿' + nativePrelude, 'utf8')
  const proc = spawn('powershell', ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', '-'], { stdio: ['pipe', 'pipe', 'pipe'] })
  // 常驻会话进程。
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  const shell = { proc, buffer: '', stderr: '', pending: null, exited: null }
  // 会话状态。
  proc.stdout.on('data', (chunk) => {
    shell.buffer += chunk
    drainNativeShell(shell)
  })
  proc.stderr.on('data', (chunk) => { shell.stderr += chunk })
  proc.on('exit', (code) => {
    shell.exited = `PowerShell 会话退出了（退出码 ${code}）：${shell.stderr.trim() || '没有错误输出'}`
    if (shell.pending) {
      const pending = shell.pending
      shell.pending = null
      pending.reject(new Error(shell.exited))
    }
  })
  nativeShell = shell
  // 把提示符清空，免得它掺进命令输出里。
  await native("function prompt { '' }")
  // 路径用单引号包：PowerShell 里反斜杠不是转义符，JSON 那套转义会把路径变成两道斜杠。
  await native(`. '${preludePath}'`)
}

/** 收到标记就把当前这条命令的输出交出去。 */
function drainNativeShell(shell) {
  if (!shell.pending) return
  const at = shell.buffer.indexOf(nativeDoneMarker)
  // 结束标记的位置。
  if (at < 0) return
  const text = shell.buffer.slice(0, at)
  // 这条命令的输出。
  shell.buffer = shell.buffer.slice(at + nativeDoneMarker.length)
  const pending = shell.pending
  shell.pending = null
  pending.resolve(text)
}

/** 跑一段真实输入脚本。多行会拼成一行发出去——stdin 模式按行执行，跨行的语句会被拦腰截断。 */
function native(script) {
  assert(nativeShell, 'PowerShell 会话还没起来')
  const shell = nativeShell
  if (shell.exited) throw new Error(shell.exited)
  const line = script.split(/\r?\n/).map((item) => item.trim()).filter(Boolean).join('; ')
  // 拼成一行的命令。
  const current = nativeQueue.then(() => Promise.race([
    new Promise((resolve, reject) => {
      shell.pending = { resolve, reject }
      shell.proc.stdin.write(`try { ${line} } catch { Write-Output ('${nativeErrorMarker}' + $_.Exception.Message) }; Write-Output '${nativeDoneMarker}'\n`)
      drainNativeShell(shell)
    }),
    settle(30000).then(() => Promise.reject(new Error('PowerShell 一直没回话：' + line.slice(0, 120))))
  ]))
  // 本条命令的执行。
  nativeQueue = current.catch(() => {})
  // 队列不因为某条失败就断掉，后面的诊断命令还要接着发。
  return current.then((raw) => {
    // stdin 模式每读一次都会打提示符，清掉。
    const text = raw.replace(/PS [^\r\n>]*>\s?/g, '').trim()
    if (text.includes(nativeErrorMarker)) throw new Error('真实鼠标输入执行失败：' + text.split(nativeErrorMarker)[1].trim())
    return text
  })
}

/** 关掉常驻会话。 */
function stopNativeShell() {
  if (!nativeShell) return
  const shell = nativeShell
  nativeShell = null
  try {
    shell.proc.stdin.end()
  } catch {
    // 已经断了就算了。
  }
  if (shell.proc.pid) spawnSync('taskkill', ['/PID', String(shell.proc.pid), '/T', '/F'], { stdio: 'ignore' })
  shell.proc.unref()
}

/** 兜底把光标放回去：超时那条路上常驻会话可能正卡着，只能另起一个进程同步放。 */
function restoreCursorSync(point) {
  spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Add-Type -Namespace Emergency -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);'; [void][Emergency.Win]::SetCursorPos(${Math.round(point.x)}, ${Math.round(point.y)})`], { stdio: 'ignore' })
}

/** 把 AppWin.Describe 的一行输出翻成人话，并标出它是不是本次启动的窗口。 */
function formatWindowRecord(raw) {
  const [pid, className, rect, handle, ...rest] = raw.split('|')
  // 形如 "进程|窗口类|位置尺寸|句柄|标题"。
  const mine = appPid !== null && Number(pid) === appPid ? '，就是本次启动的' : ''
  return `「${rest.join('|') || '无标题'}」${rect} pid=${pid}${mine} class=${className} hwnd=${handle}`
}

/** 当前前台窗口。真实输入只会进前台 / 最上层那个窗口，落点没反应时先看这里。 */
async function describeForegroundWindow() {
  return formatWindowRecord(await native('Foreground'))
}

/** 光标当前压在哪个顶层窗口上。 */
async function describeWindowUnderCursor() {
  const raw = await native('WindowAtCursor')
  // 形如 "光标X,光标Y|进程|窗口类|位置尺寸|句柄|标题"。
  const cut = raw.indexOf('|')
  return `光标在 ${raw.slice(0, cut)}，压着 ${formatWindowRecord(raw.slice(cut + 1))}`
}

/** 把本次启动的可见窗口列成一行人话。 */
async function describeAppWindows() {
  const windows = appPid === null ? [] : await listAppWindows()
  // 本次启动的桌面端可见顶层窗口。窗口还在原位却收不到事件，就是被别的窗口盖住了。
  if (!windows.length) return '一个可见的都没有'
  return windows.map((item) => `「${item.title || '无标题'}」${item.x},${item.y} ${item.width}x${item.height} class=${item.className} hwnd=${item.handle}`).join(' ｜ ')
}

/** 落点没命中时的现场：前台是谁、光标底下压着谁、我们自己的窗口在哪。 */
async function describeCursorScene() {
  try {
    return `前台窗口 ${await describeForegroundWindow()}；${await describeWindowUnderCursor()}；我们的窗口：${await describeAppWindows()}`
  } catch (error) {
    return '现场读不出来：' + (error instanceof Error ? error.message : error)
  }
}

/** 现场 + 出事那一刻渲染层自报的窗口几何。两边对不上，就说明我认错了窗口或者位置读串了。 */
async function describeScene(session) {
  let page = null
  // 渲染层自报的窗口几何。
  try {
    page = await readPageGeometry(session)
  } catch {
    // 页面这会儿求值不了，就只报系统侧的现场。
  }
  const reported = page ? `页面自报窗口 ${page.x},${page.y} ${page.width}x${page.height}（换算 ${cursorScale}）；` : ''
  return reported + await describeCursorScene()
}

/**
 * 找出本次启动的 Electron 主进程。
 *
 * 不能靠窗口标题认自己：开发机上很可能还开着 pnpm dev 的实例，标题一模一样，认错了就会拿别人的
 * 窗口当成自己的，后面每一条断言都在验一个不相干的窗口。electron/cli.js 会把 electron.exe 直接
 * 拉起来当子进程，按父子关系找就是唯一的。
 */
async function findAppPid(childPid) {
  const raw = await native(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${childPid} AND Name='electron.exe'" | Select-Object -First 1).ProcessId`)
  // 主进程 PID。
  const pid = Number(raw)
  assert(Number.isInteger(pid) && pid > 0, '找不到本次启动的 Electron 主进程：' + JSON.stringify(raw))
  return pid
}

/** 列出本次启动的桌面端当前可见的顶层窗口（真实坐标空间）。 */
async function listAppWindows() {
  const raw = await native(`WindowsOf ${appPid}`)
  // 每行形如 "句柄|左|上|宽|高|窗口类|标题"。
  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const [handle, x, y, width, height, className, ...rest] = line.split('|')
    return { handle, x: Number(x), y: Number(y), width: Number(width), height: Number(height), className, title: rest.join('|') }
  })
}

/**
 * 把某个渲染进程对应的窗口抬到最上层，并顺手校准真实光标坐标与渲染层 DIP 坐标的换算。
 *
 * 为什么必须抬：主窗体是后台进程起的，Windows 前台锁不让它抢前台（SetForegroundWindow、
 * Electron 的 focus()、CDP 的 Page.bringToFront 都抬不动系统 z-order），窗口能显示但会被别的窗口
 * 盖住——真实鼠标事件按 z-order 命中，全进了上面那个窗口，一次都到不了我们的页面。
 * 改成 SetWindowPos + HWND_TOPMOST 就不受这条限制：命中测试只看 z-order，不看焦点。
 *
 * 校准也在这里做：PowerShell 一般不是 DPI 感知的，它看到的是虚拟化后的坐标空间（= DIP），
 * 但这事不该靠猜——拿系统报的窗口宽度除以渲染层的 outerWidth，比例就是换算系数。
 *
 * 认窗口一律按「页面自报的几何」对齐系统窗口，一个进程名下会同时挂着别的顶层窗口
 * （提示气泡之类），只有位置和宽度都对得上的那个才是它；对不上就报错，不猜。
 */
async function raiseWindowFor(session, description) {
  const page = await readPageGeometry(session)
  // 渲染层自报的窗口位置与尺寸（DIP）。
  const windows = await listAppWindows()
  if (!windows.length) throw new Error(`${description}在系统里一个可见窗口都没有（是不是被失焦隐藏收起来了）。${await describeCursorScene()}`)

  if (!cursorScaleCalibrated) {
    if (windows.length !== 1) throw new Error(`第一次校准坐标换算时系统里有 ${windows.length} 个可见窗口，认不准该拿哪个当尺子：${await describeAppWindows()}`)
    const measured = windows[0].width / page.width
    // 真实坐标 ÷ DIP 坐标。要么 1（PowerShell 非 DPI 感知，看到的就是 DIP 空间），要么等于显示缩放。
    assert(Number.isFinite(measured) && measured >= 0.5 && measured <= 4, `坐标换算系数不合理（${measured}）：系统报的窗口宽度 ${windows[0].width}，页面自报 ${page.width}`)
    cursorScale = Math.abs(measured - 1) < 0.02 ? 1 : measured
    cursorScaleCalibrated = true
  }

  const matched = findWindowFor(windows, page)
  // 位置与宽度都对得上的那个系统窗口才是它。
  if (!matched) throw new Error(`认不出${description}对应的系统窗口：页面自报 ${page.x},${page.y} ${page.width}x${page.height}（换算 ${cursorScale}），系统里是 ${await describeAppWindows()}`)
  await raiseWindow(matched.handle)
  await settle(200)
  log(`${description}已抬到最上层（系统窗口 ${matched.x},${matched.y} ${matched.width}x${matched.height}，页面自报 ${page.x},${page.y} ${page.width}x${page.height}，坐标换算 ${cursorScale}）`)
}

/** 在给定的可见窗口里挑出与页面自报几何吻合的那个。 */
function findWindowFor(windows, page) {
  return windows.find((item) =>
    Math.abs(item.x - page.x * cursorScale) <= 2
    && Math.abs(item.y - page.y * cursorScale) <= 2
    && Math.abs(item.width - page.width * cursorScale) <= 4)
}

/** 把某个窗口抬进「置顶」层。 */
function raiseWindow(handle) {
  return native(`Raise ${handle}`)
}

/** 读当前真实光标位置（真实坐标空间，不换算）。 */
async function readCursor() {
  const raw = await native('ReadCursor')
  // 形如 "1234,567"。
  const [x, y] = raw.split(',').map((item) => Number(item))
  assert(Number.isFinite(x) && Number.isFinite(y), '读不到当前光标位置：' + JSON.stringify(raw))
  return { x, y }
}

/** 把光标挪到某个 DIP 屏幕坐标。 */
function moveCursor(point) {
  return native(`MoveTo ${Math.round(point.x * cursorScale)} ${Math.round(point.y * cursorScale)}`)
}

/**
 * 从当前位置按住拖一段：按下 → 分几小步挪 → 抬起。
 *
 * 整段在一条 PowerShell 命令里跑完，中间不回 Node，免得按住的这段被别的等待拉长。
 * 最后一步之后多停一会儿再抬手：窗口跟随晚一帧，抬太快最后一步就丢了。
 */
function dragCursor(from, delta) {
  const lines = ['PressLeft', 'Start-Sleep -Milliseconds 90']
  // 这一次拖动的动作序列。
  for (let step = 1; step <= dragSteps; step += 1) {
    const x = Math.round((from.x + (delta.x / dragSteps) * step) * cursorScale)
    // 本步的横向落点。
    const y = Math.round((from.y + (delta.y / dragSteps) * step) * cursorScale)
    // 本步的纵向落点。
    lines.push(`MoveTo ${x} ${y}`, 'Start-Sleep -Milliseconds 45')
  }
  lines.push('Start-Sleep -Milliseconds 260', 'ReleaseLeft')
  return native(lines.join('\n'))
}

/** 在当前位置真实双击。两轮按下 / 抬起，间隔远小于系统双击时限。 */
function doubleClickCursor() {
  return native(['PressLeft', 'Start-Sleep -Milliseconds 40', 'ReleaseLeft', 'Start-Sleep -Milliseconds 70', 'PressLeft', 'Start-Sleep -Milliseconds 40', 'ReleaseLeft'].join('\n'))
}

/** 反复取调试目标列表，直到某个目标满足条件或超时。 */
async function waitForTarget(match, description, waitMs = 20000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let lastSeen = []
  // 最近一次看到的目标地址，仅用于失败时的诊断。
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      // 调试目标列表响应。
      const targets = await response.json()
      // 当前所有调试目标。
      lastSeen = targets.map((item) => item.url)
      const hit = targets.find((item) => item.type === 'page' && match(item))
      // 命中的目标。
      if (hit) return hit
    } catch {
      // 端口还没起来，继续等。
    }
    await settle(300)
  }
  throw new Error(`等不到${description}，当前目标：${JSON.stringify(lastSeen)}`)
}

/** 连上一个调试目标，返回可以发 CDP 命令的会话。 */
function openSession(wsUrl) {
  return new Promise((done, fail) => {
    const socket = new WebSocket(wsUrl)
    // 与该渲染进程的调试连接。
    const pending = new Map()
    // 尚未收到回复的命令。
    let nextId = 1
    // 命令自增编号。
    socket.addEventListener('message', (event) => {
      const payload = JSON.parse(event.data)
      // 一条 CDP 消息。
      const entry = pending.get(payload.id)
      if (!entry) return
      pending.delete(payload.id)
      if (payload.error) entry.fail(new Error(payload.error.message))
      else entry.done(payload.result)
    })
    socket.addEventListener('error', () => fail(new Error('调试连接失败：' + wsUrl)))
    socket.addEventListener('open', () => done({
      send(method, params) {
        const id = nextId++
        // 本次命令编号。
        return new Promise((doneSend, failSend) => {
          pending.set(id, { done: doneSend, fail: failSend })
          socket.send(JSON.stringify({ id, method, params }))
        })
      },
      close() {
        socket.close()
      }
    }))
  })
}

/** 在目标页面里求值，Promise 会被等待，异常按原样抛回来。 */
async function evaluate(session, expression) {
  const result = await Promise.race([
    session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
    settle(20000).then(() => Promise.reject(new Error('页面求值一直没有返回：' + expression.slice(0, 120))))
  ])
  // 求值结果。
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面求值异常')
  }
  return result.result.value
}

/** 反复在页面里求值，直到返回的 ok 为真或超时；失败时把最后一次看到的状态带出来。 */
async function waitForPageState(session, expression, description, waitMs = 15000) {
  const deadline = Date.now() + waitMs
  // 放弃时刻。
  let last = null
  // 最后一次求值结果，仅用于失败时的诊断。
  while (Date.now() < deadline) {
    last = await evaluate(session, expression)
    if (last?.ok) return last
    await settle(300)
  }
  throw new Error(`等不到${description}，最后一次看到：${JSON.stringify(last)}`)
}

/**
 * 量一条横带：窗口当前在屏幕上的位置、带子上可以下手的空点、以及带子上第一个按钮的位置。
 *
 * 落点都是客户区坐标，加上 window.screenX / screenY 就是屏幕 DIP 坐标——无边框窗口没有原生
 * 标题栏，客户区原点和窗口原点是同一个点。落点对不对不靠推算，靠落下去之后 :hover 命中验证。
 */
function probeStrip(session, selector) {
  return evaluate(session, `(() => {
    const strip = document.querySelector(${JSON.stringify(selector)})
    if (!strip) return { strip: false }
    const box = strip.getBoundingClientRect()
    const y = box.top + box.height / 2
    // 落点上有没有用户能点的东西；有就该让位给它，没有就该能拖窗口。
    const interactive = (node) => Boolean(node && node.closest && node.closest('button, a, input, textarea, select, [role="button"], [contenteditable="true"]'))
    const spots = []
    // 带子上可以下手拖动的空点。两头留出余量，免得压在圆角或边框上。
    for (let ratio = 0.2; ratio <= 0.81; ratio += 0.05) {
      const x = box.left + box.width * ratio
      const node = document.elementFromPoint(x, y)
      if (node && strip.contains(node) && !interactive(node)) spots.push({ x: Math.round(x), y: Math.round(y) })
    }
    const button = strip.querySelector('button')
    // 带子上任意一个按钮，用来验按住按钮不会变成拖窗口的把手。
    const buttonBox = button ? button.getBoundingClientRect() : null
    return {
      strip: true,
      dpr: window.devicePixelRatio,
      screenX: window.screenX,
      screenY: window.screenY,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      availLeft: window.screen.availLeft,
      availTop: window.screen.availTop,
      availWidth: window.screen.availWidth,
      availHeight: window.screen.availHeight,
      spots,
      button: buttonBox ? { x: Math.round(buttonBox.left + buttonBox.width / 2), y: Math.round(buttonBox.top + buttonBox.height / 2) } : null
    }
  })()`)
}

/** 读窗口当前在屏幕上的位置（DIP）。 */
function readWindowOrigin(session) {
  return evaluate(session, '({ x: window.screenX, y: window.screenY })')
}

/** 读窗口当前在屏幕上的位置与尺寸（DIP），用来认系统窗口、也用来对账。 */
function readPageGeometry(session) {
  return evaluate(session, '({ x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight })')
}

/** 某个选择器当前是不是被真实光标悬着。用来确认光标真的落在了该落的地方。 */
function isHovered(session, selector) {
  return evaluate(session, `Boolean(document.querySelector(${JSON.stringify(selector + ':hover')}))`)
}

/**
 * 把光标落到某个 DIP 屏幕坐标，并用 :hover 确认真的落在了目标上。
 *
 * 坐标换算已经在 raiseWindowFor 里量准了，这里只验落点——不中就是真有问题：要么位置算错了，
 * 要么窗口被别的窗口盖住了（报错里会把现场带出来）。
 *
 * 只对自绘拖动面（no-drag）有效：系统拖动区上的光标移动会被当成非客户区消息，
 * DOM 侧收不到 mousemove，:hover 根本不会更新——那种带子只能拿位移结果反推落点对不对。
 */
async function placeCursor(session, selector, point) {
  await moveCursor(point)
  await settle(180)
  const hovered = await isHovered(session, selector)
  // 现场只在没命中时才去读：读一次要发好几条命令，成功路径上不该付这个钱。
  if (!hovered) throw new Error(`光标挪到 ${JSON.stringify(point)} 之后没有悬在 ${selector} 上。${await describeScene(session)}`)
}

/** 往屏幕内侧挑一个拖动方向，免得把窗口拖出可视区。 */
function pickDelta(probe, distance) {
  const right = probe.availLeft + probe.availWidth - (probe.screenX + probe.outerWidth)
  // 窗口右边到工作区右边还剩多少。
  const bottom = probe.availTop + probe.availHeight - (probe.screenY + probe.outerHeight)
  // 窗口下边到工作区下边还剩多少。
  return {
    x: right > distance + 40 ? distance : -distance,
    y: bottom > distance + 40 ? distance : -distance
  }
}

/** 从搜索页真实入口进一个官方插件。 */
async function enterPlugin(mainSession, options) {
  const entered = await evaluate(mainSession, `(async () => {
    const input = document.querySelector('.search-field input')
    if (!input) return { input: false }
    input.focus()
    input.value = ${JSON.stringify(options.keyword)}
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((done) => setTimeout(done, 900))
    const tile = Array.from(document.querySelectorAll('.icon-result-tile'))
      .find((item) => (item.getAttribute('title') || '').includes(${JSON.stringify(options.tile)}))
    if (!tile) return { input: true, tile: false, tiles: Array.from(document.querySelectorAll('.icon-result-tile')).map((item) => item.getAttribute('title')) }
    tile.click()
    return { input: true, tile: true }
  })()`)
  assert(entered.input, '主窗体里找不到搜索输入框')
  assert(entered.tile, `搜索 ${options.keyword} 没有命中${options.label}：` + JSON.stringify(entered))
  await waitForPageState(mainSession, `(() => {
    const workspace = document.querySelector('.workspace')
    // 主窗体工作区容器。
    return { ok: Boolean(workspace && workspace.classList.contains('plugin-active') && document.querySelector('.plugin-frame-bar')) }
  })()`, `主窗体进入官方插件：${options.label}`)
  log(`主窗体已进入官方插件：${options.label}`)
}

/**
 * 主窗体：真实按住宿主标题栏空处拖动，窗口要跟着走同样的距离。
 *
 * 这条顶栏（.plugin-frame-bar）由主窗体渲染、所有插件共用一条，是插件页里唯一的拖动区。
 * 这一段是注入输入验不到的部分——位移由主进程按真实光标算，光标不动窗口就不动。
 */
async function verifyManualDrag(mainSession) {
  // 顶栏还在不在，先等一等再断言：插件页刚打开时还在跑高度动画，中途要是被应用自己收回了
  // （登录态刷新、视图切换都可能），这里要说得出当时页面长什么样，而不是只说「没渲染出来」。
  await waitForPageState(mainSession, `(() => {
    const workspace = document.querySelector('.workspace')
    // 主窗体工作区容器。
    return {
      ok: Boolean(document.querySelector('.plugin-frame-bar')),
      workspace: workspace ? workspace.className : null,
      view: Array.from(document.querySelectorAll('.workspace > *')).map((node) => node.className).slice(0, 6),
      authVisible: Boolean(document.querySelector('.auth-panel, .login-panel')),
      focus: document.hasFocus(),
      visibility: document.visibilityState
    }
  })()`, '插件顶栏还留在主窗体上', 6000)
  const probe = await probeStrip(mainSession, '.plugin-frame-bar')
  assert(probe.strip, '主窗体里没有渲染出插件顶栏')
  assert(probe.spots.length > 0, '插件顶栏上没有可以下手拖动的空处：' + JSON.stringify(probe))
  const spot = probe.spots[Math.floor(probe.spots.length / 2)]
  // 顶栏中间的空点，离两侧控件都远。
  const from = { x: probe.screenX + spot.x, y: probe.screenY + spot.y }
  // 下手位置（屏幕 DIP）。
  const delta = pickDelta(probe, dragStepPx * dragSteps)
  // 这一次要拖多远。

  await placeCursor(mainSession, '.plugin-frame-bar', from)
  const before = await readPageGeometry(mainSession)
  // 拖动前的窗口位置与尺寸。
  await dragCursor(from, delta)
  await settle(500)
  const after = await readPageGeometry(mainSession)
  // 拖动后的窗口位置与尺寸。
  const moved = { x: after.x - before.x, y: after.y - before.y }
  // 窗口实际位移。
  assert(
    Math.abs(moved.x - delta.x) <= tolerancePx && Math.abs(moved.y - delta.y) <= tolerancePx,
    `真实按住插件顶栏拖动，窗口没跟上：期望位移 ${JSON.stringify(delta)}，实际 ${JSON.stringify(moved)}（下手点 ${JSON.stringify(from)}）`
  )
  // 尺寸一个像素都不该动。主进程要是每帧向系统读回尺寸再写回去，非整数缩放（如 150%）下
  // DIP 与物理像素的「包住取整」会让宽高每帧 +1，拖多远就长多大。
  // 下手前已经等过插件页的高度动画停下，所以这里高度也该是稳的。
  assert(
    after.width === before.width && after.height === before.height,
    `真实按住插件顶栏拖动把主窗体尺寸改了（拖多远就长多大）：拖动前 ${before.width}x${before.height}，拖动后 ${after.width}x${after.height}`
  )
  log(`主窗体插件顶栏按住可拖走窗口（期望 ${delta.x},${delta.y} → 实际 ${moved.x},${moved.y}，尺寸稳定在 ${after.width}x${after.height}）`)

  // 按住顶栏上的按钮不该拖窗口，否则按钮会变成把手、点不动。
  // 抬手要落在顶栏的空处：按下与抬起落在不同元素上时 click 只派发到共同祖先，按钮自己的处理器
  // 不会触发。落点必须是探针认过的空点，不能只按固定距离往边上挪——挪不出按钮的话这一下就把
  // 「返回启动器」真按了，插件当场退回启动器，后面几段全在验一条已经不存在的顶栏。
  assert(probe.button, '插件顶栏上没有按钮，这条断言的前提不成立')
  const onButton = await probeStrip(mainSession, '.plugin-frame-bar')
  // 窗口刚挪过位置，按钮和空点的屏幕坐标要重新量。
  assert(onButton.strip && onButton.button && onButton.spots.length > 0, '重新量顶栏时按钮或空处没了：' + JSON.stringify(onButton))
  const buttonPoint = { x: onButton.screenX + onButton.button.x, y: onButton.screenY + onButton.button.y }
  // 按钮中心（屏幕 DIP）。
  const releaseSpot = onButton.spots[onButton.spots.length - 1]
  // 离按钮最近的那个空点，抬手落这里：既确定在按钮之外，又不用把光标甩太远。
  const buttonDelta = { x: onButton.screenX + releaseSpot.x - buttonPoint.x, y: 0 }
  // 从按钮拖到那个空点要走多远。
  await placeCursor(mainSession, '.plugin-frame-bar', buttonPoint)
  const beforeButton = await readWindowOrigin(mainSession)
  // 按按钮前的窗口位置。
  await dragCursor(buttonPoint, buttonDelta)
  await settle(400)
  const afterButton = await readWindowOrigin(mainSession)
  // 按按钮拖过之后的窗口位置。
  assert(
    afterButton.x === beforeButton.x && afterButton.y === beforeButton.y,
    `按住顶栏上的按钮也把窗口拖走了，按钮会点不动：${JSON.stringify(beforeButton)} → ${JSON.stringify(afterButton)}`
  )
  log('按住顶栏上的按钮不会拖动窗口')
  const stillOnPlugin = await evaluate(mainSession, `Boolean(document.querySelector('.plugin-frame-bar'))`)
  // 这一下不该把按钮真按下去。
  assert(stillOnPlugin, '按住按钮拖过之后插件页被关掉了——抬手那下把「返回启动器」真按了，抬手点没挪出按钮')
}

/**
 * 主窗体：真实双击宿主标题栏空处要能分离出独立窗口。
 *
 * 和上面的拖动落在同一片区域上，所以这条带子不能声明 -webkit-app-region: drag——
 * 声明了的话按下就被系统当成拖原生标题栏，双击永远到不了 DOM。注入输入绕过了系统那层命中测试，
 * 只有真实双击能把这件事验实。
 */
async function verifyRealDoubleClickDetach(mainSession) {
  const probe = await probeStrip(mainSession, '.plugin-frame-bar')
  assert(probe.strip, '要双击的时候主窗体里已经没有插件顶栏了')
  assert(probe.spots.length > 0, '插件顶栏上没有可以双击的空处：' + JSON.stringify(probe))
  const spot = probe.spots[Math.floor(probe.spots.length / 2)]
  // 顶栏中间的空点。
  await placeCursor(mainSession, '.plugin-frame-bar', { x: probe.screenX + spot.x, y: probe.screenY + spot.y })
  await doubleClickCursor()
  const pluginTarget = await waitForTarget((item) => item.url.includes('window=plugin'), '真实双击分离出来的独立窗口')
  // 分离出来的独立窗口调试目标。
  log('真实双击插件顶栏可分离出独立窗口')
  return pluginTarget
}

/**
 * 独立窗口：真实按住外壳标题栏拖动，窗口要跟着走。
 *
 * 这条带子走的是 -webkit-app-region: drag，位移由系统算，和主窗体那套自绘拖动是两条链路。
 * 落点这里没法用 :hover 确认——系统拖动区上的鼠标移动进的是非客户区消息，DOM 侧收不到，
 * hover 状态不会更新，只能拿位移结果反推落点对不对。
 *
 * 位移容差比主窗体那条松一步（systemTolerancePx）：系统的窗口移动模态循环起步时按当时的光标
 * 位置定锚点，我们注入的是瞬跳而不是连续移动，起步那一步会被它吞掉，实测就是稳定少一步。
 */
async function verifySystemDrag(pluginSession) {
  const probe = await probeStrip(pluginSession, '.plugin-window-titlebar')
  assert(probe.strip, '独立窗口里没有渲染出外壳标题栏')
  assert(probe.spots.length > 0, '外壳标题栏上没有可以下手拖动的空处：' + JSON.stringify(probe))
  const spot = probe.spots[Math.floor(probe.spots.length / 2)]
  // 标题栏中间的空点，离交通灯按钮远。
  const from = { x: probe.screenX + spot.x, y: probe.screenY + spot.y }
  // 下手位置（屏幕 DIP）。
  const delta = pickDelta(probe, dragStepPx * dragSteps)
  // 这一次要拖多远。
  await moveCursor(from)
  await settle(200)
  const before = await readPageGeometry(pluginSession)
  // 拖动前的窗口位置与尺寸。
  await dragCursor(from, delta)
  await settle(500)
  const after = await readPageGeometry(pluginSession)
  // 拖动后的窗口位置与尺寸。
  const moved = { x: after.x - before.x, y: after.y - before.y }
  // 窗口实际位移。
  if (Math.abs(moved.x - delta.x) > systemTolerancePx || Math.abs(moved.y - delta.y) > systemTolerancePx) {
    throw new Error(`真实按住独立窗口的外壳标题栏拖动，窗口没跟上：期望位移 ${JSON.stringify(delta)}（容差 ${systemTolerancePx}），实际 ${JSON.stringify(moved)}（下手点 ${JSON.stringify(from)}，落点没命中标题栏也会是这个结果）。${await describeScene(pluginSession)}`)
  }
  // 这条带子的位移由系统算，尺寸更不该动。
  assert(
    after.width === before.width && after.height === before.height,
    `真实按住独立窗口标题栏拖动把窗口尺寸改了：拖动前 ${before.width}x${before.height}，拖动后 ${after.width}x${after.height}`
  )
  log(`独立窗口外壳标题栏按住可拖走窗口（期望 ${delta.x},${delta.y} → 实际 ${moved.x},${moved.y}，尺寸稳定在 ${after.width}x${after.height}）`)
}

async function run() {
  assert(process.platform === 'win32', '这个脚本要用 Win32 的真实鼠标输入，只能在 Windows 上跑')
  assert(existsSync(mainBundle), '缺少构建产物，请先执行 pnpm --filter desktop-client build：' + mainBundle)
  writeFileSync(smokeDataPath, JSON.stringify({ users: [smokeUser], currentUserId: smokeUser.id, settings: { theme: 'light' } }, null, 2), 'utf8')

  await startNativeShell()
  const originalCursor = await readCursor()
  // 跑之前的光标位置，收尾时放回去。
  log(`接管鼠标（原位置 ${originalCursor.x},${originalCursor.y}）——跑完会放回去，期间请不要动鼠标键盘`)

  const child = spawn(process.execPath, [resolve(process.cwd(), 'node_modules', 'electron', 'cli.js'), `--remote-debugging-port=${debugPort}`, desktopDir], {
    cwd: process.cwd(),
    // 全局快捷键换一个没人用的组合：开发机上常有 pnpm dev 的实例在跑，注册撞车这边就起不来。
    env: { ...process.env, ATOOLBOX_DATA_PATH: smokeDataPath, ATOOLBOX_SMOKE_SHORTCUT: 'CommandOrControl+Alt+Shift+F9' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 桌面端子进程。
  let output = ''
  // 子进程输出，失败时一起打出来。
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  child.on('exit', (code) => { output += `\n[exit ${code}]` })

  const timer = setTimeout(() => {
    console.error(output)
    console.error(new Error('真实拖动验证超时'))
    // 常驻会话这会儿可能正卡着，光标要用一次性的进程放回去，不能等队列。
    restoreCursorSync(originalCursor)
    stopNativeShell()
    cleanup(child)
    process.exit(1)
  }, timeoutMs)
  // 整体超时句柄。超时是没救的：光标还被我们攥着，直接收摊退出，别让 Node 挂在那里等。

  let mainSession = null
  // 主窗体调试会话。
  let pluginSession = null
  // 独立窗口调试会话。
  try {
    const mainTarget = await waitForTarget((item) => item.url.includes('index.html') && !item.url.includes('window='), '主窗体渲染进程', 40000)
    mainSession = await openSession(mainTarget.webSocketDebuggerUrl)
    await settle(1500)
    // 主窗体默认失焦即隐藏，取可见性锁按住它：这里要拿真实光标去别处点，不然它会中途收起来。
    await evaluate(mainSession, 'window.atoolbox.holdWindowVisible()')
    await settle(600)
    appPid = await findAppPid(child.pid)
    // 抬到最上层，真实鼠标事件才落得进来：后台起的窗口抢不到前台，默认会被别的窗口盖着。
    await raiseWindowFor(mainSession, '主窗体')
    log('主窗体已就绪')

    await enterPlugin(mainSession, { keyword: 'md5', tile: 'MD5', label: '编码助手' })
    // 插件打开会跑一段高度动画，窗口几何跟刚起来时不是一回事了。下手之前重新对账并再抬一次：
    // 既确认页面自报的位置和系统里的窗口还是同一个，也保证这期间没有别的窗口盖上来。
    await settle(600)
    await raiseWindowFor(mainSession, '主窗体（插件已打开）')
    await verifyManualDrag(mainSession)
    const pluginTarget = await verifyRealDoubleClickDetach(mainSession)
    pluginSession = await openSession(pluginTarget.webSocketDebuggerUrl)
    await settle(1500)
    // 独立窗口也要抬上来：主窗体这会儿是置顶的，不抬的话它会压在独立窗口上面，
    // 真实鼠标事件就落到主窗体去了。
    await raiseWindowFor(pluginSession, '独立窗口')
    await verifySystemDrag(pluginSession)

    console.log('verify-native-drag: ok')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timer)
    // 先把鼠标还回去：后面关窗口、删临时目录都可能报错，光标不能卡在别的地方。
    try {
      await native(`MoveTo ${originalCursor.x} ${originalCursor.y}`)
    } catch (restoreError) {
      console.error('光标没能放回原位：' + (restoreError instanceof Error ? restoreError.message : restoreError))
    }
    stopNativeShell()
    mainSession?.close()
    pluginSession?.close()
    cleanup(child)
    rmSync(smokeDataDir, { recursive: true, force: true })
  }
}

/** 结束子进程及其子孙进程。 */
function cleanup(child) {
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (child.pid) child.kill('SIGKILL')
  child.unref()
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
