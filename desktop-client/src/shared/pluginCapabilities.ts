/**
 * 宿主能力清单与插件兼容性判定（**唯一事实来源**）。
 *
 * 放在 shared/ 而不是 renderer/utils/：主进程发商店请求时要带上自己的 apiLevel
 * （见 index.ts 的 store:list-plugins），渲染层加载插件前要用同一套规则判定能否打开。
 * 两边各写一份的下场是有一天它们会不一致，而那种不一致极难发现——商店说能用、客户端说不能用。
 *
 * 本模块**必须是纯的**：不读 window、不碰 Electron、不做 IO，这样主进程、渲染层、
 * 以及在 Node 里直接跑的烟测都能用同一份实现。
 */

/**
 * 宿主 API 级别（apiLevel）。
 *
 * **只在新增能力时 +1，只增不减。** 它跟客户端版本号是两回事：客户端修个 bug 发一版，
 * 这个数不动；只有「宿主多会了一样东西」才动它。分开的理由是插件真正关心的从来不是
 * 0.0.28 还是 0.0.29，而是「这台机器会不会我要的那件事」。
 *
 * 老客户端上跑新插件时，这个数是旧的——`evaluatePluginCompatibility` 据此在加载前
 * 拦下插件并给出可解释的提示，而不是让它加载到一半炸出 TypeError。
 */
export const HOST_API_LEVEL = 11

/**
 * 宿主能力清单：能力名 → 首次出现的 apiLevel。
 *
 * 命名与 manifest 的 permissions 完全对齐——能力名就是权限名，不再另起一套词汇
 * （同一件事有两个名字是这类系统最容易烂的地方）。
 *
 * **只增不删**：删掉一个能力名会让已发布插件瞬间变成非法 manifest。
 * 新增能力往这里加一行、并把 HOST_API_LEVEL 提到它的级别即可。
 */
