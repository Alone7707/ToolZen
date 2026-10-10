/**
 * 排查用的受控日志：只有 `TOOLZEN_PORTAL_DEBUG=1` 时才输出。
 *
 * 这条路径的失败是「静默」的——注册返回 true、D-Bus 上看调用也成功、可用户按下去毫无反应。
 * 出问题时（比如实测里 `Activated` 明明投递到了本进程、窗口却没动）没有留痕就只能靠猜，
 * 所以留一个开关：平时零开销，排查时一行环境变量就能看到完整时序。
 */
function portalDebug(message: string): void {
  if (process.env.TOOLZEN_PORTAL_DEBUG !== '1') return
  console.error(`[portal-shortcut] ${message}`)
}

/**
 * GTK 修饰键名 → portal 修饰键名。
 *
 * GNOME 回的 `trigger_description` 是**本地化文本里嵌 GTK 写法**（中文环境下形如
 * 「按 \<Control\>\<Alt\>space」），要拿它跟我们请求的 portal 写法比对，必须先归一。
 */
const gtkModifierNames: Record<string, string> = {
  control: 'CTRL',
  ctrl: 'CTRL',
  alt: 'ALT',
  shift: 'SHIFT',
  super: 'LOGO',
  meta: 'LOGO',
  hyper: 'LOGO'
}

/**
 * 把 GNOME 的 `trigger_description` 归一成 portal 写法（转不出来返回空串）。
 *
 * 做法：从第一个 `<` 开始，把开头的 `<Modifier>` 逐个吃掉，剩下的就是键名。
 * 例：「按 \<Control\>\<Alt\>space」→ `CTRL+ALT+space`。
 */
export function portalTriggerFromGtk(text: string): string {
  const start = text.indexOf('<')
  if (start < 0) return ''
  let rest = text.slice(start)
  const modifiers: string[] = []
  while (rest.startsWith('<')) {
    const end = rest.indexOf('>')
    if (end < 0) return ''
    const mapped = gtkModifierNames[rest.slice(1, end).toLowerCase()]
    if (!mapped) return ''
    if (!modifiers.includes(mapped)) modifiers.push(mapped)
    rest = rest.slice(end + 1)
  }
  if (!rest || modifiers.length === 0) return ''
  return [...modifiers, rest].join('+')
}

/** portal 修饰键名 → GTK 写法（写 dconf 时要用）。 */
const gtkModifierNamesReverse: Record<string, string> = {
  CTRL: 'Control',
  ALT: 'Alt',
  SHIFT: 'Shift',
  LOGO: 'Super'
}

/**
 * 把 portal 写法转成 GTK 写法（写 dconf 用），转不出来返回空串。
 * 例：`CTRL+ALT+j` → `<Control><Alt>j`。
 */
export function portalTriggerToGtk(trigger: string): string {
  const parts = trigger.split('+').filter((part) => part.length > 0)
  if (parts.length < 2) return ''
  const key = parts[parts.length - 1]
  const modifiers = parts.slice(0, -1)
  const gtk: string[] = []
  for (const modifier of modifiers) {
    const name = gtkModifierNamesReverse[modifier]
    if (!name) return ''
    gtk.push(`<${name}>`)
  }
  return gtk.join('') + key
}

/** 拆一层 D-Bus `Variant`；不是 Variant 就原样返回。 */
function unwrapVariant(value: unknown): unknown {
  if (value && typeof value === 'object' && 'signature' in value && 'value' in value) {
    return (value as { value: unknown }).value
  }
  return value
}

/**
 * 从 `BindShortcuts` 的返回里取出**实际生效**的键（portal 写法）。
 *
 * 结构是嵌套的：`results.shortcuts` 是 Variant，里面是 `[id, {trigger_description: Variant}]`。
 * 必须读它——因为 GNOME 会忽略我们的 `preferred_trigger` 而沿用旧值，
 * 只看「调用成功」会以为改键成功了（实测就是这么静默失败的）。
 */
function readBoundTrigger(results: Record<string, unknown> | undefined): string {
  if (!results) return ''
  const shortcuts = unwrapVariant(results.shortcuts)
  if (!Array.isArray(shortcuts) || shortcuts.length === 0) return ''
  const entry = shortcuts[0]
  if (!Array.isArray(entry)) return ''
  const dict = unwrapVariant(entry[1])
  if (!dict || typeof dict !== 'object') return ''
  const description = unwrapVariant((dict as Record<string, unknown>).trigger_description)
  return typeof description === 'string' ? portalTriggerFromGtk(description) : ''
}

