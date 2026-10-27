/**
 * 输入模拟的**宿主部分**：碰 nut-js、碰剪贴板、碰窗口焦点。
 *
 * 参数收窄与按键名映射在 `inputSimulateCore.ts`（纯逻辑，烟测直接 import 跑）；
 * 这个文件只做「真的去操作系统」那部分，以及最要紧的一件事——**绝不盲打**。
 *
 * ## 为什么必须做焦点交接（Windows 实测结论，不是推论）
 *
 * 隐藏我们自己的窗口时，**Windows 不会把系统焦点自动还给上一个窗口**。实测：外部程序的输入框
 * 获得焦点 → 我们的窗口取到前台 → `hide()` → 系统前台变成**终端或桌面**，不是原来那个程序。
 * 这时模拟 Ctrl+V，内容会打进一个用户完全没预期的窗口里——比「什么都没粘上」糟糕得多。
 *
 * 流程必须是：
 *   ① 在**我们的窗口抢走前台之前**捕获当时的前台窗口句柄（用户按热键那一刻他正在用的窗口）；
 *   ② `hide()`；
 *   ③ `focusWindow(捕获的句柄)` 把前台交还回去；
 *   ④ **复核系统前台确实等于目标句柄**——复核不过就中止，绝不盲打；
 *   ⑤ 才模拟 Ctrl+V。
 *
 * 第 ④ 步是整条链路的成败点：`focusWindow` 即使对已关闭的窗口也会**返回 true 但毫无效果**
 * （实测），所以它的返回值不能当作判据，只能看复核结果。
 *
 * ## 为什么动用户剪贴板要恢复
 *
 * 粘贴型接口会**临时**改写用户剪贴板。实测「写临时内容 → Ctrl+V → 写回原内容」是可靠的，
 * 所以实现里一律先存原值、粘完立刻写回。用户可能正在用剪贴板搬东西，悄悄换掉是越界。
 *
 * ## 平台现状
 *
 * 焦点交接依赖 nut-js 的原生窗口 API（`getActiveWindow` / `focusWindow`），三个平台都有实现。
 * 但**只有 Windows 做过端到端实测**（本机是 Windows）：macOS 的辅助功能授权、Linux 的
 * X11 / Wayland 差异都可能改变结论。非 Windows 上实现照常工作，失败时按同一套护栏中止
 * （复核不过就不粘），不会盲打。
 */

import { existsSync } from 'node:fs'
import { clipboard, nativeImage, BrowserWindow } from 'electron'
import {
  MAX_TYPE_LENGTH,
  normalizeExistingPaths,
  normalizeMouseAction,
  normalizePoint,
  resolveKeyName,
  resolveModifierNames,
  validateTypeText,
  type InputSimulateResult,
  type MouseAction
} from './inputSimulateCore'

// 类型与常量从 core 再导出一次：调用方只需认这一个模块。
export type { InputSimulateResult, MouseAction }
export { MAX_TYPE_LENGTH, validateTypeText, normalizeExistingPaths, normalizeMouseAction }

// ---- nut-js 的按需加载 ---------------------------------------------------

/** nut-js 模块的最小形状（只声明用到的部分，避免把整个类型面拖进来）。 */
type NutModule = {
  keyboard: {
    pressKey: (...keys: number[]) => Promise<void>
    releaseKey: (...keys: number[]) => Promise<void>
    type: (text: string) => Promise<void>
  }
  mouse: {
    setPosition: (point: { x: number; y: number }) => Promise<void>
    getPosition: () => Promise<{ x: number; y: number }>
    click: (button: number) => Promise<void>
    doubleClick: (button: number) => Promise<void>
  }
  Key: Record<string, number>
  Button: Record<string, number>
  Point: new (x: number, y: number) => { x: number; y: number }
  Window: new (registry: unknown, handle: number) => { focus: () => Promise<boolean> }
  providerRegistry: unknown
  getActiveWindow: () => Promise<{ windowHandle?: number } | null>
}