export const HOST_CAPABILITY_LEVELS: Readonly<Record<string, number>> = {
  // level 1：首批能力（剪贴板 / 网络代发 / 文件对话框与读写）。
  'clipboard:read': 1,
  'clipboard:write': 1,
  'network:fetch': 1,
  'file:dialog': 1,
  'file:read': 1,
  'file:write': 1,
  // level 2：屏幕采集（枚举采集源、按源取流、区域选区、置顶悬浮窗、系统媒体权限状态）。
  'screen:capture': 2,
  // level 3：读取文件内容、局域网发现、生成二维码。
  //
  // 为什么读内容要单开一项权限，而不是挂在 file:read 下：file:read 自 1 级起就发给插件了，
  // 用途只有元信息（scan / exists / reveal）。若把「读文件字节」并进同一个权限名，
  // **已发布的插件会静默获得读任意文件内容的能力**——用户当初同意的是「读文件信息」，
  // 不是「读文件内容」。加一个名字，商店与用户才看得到这次授权升级。
  'file:read-content': 3,
  'lan:discover': 3,
  // 纯计算能力，不需要任何权限（见下面的说明），登记它只为让老宿主能被 requires 拦下。
  'qrcode:render': 3,
  // level 4：网段扫描（枚举可扫网卡、扫一轮网段、取消扫描）。
  //
  // 与同样叫 lan 的 `lan:discover` 是两件事，所以是**两个名字**而不是一个：后者是
  // 「让同网段的 ToolZen 看见我 / 我去找它们」，报文只在自己人之间往来，两端都装了客户端
  // 才会有结果；这一项会把连接真的发到网段里每一台机器上，对方装没装 ToolZen 都无所谓。
  // 并成一个名字，已发布的插件就会静默获得扫全网段的能力——用户当初同意的是「参与局域网发现」。
  'lan:scan': 4,
  // level 5：系统外壳与剪贴板文件（打开 / 回收站 / 文件图标、把文件放进剪贴板）。
  //
  // `system:shell` 单开一项而不并进 `file:write`：这三条**都会动用户系统里真实的东西**——
  // 打开路径会拉起关联程序、回收站会删文件、取图标会读任意路径的元信息。`file:write` 自 1 级
  // 起就发给插件了，若并进去，已发布插件会静默获得「删文件」的能力，而用户当初同意的是「写文件」。
  'system:shell': 5,
  // `clipboard:write-files` 与 `clipboard:write` 分开的理由同上：后者是「写文本」，
  // 用户同意的是这个；把文件路径写进剪贴板是另一件事（粘到别的应用里会真的产生副本）。
  'clipboard:write-files': 5,
  // level 6：定时任务（申请、列举、移除、触发回调）。
  //
  // 单开一项而不复用任何既有名字：它让插件在**用户没打开它的时候**被系统拉起，
  // 这是权限模型里最需要用户知情的一类能力，必须有自己的名字、自己的商店标注。
  'schedule:request': 6,
  // level 7：搜索框集成（运行期增删搜索入口、往搜索框推结果、插件就绪回调）。
  //
  // `feature:dynamic` 单开一项而不并进 `file:write` 之类的既有名字：它让插件**改主界面上
  // 用户能看到的搜索入口**——用户当初同意的是别的事。这类「影响用户看到的界面」的能力必须
  // 有自己的名字，商店与用户才看得到这次授权升级。
  'feature:dynamic': 7,
  // `feature:mainpush` 与 `feature:dynamic` 分开：前者是「往搜索结果里塞条目」，
  // 后者是「改自己的搜索入口」。两件事、两个名字。
  'feature:mainpush': 7,
  // 纯通知能力（宿主告诉插件「你已经被挂载」），不需要任何权限，登记它只为让老宿主被拦下。
  'plugin:ready': 7,
  // level 8：AI 能力（调平台模型、注册给模型用的工具）。
  //
  // **`ai:chat` 是这一批里最需要用户知情的能力**：它消耗的是平台的付费额度，
  // 插件每调一次都在花钱。单开一个名字、单独一档额度（见服务端的 ai_plugin_usage 表），
  // 插件烧光自己那一档也影响不到用户的对话额度。
  'ai:chat': 8,
  // `ai:tools` 与 `ai:chat` 分开：前者是「把插件的能力暴露给模型调用」，
  // 后者是「让插件调模型」。只做对话的插件不该被要求授予工具注册权。
  'ai:tools': 8,
  // level 9：端口与进程（枚举本机监听端口、结束占用端口的进程）。
  //
  // **两项权限刻意分开**，这是这一批最重要的取舍：
  // - `ports:read` 只读（列出监听端口、端口上的进程名与 PID），风险与 `lan:scan` 同级；
  // - `ports:kill` **会杀掉用户机器上正在跑的进程**，是这一层里唯一有破坏性的能力。
  // 合成一个名字的话，一个只想「看看 3000 端口被谁占了」的插件也得同时拿到杀进程的权力，
  // 用户看到「需要结束进程」这项授权时会直接不敢装。
  'ports:read': 9,
  'ports:kill': 9,
  // level 10：输入模拟（模拟键盘鼠标、把内容粘贴进其它程序）。
  //
  // **这是本 API 面里唯一能操作操作系统输入设备的能力，风险等级最高的一档**：
  // level 9 的 `ports:kill` 至少只杀「一个进程」，而这一层能让按键真的落到用户当前正在用的窗口里。
  //
  // **两项刻意分开**，理由和 `ports:read` / `ports:kill` 一样：
  // - `input:simulate` 只是「往当前焦点发按键/鼠标事件」，影响范围限于用户正在用的那个窗口，
  //   用户能马上看见鼠标在动、能随时打断；
  // - `input:paste` 会**改写用户剪贴板**，并**把焦点从我们这里交还给别的程序**——它能让一段内容
  //   凭空出现在用户没预期的应用里（剪贴板内容被换掉，粘到别处就成了另一份内容）。
  // 合成一个名字的话，一个只想「帮我点一下按钮」的插件也得拿到「往任意程序里粘内容」的权力，
  // 用户在商店里看到这项授权时会直接不敢装。拆开之后，前者可以放心给，后者必须单独知情。
  'input:simulate': 10,
  'input:paste': 10,
  // level 11：文档型数据库与附件（按 _id/_rev 读写文档、批量操作、存二进制附件）。
  //
  // `db:documents` 不并进任何既有名字：这一项把数据存在**宿主自己的数据目录**里，会持续占用
  // 用户的磁盘，而且没有「用户交出来过」这个前提——插件想存多少就存多少。用户同意 `file:write`
  // 时理解的是「它能写我让它写的文件」，不是「它能往我的应用数据里堆东西」。
  'db:documents': 11,
  // `db:attachments` 与 `db:documents` 分开：前者存的是**二进制**（图片、PDF、导出文件），
  // 单个上限 10 MB，比一条 JSON 文档（1 MB）重得多。合成一个名字的话，一个只想记几条配置的
  // 插件也拿到了往用户磁盘里塞几十兆附件的权力。
  'db:attachments': 11
}