/**
 * 从 portal 回的 `a{sv}` 结果里取一个字符串。
 *
 * portal 的结果字典值是 `Variant`（`{signature, value}`），dbus-next 默认不自动拆包，
 * 所以裸字符串与 Variant 两种形态都要认（不同调用路径回来的形态不一致）。
 */
function readVariantString(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'value' in value) {
    const inner = (value as { value: unknown }).value
    return typeof inner === 'string' ? inner : ''
  }
  return ''
}

/**
 * Linux 上用 xdg-desktop-portal 的 `GlobalShortcuts` 注册全局快捷键。
 *
 * **为什么不能只用 Electron 的 `globalShortcut`。**
 *
 * 在 Wayland 会话里，这个应用必须带 `--ozone-platform=x11` 重启（否则悬浮球不置顶、拖不动，
 * 见 `resolveOzoneRelaunch`）。可一旦落到 X11 后端，Electron 的 `globalShortcut` 就走 X11 的
 * `XGrabKey`：**它只在该 X11 连接里有窗口持有焦点时才能收到按键**。
 * 而本应用恰恰是「主窗体 `show:false` 隐藏 + 悬浮球 `focusable:false`」——
 * 于是没有任何窗口持焦，快捷键**整体失灵**：`globalShortcut.isRegistered()` 照样返回 `true`，
 * 用户按下去却毫无反应。实测（Ubuntu 26.04 / GNOME 50 / mutter）：
 *   - 焦点在别的 X11 应用上 → 快捷键生效；
 *   - 焦点在 GNOME 桌面或原生 Wayland 应用上（`_NET_ACTIVE_WINDOW` 是 GNOME Shell）→ 按键进不来；
 *   - 窗体可见时按得动（那会儿它自己持焦），隐藏后就再也呼不出来。
 * 这正是用户报的「按不出来，但呼出之后快捷键可以隐藏窗体」。
 *
 * **portal 这条路为什么可行。**
 *
 * `org.freedesktop.portal.GlobalShortcuts` 由合成器（GNOME Shell）实现，注册的是 compositor 级
 * 快捷键，**与 X11 焦点无关**。关键点是必须**从应用自己的进程里**发起调用：portal 靠调用方的
 * D-Bus 身份反查 app-id，裸 node 进程会被回 `org.freedesktop.portal.Error.NotAllowed: An app id is required`。
 * 实测在 `--ozone-platform=x11` 下从主进程内调用：
 *   `CreateSession` → `code 0`（4ms）
 *   `BindShortcuts`  → `code 0`（137ms，**不弹授权框**）
 *   之后注入真实按键 → 收到 `Activated` 信号（此时主窗体是隐藏的、`_NET_ACTIVE_WINDOW` 是 GNOME Shell）
 *
 * **为什么不直接用 Electron 内置的 portal 支持。**
 *
 * Electron 43.4.1 只在 **Wayland 后端**下走 portal；x11 后端下加
 * `--enable-features=GlobalShortcutsPortal` 也无效（实测 D-Bus 上 `GlobalShortcuts` 调用数为 0）。
 * 而应用为了悬浮球必须待在 x11 后端，所以只能在应用自己这边接一份。
 */
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'
import type { Message, MessageBus } from 'dbus-next'

/**
 * dbus-next 的官方类型没写全我们实际用到的那几个成员：
 *   - `name`：连接拿到唯一名后才会有值（运行时在 `bus.js` 里赋值，类型里漏了）；
 *   - `_addMatch` / `_removeMatch`：底层匹配规则接口，带引用计数（类型里也没有 `addMatch`/`removeMatch`,
 *     那两个是别的绑定库的叫法，dbus-next 只有下划线版本）。
 * 这里按运行时的真实行为补一份结构类型，避免用 `as any` 把整个对象变成不设防。
 */
type PortalBus = MessageBus & {
  name: string | null
  _addMatch(rule: string): Promise<void>
  _removeMatch(rule: string): Promise<void>
}

/** 前端 portal 的固定目的地与对象路径。 */
const PORTAL_DESTINATION = 'org.freedesktop.portal.Desktop'
const PORTAL_PATH = '/org/freedesktop/portal/desktop'
/** 全局快捷键接口。 */
const PORTAL_GLOBAL_SHORTCUTS = 'org.freedesktop.portal.GlobalShortcuts'
/** 异步请求接口：portal 用它回 `Response` 信号。 */
const PORTAL_REQUEST = 'org.freedesktop.portal.Request'

/**
 * Electron 修饰键写法 → portal（XDG 快捷键语法）的修饰键名。
 *
 * portal 只认这几个词，且**大小写敏感**（实测 `CTRL+ALT+k` 被接受，
 * 回读的 `trigger_description` 是「按 \<Control\>\<Alt\>k」）。
 * `Super`/`Meta`/`Command` 都并到 `LOGO`（portal 沿用了 X11 的 logo 键叫法）。
 */