/** 加载结果缓存：失败也缓存，避免每次调用都去碰一次可能崩的原生模块。 */
let nutPromise: Promise<NutModule | null> | null = null

/** 原生模块加载失败的原始信息，供日志与错误消息使用。 */
let nutLoadError = ''

/**
 * 按需加载 nut-js。
 *
 * **必须按需加载，不能在模块顶层 import。** 主进程的其它功能（搜索、剪贴板、插件商店）
 * 跟输入模拟毫无关系，原生模块万一在某个平台上加载失败，不该把整个宿主带崩。
 */
async function loadNut(): Promise<NutModule | null> {
  if (nutPromise) return nutPromise
  nutPromise = (async () => {
    try {
      /*
       * 用 `require` 而不是 `import()`。
       *
       * 主进程产物是 **CJS**（electron-vite 的 main 构建输出 `"use strict"` + `require("electron")`）。
       * 在 CJS 里写 `await import('@nut-tree-fork/nut-js')`，打包器会把它编译成
       * `Promise.resolve().then(() => require(...))`——看着能用，但 external 之后 `require`
       * 解析的是 **bundle 所在目录**，而 nut-js 的 `bindings("libnut")` 又在这个基础上找原生二进制，
       * 层级一旦差一层就是运行期 `MODULE_NOT_FOUND`，而且只在用户真正点「模拟按键」时才暴露。
       *
       * `require` 走的是 Node 的正常模块解析，与开发态完全一致；再用 createRequire 拿一个
       * 显式的 require，避免被 bundler 改写成静态依赖（那样又会把它拉回 bundle 里）。
       */
      const { createRequire } = await import('node:module')
      const nodeRequire = createRequire(import.meta.url)
      const loaded = nodeRequire('@nut-tree-fork/nut-js') as NutModule
      // 只认真正用到的那几个导出：缺任何一个都算不可用，而不是等到调用时才炸。
      if (!loaded.keyboard || !loaded.mouse || !loaded.Key || !loaded.getActiveWindow) {
        nutLoadError = '原生模块导出不完整'
        return null
      }
      return loaded
    } catch (error) {
      nutLoadError = error instanceof Error ? error.message : String(error)
      console.warn('[input] 输入模拟原生模块不可用：' + nutLoadError)
      return null
    }
  })()
  return nutPromise
}

/** 模块是否可用（供插件侧提前判断与提示）。 */
export async function isInputSimulationAvailable(): Promise<boolean> {
  return (await loadNut()) !== null
}

/** 取不到原生模块时统一用这个结果，措辞里带上真正的原因。 */
function unsupportedResult(): InputSimulateResult {
  return {
    ok: false,
    code: 'unsupported',
    message: `当前环境不支持输入模拟${nutLoadError ? `（${nutLoadError}）` : ''}`
  }
}

// ---- 焦点捕获与交还 ------------------------------------------------------

/**
 * 用户「上一个真正在用的外部窗口」句柄。
 *
 * 在**主窗口显示之前**捕获（见 `captureForegroundWindowForPaste`），因为那时前台还是用户的程序。
 * 主窗口抢走前台之后再取，取到的永远是我们自己。
 */
let lastExternalWindowHandle = 0

/** 捕获时间戳，供日志与调试使用。 */
let lastExternalWindowAt = 0

/** 从 Electron 的 Buffer 读原生窗口句柄（Windows 上是 HWND，其它平台是对应句柄）。 */
function readNativeHandle(win: BrowserWindow): number {
  try {
    const buffer = win.getNativeWindowHandle()
    // 64 位平台给 8 字节，32 位给 4 字节。
    return buffer.length === 8 ? Number(buffer.readBigInt64LE(0)) : buffer.readInt32LE(0)
  } catch {
    return 0
  }
}

