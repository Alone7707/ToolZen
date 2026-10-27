/**
 * 输入模拟的**纯逻辑**部分：按键名映射与参数收窄。
 *
 * ## 为什么单独一个文件
 *
 * 这里一行 `require('electron')` 都没有。理由与 `portScan.ts` 完全一样：这个模块最容易出错
 * 的地方是**收窄**——插件传来的东西可能是任何形状，而收窄错了的后果是往用户窗口里敲进
 * 意料之外的字符。那正是需要单独测的地方，而那部分应该是能被烟测直接 import 的纯函数。
 *
 * 真正碰操作系统输入设备（nut-js）、碰剪贴板、碰窗口焦点的部分在 `inputSimulateHost.ts`。
 *
 * ## 为什么收窄要这么严
 *
 * 这是整个插件 API 面里唯一能操作操作系统输入设备的能力。宽容一点的代价不是「少一个功能」，
 * 而是**用户看见自己的文档里凭空多出几个字符、鼠标自己动了一下**。所以：
 *
 * - 不认识的键名直接拒，绝不猜一个「大概对」的键；
 * - 半个坐标（只给 x）直接拒，不搞「x 用给的、y 用当前的」这种更难排查的行为；
 * - 非 ASCII 的逐字输入直接拒，而不是「尽力打出一部分」——半截内容比不打更糟。
 */

/** 一次输入模拟的结果。 */
export type InputSimulateResult = {
  /** 是否真的执行了。false 时 `code` 说明原因。 */
  ok: boolean
  /**
   * 失败原因码：
   * - `invalid`：参数不合法；
   * - `unsupported`：当前平台 / 运行时不可用（原生模块加载失败等）；
   * - `no-target`：没有可交还焦点的目标窗口（用户没在别的程序里操作过）；
   * - `no-focus`：交还焦点失败（目标已关闭、被前台锁拒绝），为了不盲打而中止；
   * - `failed`：执行过程中出错。
   */
  code?: 'invalid' | 'unsupported' | 'no-target' | 'no-focus' | 'failed'
  /** 给插件作者看的一句话。 */
  message?: string
}

/** 鼠标动作。 */
export type MouseAction = 'click' | 'double-click' | 'right-click'

/**
 * 插件侧的按键名 → nut-js 的 `Key` 枚举名。
 *
 * 为什么不用 nut-js 自己的名字（`LeftControl` / `Return` / `Num1`）：uTools 的
 * `simulateKeyboardTap` 用的是小写短名（`enter` / `ctrl` / `v`），插件作者已经习惯了那一套；
 * 我们直接沿用，学习成本是零。
 */
export const KEY_ALIASES: Readonly<Record<string, string>> = {
  // 修饰键
  ctrl: 'LeftControl',
  control: 'LeftControl',
  shift: 'LeftShift',
  alt: 'LeftAlt',
  option: 'LeftAlt',
  command: 'LeftSuper',
  cmd: 'LeftSuper',
  meta: 'LeftSuper',
  win: 'LeftSuper',
  super: 'LeftSuper',
  // 编辑与导航
  enter: 'Return',
  return: 'Return',
  tab: 'Tab',
  space: 'Space',
  esc: 'Escape',
  escape: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  // 方向键
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  // 符号
  '-': 'Minus',
  '=': 'Equal',
  '[': 'LeftBracket',
  ']': 'RightBracket',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '`': 'Grave',
  // 功能键
  ...Object.fromEntries(Array.from({ length: 24 }, (_, index) => [`f${String(index + 1)}`, `F${String(index + 1)}`])),
  // 小键盘
  numpad0: 'NumPad0',
  numpad1: 'NumPad1',
  numpad2: 'NumPad2',
  numpad3: 'NumPad3',
  numpad4: 'NumPad4',
  numpad5: 'NumPad5',
  numpad6: 'NumPad6',
  numpad7: 'NumPad7',
  numpad8: 'NumPad8',
  numpad9: 'NumPad9',
  // 其它
  capslock: 'CapsLock',
  numlock: 'NumLock',
  scrolllock: 'ScrollLock',
  pause: 'Pause',
  printscreen: 'Print',
  menu: 'Menu'
}