const portalModifierNames: Record<string, string> = {
  commandorcontrol: 'CTRL',
  cmdorctrl: 'CTRL',
  control: 'CTRL',
  ctrl: 'CTRL',
  alt: 'ALT',
  option: 'ALT',
  altgr: 'ALT',
  shift: 'SHIFT',
  super: 'LOGO',
  meta: 'LOGO',
  command: 'LOGO',
  cmd: 'LOGO'
}

/**
 * Electron 键名 → 键位名（X11 keysym 名）。
 *
 * 字母/数字照抄（字母要小写），其余靠这张表换成 keysym 的写法。
 * 表里没有的键一律返回 null——**宁可退回落 `globalShortcut`，也不要送一个 portal 解析不了的串**，
 * 那样 `BindShortcuts` 会静默绑到别的东西上或者直接失败。
 */
const portalKeyNames: Record<string, string> = {
  space: 'space',
  enter: 'Return',
  return: 'Return',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'BackSpace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'Page_Up',
  pagedown: 'Page_Down',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  minus: 'minus',
  equal: 'equal',
  comma: 'comma',
  period: 'period',
  slash: 'slash',
  backslash: 'backslash',
  semicolon: 'semicolon',
  quote: 'apostrophe',
  bracketleft: 'bracketleft',
  bracketright: 'bracketright',
  grave: 'grave',
  '-': 'minus',
  '=': 'equal',
  ',': 'comma',
  '.': 'period',
  '/': 'slash',
  '\\': 'backslash',
  ';': 'semicolon',
  "'": 'apostrophe',
  '[': 'bracketleft',
  ']': 'bracketright',
  '`': 'grave'
}

/**
 * 把 Electron 加速键转成 portal 认识的重启串；转不出来返回 null。
 *
 * 纯函数，便于烟测直接验。保留原来的修饰键顺序，只做名字替换与键名归一。
 */
export function toPortalTrigger(accelerator: string): string | null {
  const parts = accelerator
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  if (parts.length < 2) return null
  const modifiers: string[] = []
  const keys: string[] = []
  for (const part of parts) {
    const modifier = portalModifierNames[part.toLowerCase()]
    if (modifier) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier)
      continue
    }
    const lower = part.toLowerCase()
    // 字母与数字直接落到 keysym 名。
    if (/^[a-z]$/.test(lower)) {
      keys.push(lower)
      continue
    }
    if (/^[0-9]$/.test(lower)) {
      keys.push(lower)
      continue
    }
    if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) {
      keys.push(lower.toUpperCase())
      continue
    }
    const named = portalKeyNames[lower]
    if (!named) return null
    keys.push(named)
  }
  // 必须恰好一个非修饰键，否则 portal 的语法表达不出来。
  if (keys.length !== 1 || modifiers.length === 0) return null
  return [...modifiers, keys[0]].join('+')
}

/**
 * 判断两个 portal 写法是不是**同一个组合键**。
 *
 * 不能直接比字符串：GNOME 会按自己的顺序回 `trigger_description`，与请求时的书写顺序无关。
 * 实测请求 `ALT+SHIFT+space`，它回的是 `SHIFT+ALT+space`——**同一个键**，
 * 但字面比较会判成不一致，于是每次改带多个修饰键的快捷键都会走一遍无谓的重建，
 * 最后还以「重绑后 GNOME 仍给 SHIFT+ALT+space」把用户的设置回滚掉（明明已经绑上了）。
 * 所以按「修饰键集合（顺序无关）+ 主键」比。
 */
export function isSamePortalTrigger(a: string, b: string): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const split = (trigger: string): { modifiers: string[]; key: string } => {
    const parts = trigger.split('+').filter((part) => part.length > 0)
    return { modifiers: parts.slice(0, -1).slice().sort(), key: parts[parts.length - 1] ?? '' }
  }
  const left = split(a)
  const right = split(b)
  if (left.key !== right.key) return false
  return left.modifiers.length === right.modifiers.length && left.modifiers.every((modifier, index) => modifier === right.modifiers[index])
}

/**
 * 判断这次运行要不要由本模块接管全局快捷键。
 *
 * 只在这个窄条件下接管：**Linux + Wayland 会话 + x11 后端（即 XWayland）**。理由：
 *   - 真正的 X11 会话里 `XGrabKey` 本来就是好的（桌面本身也是 X11 客户端，焦点永远有主），
 *     没必要绕 portal，保持原行为；
 *   - 原生 Wayland 后端下 Electron 自己已经走 portal（与焦点无关），再绑一份会撞键位；
 *   - 其它平台没有 portal。
 * 恰好 `resolveOzoneRelaunch` 只会在 Wayland 会话里追加 `--ozone-platform=x11`，
 * 所以这个组合正是「悬浮球修复已在生效、但 focus 依赖把快捷键打死」的那一种运行环境。
 */