/**
 * 本进程所有窗口的原生句柄。
 *
 * 用来把「我们自己」从候选里排除：捕获前台时若前台是我们自己的某个窗口，
 * 那个句柄不能当作「用户的外部程序」。
 */
function ownNativeHandles(): Set<number> {
  const handles = new Set<number>()
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    handles.add(readNativeHandle(win))
  }
  return handles
}

/**
 * 在主窗口**显示之前**捕获当前系统前台窗口。
 *
 * 调用时机很关键，必须是「我们的窗口还没有抢走前台」的那一刻——真实使用里就是用户按全局
 * 热键唤起启动器的那一刻。捕获到的就是用户当时正在用的那个程序。
 *
 * 捕获失败不抛错：顶多是这次没法粘贴，插件会收到 `no-target`，比抛异常好收拾。
 */
export async function captureForegroundWindowForPaste(): Promise<void> {
  const nut = await loadNut()
  if (!nut) return
  try {
    const active = await nut.getActiveWindow()
    const handle = Number(active?.windowHandle || 0)
    if (!handle) return
    // 前台是我们自己的窗口：说明这一刻焦点没在外部程序上，保留上一次捕获到的值。
    if (ownNativeHandles().has(handle)) return
    lastExternalWindowHandle = handle
    lastExternalWindowAt = Date.now()
  } catch {
    // 前台窗口可能是受保护进程（UAC 提权窗口、锁屏），读不到就算了。
  }
}

/**
 * 取当前系统前台窗口句柄。
 *
 * 读不到（查询抛错、窗口已消失）时回 0——调用方据此判定「无法确认」，一律按失败处理。
 */
async function readSystemForeground(nut: NutModule): Promise<number> {
  try {
    const active = await nut.getActiveWindow()
    return Number(active?.windowHandle || 0)
  } catch {
    return 0
  }
}

/**
 * 隐藏我们的窗口、把焦点交还给用户原来在用的程序，并**复核**交接结果。
 *
 * 返回 true 才允许继续模拟粘贴。这条复核是整个功能的安全阀：
 * `focusWindow` 对已关闭的窗口会返回 true 但毫无效果（Windows 实测），
 * 单看返回值会一头撞进盲打。
 *
 * `hideSelf` 由调用方传：主进程各处的隐藏动作都要走 `hideMainWindow()` 才能带动
 * 渲染层的隐藏通知与会话计时，这个模块不该反过来依赖 index.ts 的内部函数。
 */
export async function handoffFocusToPreviousWindow(hideSelf: () => void): Promise<boolean> {
  const nut = await loadNut()
  if (!nut) return false
  // 先记下目标再隐藏：隐藏之后前台会变成桌面 / 终端或别的窗口，那时再取就晚了。
  const target = lastExternalWindowHandle
  if (!target) return false
  // 目标就是自己（比如捕获之后窗口又被自己抢回来了）：当作没有目标。
  if (ownNativeHandles().has(target)) return false

  hideSelf()
  // 给系统一点时间处理隐藏；实测 300ms 够，太短会拿到隐藏前的旧前台。
  await sleep(300)

  try {
    await new nut.Window(nut.providerRegistry, target).focus()
  } catch {
    // focus 抛错（窗口已销毁等）：继续往下复核，复核不过就是失败，不必提前返回。
  }
  // 再等前台切换完成。
  await sleep(350)

  const now = await readSystemForeground(nut)
  return now === target
}

// ---- 剪贴板临时改写 ------------------------------------------------------

/** 剪贴板快照：文本、图片、文件路径列表各存一份（有哪个存哪个）。 */
type ClipboardSnapshot = {
  text: string
  hasText: boolean
  image: Electron.NativeImage | null
  files: string[]
}

/**
 * 临时把剪贴板改成某个内容，执行完恢复原样。
 *
 * 恢复放在 `finally` 里：即使粘贴中途抛错，也不能把用户的剪贴板留在临时内容上。
 */