/**
 * 把插件传来的按键名解析成 nut-js 的 `Key` 枚举名；不认识就回 null。
 *
 * 返回的是**名字**而不是数值：数值要由调用方从 nut-js 的 `Key` 里取，这样这个函数
 * 就不依赖原生模块，能被烟测直接跑。
 */
export function resolveKeyName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  if (!name) return null
  const alias = KEY_ALIASES[name.toLowerCase()]
  if (alias) return alias
  // 单个字符：字母与数字直接对应 nut-js 的键名（Key.A / Key.Num1）。
  if (name.length === 1) {
    const upper = name.toUpperCase()
    if (/^[A-Z]$/u.test(upper)) return upper
    if (/^[0-9]$/u.test(upper)) return `Num${upper}`
  }
  return null
}

/**
 * 收窄修饰键列表；返回 null 表示有无法识别的修饰键。
 *
 * **一项不认识就整次作废**，不是「跳过坏的那个」。半个组合键比不按更糟：用户以为按了
 * Ctrl+V，实际只按了 V，一个 `v` 就敲进了他的文档。
 */
export function resolveModifierNames(raw: unknown): string[] | null {
  if (raw == null) return []
  const list = Array.isArray(raw) ? raw : [raw]
  const names: string[] = []
  for (const item of list) {
    const name = resolveKeyName(item)
    if (!name) return null
    names.push(name)
  }
  return names
}

/** 收窄坐标：只接受有限数字，返回取整后的整数。 */
export function normalizePoint(x: unknown, y: unknown): { x: number; y: number } | null {
  // 只接受真正的数字类型：字符串 `'100'` 看起来无害，但它是从插件传来的，
  // 而 `Number('')`、`Number([])` 都能悄悄变成 0——坐标上的宽容转换等于把写错的调用
  // 变成「鼠标飞到屏幕左上角点了一下」。
  if (typeof x !== 'number' || typeof y !== 'number') return null
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x: Math.round(x), y: Math.round(y) }
}

/** 逐字输入的长度上限：模拟按键是逐字符的，几千字会占用用户机器好几秒。 */
export const MAX_TYPE_LENGTH = 500

/**
 * 校验逐字输入的内容；通过回 null，不通过回带原因的失败结果。
 *
 * **只支持 ASCII 可打印字符**（外加换行与制表符）。中文、Emoji 没有对应的物理键，底层
 * 打不出来（实测全空）；输入法还会截走字符键，把 `z` 变成 `z'`、`1` 变成「啊」。
 * 所以检测到非 ASCII 直接拒，让插件改用粘贴——那条路对 Unicode 完全可靠。
 */
export function validateTypeText(text: string): InputSimulateResult | null {
  if (!text) return { ok: false, code: 'invalid', message: '要输入的文本为空' }
  if (text.length > MAX_TYPE_LENGTH) {
    return { ok: false, code: 'invalid', message: `逐字输入最多 ${String(MAX_TYPE_LENGTH)} 个字符，更长的内容请用 pasteText` }
  }
  for (const char of text) {
    const code = char.codePointAt(0)!
    if (char === '\n' || char === '\r' || char === '\t') continue
    if (code < 0x20 || code > 0x7e) {
      return {
        ok: false,
        code: 'invalid',
        message: '逐字输入只支持 ASCII 可打印字符（中文、Emoji 请改用 pasteText）'
      }
    }
  }
  return null
}

/**
 * 收窄一批路径：去空、去重、只留存在的。
 *
 * `exists` 由调用方注入（`existsSync`），这样这个函数仍然是纯的、可测的。
 */
export function normalizeExistingPaths(raw: unknown, exists: (path: string) => boolean): string[] {
  const list = Array.isArray(raw) ? raw : [raw]
  const valid: string[] = []
  for (const item of list) {
    const candidate = String(item ?? '').trim()
    if (!candidate) continue
    if (!exists(candidate)) continue
    if (valid.includes(candidate)) continue
    valid.push(candidate)
  }
  return valid
}

/** 鼠标动作收窄：不认识的一律当普通点击（这是唯一「宽容」的地方，因为点错的后果最小）。 */
export function normalizeMouseAction(raw: unknown): MouseAction {
  const action = String(raw ?? '').trim()
  if (action === 'double-click' || action === 'right-click') return action
  return 'click'
}