export function shouldUsePortalShortcut(options: {
  platform: string
  ozonePlatform: string
  waylandSession: boolean
}): boolean {
  if (options.platform !== 'linux') return false
  if (!options.waylandSession) return false
  return options.ozonePlatform.trim().toLowerCase() === 'x11'
}

/**
 * 一个 portal 快捷键绑定会话：建会话 → 绑快捷键 → 听 `Activated`。
 *
 * 设计上刻意「一个实例只维持一个会话」：应用重注册快捷键时走的是
 * `globalShortcut.unregisterAll()` + 重新 `register`，而 portal 会话是长连接，
 * 反复建会话会在 GNOME 那边堆一堆孤儿会话。所以这里在**同一个会话内**重复 `BindShortcuts`。
 */
export class PortalShortcutBinding {
  private bus: PortalBus | null = null
  private sessionHandle = ''
  /** 当前会话是否可用（建会话成功过）。 */
  private ready = false
  /** 正在进行的注册，用于串行化并发调用。 */
  private pending: Promise<boolean> | null = null
  /**
   * 最近一次失败的原因，供排查用。
   *
   * 这条路径的失败**必须留痕**：它整体包在 try/catch 里以便回落 `globalShortcut`，
   * 一旦异常被吞掉，外面只会看到「快捷键没变好」，完全看不出是哪一步断的
   * （本次就因此白跑了好几轮：`CreateSession` 在 D-Bus 上明明是成功的）。
   */
  private lastFailure = ''
  /**
   * GNOME 上**实际生效**的键（portal 写法）。
   *
   * 必须和请求的键分开记：GNOME 会按 `(app-id, 快捷键 id)` 记住「用户的选择」，
   * 并**忽略我们新请求的 `preferred_trigger`**。不比对这两者的话，
   * 「调用返回成功」会被当成「改键成功」，实际用户按新键毫无反应、旧键照旧。
   */
  private lastBoundTrigger = ''
  /**
   * **当前这个会话**上已经绑好的键（portal 写法）。
   *
   * 与 `lastBoundTrigger` 的区别：那个是「GNOME 最后一次回给我们的值」，用于比对是否改键成功；
   * 这个是「这个会话确实绑上了哪个键」的事实，用于判断能否直接复用会话。
   * `reset()` 会把它清空——会话都没了，绑定自然也就不在了。
   */
  private boundTrigger = ''
  /** 当前绑定的加速键与回调，供重连后重绑。 */
  private accelerator = ''
  private handler: (() => void) | null = null
  private messageListener: ((message: Message) => void) | null = null

  /**
   * 绑定快捷键；返回是否**已经由 portal 绑上**。
   *
   * 返回 false 时调用方应当退回落 `globalShortcut`（保持原有行为，最差也只是回到
   * 「焦点在 X11 应用上才生效」，而不是彻底没有快捷键）。
   */
  async register(accelerator: string, handler: () => void): Promise<boolean> {
    const trigger = toPortalTrigger(accelerator)
    portalDebug(`register("${accelerator}") -> trigger=${JSON.stringify(trigger)}`)
    if (!trigger) return false
    this.accelerator = trigger
    this.handler = handler
    /*
     * 串行化：注册流程是「连会话 + 绑键」，并发进来只会互相踩。
     * 注意不能把失败吞掉后把 pending 清成 null 就返回——那样两个并发调用会各自建一个会话。
     */
    const previous = this.pending ?? Promise.resolve(true)
    const current = previous.then(
      () => this.registerOnce(trigger),
      () => this.registerOnce(trigger)
    )
    this.pending = current
    const result = await current
    if (this.pending === current) this.pending = null
    return result
  }