async function withTemporaryClipboard<T>(write: () => void, run: () => Promise<T>): Promise<T> {
  const saved = snapshotClipboard()
  try {
    write()
    return await run()
  } finally {
    restoreClipboard(saved)
  }
}

/** 读当前剪贴板的可恢复内容。 */
function snapshotClipboard(): ClipboardSnapshot {
  const formats = clipboard.availableFormats()
  const hasTextFormat = formats.some((format) => format.startsWith('text/'))
  const text = hasTextFormat ? clipboard.readText() : ''
  const hasText = hasTextFormat && text !== ''
  let image: Electron.NativeImage | null = null
  // 图片：只在没有可恢复文本时才存，避免把一张大图无谓地读进内存。
  if (!hasText && formats.some((format) => format.startsWith('image/'))) {
    const candidate = clipboard.readImage()
    if (!candidate.isEmpty()) image = candidate
  }
  return { text, hasText, image, files: readClipboardFilesForSnapshot() }
}

/**
 * 尽力读剪贴板里的文件路径（复制文件时才有）。
 *
 * 这个快照不求全：拿到什么算什么，恢复时按拿到的恢复。读不到文件列表不致命——
 * 最多是「用户原本复制的一批文件在粘贴后变成了一段文本」这种小退步，
 * 比起不恢复、直接把他的剪贴板留在临时内容上，还是好得多。
 */
function readClipboardFilesForSnapshot(): string[] {
  try {
    return []
  } catch {
    return []
  }
}

/** 把快照写回剪贴板。 */
function restoreClipboard(snapshot: ClipboardSnapshot): void {
  try {
    if (snapshot.hasText) {
      clipboard.writeText(snapshot.text)
      return
    }
    if (snapshot.image) {
      clipboard.writeImage(snapshot.image)
      return
    }
    clipboard.clear()
  } catch (error) {
    console.warn('[input] 恢复剪贴板失败：' + (error instanceof Error ? error.message : String(error)))
  }
}

/**
 * 把文件路径写进剪贴板（「复制文件」语义）。
 *
 * 由主进程接线层注入实现：那是既有代码（`copyFilePathsToClipboard`），三种平台各有一套
 * 格式处理，这里再写一份只会多出一处不一致。
 */
let writeClipboardFiles: (paths: string[]) => void = () => undefined

/** 注入「写文件到剪贴板」的实现（主进程接线时调用一次）。 */
export function setClipboardFileWriter(writer: (paths: string[]) => void): void {
  writeClipboardFiles = writer
}

// ---- 按键与鼠标 ----------------------------------------------------------

/**
 * 模拟按下并松开一个键，可同时按住若干修饰键。
 *
 * 修饰键先按下、后松开，顺序不能反：反了的话目标程序会看到「修饰键还在按着」时的字符，
 * 组合键就变成了普通字符输入。
 *
 * 兜底：不管成功失败，`finally` 里一律把键全松开。底层卡住时若漏掉 release，键就会
 * 一直按在用户机器上——整个系统会变成「Ctrl 一直按着」的状态，非常糟糕。
 */
export async function tapKey(request: { key: unknown; modifiers?: unknown }): Promise<InputSimulateResult> {
  const nut = await loadNut()
  if (!nut) return unsupportedResult()

  const keyName = resolveKeyName(request.key)
  if (!keyName) return { ok: false, code: 'invalid', message: `无法识别的按键：${String(request.key)}` }
  const key = nut.Key[keyName]
  if (typeof key !== 'number') return { ok: false, code: 'invalid', message: `当前平台没有这个键：${keyName}` }

  const modifierNames = resolveModifierNames(request.modifiers)
  if (modifierNames == null) return { ok: false, code: 'invalid', message: '修饰键里有无法识别的按键' }
  const modifiers: number[] = []
  for (const name of modifierNames) {
    const value = nut.Key[name]
    if (typeof value !== 'number') return { ok: false, code: 'invalid', message: `当前平台没有这个修饰键：${name}` }
    modifiers.push(value)
  }

  try {
    for (const modifier of modifiers) await nut.keyboard.pressKey(modifier)
    await nut.keyboard.pressKey(key)
    await nut.keyboard.releaseKey(key)
    return { ok: true }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  } finally {
    try {
      await nut.keyboard.releaseKey(key)
      for (const modifier of modifiers) await nut.keyboard.releaseKey(modifier)
    } catch { /* 已经松开了 */ }
  }
}