/** 能力的中文名：只用于给用户看的提示页与商店标注，不参与任何判定。 */
export const HOST_CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  'clipboard:read': '读取剪贴板',
  'clipboard:write': '写入剪贴板',
  'network:fetch': '宿主代发网络请求',
  'file:dialog': '系统文件对话框',
  'file:read': '读取文件信息',
  'file:write': '写入文件',
  'screen:capture': '屏幕采集',
  'file:read-content': '读取文件内容',
  'lan:discover': '局域网发现',
  'qrcode:render': '生成二维码',
  'lan:scan': '网段设备扫描',
  'system:shell': '打开文件与系统外壳操作',
  'clipboard:write-files': '把文件写入剪贴板',
  'schedule:request': '创建定时任务',
  'feature:dynamic': '动态增删搜索入口',
  'feature:mainpush': '向搜索框推送结果',
  'plugin:ready': '插件就绪回调',
  'ai:chat': '调用平台 AI 模型',
  'ai:tools': '把插件能力注册为 AI 工具',
  'ports:read': '枚举本机监听端口',
  'ports:kill': '结束占用端口的进程',
  'input:simulate': '模拟键盘鼠标',
  'input:paste': '粘贴内容到其它程序',
  'db:documents': '文档型数据库（按 _id 读写）',
  'db:attachments': '存储二进制附件'
}

/**
 * 本客户端是否具备某个能力。
 *
 * 注意它回答的是「**这台客户端会不会**」，不是「**这个插件有没有被授权**」——
 * 后者看 manifest 的 permissions，由各自的权限门管。两者都要满足才能真的用：
 * 能力缺失是版本问题（要升级客户端），权限缺失是插件自身声明问题（改 manifest 重发即可）。
 */
export function hostSupportsCapability(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(HOST_CAPABILITY_LEVELS, String(name || ''))
}

/** 某个能力对应的 apiLevel；未登记的能力返回 0。 */
export function capabilityApiLevel(name: string): number {
  const level = HOST_CAPABILITY_LEVELS[String(name || '')]
  // 登记在册的级别。
  return typeof level === 'number' ? level : 0
}

/** 全部宿主能力名（稳定顺序，按首次出现的 apiLevel 排序）。 */
export function listHostCapabilities(): string[] {
  return Object.keys(HOST_CAPABILITY_LEVELS).sort((left, right) => capabilityApiLevel(left) - capabilityApiLevel(right))
}

/** 把能力名翻译成中文名；没登记过就原样回能力名。 */
export function describeCapability(name: string): string {
  return HOST_CAPABILITY_LABELS[String(name || '')] || String(name || '')
}

/** 插件在 manifest 里声明的兼容性要求（对应 spec §5.1 的 minApiLevel / requires / optional）。 */
export type PluginCompatibilityRequirement = {
  /**
   * 宿主 API 级别下限。
   *
   * 类型上写 `unknown` 而不是 `number`：这个值来自插件的 manifest.json，手写时很容易写成
   * 字符串 `"2"`，而运行期就要如实处理这种输入——收窄交给下面的解析，不能靠类型断言假装它一定合法。
   */
  minApiLevel?: unknown
  /** 硬依赖：缺任一项就不该打开这个插件。 */
  requires?: unknown
  /** 可选增强：缺了插件应自己走降级分支，不影响加载。 */
  optional?: unknown
}