  /** 真正执行一次注册（已串行化）。 */
  private async registerOnce(trigger: string): Promise<boolean> {
    /*
     * 已经是当前这个键、会话也在，就直接认账。
     *
     * 每次保存设置（哪怕只是拖了下透明度）都会重跑一遍注册，而下面的自愈会**无条件重建会话**——
     * 不拦一下的话，改个无关设置也会把会话拆了重建、再让 GNOME 写一次 dconf，
     * 白白多出几百毫秒的空窗期。只在键真的变了、或会话已经不可用时才走重建。
     *
     * 比的是 `boundTrigger` 而不是 `accelerator`：后者在 `register()` 里**进这个方法之前**
     * 就已经被赋成新值了，拿它比会永远相等、把真正的重绑整个短路掉（改键「成功」但 dconf 纹丝不动）。
     */
    if (this.ready && this.boundTrigger === trigger) return true
    try {
      if (!this.ready) {
        const connected = await this.connect()
        if (!connected) {
          this.lastFailure = this.lastFailure || '建会话失败'
          return false
        }
      }
      /*
       * 绑定要能扛住两种「没绑成功」，它们的解法是同一个：
       *
       *   1. `bind` 抛错或返回 false。最典型的是**在同一个会话上第二次 `BindShortcuts`**——
       *      GNOME 的 portal 一个 session 只允许绑一次，第二次会被直接拒绝
       *      （xdg-desktop-portal-gnome 日志：`Session already has bound shortcuts`）。
       *      而「应用内改键」走的正是这条路：启动时建的那个会话早就绑过了，
       *      于是旧键照旧生效、新键从未绑上。
       *   2. `bind` 成功但 GNOME 给的键不是我们要的——它把已绑的键当成「用户的选择」
       *      存在 dconf 里（`/org/gnome/settings-daemon/global-shortcuts/<app-id>/`），
       *      同一个 id 再请求新键会被静默忽略。
       *
       * 自愈做法：把目标键写进 dconf、丢掉旧会话（`reset` 断开会话，GNOME 随之释放旧绑定）、
       * 重连后重绑。纯 portal 的「先解绑（空列表）再绑」无效（空列表返回 code 2，dconf 纹丝不动），
       * 所以必须先写 dconf；会话也必须重建，旧会话里还留着内存中的旧绑定。
       */
      let bound = false
      try {
        bound = await this.bind(trigger)
      } catch (error) {
        // 绑定抛错（portal 用 D-Bus ERROR 回绝时会走到这）也要留痕并继续走自愈，不能吞掉。
        this.lastFailure = error instanceof Error ? error.message : String(error)
        portalDebug(`绑定抛错：${this.lastFailure}`)
      }
      // GNOME 没回 trigger_description 时（`(没回)`）按「已绑上」处理，与旧行为一致。
      // 比较用 isSamePortalTrigger：GNOME 会重排修饰键顺序，字面比较会把同一个键判成不一致。
      const mismatch = this.lastBoundTrigger !== '' && !isSamePortalTrigger(this.lastBoundTrigger, trigger)
      if (bound && !mismatch) return true
      portalDebug(
        bound
          ? `GNOME 实际生效的是 ${this.lastBoundTrigger}，与期望的 ${trigger} 不一致，清旧值后重建会话重绑`
          : `绑定未成功（${this.lastFailure || '未知原因'}），清旧值后重建会话重绑`
      )
      this.reset()
      const written = this.writeStoredBinding(trigger)
      portalDebug(written ? `已把目标键 ${trigger} 写进 GNOME 记录` : '写 GNOME 记录失败（非 GNOME 环境？），继续尝试重绑')
      if (!(await this.connect())) {
        this.lastFailure = '清旧值后重建会话失败'
        return false
      }
      const rebound = await this.bind(trigger)
      if (!rebound) {
        this.lastFailure = this.lastFailure || '清旧值后重绑失败'
        return false
      }
      if (this.lastBoundTrigger !== '' && !isSamePortalTrigger(this.lastBoundTrigger, trigger)) {
        portalDebug(`重绑后仍未生效（实际 ${this.lastBoundTrigger}），放弃自愈`)
        this.lastFailure = `重绑后 GNOME 仍给 ${this.lastBoundTrigger}`
        return false
      }
      portalDebug(`改键已生效：${this.lastBoundTrigger || '(没回，按已绑上处理)'}`)
      return true
    } catch (error) {
      // 任何一步失败都整体作废，交给调用方回落，别让残留状态骗过下一次判断。
      this.lastFailure = error instanceof Error ? error.message : String(error)
      this.reset()
      return false
    }
  }

  /** 最近一次失败原因；空串表示没失败过。 */
  readLastFailure(): string {
    return this.lastFailure
  }

  /** 摘掉当前快捷键；会话保留，下次 register 在同一会话里重绑。 */
  async unregister(): Promise<void> {
    portalDebug('unregister：清空 handler 并摘掉 portal 绑定')
    this.handler = null
    this.accelerator = ''
    // 摘掉之后这个会话上就没有绑定了，复用判据跟着失效，下次注册必须重新绑。
    this.boundTrigger = ''
    if (!this.ready || !this.bus || !this.sessionHandle) return
    try {
      // 空 shortcuts 列表 = 摘掉该会话下所有已绑快捷键；不用等 Response（摘掉失败也不影响后续重绑）。
      await this.callMethod(PORTAL_GLOBAL_SHORTCUTS, 'BindShortcuts', 'oa(sa{sv})sa{sv}', [
        this.sessionHandle,
        [],
        '',
        {}
      ])
    } catch {
      // 摘不掉就把整个会话丢掉，避免占着键位不放。
      this.reset()
    }
  }