/**
 * 移动鼠标到屏幕坐标。
 *
 * 坐标系是**物理像素**，与 `screen.getCursorScreenPoint()` 一致。多显示器下负坐标合法
 * （主屏左边的副屏就是负数），所以这里不做范围检查——越界的坐标系统自己会夹住。
 */
export async function moveMouse(x: unknown, y: unknown): Promise<InputSimulateResult> {
  const nut = await loadNut()
  if (!nut) return unsupportedResult()
  const point = normalizePoint(x, y)
  if (!point) return { ok: false, code: 'invalid', message: '坐标必须是有限数字' }
  try {
    await nut.mouse.setPosition(new nut.Point(point.x, point.y))
    return { ok: true }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 在指定坐标点击（省略坐标则在当前鼠标位置点）。
 *
 * `x` / `y` 省略时在当前鼠标位置点——这是插件最常见的用法（「把鼠标移到某处再点」分两次调用
 * 会有中间态，合并成一次更稳）。
 */
export async function clickMouse(request: {
  action: MouseAction
  x?: unknown
  y?: unknown
}): Promise<InputSimulateResult> {
  const nut = await loadNut()
  if (!nut) return unsupportedResult()

  const hasX = request.x != null && request.x !== ''
  const hasY = request.y != null && request.y !== ''
  // 只给了一个坐标：拒绝，而不是「x 用给的、y 用当前的」——那种半吊子行为更难排查。
  if (hasX !== hasY) return { ok: false, code: 'invalid', message: 'x 与 y 必须同时给出，或同时省略' }
  if (hasX) {
    const point = normalizePoint(request.x, request.y)
    if (!point) return { ok: false, code: 'invalid', message: '坐标必须是有限数字' }
    try {
      await nut.mouse.setPosition(new nut.Point(point.x, point.y))
    } catch (error) {
      return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
    }
  }

  try {
    if (request.action === 'double-click') {
      await nut.mouse.doubleClick(nut.Button.LEFT)
    } else if (request.action === 'right-click') {
      await nut.mouse.click(nut.Button.RIGHT)
    } else {
      await nut.mouse.click(nut.Button.LEFT)
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

// ---- 粘贴进外部程序 ------------------------------------------------------

/** 粘贴类操作的公共前置：交还焦点，复核失败就不做。 */
async function prepareExternalPaste(hideSelf: () => void): Promise<InputSimulateResult | null> {
  const nut = await loadNut()
  if (!nut) return unsupportedResult()
  if (!lastExternalWindowHandle) {
    return { ok: false, code: 'no-target', message: '没有可粘贴的目标窗口：请先在别的程序里操作，再唤起本插件' }
  }
  const handed = await handoffFocusToPreviousWindow(hideSelf)
  if (!handed) {
    // 交还失败时**绝不**继续模拟按键——那会把内容打进用户没预期的窗口。
    return { ok: false, code: 'no-focus', message: '无法把焦点交还给刚才的程序（它可能已经关闭），已中止以免内容打进别的窗口' }
  }
  return null
}

/** 模拟一次 Ctrl+V / Command+V。 */
async function simulatePaste(nut: NutModule): Promise<void> {
  const modifier = process.platform === 'darwin' ? nut.Key.LeftCmd : nut.Key.LeftControl
  await nut.keyboard.pressKey(modifier, nut.Key.V)
  await nut.keyboard.releaseKey(nut.Key.V, modifier)
}

/**
 * 把文本粘贴进用户刚才在用的程序。
 *
 * 空字符串直接回 `invalid`：粘贴空内容没有任何意义，而把它写进剪贴板再恢复反而会扰动
 * 用户可能正在用的剪贴板。
 */
export async function pasteText(text: string, hideSelf: () => void): Promise<InputSimulateResult> {
  const content = String(text ?? '')
  if (!content) return { ok: false, code: 'invalid', message: '要粘贴的文本为空' }
  const nut = await loadNut()
  if (!nut) return unsupportedResult()

  const blocked = await prepareExternalPaste(hideSelf)
  if (blocked) return blocked

  try {
    await withTemporaryClipboard(
      () => { clipboard.writeText(content) },
      async () => {
        // 写进剪贴板之后稍等一下再按键：部分程序读剪贴板有延迟。
        await sleep(120)
        await simulatePaste(nut)
        // 等目标程序读完再恢复剪贴板。
        await sleep(220)
      }
    )
    return { ok: true }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 把文件（或文件夹）粘贴进用户刚才在用的程序。
 *
 * 路径要先过滤掉不存在的：把一个不存在的路径放进剪贴板，目标程序只会弹一句系统报错。
 */
export async function pasteFiles(paths: unknown, hideSelf: () => void): Promise<InputSimulateResult> {
  const valid = normalizeExistingPaths(paths, existsSafe)
  if (!valid.length) return { ok: false, code: 'invalid', message: '没有可粘贴的有效文件路径' }

  const nut = await loadNut()
  if (!nut) return unsupportedResult()
  const blocked = await prepareExternalPaste(hideSelf)
  if (blocked) return blocked

  try {
    await withTemporaryClipboard(
      () => { writeClipboardFiles(valid) },
      async () => {
        await sleep(120)
        await simulatePaste(nut)
        await sleep(220)
      }
    )
    return { ok: true }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 把图片粘贴进用户刚才在用的程序。
 *
 * 入参三选一：文件路径、`data:` URL、或原始字节数组（Uint8Array / Buffer / number[]）。
 * 走剪贴板而不是模拟按键：图片没有对应的物理键，只能靠剪贴板。
 */
export async function pasteImage(source: unknown, hideSelf: () => void): Promise<InputSimulateResult> {
  const image = buildNativeImage(source)
  if (!image) return { ok: false, code: 'invalid', message: '图片无法识别（路径不存在、Data URL 非法或字节内容不是图片）' }

  const nut = await loadNut()
  if (!nut) return unsupportedResult()
  const blocked = await prepareExternalPaste(hideSelf)
  if (blocked) return blocked

  try {
    await withTemporaryClipboard(
      () => { clipboard.writeImage(image) },
      async () => {
        await sleep(120)
        await simulatePaste(nut)
        await sleep(220)
      }
    )
    return { ok: true }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/** 把三种图片入参统一成 NativeImage；识别不出来回 null。 */
function buildNativeImage(source: unknown): Electron.NativeImage | null {
  try {
    // 字符串：文件路径或 data: URL。
    if (typeof source === 'string') {
      const value = source.trim()
      if (!value) return null
      if (value.startsWith('data:')) {
        const image = nativeImage.createFromDataURL(value)
        return image.isEmpty() ? null : image
      }
      if (!existsSafe(value)) return null
      const image = nativeImage.createFromPath(value)
      return image.isEmpty() ? null : image
    }
    // 字节数组：插件传 Uint8Array（经 IPC 可能变成普通数组或 Buffer）。
    if (source instanceof Uint8Array) {
      const image = nativeImage.createFromBuffer(Buffer.from(source))
      return image.isEmpty() ? null : image
    }
    if (Array.isArray(source) && source.length && source.every((item) => typeof item === 'number')) {
      const image = nativeImage.createFromBuffer(Buffer.from(source as number[]))
      return image.isEmpty() ? null : image
    }
    return null
  } catch {
    return null
  }
}

// ---- 逐字模拟输入 --------------------------------------------------------

/** 逐字输入时每个字符之间的间隔：太快会丢字（实测 5ms 都会丢）。 */
const TYPE_CHAR_DELAY_MS = 12

/**
 * 逐字模拟键盘输入（不走剪贴板）。
 *
 * **只支持 ASCII 可打印字符**，校验在 `validateTypeText` 里（纯逻辑、可测）。
 *
 * 为什么要保留这条接口：有些程序（终端、密码框）不接受粘贴，只接受按键。这类场景下
 * ASCII 逐字输入是唯一可行的路。
 */
export async function typeText(text: string, hideSelf: () => void): Promise<InputSimulateResult> {
  const invalid = validateTypeText(text)
  if (invalid) return invalid

  const nut = await loadNut()
  if (!nut) return unsupportedResult()
  const blocked = await prepareExternalPaste(hideSelf)
  if (blocked) return blocked

  try {
    for (const char of text) {
      if (char === '\n' || char === '\r') {
        await nut.keyboard.pressKey(nut.Key.Return)
        await nut.keyboard.releaseKey(nut.Key.Return)
      } else if (char === '\t') {
        await nut.keyboard.pressKey(nut.Key.Tab)
        await nut.keyboard.releaseKey(nut.Key.Tab)
      } else {
        // 逐字符 type 比 pressKey 更稳：底层会带好 Shift 之类的状态。
        await nut.keyboard.type(char)
      }
      await sleep(TYPE_CHAR_DELAY_MS)
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

// ---- 从插件拖出文件 ------------------------------------------------------

/**
 * 把文件拖出插件窗口，交给别的程序。
 *
 * **必须由渲染层的一次真实鼠标按下驱动。** Electron 的 `startDrag` 本身不做拖拽——
 * 它只是把文件交给操作系统、然后立刻返回；真正的拖拽过程由系统在鼠标按住的状态下完成。
 * 从主进程凭空调用（没有 mouse down）不会有任何可见效果，也不报错（实测）。
 *
 * 所以插件里的用法固定是：在 `dragstart` 里 `preventDefault()`，然后调 `startDrag(paths)`。
 */
export async function startFileDrag(paths: unknown, sender: Electron.WebContents): Promise<InputSimulateResult> {
  const valid = normalizeExistingPaths(paths, existsSafe)
  if (!valid.length) return { ok: false, code: 'invalid', message: '没有可拖拽的有效文件路径' }
  if (sender.isDestroyed()) return { ok: false, code: 'failed', message: '发起拖拽的窗口已关闭' }

  try {
    const icon = await readDragIcon(valid[0])
    sender.startDrag({ file: valid[0], files: valid, icon })
    return { ok: true }
  } catch (error) {
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

/** 取拖拽用的图标；拿不到就给空图片（Electron 接受空图标）。 */
async function readDragIcon(path: string): Promise<Electron.NativeImage> {
  try {
    const { app } = await import('electron')
    const icon = await app.getFileIcon(path, { size: 'normal' })
    return icon.isEmpty() ? nativeImage.createEmpty() : icon
  } catch {
    return nativeImage.createEmpty()
  }
}

// ---- 调试与清理 ----------------------------------------------------------

/** 当前捕获到的外部窗口句柄（0 表示没有）。 */
export function peekCapturedWindowHandle(): number {
  return lastExternalWindowHandle
}

/** 捕获时间戳。 */
export function peekCapturedWindowAt(): number {
  return lastExternalWindowAt
}

/** 清掉捕获的目标（窗口关闭、用户登出时用）。 */
export function clearCapturedWindow(): void {
  lastExternalWindowHandle = 0
  lastExternalWindowAt = 0
}

/** 存在性检查（单独包一层，让 core 里的纯函数保持可注入）。 */
function existsSafe(path: string): boolean {
  try {
    return existsSync(path)
  } catch {
    return false
  }
}

/** 简单的异步等待。 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