/** 兼容性判定结果。 */
export type PluginCompatibility = {
  /** 能否打开。 */
  ok: boolean
  /** 本客户端当前的 apiLevel。 */
  apiLevel: number
  /** 插件实际要求的最低级别（minApiLevel 与 requires 隐含级别的较大者）。 */
  requiredApiLevel: number
  /** 缺失的硬依赖能力。 */
  missingRequired: string[]
  /** 缺失的可选能力：不影响加载，供宿主提示插件「这项降级了」。 */
  missingOptional: string[]
  /** 不兼容时给用户看的一句话；兼容时为空串。 */
  reason: string
}

/**
 * 收窄一个能力数组：只留非空字符串、去重。
 *
 * **非字符串一律丢弃，不做 String() 强转。** 强转的后果比"少收一项"严重得多：
 * `requires: [2]`（作者本意大概是想写 minApiLevel）会被转成能力名 `"2"`，
 * 而客户端永远不可能有名为 `"2"` 的能力——于是这个插件被**永久拦下**，
 * 用户看到的是「此插件需要「2」能力，当前客户端不支持」这种无从理解的提示。
 * 丢弃它反而是安全的：少一项 requires 只会更宽松，不会凭空造出一个拦不住的门槛。
 */
export function normalizeCapabilityList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  // 已收下的能力名。
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (name) seen.add(name)
  }
  return [...seen]
}

/**
 * 收窄 manifest 里的 minApiLevel。
 *
 * 只认数字与纯数字字符串：直接 `Number()` 会把 `true` 当成 1、把 `[]` 当成 0，
 * 让一个写错的 manifest 静默变成「要求 1 级」而不是被忽略。非法值一律当「没声明」（回 0）。
 */
export function normalizeMinApiLevel(value: unknown): number {
  const declared = typeof value === 'number'
    ? value
    : (typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN)
  return Number.isFinite(declared) && declared > 0 ? Math.floor(declared) : 0
}

/**
 * 判定一个插件在当前宿主上能不能跑。
 *
 * 纯函数：不读 window、不建 API 上下文，宿主加载前的闸门、商店标注与烟测走的都是它，
 * 这样「拦不拦」这件事只有一处实现，不会出现提示页和实际加载两套口径。
 *
 * 判定顺序上先看 apiLevel 再看能力：minApiLevel 是插件作者的粗粒度声明，
 * requires 是精确清单，两者取严——任一条不满足就拦。
 */
export function evaluatePluginCompatibility(
  requirement: PluginCompatibilityRequirement | null | undefined,
  apiLevel: number = HOST_API_LEVEL,
  supports: (name: string) => boolean = hostSupportsCapability
): PluginCompatibility {
  const minApiLevel = normalizeMinApiLevel(requirement?.minApiLevel)
  const requires = normalizeCapabilityList(requirement?.requires)
  // 同一能力同时写进两边时以 requires 为准：那是更严的一侧，
  // 若两边都留，调用方会对同一个能力提示两次（「缺失硬依赖」与「可选降级」各一次），
  // 用户看到的是自相矛盾的两句话。服务端上传校验也会把这种写法打回，这里兜住运行期。
  const optional = normalizeCapabilityList(requirement?.optional).filter((name) => !requires.includes(name))

  const missingRequired = requires.filter((name) => !supports(name))
  const missingOptional = optional.filter((name) => !supports(name))
  // requires 里那些宿主认识、但级别比本机高的能力，也要把要求的级别顶上去。
  const requiredApiLevel = requires.reduce((highest, name) => Math.max(highest, capabilityApiLevel(name)), minApiLevel)

  let reason = ''
  // 不兼容的原因。
  if (missingRequired.length) {
    reason = `此插件需要${missingRequired.map((name) => `「${describeCapability(name)}」`).join('、')}能力，当前客户端不支持`
  } else if (apiLevel < requiredApiLevel) {
    reason = `此插件需要 ${requiredApiLevel} 级宿主能力，当前客户端为 ${apiLevel} 级`
  }

  return {
    ok: !reason,
    apiLevel,
    requiredApiLevel,
    missingRequired,
    missingOptional,
    reason
  }
}