  /** 释放会话与总线连接（应用退出时调用）。 */
  dispose(): void {
    this.reset()
  }

  /** 清空全部状态并断开总线。 */
  private reset(): void {
    portalDebug('reset：丢弃会话与总线连接')
    this.ready = false
    this.sessionHandle = ''
    // 会话连同它上面的绑定一起没了，复用的判据必须跟着失效。
    this.boundTrigger = ''
    if (this.bus && this.messageListener) {
      this.bus.removeListener('message', this.messageListener)
    }
    this.messageListener = null
    try {
      this.bus?.disconnect()
    } catch {
      // 断开失败无所谓，进程退出时一并回收。
    }
    this.bus = null
  }

  /** 懒加载 dbus-next 并建会话。 */
  private async connect(): Promise<boolean> {
    // 懒加载：非 Linux / 用不上时不该为它付出启动开销；也避免打包环境里缺模块时直接炸在启动路径上。
    const dbus = await import('dbus-next')
    const bus = dbus.sessionBus() as PortalBus
    this.bus = bus
    // 总线断了就没法再收 Activated，标记成不可用让下次重建。
    bus.on('error', () => {
      this.ready = false
    })
    // 等拿到唯一名：portal 的请求对象路径里要嵌这个唯一名。
    for (let i = 0; i < 50 && !bus.name; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    // 先挂 Activated 监听：会话建好之后随时可能来按键。
    const listener = (message: Message): void => {
      if (message.interface !== PORTAL_GLOBAL_SHORTCUTS || message.member !== 'Activated') return
      portalDebug(`Activated 收到，handler ${this.handler ? '已挂' : '为空(不会切换窗口)'}`)
      this.handler?.()
    }
    this.messageListener = listener
    bus.on('message', listener)

    // 会话 token 由 request() 生成，这里只需要把 session_handle_token 带上。
    const result = await this.request(
      PORTAL_GLOBAL_SHORTCUTS,
      'CreateSession',
      'a{sv}',
      [],
      { session_handle_token: new dbus.Variant('s', `tzs${Date.now()}`) },
      'tzk'
    )
    if (!result) {
      this.lastFailure = 'CreateSession 等 Response 超时'
      return false
    }
    if (result.code !== 0) {
      this.lastFailure = `CreateSession 被拒 code=${result.code}`
      return false
    }
    /*
     * `session_handle` 回的是 D-Bus `Variant`（`{signature:'s', value:'/org/...'}`），**不是**裸字符串。
     * dbus-next 默认不拆 Variant，所以这里必须取 `.value`。
     * 踩过的坑：按 `typeof handle === 'string'` 判会一直为假 → 会话句柄丢掉 →
     * `BindShortcuts` 永远不执行，而 `CreateSession` 在 D-Bus 上看起来是成功的。
     */
    this.sessionHandle = readVariantString(result.results?.session_handle)
    if (!this.sessionHandle) {
      this.lastFailure = 'CreateSession 没回 session_handle: ' + JSON.stringify(result.results)
      return false
    }
    this.ready = true
    portalDebug(`建会话成功 session=${this.sessionHandle}`)
    return true
  }

  /** 在当前会话里绑定快捷键。 */
  private async bind(trigger: string): Promise<boolean> {
    if (!this.bus || !this.sessionHandle) return false
    const dbus = await import('dbus-next')
    const result = await this.request(
      PORTAL_GLOBAL_SHORTCUTS,
      'BindShortcuts',
      'oa(sa{sv})sa{sv}',
      [
        this.sessionHandle,
        [
          [
            'main',
            {
              description: new dbus.Variant('s', 'ToolZen 主窗体'),
              preferred_trigger: new dbus.Variant('s', trigger)
            }
          ]
        ],
        ''
      ],
      {},
      'tzb'
    )
    if (!result) {
      this.lastFailure = 'BindShortcuts 等 Response 超时'
      portalDebug('BindShortcuts 超时（GNOME 可能已经绑上，但我们没等到应答）')
      return false
    }
    if (result.code !== 0) {
      this.lastFailure = `BindShortcuts 被拒 code=${result.code}`
      /*
       * 这条必须留痕。GNOME 在「同一个会话重复绑」时回的就是 code 2，
       * 而它**不会**再发 `Response` 之外的信息；没有这行日志，
       * 排查时只能看到 `register(...)` 之后一片空白（实测就是这么被绕进去的）。
       */
      portalDebug(`BindShortcuts 被拒 code=${result.code}（code 2 常见于同一会话重复绑定：Session already has bound shortcuts）`)
      return false
    }
    this.lastFailure = ''
    this.lastBoundTrigger = readBoundTrigger(result.results)
    // 记下这个会话上绑的键：GNOME 没回 description 时按「就是请求的那个」算，
    // 与下面自愈里「(没回) 也当作绑上」的判定保持一致。
    this.boundTrigger = this.lastBoundTrigger || trigger
    portalDebug(`BindShortcuts 成功，GNOME 实际给的键=${this.lastBoundTrigger || '(没回)'}`)
    return true
  }

  /**
   * 订阅某个请求对象的 `Response` 信号，返回其 `(code, results)`。
   *
   * **同步挂监听，不许在 await 之后再挂。** 踩过的坑：这里原来是 `async`，先 `await addMatch()`
   * 再 `bus.on('message', ...)`，而 portal 回得极快（实测 `CreateSession` 只要 4ms），
   * 信号可能在监听挂上之前就到了 → 一路等到超时 → 会话句柄拿不到 →
   * `BindShortcuts` 永远不执行，而 D-Bus 上看 `CreateSession` 明明是成功的。
   * 所以这里做成同步函数：先挂监听，再让调用方去 `await addMatch`、发请求。
   */
  private expectResponse(requestPath: string, timeoutMs = 15000): Promise<{ code: number; results: Record<string, unknown> } | null> {
    const bus = this.bus
    if (!bus) return Promise.resolve(null)
    const rule = `type='signal',path='${requestPath}',interface='${PORTAL_REQUEST}',member='Response'`
    return new Promise((resolve) => {
      const finish = (value: { code: number; results: Record<string, unknown> } | null): void => {
        clearTimeout(timer)
        bus.removeListener('message', onMessage)
        void this.removeMatch(rule)
        resolve(value)
      }
      const timer = setTimeout(() => finish(null), timeoutMs)
      const onMessage = (message: Message): void => {
        if (message.path !== requestPath || message.member !== 'Response') return
        const body = message.body ?? []
        const code = typeof body[0] === 'number' ? body[0] : 2
        const results = (body[1] ?? {}) as Record<string, unknown>
        finish({ code, results })
      }
      // 关键：同步挂上，不能等到 await 之后。
      bus.on('message', onMessage)
    })
  }

  /**
   * 发一个 portal 请求并等它的 `Response`。
   *
   * 三步的顺序是有讲究的，错一步就会出现「调用成功但拿不到结果」：
   *   1. **先同步挂监听**（portal 回得太快，晚一步就漏信号）；
   *   2. 再 `AddMatch` 让总线把该请求路径的信号投给我们（必须在发请求之前生效）；
   *   3. 最后才发请求。
   */
  private async request(
    iface: string,
    member: string,
    signature: string,
    args: unknown[],
    options: Record<string, unknown>,
    tokenPrefix: string
  ): Promise<{ code: number; results: Record<string, unknown> } | null> {
    const bus = this.bus
    if (!bus) return null
    const sender = String(bus.name || '')
      .replace(/^:/, '')
      .replace(/\./g, '_')
    if (!sender) return null
    const token = `${tokenPrefix}${Date.now()}`
    const requestPath = `/org/freedesktop/portal/desktop/request/${sender}/${token}`
    // 1) 同步挂监听。
    const response = this.expectResponse(requestPath)
    // 2) 先把匹配规则登记到总线，否则门户发的信号不会投给我们。
    const rule = `type='signal',path='${requestPath}',interface='${PORTAL_REQUEST}',member='Response'`
    await this.addMatch(rule)
    /*
     * 3) 发请求。选项字典永远是**最后一个实参**，`handle_token` 追加在它里面，
     * 且要与请求路径末尾的 token 一致——portal 靠它决定 `Response` 发到哪个请求对象。
     *
     * 踩过的坑：这里原来是把 `handle_token` 并进「body 的最后一项」，
     * 对 `CreateSession`（唯一实参就是选项字典）恰好成立，
     * 但 `BindShortcuts` 的最后一项是 `parent_window` 字符串（`''`），
     * 于是选项字典被整个丢掉 → 实参个数对不上签名
     * （`Expected 4 body elements for signature 'oa(sa{sv})sa{sv}' (got 3)`）→
     * `BindShortcuts` 从来没发出去过，而 `CreateSession` 在 D-Bus 上看起来完全正常。
     */
    const dbus = await import('dbus-next')
    const payload = [...args, { ...options, handle_token: new dbus.Variant('s', token) }]
    await this.callMethod(iface, member, signature, payload)
    return response
  }

  /**
   * 推导 portal 用的 app-id（GNOME 的 dconf 路径也用它）。
   *
   * 宿主应用（非 flatpak/snap）的 app-id 就是可执行文件名（小写）——实测
   * `/opt/ToolZen/toolzen` 与 `release/linux-unpacked/toolzen` 都被解析成 `toolzen`。
   * 开发态的 `electron` 没有对应 .desktop，portal 本来也用不了，直接返回空让调用方跳过。
   */
  private resolveAppId(): string {
    const name = basename(process.execPath).toLowerCase()
    if (!name || name === 'electron' || name === 'node') return ''
    return name
  }

  /**
   * 把期望的键**直接写进 GNOME 的 dconf 记录**。
   *
   * 为什么不走 portal 改绑：GNOME 把已绑的键当成「用户的选择」，同一个 id 再请求新键会被忽略，
   * 只有它记录里没有值、或值与请求一致时才会采纳。而「先清空再重新绑」会触发一次
   * **授权对话框**（实测等不到应答就超时，还会把用户原有的键一起弄丢）。
   * 直接写入我们的目标值，则「dconf 里的值 == 我们请求的值」，GNOME 无歧义，
   * 也**不会**要求重新授权——实测写完后 GNOME 报回的正是该值。
   *
   * 注意只写 dconf 还不够：GNOME 守护进程内存里仍是旧绑定，必须配合重建会话（见 registerOnce）。
   *
   * 这条记录本来就是本应用自己的（app-id 隔离），改自己的快捷键用它是正当的。
   */
  private writeStoredBinding(trigger: string): boolean {
    const appId = this.resolveAppId()
    if (!appId) return false
    const gtk = portalTriggerToGtk(trigger)
    if (!gtk) return false
    const value = `[('main', {'shortcuts': <['${gtk}']>, 'description': <'ToolZen 主窗体'>})]`
    try {
      execFileSync('dconf', ['write', `/org/gnome/settings-daemon/global-shortcuts/${appId}/shortcuts`, value], {
        timeout: 3000,
        stdio: 'ignore'
      })
      return true
    } catch {
      return false
    }
  }

  /**
   * 清掉 GNOME 为这个 app-id 存的全局快捷键。
   *
   * 这是让「应用内改键」真正生效的唯一办法（见 registerOnce 里那段注释）。
   * 用 `dconf` CLI 而不是直连 `ca.desrt.dconf`：后者要手工序列化 GVariant，风险更大；
   * `dconf` 是 GNOME 必备组件，开销也就几十毫秒，且只在改键时走一次。
   * 非 GNOME 环境下这条命令不存在，失败即忽略（那边也没有这个「记住旧值」的行为）。
   */
  private clearStoredBinding(): boolean {
    const appId = this.resolveAppId()
    if (!appId) return false
    try {
      execFileSync('dconf', ['reset', '-f', `/org/gnome/settings-daemon/global-shortcuts/${appId}/`], {
        timeout: 3000,
        stdio: 'ignore'
      })
      return true
    } catch {
      return false
    }
  }

  /** 加 D-Bus 匹配规则（dbus-next 只有带下划线的底层版本）。 */
  private async addMatch(rule: string): Promise<void> {
    if (!this.bus) return
    await this.bus._addMatch(rule)
  }

  /** 移除 D-Bus 匹配规则。 */
  private async removeMatch(rule: string): Promise<void> {
    if (!this.bus) return
    try {
      await this.bus._removeMatch(rule)
    } catch {
      // 规则已经不存在等情况，忽略即可。
    }
  }

  /**
   * 发一个 portal 方法调用。
   *
   * 刻意用低层 `Message` 而不是 `getProxyObject().getInterface()`：
   * portal 的 introspection 里带着 `@org.qtproject.QtDBus.QtTypeName.*` 注解，
   * dbus-next 解析不了，会报 `interface not found in proxy object`
   * （实测就是被这条卡住的）。低层调用不看 introspection，稳定。
   */
  private async callMethod(iface: string, member: string, signature: string, body: unknown[]): Promise<void> {
    const bus = this.bus
    if (!bus) throw new Error('portal 总线未连接')
    const dbus = await import('dbus-next')
    const reply = await bus.call(
      new dbus.Message({
        destination: PORTAL_DESTINATION,
        path: PORTAL_PATH,
        interface: iface,
        member,
        signature,
        body
      })
    )
    // call() 在收到 DISCONNECT 之类的情况下会回 null。
    if (!reply) throw new Error('portal 没有返回应答')
    if (reply.type === dbus.MessageType.ERROR) {
      throw new Error(`${reply.errorName ?? 'portal 错误'}: ${String(reply.body?.[0] ?? '')}`)
    }
  }
}
