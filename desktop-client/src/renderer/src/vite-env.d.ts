/// <reference types="vite/client" />

type UserProfile = {
  id: number
  username: string
  nickname: string
  email?: string | null
  avatar?: string | null
  /** 稳定的头像来源地址；显示地址可能是本地缓存的 data URL，比对换没换头像要看这个。 */
  avatarSource?: string | null
  status?: number
  /** 服务端角色。个人中心据此决定显示「申请插件开发者」还是「开发者专区」。 */
  role?: UserRole
  /** 实际生效的开发者权限；管理员与创始人天然包含。 */
  isDeveloper?: boolean
  lastLoginTime?: string | null
}

/** 服务端账号角色。 */
type UserRole = 'user' | 'developer' | 'admin' | 'founder'

/** 插件开发者申请的联系方式类型。 */
type DeveloperContactType = 'qq' | 'wechat' | 'phone'

/** 插件开发者申请记录。 */
type DeveloperApplication = {
  id: number
  userId: number
  plan: string
  contactType: DeveloperContactType
  contact: string
  status: 'pending' | 'approved' | 'rejected'
  reviewNote: string | null
  reviewedBy: number | null
  reviewedByName: string | null
  reviewedAt: string | null
  createdAt: string
}

/** 提交申请的表单载荷。 */
type DeveloperApplicationInput = {
  plan: string
  contactType: DeveloperContactType
  contact: string
}

/** 申请查询与提交的统一返回：申请记录 + 服务端最新角色。 */
type DeveloperApplicationState = {
  application: DeveloperApplication | null
  role: UserRole
  isDeveloper: boolean
  currentUser: UserProfile | null
}

/** 意见反馈类型。与服务端 FeedbackType 同一口径。 */
type FeedbackType = 'suggestion' | 'bug' | 'experience' | 'other'

/** 意见反馈状态。 */
type FeedbackStatus = 'pending' | 'replied' | 'resolved' | 'closed'

/** 反馈对话里的一条回复。 */
type FeedbackReply = {
  id: number
  feedbackId: number
  authorId: number | null
  /** 作者昵称；官方回复统一是「官方团队」，不暴露具体管理员账号。 */
  authorName: string
  authorAvatar: string | null
  isStaff: boolean
  content: string
  attachments: string[]
  createdAt: string
}

/** 一条反馈。列表与详情共用这些字段，详情额外带 replies。 */
type FeedbackRecord = {
  id: number
  userId: number
  type: FeedbackType
  title: string
  /** 首次提交的正文；后续追问都在 replies 里。 */
  content: string
  attachments: string[]
  appVersion: string
  platform: string
  arch: string
  status: FeedbackStatus
  /** 有官方新回复且本人还没看过。列表红点看这一位。 */
  userUnread: boolean
  adminUnread: boolean
  replyCount: number
  lastReplyAt: string | null
  createdAt: string
  updatedAt: string
}

/** 反馈详情：记录 + 完整对话。 */
type FeedbackDetail = FeedbackRecord & {
  replies: FeedbackReply[]
}

/**
 * 提交反馈的表单载荷。
 *
 * 不含环境信息：版本、平台、架构由主进程用 app.getVersion() / process 现取，
 * 渲染进程传什么都不算数——那三项是排查线索，让页面自己填等于放着不准。
 *
 * 也不含联系方式：官方一律用账号邮箱联系，邮箱由服务端从库里联查，
 * 客户端连传的机会都不给（能指定收件人就等于开放中继）。
 */
type FeedbackInput = {
  type: FeedbackType
  title: string
  content: string
  attachments: string[]
}

/** 反馈列表接口的返回：列表 + 未读总数。 */
type FeedbackListState = {
  items: FeedbackRecord[]
  unread: number
}

/** 反馈详情、提交与追问的统一返回：单条详情 + 未读总数。 */
type FeedbackDetailState = {
  item: FeedbackDetail
  unread: number
}

/**
 * 打赏配置：后台「系统设置 - 打赏」下发。
 *
 * 收款码是图床外链而不是图片本身；开关关掉时服务端连地址一起清空，
 * 所以只判 enabled 就够了，不必再猜「关了但地址还在」这种中间态。
 */
type DonationConfig = {
  enabled: boolean
  alipayQr: string
  wechatQr: string
}

/** 本地调试插件状态。 */
type DevPluginStatus = {
  code: string
  name: string
  /** 插件根目录的绝对路径。 */
  directory: string
  /** 包内入口相对路径。 */
  entryFile: string
  version: string
  description: string
  icon?: string
  keywords: string[]
  permissions: string[]
  config: Record<string, string | number | boolean>
  /** 重载序号，每次重新登记递增；拼进入口 URL 用来击穿模块缓存。 */
  revision: number
  addedAt: string
  /** 目录是否还在；被移走或删掉时为 false。 */
  available: boolean
  /** 当前托管端口下的运行时入口地址。 */
  entryUrl: string
}

/** 拖拽登记调试插件的结果：逐个目录登记，失败的单独回报原因。 */
type DevPluginDropResult = {
  devPlugins: DevPluginStatus[]
  plugins: PluginRecord[]
  /** 本次登记成功的调试插件（登记记录本身不含目录可用性与运行时入口）。 */
  records: Omit<DevPluginStatus, 'available' | 'entryUrl'>[]
  /** 本次登记失败的路径与原因。 */
  failures: { path: string; message: string }[]
}


/** 插件剪贴板自动识别规则（可执行匹配）。 */
type PluginClipboardRule = {
  name: string
  /** 人类可读匹配说明（商店展示）。 */
  pattern: string
  example: string
  action: string
  /**
   * 匹配类型：
   * - json：可被 JSON.parse 的对象/数组
   * - regex：使用 regex 字段
   * - url：http(s) URL
   * - timestamp：10/13 位 Unix 时间戳
   * - color：#RGB / rgb() / hsl()
   * - image：剪贴板 / 粘贴的图片内容（data:image URL）
   * - file：剪贴板里是文件（复制文件后呼出主窗体，宿主列出本插件）
   */
  matchType?: 'json' | 'regex' | 'url' | 'timestamp' | 'color' | 'image' | 'file'
  /** 文件规则的可选扩展名列表（含点，忽略大小写）；配置后排除目录，空数组不匹配文件。 */
  extensions?: string[]
  /** matchType=regex 时的正则（可不含首尾 /）。 */
  regex?: string
  /** 正则标志，默认 i。 */
  regexFlags?: string
}

/** 功能触发指令（对齐 uTools features[].cmds）。 */
type PluginFeatureCmd =
  | string
  | { type: 'regex'; match: string; flags?: string }
  | { type: 'over'; minLength?: number; maxLength?: number }
  | { type: 'img' }
  | { type: 'file'; /** 可选扩展名列表，含点且忽略大小写；配置后排除目录。 */ extensions?: string[] }

/** 插件功能点（cmds 声明该功能如何被主搜索触发）。 */
type PluginFeatureItem = {
  name: string
  description: string
  /** 功能编码（进入插件时通过 enterAction.code 回传）。 */
  code?: string
  /** 触发指令：字符串关键字 / regex / over / img / file。 */
  cmds?: PluginFeatureCmd[]
  /**
   * 该功能是否参与「向搜索框推送结果」（uTools 的 feature.mainPush）。
   *
   * 只有声明为 true 的功能，宿主才会在搜索时调用插件的 onMainPush 回调。
   * 不声明就是不参与——这是刻意的：推送回调是同步的、会在每次打字时被调用，
   * 让所有插件都参与会拖慢搜索框。
   */
  mainPush?: boolean
}

/** 插件推给主搜索框的一条结果。 */
type PluginMainPushItem = {
  /** 该项的稳定标识；用户选中后原样回传给 onSelect。 */
  id: string
  /** 主标题。 */
  title: string
  /** 副标题 / 说明，可省。 */
  description?: string
  /** 图标：http(s) 地址、data URL，或单个字符。可省。 */
  icon?: string
}

/** 插件打开时的进入动作（对齐 uTools onPluginEnter 参数）。 */
type PluginEnterAction = {
  /** 命中的 feature code；主入口为 'main'，剪贴板识别为 'clipboard'。 */
  code: string
  /** 触发方式。 */
  type: 'open' | 'text' | 'regex' | 'over' | 'img' | 'file'
  /** 携带内容：搜索词 / 命中文本 / 图片 dataUrl；type=file 时是路径按换行拼接的文本。 */
  payload: string
  /**
   * type=file 时的文件绝对路径。
   *
   * payload 是给「只认字符串」的插件留的兼容写法，能取数组就优先用 files。
   */
  files?: string[]
}

/** 插件文件对话框过滤项。 */
type PluginDialogFilter = { name: string; extensions: string[] }

/** 插件文件选择对话框参数。 */
type PluginOpenDialogOptions = {
  title?: string
  defaultPath?: string
  buttonLabel?: string
  filters?: PluginDialogFilter[]
  properties?: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles' | 'createDirectory' | 'promptToCreate' | 'noResolveAliases' | 'treatPackageAsDirectory'>
}

/** 插件文件保存对话框参数。 */
type PluginSaveDialogOptions = { title?: string; defaultPath?: string; buttonLabel?: string; filters?: PluginDialogFilter[] }

/**
 * 文件能力的错误码。
 *
 * ENOT_ALLOWED 未授权 / 跨目录，ENOENT 源不存在，EEXIST 目标已存在，EACCES 与 EPERM 权限不足，
 * EBUSY 被占用，EINVAL 名称非法，ENAMETOOLONG 名称过长，EROFS 只读，ENOSPC 空间不足，
 * NOT_SUPPORTED 宿主没实现（或插件没声明权限），INTERNAL 其它。
 */
type PluginFileErrorCode = 'ENOT_ALLOWED' | 'ENOENT' | 'EEXIST' | 'EACCES' | 'EPERM' | 'EBUSY' | 'EINVAL' | 'ENAMETOOLONG' | 'EROFS' | 'ENOSPC' | 'NOT_SUPPORTED' | 'INTERNAL'

/** 插件扫描文件时的参数。 */
type PluginFileScanOptions = {
  /** 是否继续往下钻子目录；默认 false（目录本身仍会展开一层）。 */
  recursive?: boolean
  /** 把目录自身也作为条目返回；默认 false，只回文件。 */
  includeDirectories?: boolean
  /** 是否包含以点开头的隐藏项；默认 true。 */
  includeHidden?: boolean
  /** 简易 glob：* 不跨目录、** 跨目录、? 单字符；不填即全部（宿主扩展，契约里没有）。 */
  match?: string
  /** 返回条数上限：默认 20000，最大 50000；撞上限时 truncated 为 true。 */
  limit?: number
}

/** 插件读到的一条文件元数据；字段名与宿主契约逐一对齐。 */
type PluginFileEntry = {
  /** 绝对路径。 */
  path: string
  /** 父目录绝对路径。 */
  directory: string
  /** 文件名（含扩展名）。 */
  name: string
  /** 不带扩展名的主名；无扩展名时等于 name。 */
  stem: string
  /** 扩展名（含点）；目录与无扩展名文件为空串。 */
  extension: string
  isDirectory: boolean
  /** 字节；目录固定为 0。 */
  size: number
  /** 修改时间毫秒戳。 */
  modifiedAt: number
  /** 创建时间毫秒戳；取不到时与 modifiedAt 相同。 */
  createdAt: number
  /** 以点开头的隐藏项。 */
  hidden: boolean
  /** 这条路径当时是否存在（缺失的路径不会进 entries）。 */
  exists: boolean
}

/** scan 里没读动的路径。 */
type PluginFileScanError = { path: string; code: string; message?: string }

/** 扫描结果。 */
type PluginFileScanResult = {
  ok: boolean
  entries: PluginFileEntry[]
  /** 读不动的路径（EACCES / ENOENT 等）；个别路径失败不影响其余条目。 */
  errors: PluginFileScanError[]
  /** 撞到条数上限时为 true。 */
  truncated: boolean
  /** ok 为 false 时的错误码。 */
  code?: string
}

/** 批量重命名请求。 */
type PluginFileRenameRequest = {
  items: Array<{ from: string; to: string }>
  /** 只预检不落地；结果里的 planned 表示「会这么改」。 */
  dryRun?: boolean
  /** onConflict === 'overwrite' 的别名。 */
  allowOverwrite?: boolean
  /** 目标已存在时怎么办：error（默认）判失败、skip 跳过、overwrite 覆盖。 */
  onConflict?: 'error' | 'skip' | 'overwrite'
  /** 单项失败是否继续后面的项；默认 true。 */
  continueOnError?: boolean
}

/** 批量重命名的单项结果（宿主自己的诊断口径）。 */
type PluginFileRenameItem = {
  from: string
  to: string
  /** planned（dryRun 预检通过）/ applied / skipped / failed。 */
  status: 'planned' | 'applied' | 'skipped' | 'failed'
  /** 未落地时的原因：permission-denied、invalid、missing、not-granted、cross-directory、same-path、target-exists、target-directory、failed。 */
  reason?: string
  /** 系统调用报错的原文。 */
  error?: string
}

/** 批量重命名的逐项结果（契约口径：ok + 错误码），按请求顺序一一对应。 */
type PluginFileRenameResultItem = { from: string; to: string; ok: boolean; code?: PluginFileErrorCode; message?: string }

/**
 * 批量重命名结果。
 *
 * results / ok / succeeded / failed 是契约口径；items / reason 是宿主更细的诊断口径，两个都在。
 * applied 是真正落地的映射，反着再调一次就是回滚（循环改名时顺序可能与请求不同）。
 */
type PluginFileRenameResult = {
  /** 全部成功才为 true。 */
  ok: boolean
  dryRun: boolean
  results: PluginFileRenameResultItem[]
  succeeded: number
  failed: number
  items: PluginFileRenameItem[]
  applied: Array<{ from: string; to: string }>
  /** 第一条失败项的错误码。 */
  code?: PluginFileErrorCode
}

/** 批量存在性判断的结果；exists 与入参一一对应。 */
type PluginFileExistsResult = { ok: boolean; exists: boolean[]; code?: PluginFileErrorCode }

/** 登记授权路径的结果。 */
type PluginFileGrantResult = { ok: boolean; granted: string[]; rejected: Array<{ path: string; reason: string }> }

/** 插件写入磁盘的请求。 */
type PluginFileWriteRequest = {
  /** 目标绝对路径；必须已在本次会话的授权范围内。 */
  path: string
  /** 文件名（仅作参考，落盘路径以 path 为准）。 */
  name?: string
  /** 二进制内容。 */
  data: ArrayBuffer | ArrayBufferView
  /** MIME 类型，仅作参考。 */
  mimeType?: string
  /**
   * 写入起点（字节）。不传时按 0 处理，也就是「从 0 开始整份覆盖」的老语义（会截断）。
   *
   * 传了就从该偏移落笔且**不截断**，用于边收边写的大文件传输。目标文件不存在时会新建。
   */
  offset?: number
  /** 写完把文件截断到「offset + 本次写入长度」；用于续传收尾时清掉上一次遗留的多余尾巴。 */
  truncate?: boolean
}

/** 写入结果；成功时 path 是真实落盘路径，可直接喂给 file.reveal。 */
type PluginFileWriteResult = {
  ok: boolean
  path?: string
  /** 失败码：invalid / not-granted / EFBIG / failed。 */
  code?: 'invalid' | 'not-granted' | 'EFBIG' | 'failed'
  message?: string
}

/** 插件按偏移读取文件内容的请求。 */
type PluginFileReadRequest = {
  /** 目标绝对路径；必须已在本次会话的授权范围内。 */
  path: string
  /** 起始字节偏移；默认 0。 */
  offset?: number
  /** 本次最多读多少字节；默认到文件末尾（单次上限 64MB）。 */
  length?: number
}

/** 读取结果；data 是本次读到的字节，size / eof 供调用方循环。 */
type PluginFileReadResult = {
  ok: boolean
  /** 本次读到的字节；读到一个空块且 eof 为 true 表示已经到末尾。 */
  data?: ArrayBuffer
  /** 文件总大小（字节），便于算进度。 */
  size?: number
  /** 本次是否已经读到文件末尾。 */
  eof?: boolean
  /** 失败码：invalid / not-granted / ENOENT / EISDIR / EACCES / EBUSY / failed。 */
  code?: 'invalid' | 'not-granted' | 'ENOENT' | 'EISDIR' | 'EACCES' | 'EBUSY' | 'failed'
  message?: string
}

/** 局域网播报的请求。 */
type PluginLanAdvertiseRequest = {
  /** 服务标识；同一项服务的对端才会互相发现，例如 'lan-file-transfer'。 */
  service: string
  /** 展示名，通常是本机名；对端列表里显示。 */
  name?: string
  /** 交给对端的载荷，最长 2048 字符；连接码这类短文本走这里。 */
  payload?: string
}

/** 播报结果；id 用于停止播报。 */
type PluginLanAdvertiseResult = { ok: boolean; id?: string; name?: string; code?: string; message?: string }

/** 局域网发现的请求。 */
type PluginLanDiscoverRequest = {
  /** 要搜索的服务标识。 */
  service: string
  /** 等待时长（毫秒），默认 3000，上限 15000。 */
  timeoutMs?: number
}

/** 发现到的一个对端。 */
type PluginLanPeer = {
  id: string
  service: string
  name: string
  /** 对端的局域网 IP。 */
  address: string
  payload: string
}

/** 发现结果；局域网不可用时 ok 为 false，peers 为空数组。 */
type PluginLanDiscoverResult = { ok: boolean; peers: PluginLanPeer[]; code?: string; message?: string }

/** 本机网卡地址。 */
type PluginLocalAddress = {
  /** 网卡名，如 'WLAN' / '以太网'。 */
  interface: string
  address: string
  family: 'IPv4' | 'IPv6'
  /** 回环地址（127.0.0.1 / ::1）。 */
  internal: boolean
  /**
   * 是否承担默认路由，即「路由器所在的那块网卡」。
   *
   * `networkInterfaces()` 的枚举顺序既不是路由优先级也不是接口优先级，多网卡机器上
   * （VPN / WSL / Hyper-V / Docker 都会加网卡）第一条常常不是真正联网的那块。
   * 插件要显示「本机地址」时应当优先取这一条，而不是取数组第一条。
   * 探不到默认路由（纯离线等）时全部为 false。
   */
  primary: boolean
}

/** 一块当前可扫的网卡（IPv4）。 */
type PluginLanInterface = {
  /** 网卡标识（系统里的网卡名）。选网段真正用的是 networkId，这个只是「哪块网卡」的标签。 */
  id: string
  /** 网卡名，如 'WLAN' / '以太网' / 'en0'。 */
  name: string
  address: string
  prefixLength: number
  netmask: string
  /** 网卡类型；启发式判定，只用于显示。 */
  kind: 'wifi' | 'ethernet' | 'virtual' | 'loopback' | 'unknown'
  /** 是否承担默认路由，即「路由器所在的那块网卡」。 */
  isDefault: boolean
  /** 网段标识，如 '192.168.1.0/24'。插件识别「换网了」看的就是它。 */
  networkId: string
  /** 网卡硬件地址；读不到时是空串。 */
  mac: string
}

/** 一轮网段扫描的请求。 */
type PluginLanScanRequest = {
  /** 本轮扫描的标识，由插件自己生成；取消时用它。 */
  requestId: string
  /** 要扫的网卡标识，取自 getInterfaces()。 */
  interfaceId: string
  /** 要扫的网段，取自 getInterfaces() 的 networkId；必须逐字命中本机某块网卡的当前网段。 */
  networkId: string
  /** 时长上限（毫秒），默认 20000，范围 1000–120000。 */
  timeoutMs?: number
}

/** 一台被判定在线的设备。 */
type PluginLanDevice = {
  address: string
  /** MAC 地址：ARP 探测到的必然有值；其余来源是扫完后从系统邻居表补的，读不到时是空串。 */
  mac: string
  /** 设备名：确认在线后尽力解析的本地名称。解析不到是空串（与 mac 同一约定），设备不会因此消失。 */
  hostname: string
  /** 名字的来源；与 hostname 同时给出，没有名字时两者都是空串。 */
  hostnameSource: 'mdns' | 'netbios' | 'llmnr' | 'ssdp' | 'dns' | ''
  /** 判定依据，三种都代表本轮真的收到了对方的报文。 */
  evidence: 'port-open' | 'host-rejected' | 'arp-reply'
  /** 探测到的开放端口；evidence 不是 'port-open' 时是空数组。 */
  openPorts: number[]
  /** 是否就是本机地址。 */
  self: boolean
}

/** 这一轮扫描的覆盖范围与耗时。 */
type PluginLanScanCoverage = {
  interfaceId: string
  networkId: string
  /** 网段内的主机总数（截断前）。 */
  total: number
  /** 本轮真正探测过的地址数量。 */
  probed: number
  /** 是否因为网段太大只扫了其中一段。 */
  truncated: boolean
  elapsedMs: number
}

/** 扫描结果。被取消时 ok 为 false 且 devices 为空。 */
type PluginLanScanResult = {
  ok: boolean
  requestId: string
  devices: PluginLanDevice[]
  /** 本轮结束时刻（epoch 毫秒）。 */
  scannedAt: number
  coverage: PluginLanScanCoverage
  /** 'ok' | 'timeout'（超时截断，结果不完整但可用）| 'cancelled' | 'invalid' | 'too-many'。 */
  code?: string
  message?: string
}

/** 一条监听端口记录。 */
type PortEntry = {
  /** 监听地址：'0.0.0.0' / '127.0.0.1' / '::' / '::1' 等。 */
  address: string
  /** 端口号。 */
  port: number
  /** 协议。 */
  protocol: 'tcp' | 'udp'
  /** 占用它的进程 PID；读不到时是 0。 */
  pid: number
  /** 进程名（如 node.exe）；读不到时是空串。 */
  processName: string
  /** 进程可执行文件完整路径；读不到时是空串。 */
  processPath: string
}

/** 枚举监听端口的结果。 */
type PortListResult = {
  ok: boolean
  ports: PortEntry[]
  /** 平台不支持或命令不可用时给一句可读说明。 */
  message?: string
}

/** 结束进程的参数。 */
type PortKillRequest = {
  pid: number
  /** 调用方声明的端口，仅用于结果回报，不参与定位（结束只按 PID）。 */
  port?: number
  protocol?: 'tcp' | 'udp'
  /** 是否强杀。 */
  force?: boolean
  /** 是否已向用户确认。**必须为 true 才执行。** */
  confirmed: boolean
}

/** 结束进程的结果。 */
type PortKillResult = {
  ok: boolean
  /** 失败原因码。 */
  code?: 'not-confirmed' | 'invalid' | 'not-found' | 'denied' | 'failed'
  message?: string
  /** 实际结束的 PID。 */
  pid?: number
}

/**
 * 一条数据库文档。
 *
 * `_id` 是唯一键，也是文件名——**只能包含字母、数字、`.`、`_`、`-`，长度 1-200**。
 * 冒号、斜杠、`*?|` 这些一律拒：它们在 Windows 上要么写不进文件名（`:` 是备用数据流分隔符，
 * 实测 `rename` 直接 EINVAL），要么能跳出插件目录。要表达层级用 `.` 或 `-`。
 */
type PluginDbDoc = {
  _id: string
  /** 版本号，由宿主维护；更新已有文档时必须回传上次拿到的值。 */
  _rev?: string
  /** 在 `bulkDocs` 里表示「删掉这条」。正常写入的文档不会带它。 */
  _deleted?: boolean
  [key: string]: unknown
}

/** 数据库写入 / 删除的结果。 */
type PluginDbResult = {
  ok: boolean
  id: string
  /** 成功时是最新版本号，下次更新要带上。 */
  rev?: string
  /**
   * 失败原因：
   * - `invalid`：参数不合法（`_id` 为空或不含合法字符、不是对象、字节认不出来）；
   * - `conflict`：`_rev` 对不上（别人先改过了，或更新时没带 `_rev`）——**重新 get 再合并**；
   * - `not-found`：要删的文档不存在；
   * - `quota`：超了单条 1 MB / 单附件 10 MB / 插件总量 100 MB；
   * - `failed`：落盘出错。
   */
  code?: 'invalid' | 'conflict' | 'not-found' | 'quota' | 'failed'
  message?: string
}

/**
 * 一次输入模拟的结果。
 *
 * 与其它插件接口「失败就抛错」不同，这一组**永远回结果对象、不抛**：原生模块加载不上、
 * 没交还成焦点、参数不合法都是插件该据以降级的正常分支，不该让插件作者包 try/catch。
 */
type PluginInputSimulateResult = {
  /** 是否真的执行了；false 时看 code。 */
  ok: boolean
  /**
   * 失败原因：
   * - `invalid`：参数不合法（按键名不认识、坐标不是数字、文本为空等）；
   * - `unsupported`：当前平台 / 运行时不可用（原生模块没加载上，或老客户端没有这条通道）；
   * - `no-target`：没有可交还焦点的目标窗口（用户没在别的程序里操作过就来调粘贴）；
   * - `no-focus`：**交还焦点失败，为了不盲打而中止**。目标程序多半已经关闭或被前台锁拒绝；
   * - `failed`：执行过程中出错。
   */
  code?: 'invalid' | 'unsupported' | 'no-target' | 'no-focus' | 'failed'
  /** 给插件作者看的一句话。 */
  message?: string
}

/** 鼠标动作。 */
type PluginInputMouseAction = 'click' | 'double-click' | 'right-click'

/** 生成二维码的请求。 */
type PluginQrCodeRequest = {
  text: string
  /** 图片边长（像素），默认 320，范围 64–1024。 */
  size?: number
  /** 静默区宽度（模块数），默认 2，范围 0–8。 */
  margin?: number
  /** 纠错级别，默认 'M'。 */
  level?: 'L' | 'M' | 'Q' | 'H'
}

/** 生成二维码的结果；dataUrl 是 PNG 的 Data URL。 */
type PluginQrCodeResult = { ok: boolean; dataUrl?: string; size?: number; code?: string; message?: string }

/** 定时任务的触发规则：毫秒时间戳（一次性）或 cron 对象。 */
type PluginScheduleTrigger = number | { cron: string; startTime?: number; endTime?: number }

/** 插件提交的定时任务申请。 */
type PluginScheduleRequest = { code: string; title?: string; trigger: PluginScheduleTrigger }

/** 返回给插件的任务信息。 */
type PluginScheduleInfo = {
  code: string
  title: string
  trigger: PluginScheduleTrigger
  successCount: number
  failCount: number
  lastRunAt: number | null
  lastStatus: 'success' | 'failed' | null
}

/** 申请 / 移除任务的结果。 */
type PluginScheduleResult = { ok: boolean; code?: string; message?: string }

/** 一条对话消息。 */
type PluginAiMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** assistant 消息上的工具调用请求（模型要求调用工具时才有）。 */
  toolCalls?: { id: string; name: string; arguments: string }[]
  /** role 为 tool 时，这条结果对应哪次工具调用。 */
  toolCallId?: string
}

/** 调用 AI 的选项。 */
type PluginAiOptions = {
  /** 对话消息；至少要有一条 user。 */
  messages: PluginAiMessage[]
  /** 模型 id（取自 allAiModels）；不传用默认模型。 */
  model?: string
  /** 是否流式；为真时必须传 streamCallback。 */
  stream?: boolean
  /** 思考强度；'none' 表示关闭思考。 */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high'
  /** 参与函数调用的工具（由 registerTool 注册）。 */
  tools?: string[]
}

/** 一次对话的结果。 */
type PluginAiResult = {
  /** 模型的完整回复文本。 */
  content: string
  /** 部分模型会单独回传的思考内容。 */
  reasoningContent?: string
  /** 实际使用的模型 id。 */
  model: string
  /** 本次一共发起了几轮上游请求（有工具调用时会大于 1）。 */
  rounds: number
}

/** 流式回调收到的分块。 */
type PluginAiStreamChunk = {
  /** 本次增量文本。 */
  delta: string
  /** 模型 id。 */
  model: string
}

/** 一个可用模型。 */
type PluginAiModel = {
  id: string
  label: string
  /**
   * 插件额度今天还剩几次（**与内置对话的额度分开算**，别拿它去显示对话的剩余次数）。
   *
   * **判「还能不能用」请用 `unlimited`，不要只看这个数**：不限量时它恒为 0，
   * 而 0 在不限量场景下**不表示用完了**。只看 remaining 会把一个不限量的账号显示成「已用完」。
   */
  remaining: number
  /** 是否不限量。为真时上面那个数字没有意义，别用它做判据。 */
  unlimited: boolean
  /**
   * 是否支持图片输入。
   *
   * 目前**恒为 undefined**（服务端下发的模型配置里还没有这个标记）。插件不要据此
   * 判断能不能传图，先用纯文本；等这个字段真的有了再按它构造多模态请求。
   */
  vision?: boolean
}

/** 提交生视频任务时的参数。 */
type AiVideoCreatePayload = {
  /** 复合模型标识 `p{服务商ID}:{上游模型名}`。 */
  model: string
  prompt: string
  /** 生成模式：纯文本、首尾帧、参考素材。 */
  mode: 'text' | 'keyframe' | 'reference'
  /** 时长（秒，4–12）；不传由服务端取默认值。 */
  seconds?: number
  /** 画幅，如 16:9；不传由服务端取默认值。 */
  aspectRatio?: string
  /** 首尾帧模式下至少给一个。 */
  firstFrame?: string
  lastFrame?: string
  /** 参考模式下的参考图（最多 5 张，超出会被服务端拒掉）。 */
  images?: string[]
  /** 参考模式下的参考音频（最多 3 段）。 */
  audios?: string[]
}

/** 生视频任务的状态视图。**不含上游地址**：成品通过本服务器的代理地址播放。 */
type AiVideoTaskView = {
  videoId: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  /** 0–100。 */
  progress: number
  seconds: string
  size: string
  /** 只在 completed 时给：可直接喂给 `<video src>` 的绝对地址。 */
  contentUrl: string
  /** 只在 failed 时给。 */
  error: string
}

/** 注册工具时给的参数 schema。 */
type PluginToolParameter = {
  type: 'string' | 'number' | 'boolean' | 'integer' | 'array' | 'object'
  description?: string
  items?: PluginToolParameter
  properties?: Record<string, PluginToolParameter>
  required?: string[]
  enum?: unknown[]
}

/** 注册工具的定义。 */
type PluginToolDefinition = {
  name: string
  description: string
  parameters?: PluginToolParameter
}

/** 工具执行时拿到的上下文。 */
type PluginToolContext = {
  name: string
  arguments: Record<string, unknown>
  sendProgress?: (progress: { progress?: number; total?: number; message?: string }) => void
}

/** 枚举屏幕 / 窗口采集源的参数。 */
type PluginDesktopSourcesOptions = {
  /** 要枚举的类型；不传时屏幕与窗口都要。 */
  types?: Array<'screen' | 'window'>
  /** 缩略图尺寸；给 0 表示不要缩略图（枚举更快、IPC 更小）。 */
  thumbnailSize?: { width: number; height: number }
  /** 是否抓取窗口图标；默认 true。 */
  fetchWindowIcons?: boolean
}

/** 一个可录制的采集源。 */
type PluginDesktopSource = {
  /** 传给采集接口的源标识，形如 `screen:0:0` / `window:123:0`。 */
  id: string
  /** 窗口标题 / 屏幕名，列表直接显示。 */
  name: string
  kind: 'screen' | 'window'
  /** 屏幕源才有，对应 Display.id。 */
  display_id: string
  /** 缩略图 Data URL；未请求缩略图时为空串。 */
  thumbnail: string
  /** 应用图标 Data URL；屏幕源恒为空串。 */
  appIcon: string
}

/** 可查询的系统媒体权限类型。 */
type PluginMediaAccessType = 'screen' | 'microphone' | 'camera'

/** 系统媒体权限状态。 */
type PluginMediaAccessStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'

/** 插件置顶悬浮窗的打开参数。 */
type PluginFloatWindowOptions = {
  /**
   * 发起方插件编码。
   *
   * **必须由宿主渲染层填**（`createPluginApiContext` 的 `pluginCode`），插件不该也不传它。
   * 主窗体没有登记在 `pluginWindowContexts` 里，主进程解析插件身份的唯一来源就是这里；
   * 缺了会被 `resolvePluginWindowRequest` 以「无效的插件编码」拒掉。
   */
  pluginCode?: string
  /** 窗口宽高（DIP）。 */
  width?: number
  height?: number
  /** 排除自身采集：不允许这个窗口出现在屏幕录制里。默认 true。 */
  excludeFromCapture?: boolean
  /** 无焦点显示：弹出时不抢走用户正在操作的窗口焦点。默认 true。 */
  showInactive?: boolean
  /** 记住上次落点，下次在同一个位置打开。默认 true。 */
  persistPosition?: boolean
}

/** 交给主进程代发的一次请求。 */
type PluginNetworkFetchPayload = {
  /** 目标地址，只接受 http / https。 */
  url: string
  /** 已经大写的 HTTP 方法。 */
  method: string
  /** 请求头，按 [名, 值] 成对传，避免同名头被对象覆盖。 */
  headers: Array<[string, string]>
  /** 请求体；只支持字符串，插件自己序列化。 */
  body: string
  /** 等待响应头的上限（毫秒）；不填由宿主给默认值。 */
  timeoutMs?: number
}

/** 主进程开始代发的结果：响应头先回，body 之后按事件推。 */
type PluginNetworkFetchStart =
  | { ok: true; id: string; status: number; statusText: string; headers: Array<[string, string]> }
  | { ok: false; code: string; message: string }

/** 插件屏幕坐标点。 */
type PluginScreenPoint = { x: number; y: number }

/** 插件屏幕坐标矩形。 */
type PluginScreenRect = { x: number; y: number; width: number; height: number }

/** 插件可读取的显示器信息。 */
type PluginDisplayInfo = { id: number; bounds: PluginScreenRect; workArea: PluginScreenRect; workAreaSize: { width: number; height: number }; scaleFactor: number; rotation: number; touchSupport: string }

/** 插件请求分离为独立窗口时允许传入的受控参数。 */
type PluginWindowOpenPayload = {
  pluginCode: string
  title?: string
  featureCode?: string
  initialText?: string
  initialOutput?: string
  width?: number
  height?: number
  /** 分离时把正在跑的那条流一起交过去；没有在跑的流就不传。 */
  handoff?: PluginStreamHandoff | null
}

/**
 * 分离时交接给独立窗口的那条流。
 *
 * 独立窗口是全新的渲染进程，插件里那份模块级单例、AbortController、解析到一半的缓冲都带不过去；
 * 而真正在跑的流归主进程所有，所以交的是「挂哪条流」，由新窗口挂回去接着收。
 */
type PluginStreamHandoff = {
  kind: 'ai' | 'fetch'
  id: string
  /** 生成所在的会话编码（AI 对话用）。 */
  sessionId?: string
  /** 还没发出去的排队消息（AI 对话用）。 */
  queue?: unknown[]
}

/** 主进程为独立插件窗口绑定的可信上下文。 */
type PluginWindowContext = {
  pluginCode: string
  pluginName: string
  /** 插件记录的图标：字符图标、图片地址，或包内相对路径解析出来的地址。 */
  icon?: string
  pluginType: 'builtin' | 'local' | 'remote'
  entry?: string
  version?: string
  config: Record<string, string | number | boolean>
  /** 当前插件声明的宿主权限。 */
  permissions: string[]
  featureCode: string
  initialText: string
  initialOutput: string
  title: string
  theme: 'light' | 'dark' | 'system'
  /** 要接续的那条流；用掉之后主进程会置空。 */
  handoff?: PluginStreamHandoff | null
}

type PluginRecord = {
  id: number
  name: string
  code: string
  description: string
  keywords: string[]
  enabled: boolean
  pluginType?: 'builtin' | 'local' | 'remote'
  /** 本地路径或远程 ESM 入口 URL。 */
  entry?: string
  /** 商店的原始入口，仅在下载、更新或修复时使用。 */
  remoteEntry?: string
  icon?: string
  version?: string
  author?: string
  permissions?: string[]
  /**
   * 宿主 API 级别下限；缺省 / 0 表示不挑宿主。
   *
   * 由插件 manifest 声明、安装时随元数据写到本地，打开插件前用来判断
   * 「这台客户端跑不跑得动」。见 utils/pluginApi.ts 的 evaluatePluginCompatibility。
   */
  minApiLevel?: number
  /** 硬依赖的宿主能力：当前客户端缺任一项时，宿主拒绝打开并提示升级。 */
  requires?: string[]
  /** 可选能力：缺了插件自己降级，不影响加载。 */
  optional?: string[]
  config?: Record<string, string | number | boolean>
  /** 商店卡片主题色（安装自商店时写入，启动器磁贴同色）。 */
  tone?: string
  /** 剪贴板自动识别规则（安装自商店时写入）。 */
  clipboardRules?: PluginClipboardRule[]
  /** 功能点与触发指令（安装自商店时写入）。 */
  features?: PluginFeatureItem[]
  /**
   * 插件在运行期通过 `setFeature` 增删的搜索入口。
   *
   * 与 `features` 分开存：后者来自 manifest / 商店，每次同步插件表都会被整体重写；
   * 这一份是插件跑出来的本地状态，合并进同一个数组会在下次同步时被冲掉。
   * 搜索时两份都要看（见 App.vue 的 buildFeatureCmdMatches）。
   */
  dynamicFeatures?: PluginFeatureItem[]
  /** 官方标记；仅 pluginType=builtin 的插件随客户端交付且不可卸载。 */
  official?: boolean
}

/** 版本更新记录条目（商店详情展示）。 */
type StoreChangelogEntry = { version: string; date?: string; notes: string }

/** 官方商店目录条目（接口返回）。 */
type StoreCatalogItem = {
  id: string
  name: string
  code: string
  description: string
  author: string
  version: string
  category: string
  downloads: string
  icon: string
  tone: string
  tags: string[]
  builtin?: boolean
  /** 官方标记；是否随客户端内置由 builtin 单独决定。 */
  official?: boolean
  /** 平台推荐标记；仅由后台运营配置。 */
  featured?: boolean
  runtime: 'vue' | 'builtin'
  features: PluginFeatureItem[]
  clipboardRules: PluginClipboardRule[]
  packageHint: string
  entryUrl?: string
  keywords?: string[]
  permissions?: string[]
  /** 宿主 API 级别下限；0 / 缺省表示插件不挑宿主。 */
  minApiLevel?: number
  /** 硬依赖的宿主能力（老客户端据此拒绝打开）。 */
  requires?: string[]
  /** 可选能力（老客户端缺了只降级，不拦截）。 */
  optional?: string[]
  /** 插件主页 / 仓库地址。 */
  homepage?: string
  /** 截图 URL 列表（详情轮播）。 */
  screenshots?: string[]
  /** 版本更新记录（新→旧）。 */
  changelog?: StoreChangelogEntry[]
  /** 平均评分（0-5）。 */
  rating?: number
  /** 评分人数。 */
  ratingCount?: number
  /** 数值下载量。 */
  downloadCount?: number
  /** 最近更新时间（ISO）。 */
  updatedAt?: string
  /** 首次发布时间（ISO）。 */
  publishedAt?: string
  /**
   * 兼容性标注：**本客户端**能不能跑这个插件。
   *
   * 服务端只在请求带了 `X-ToolZen-Api-Level` 时才算这个值。缺省（undefined）表示
   * 「服务端没给结论」——老服务端、或本站请求没带上头，此时按「不拦」处理，
   * 由打开插件时的运行时闸门兜底，不要在商店页自己猜。
   */
  compatible?: boolean
  /** 跑得动它所需的最低宿主 API 级别。 */
  requiredApiLevel?: number
  /** 本客户端缺哪些硬依赖能力。 */
  missingCapabilities?: string[]
  /** 客户端级别低于要求时为 true：提示「升级客户端即可」。 */
  upgradeRecommended?: boolean
}

type LocalApplication = {
  id: string
  name: string
  path: string
  keywords: string
  icon?: string
  /** 图标缓存键；主进程后台补齐图标时按它把图片对上号。 */
  iconKey?: string
  targetPath?: string
  iconPath?: string
  /** 快捷方式登记的启动参数；同一个 exe 的不同入口只能靠它区分。 */
  shortcutArgs?: string
  launchCommand?: string
  launchArgs?: string[]
}

type ApplicationLaunchPayload = {
  path: string
  launchCommand?: string
  launchArgs?: string[]
}

type OperationLog = {
  id: number
  type: string
  target: string
  detail: string
  createdAt: string
}

type SearchHistoryRecord = {
  id: number
  keyword: string
  resultType: string
  title: string
  description: string
  createdAt: string
}

type LauncherItemType = 'app' | 'plugin' | 'history' | 'web'

type RecentLauncherType = 'app' | 'plugin'

type RecentLauncher = {
  id: number
  itemKey: string
  itemType: RecentLauncherType
  title: string
  description: string
  icon?: string
  applicationPath?: string
  targetPath?: string
  applicationLaunchCommand?: string
  applicationLaunchArgs?: string[]
  pluginCode?: string
  lastUsedAt: string
}

type RecentLauncherPayload = Omit<RecentLauncher, 'id' | 'lastUsedAt'>

type PinnedLauncher = {
  id: number
  userId: number
  itemKey: string
  itemType: LauncherItemType
  title: string
  description: string
  icon?: string
  keyword?: string
  applicationPath?: string
  targetPath?: string
  applicationLaunchCommand?: string
  applicationLaunchArgs?: string[]
  createdAt: string
}

type PinnedLauncherPayload = Omit<PinnedLauncher, 'id' | 'userId' | 'createdAt'>

type Settings = {
  shortcut: string
  /** 取色面板的全局取色快捷键（Electron Accelerator）；空串表示没设。 */
  colorPickerShortcut: string
  theme: 'light' | 'dark' | 'system'
  /** 独立窗口自绘标题栏的风格；缺失或非法时由主进程按本机平台补默认。 */
  titleBarStyle: 'mac' | 'win'
  /** 主界面启动项的排布方式：grid 为多列图标网格，list 为单列列表。缺失或非法时由主进程补 grid。 */
  launcherLayout: 'grid' | 'list'
  searchHistoryEnabled: boolean
  maxSearchHistory: number
  opacity: number
  sessionResetSeconds: number
  autoLaunch: boolean
  autoUpdate: boolean
  /** 是否显示桌面悬浮球。 */
  floatBallEnabled: boolean
  /** 启动时是否自动打开悬浮球。 */
  floatBallAutoStart: boolean
  apiBaseUrl: string
  syncEnabled: boolean
  serverToken: string
  webdavUrl: string
  webdavUsername: string
  webdavPassword: string
  webdavRemotePath: string
}

type WebDavConnectionSettings = {
  url: string
  username: string
  password: string
  remotePath: string
}

type WebDavBackupResult = {
  fileName: string
  remotePath: string
  size: number
  createdAt: string
}

type WebDavBackupFile = {
  fileName: string
  remotePath: string
  size: number
  lastModified: string
}

type SyncHealth = {
  connected: boolean
  storageMode: string
  database: string
}

type UpdateCheckResult = {
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  notes: string
  sizeBytes: number
  sha256: string
  downloadUrl: string | null
  publishedAt: string | null
  message: string
  checkedAt: string
  /**
   * 当前版本已低于服务端要求的最低支持线（服务端按后台配置的 MIN_SUPPORTED_* 判定）。
   *
   * 与 `updateAvailable` 是两件事，都要看：
   * - `updateAvailable`：「有更新的版本」，用户可以不升；
   * - `upgradeRequired`：「你必须升」，可能在没有更高版本时也成立（门槛按 apiLevel 卡）。
   *
   * 老服务端不回这个字段 → undefined → 按 false 处理，绝不会凭空弹升级提示。
   */
  upgradeRequired: boolean
  /** 需要升级时给用户看的原因（如「当前客户端能力级别为 1，已低于最低要求的 2」）。 */
  upgradeReason: string
}

type AppUpdateState = UpdateCheckResult & {
  phase: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'
  progress: number
  /** 已下载字节数，供进度弹窗显示「已下载 / 总大小」。 */
  downloadedBytes: number
}

type EyeDropperConstructor = new () => {
  open: () => Promise<{ sRGBHex: string }>
}

interface Window {
  EyeDropper?: EyeDropperConstructor
}

type AppData = {
  users: unknown[]
  currentUserId: number | null
  currentUser: UserProfile | null
  plugins: PluginRecord[]
  logs: OperationLog[]
  searchHistory: SearchHistoryRecord[]
  recentLaunchers: RecentLauncher[]
  pinnedLaunchers: PinnedLauncher[]
  settings: Settings
}

/**
 * 平台 AI 服务配置。
 *
 * 票据与签名密钥不在这里：它们只留在主进程，签名也在主进程现算，
 * 所以渲染层即便被调试工具翻个遍，也拿不到能拿去别处用的凭证。
 */
type AiChatPublicConfig = {
  /** 当前是否已登录。「AI 对话」插件整体要求登录，未登录时界面只给登录引导。 */
  loggedIn: boolean
  enabled: boolean
  /** 不可用时的原因，直接展示给用户。 */
  reason: string
  /** 后台配好的模型清单；每条都带着这个账号今天在它上面的额度。 */
  models: {
    id: string
    label: string
    kind: 'chat' | 'image'
    dailyFreeLimit: number
    usedToday: number
    remaining: number
    unlimited: boolean
  }[]
  defaultModel: string
}

/** 一次平台 AI 对话的请求体。 */
type AiChatRequestPayload = {
  model: string
  messages: { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string }[]
  temperature?: number
  /**
   * 内置工具清单（OpenAI 的 function 格式）。
   *
   * 工具本身跑在客户端，这里只是把它随请求带给上游——上游据此才可能回 tool_calls。
   * 服务端会收窄形状与体积后原样转发（见 server/src/ai-chat.ts 的 normalizeTools）。
   */
  tools?: { type: 'function'; function: { name: string; description: string; parameters: unknown } }[]
}

type ToolZenApi = {
  getData: () => Promise<AppData>
  /** 读取平台 AI 服务配置（模型清单与今日剩余额度）；票据与签名密钥留在主进程，不下发。 */
  getAiChatConfig: () => Promise<AiChatPublicConfig>
  /** 只读平台 AI 服务的今日额度（按模型），用于对话结束后刷新显示。 */
  getAiChatUsage: () => Promise<{ enabled: boolean; models: AiChatPublicConfig['models'] }>
  /** 发起一次平台 AI 流式对话，立刻返回本次请求 id；内容通过 onAiChatChunk 陆续推来。 */
  startAiChat: (payload: AiChatRequestPayload) => Promise<string>
  /** 中断一次平台 AI 对话；用户点「停止」时调用。 */
  abortAiChat: (requestId: string) => Promise<boolean>
  /** 生成图片；dataUrl 用于立即显示，fileUrl 是已落盘的本地路径（历史记录靠它）。 */
  generateAiImage: (payload: { model: string; prompt: string; size?: string }) => Promise<{ images: { dataUrl: string; fileUrl: string }[] }>
  /** 提交一个生视频任务；视频是异步生成的，拿到 videoId 之后靠 pollAiVideo 轮询。 */
  createAiVideo: (payload: AiVideoCreatePayload) => Promise<{ videoId: string; status: string; seconds: string; size: string }>
  /** 轮询生视频任务；completed 时返回里带一个可直接播放的 contentUrl（本服务器的代理地址）。 */
  pollAiVideo: (payload: { videoId: string; model: string }) => Promise<AiVideoTaskView>
  /** 上传参考图，换回上游能公开取到的地址。 */
  uploadAiVideoMedia: (payload: { dataUrl: string }) => Promise<{ url: string }>
  /** 把成品视频另存到本地；用户取消返回 false。 */
  saveAiVideo: (payload: { contentUrl: string; suggestedName?: string }) => Promise<boolean>
  /** 把生成的图片保存到本地文件；用户取消返回 false。 */
  saveAiImage: (payload: { dataUrl: string; suggestedName?: string }) => Promise<boolean>
  /** 读回一张已落盘的生成图（data URL）；文件不在了返回空串。 */
  readAiImage: (payload: { fileUrl: string }) => Promise<string>
  /** 订阅平台 AI 的流式增量；返回取消订阅函数。 */
  onAiChatChunk: (callback: (payload: { requestId: string; chunk: string }) => void) => () => void
  /** 订阅平台 AI 对话结束（含用户主动中断）；返回取消订阅函数。 */
  onAiChatDone: (callback: (payload: { requestId: string; aborted: boolean }) => void) => () => void
  /** 订阅平台 AI 对话失败；返回取消订阅函数。 */
  onAiChatError: (callback: (payload: { requestId: string; message: string }) => void) => () => void
  /**
   * 发起一次插件侧的平台 AI 流式对话，立刻返回本次请求 id；内容通过 onPluginAiChunk 陆续推来。
   *
   * 走独立通道而不是复用 startAiChat：**插件额度与用户对话额度是分开的两档**，插件走单独的
   * 额度表，一个循环调用的插件不会把用户的对话额度吃光。
   */
  startPluginAiChat: (payload: {
    pluginCode: string
    messages: PluginAiMessage[]
    model?: string
    /**
     * 参与函数调用的工具，**已是 OpenAI 兼容的 tools 格式**（`{ type, function }`）。
     *
     * 由 pluginApi 从注册表取定义并转换后传下来：主进程只管转发，不做名字到定义的查表——
     * 注册表在渲染进程里，主进程够不着。
     */
    tools?: { type: string; function: { name: string; description: string; parameters?: unknown } }[]
    stream?: boolean
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high'
  }) => Promise<string>
  /** 中断一次插件侧 AI 对话；已经结束时返回 false。 */
  abortPluginAiChat: (requestId: string) => Promise<boolean>
  /** 读取插件可用的模型清单（每条带插件额度的剩余次数）；额度与内置对话分开算。 */
  getPluginAiModels: () => Promise<PluginAiModel[]>
  /** 订阅插件 AI 的流式增量；返回取消订阅函数。 */
  onPluginAiChunk: (callback: (payload: { requestId: string; chunk: string }) => void) => () => void
  /** 订阅插件 AI 对话结束（含用户主动中断）；返回取消订阅函数。 */
  onPluginAiDone: (callback: (payload: { requestId: string; aborted: boolean }) => void) => () => void
  /** 订阅插件 AI 对话失败；返回取消订阅函数。 */
  onPluginAiError: (callback: (payload: { requestId: string; message: string }) => void) => () => void
  /**
   * 读取 AI 翻译服务状态。
   *
   * 只回「开没开、今天还剩几次」——上游地址、密钥与模型名**只在服务端**，
   * 客户端从头到尾碰不到，这是这个插件与早先「自带密钥」版本的根本区别。
   */
  getTranslateConfig: () => Promise<{ enabled: boolean; reason: string; quota?: { dailyLimit: number; usedToday: number; remaining: number; unlimited: boolean }; loggedIn: boolean }>
  /**
   * 发起一次翻译流，立刻返回本次请求 id；内容通过 onTranslateChunk 陆续推来。
   *
   * payload 里**不带模型**：用哪个模型由服务端那一组翻译配置决定，客户端只发原文与提示词。
   */
  startTranslateStream: (payload: { messages: { role: 'system' | 'user' | 'assistant'; content: string }[]; temperature?: number; maxTokens?: number }) => Promise<string>
  /** 中断一次翻译流；已经结束时返回 false。 */
  abortTranslateStream: (requestId: string) => Promise<boolean>
  /** 订阅翻译流的增量（原始 SSE 文本）；返回取消订阅函数。 */
  onTranslateChunk: (callback: (payload: { requestId: string; chunk: string }) => void) => () => void
  /** 订阅翻译结束（含用户主动中断）；返回取消订阅函数。 */
  onTranslateDone: (callback: (payload: { requestId: string; aborted: boolean }) => void) => () => void
  /** 订阅翻译失败；返回取消订阅函数。 */
  onTranslateError: (callback: (payload: { requestId: string; message: string }) => void) => () => void
  registerUser: (payload: { username: string; password: string; nickname?: string; email: string; emailCode: string }) => Promise<UserProfile>
  /** 注册前请求邮箱验证码，返回有效期与重发冷却（秒）。 */
  sendRegisterEmailCode: (payload: { email: string }) => Promise<{ ttlSeconds: number; resendSeconds: number; devCodeLogged: boolean }>
  loginUser: (payload: { username: string; password: string }) => Promise<UserProfile>
  /** 上报本地客户端日志；登录页可匿名提交，已登录时自动绑定当前账号。 */
  uploadClientLogs: (payload?: { username?: string }) => Promise<{ id: number; logCount: number }>
  logoutUser: () => Promise<boolean>
  /** 服务端拒绝了本地令牌（过期 / 账号被停用）时触发，此时本地登录态已被清空。 */
  onSessionExpired: (callback: () => void) => () => void
  updateUserProfile: (payload: { nickname: string; email?: string; avatar?: string }) => Promise<UserProfile>
  /** 重新拉取当前账号资料；未登录时返回 null。 */
  refreshUserProfile: () => Promise<UserProfile | null>
  updateUserPassword: (payload: { oldPassword: string; newPassword: string }) => Promise<boolean>
  uploadAvatar: (payload: { dataBase64: string; mimeType?: string; fileName?: string }) => Promise<{ url: string; src: string }>
  resolveAvatar: (remoteUrl: string) => Promise<string>
  onAvatarCacheReady: (callback: (payload: { sourceUrl: string; dataUrl: string }) => void) => () => void
  copyClipboard: (text: string) => Promise<boolean>
  /** 读取系统剪贴板中的纯文本。 */
  readClipboardText: () => Promise<string>
  /** 读取系统剪贴板中的图片 Data URL。 */
  readClipboardImage: () => Promise<string>
  /** 清空系统剪贴板。 */
  clearClipboard: () => Promise<boolean>
  /** 将图片 Data URL 写入系统剪贴板。 */
  copyClipboardImage: (dataUrl: string) => Promise<boolean>
  /** 读取当前账号的插件开发者申请与最新角色。 */
  getDeveloperApplication: () => Promise<DeveloperApplicationState>
  /** 提交插件开发者申请。 */
  submitDeveloperApplication: (payload: DeveloperApplicationInput) => Promise<DeveloperApplicationState>
  /** 读取当前账号提交过的意见反馈列表。 */
  listFeedback: () => Promise<FeedbackListState>
  /** 读取一条反馈的完整对话，服务端顺手清掉这条的未读位。 */
  getFeedbackDetail: (id: number) => Promise<FeedbackDetailState>
  /** 提交一条新反馈；环境信息由主进程补齐。 */
  submitFeedback: (payload: FeedbackInput) => Promise<FeedbackDetailState>
  /** 在已有反馈下追问。 */
  replyFeedback: (payload: { id: number; content: string; attachments?: string[] }) => Promise<FeedbackDetailState>
  /** 只取未读条数，用于红点；未登录或服务端不可达时返回 0。 */
  getFeedbackUnread: () => Promise<number>
  /** 把反馈截图经服务端代理上传到图床，返回可直接访问的地址。 */
  uploadFeedbackShot: (payload: { dataBase64: string; mimeType?: string; fileName?: string }) => Promise<{ url: string; src: string }>
  /** 监听主进程推送的未读条数（轮询与提交、追问后都会推一次）。 */
  onFeedbackUnreadChanged: (callback: (unread: number) => void) => () => void
  /**
   * 读取打赏配置：关闭时只回 enabled: false，连收款码地址一起是空的。连不上服务端时抛错。
   *
   * 收款码字段回来的一般是本地缓存的 data URL（主进程按地址缓存图片字节），只有这次没缓存成
   * 才是图床外链。force 跳过 6 小时缓存直连服务端并重新下载，只给面板上的「刷新」按钮用。
   */
  getDonationConfig: (force?: boolean) => Promise<DonationConfig>
  /** 列出本地调试插件，并确保静态托管服务已启动。 */
  listDevPlugins: () => Promise<{ devPlugins: DevPluginStatus[]; plugins: PluginRecord[]; port: number }>
  /** 选择插件构建产物目录并登记为调试插件；取消选择时 canceled 为 true。 */
  addDevPlugin: () => Promise<{ canceled: boolean; devPlugins: DevPluginStatus[]; plugins: PluginRecord[]; record?: DevPluginStatus }>
  /** 把拖入的目录（或目录下的 manifest.json）登记为调试插件；仅开发者专区窗口可用。 */
  addDevPluginPaths: (paths: string[]) => Promise<DevPluginDropResult>
  /** 读取拖拽项对应的本地绝对路径；拿不到时返回空串。 */
  getDroppedPath: (file: File) => string
  /** 调试插件登记发生变化（另一个窗口登记 / 移除 / 重载后由主进程推送）。 */
  onDevPluginsChanged: (callback: () => void) => () => void
  /** 移除一个调试插件登记。 */
  removeDevPlugin: (code: string) => Promise<{ devPlugins: DevPluginStatus[]; plugins: PluginRecord[] }>
  /** 重新读取该调试插件目录下的 manifest.json。 */
  reloadDevPlugin: (code: string) => Promise<{ devPlugins: DevPluginStatus[]; plugins: PluginRecord[]; record: DevPluginStatus }>
  /** 在系统文件管理器中打开该调试插件目录。 */
  openDevPluginDirectory: (code: string) => Promise<boolean>
  /** 唤出主窗体并在其中打开该调试插件；仅开发者专区窗口可用。 */
  openDevPluginInMainWindow: (code: string) => Promise<boolean>
  /** 主进程要求本窗口打开某个插件（开发者专区点「打开调试」时推给主窗体）。 */
  onPluginOpenRequest: (callback: (payload: { pluginCode: string }) => void) => () => void
  togglePlugin: (code: string) => Promise<PluginRecord[]>
  importPlugin: () => Promise<PluginRecord[]>
  /** 下载并保存完整商店插件与图标，成功后返回本地安装记录。 */
  installRemotePlugin: (payload: {
    code: string
    name: string
    description?: string
    entryUrl: string
    official?: boolean
    version?: string
    author?: string
    icon?: string
    keywords?: string[]
    permissions?: string[]
    /** 兼容性声明：随元数据落到本地，打开插件前用来判断这台客户端跑不跑得动。 */
    minApiLevel?: number
    requires?: string[]
    optional?: string[]
    config?: Record<string, string | number | boolean>
    tone?: string
    clipboardRules?: PluginClipboardRule[]
    features?: PluginFeatureItem[]
  }) => Promise<PluginRecord[]>
  /** 将旧的远程安装迁移为可离线加载的本地副本。 */
  ensureLocalPlugin: (code: string) => Promise<PluginRecord[]>
  /** 拉取官方商店目录。 */
  listStorePlugins: (query?: { keyword?: string; category?: string; sort?: string }) => Promise<StoreCatalogItem[]>
  /**
   * 拉取待审核插件（仅管理员 / 创始人；商店「审核专区」用）。
   *
   * 与 listStorePlugins 的区别：那条只返回已发布版本；这条返回待审版本本身（含它自己的
   * entryUrl），装上就能先跑一遍看内容。非管理员由服务端回 403。
   */
  listStoreReviewPlugins: () => Promise<StoreCatalogItem[]>
  /** 拉取商店分类（后台可配）；拉不到时返回空数组，调用方回落到内置分类。 */
  getStoreCategories: () => Promise<string[]>
  /** 拉取官方商店插件详情。 */
  getStorePlugin: (code: string) => Promise<StoreCatalogItem>
  /** 安装成功后上报商店下载计数（失败静默）。 */
  reportStoreDownload: (code: string) => Promise<boolean>
  deletePlugin: (code: string) => Promise<PluginRecord[]>
  savePluginConfig: (payload: { code: string; config: Record<string, string | number | boolean> }) => Promise<PluginRecord[]>
  /** 就地刷新插件图标（旧版本图标地址失效后从商店取回真 logo，落盘避免每次启动重来）。 */
  updatePluginIcon: (payload: { code: string; icon: string }) => Promise<PluginRecord[]>
  hashText: (payload: { algorithm: string; text: string }) => Promise<string>
  /** 为已安装且启用的插件打开受控独立窗口。 */
  openPluginWindow: (payload: PluginWindowOpenPayload) => Promise<boolean>
  /** 把插件已开着的独立窗口调到前面；返回是否命中（没命中就该在主窗体里打开）。 */
  enterPluginWindow: (payload: { pluginCode: string; initialText?: string }) => Promise<boolean>
  /** 监听主窗体推给本窗口的进入文本（插件已开着时再点「进入」）。 */
  onPluginWindowEnterText: (callback: (text: string) => void) => () => void
  /** 监听「把一条正在跑的流交给本窗口接续」（插件已开着独立窗口时才会来）。 */
  onPluginWindowHandoff: (callback: (payload: PluginStreamHandoff) => void) => () => void
  /**
   * 把一条正在跑的流挂到本窗口上（分离独立窗口时用）。
   *
   * 主进程会把这条流已推过的分块从头重放一遍，再把后续增量改推给本窗口，
   * 所以调用方必须先把监听挂好再调它。
   */
  attachPluginStream: (payload: { id: string }) => Promise<{ ok: boolean; reason?: string; meta?: { status: number; statusText: string; headers: [string, string][] } | null }>
  /** 监听「本窗口那条流已经交给别的窗口了，请收手」。 */
  onPluginStreamHandoffCommitted: (callback: (payload: { id: string }) => void) => () => void
  /** 获取主进程绑定到当前独立窗口的插件上下文。 */
  getPluginWindowContext: () => Promise<PluginWindowContext | null>
  /** 获取当前独立插件窗口的最大化状态。 */
  getPluginWindowState: () => Promise<{ maximized: boolean } | null>
  /** 最小化当前独立插件窗口。 */
  minimizePluginWindow: () => Promise<boolean>
  /** 切换当前独立插件窗口的最大化与还原状态。 */
  togglePluginWindowMaximize: () => Promise<{ maximized: boolean } | null>
  /** 监听当前独立插件窗口的最大化状态变化。 */
  onPluginWindowMaximizedChanged: (callback: (maximized: boolean) => void) => () => void
  /** 关闭当前独立插件窗口；主窗体调用时不执行关闭。 */
  closePluginWindow: () => Promise<boolean>
  /**
   * 把插件自己的 logo 交给主进程当窗口（任务栏）图标。
   *
   * 参数是图片的绝对地址（file:// 打包产物 / http(s) 远程 logo / PNG data URL）；
   * 主进程取不到就继续用 ToolZen 图标。
   */
  setPluginWindowIcon: (source: string) => Promise<boolean>
  /** 打开（或聚焦）开发者专区独立窗口；非开发者账号会被主进程拒绝。 */
  openDeveloperWindow: () => Promise<boolean>
  /** 获取开发者专区窗口的最大化状态。 */
  getDeveloperWindowState: () => Promise<{ maximized: boolean } | null>
  /** 最小化开发者专区窗口。 */
  minimizeDeveloperWindow: () => Promise<boolean>
  /** 切换开发者专区窗口的最大化与还原状态。 */
  toggleDeveloperWindowMaximize: () => Promise<{ maximized: boolean } | null>
  /** 监听开发者专区窗口的最大化状态变化。 */
  onDeveloperWindowMaximizedChanged: (callback: (maximized: boolean) => void) => () => void
  /** 关闭开发者专区窗口；其他窗口调用时不执行关闭。 */
  closeDeveloperWindow: () => Promise<boolean>
  /** 打开（或聚焦）个人中心独立窗口，可指定进来停在哪个子页。 */
  openAccountWindow: (view?: 'account' | 'developer' | 'feedback' | 'donation' | 'settings') => Promise<boolean>
  /** 读取个人中心窗口状态：open 给主窗体判断头像该聚焦还是内嵌打开，maximized 给窗口自己对标题栏图形。 */
  getAccountWindowState: () => Promise<{ open: boolean; maximized: boolean }>
  /** 最小化个人中心窗口。 */
  minimizeAccountWindow: () => Promise<boolean>
  /** 切换个人中心窗口的最大化与还原状态。 */
  toggleAccountWindowMaximize: () => Promise<{ maximized: boolean } | null>
  /** 关闭个人中心窗口；其他窗口调用时不执行关闭。 */
  closeAccountWindow: () => Promise<boolean>
  /** 把个人中心收回启动器：主窗体按同一子页打开个人中心，独立窗口随即关闭。 */
  reattachAccountWindow: (view?: 'account' | 'developer' | 'feedback' | 'donation' | 'settings') => Promise<boolean>
  /** 监听个人中心窗口的最大化状态变化。 */
  onAccountWindowMaximizedChanged: (callback: (maximized: boolean) => void) => () => void
  /** 主窗体侧：监听个人中心窗口的开关，用来切换头像的行为。 */
  onAccountWindowChanged: (callback: (open: boolean) => void) => () => void
  /** 个人中心窗口侧：已经开着时又被请求打开，切到请求的子页。 */
  onAccountWindowViewRequest: (callback: (view: string) => void) => () => void
  /** 主窗体侧：收回启动器时按指定子页打开内嵌个人中心。 */
  onPersonalCenterOpenRequest: (callback: (view: string) => void) => () => void
  /** 监听「本地数据被另一个窗口改了」，据此重新拉一次数据。 */
  onAppDataChanged: (callback: (reason: string) => void) => () => void
  /** 全屏取色（Electron 内替代原生 EyeDropper；null 表示取消）。 */
  pickScreenColor: () => Promise<{ sRGBHex: string } | null>
  /** 读取主屏幕信息。 */
  getPrimaryDisplay: () => Promise<PluginDisplayInfo>
  /** 读取全部屏幕信息。 */
  getAllDisplays: () => Promise<PluginDisplayInfo[]>
  /** 读取当前鼠标的屏幕坐标。 */
  getCursorScreenPoint: () => Promise<PluginScreenPoint>
  /** 读取距离指定点最近的屏幕信息。 */
  getDisplayNearestPoint: (point: PluginScreenPoint) => Promise<PluginDisplayInfo>
  /** 读取与指定矩形相交最多的屏幕信息。 */
  getDisplayMatching: (rect: PluginScreenRect) => Promise<PluginDisplayInfo>
  /** 将屏幕像素坐标转换为 DIP 坐标。 */
  screenToDipPoint: (point: PluginScreenPoint) => Promise<PluginScreenPoint>
  /** 将 DIP 坐标转换为屏幕像素坐标。 */
  dipToScreenPoint: (point: PluginScreenPoint) => Promise<PluginScreenPoint>
  /** 将屏幕像素矩形转换为 DIP 矩形。 */
  screenToDipRect: (rect: PluginScreenRect) => Promise<PluginScreenRect>
  /** 将 DIP 矩形转换为屏幕像素矩形。 */
  dipToScreenRect: (rect: PluginScreenRect) => Promise<PluginScreenRect>
  /** 读取取色覆盖窗当前光标附近的小块像素（仅覆盖窗使用）；centerX/centerY 是中心像素在采样块里的下标。 */
  sampleScreenPick: (payload: { x: number; y: number }) => Promise<{ width: number; height: number; rgba: Uint8Array; hex: string; centerX: number; centerY: number } | null>
  /** 接收取色截图就绪、清理状态与首帧光标位置（仅覆盖窗使用）。 */
  onScreenPickState: (callback: (state: { ready: boolean; x?: number; y?: number }) => void) => () => void
  /** 取色覆盖窗回传取色结果（仅覆盖窗使用）。 */
  completeScreenPick: (hex: string | null) => void
  /** 发送系统通知。 */
  showNotification: (payload: { title: string; body?: string }) => Promise<boolean>
  /** 当前调用方所在窗口此刻是否处于激活状态（已聚焦、可见、未最小化）。 */
  isWindowActive: () => Promise<boolean>
  /** 显示文件选择对话框。 */
  showOpenDialog: (options?: PluginOpenDialogOptions) => Promise<string[]>
  /** 显示文件保存对话框。 */
  showSaveDialog: (options?: PluginSaveDialogOptions) => Promise<string>
  /**
   * 枚举可录制的屏幕与窗口（插件侧由 screen:capture 权限拦截）。
   *
   * 渲染层永远枚举不到采集源（W3C 规范禁止 enumerateDevices 暴露它们），窗口录制只能靠它。
   */
  getDesktopSources: (options?: PluginDesktopSourcesOptions) => Promise<PluginDesktopSource[]>
  /** 声明这次要采集哪个源；随后的 getDisplayMedia 由主进程据此授权。 */
  selectCaptureSource: (payload: { sourceId?: string; speaker?: boolean }) => Promise<boolean>
  /** 查询系统级媒体权限状态（macOS 的 TCC、Windows 的隐私总开关）。 */
  getMediaAccessStatus: (type: PluginMediaAccessType) => Promise<PluginMediaAccessStatus>
  /** 把二进制内容写入磁盘；只受理本次会话授权过的路径（showSaveDialog / file.grant）。 */
  writeFileContent: (payload: PluginFileWriteRequest) => Promise<PluginFileWriteResult>
  /** 按偏移读取文件内容；同样只受理本次会话授权过的路径。 */
  readFileContent: (payload: PluginFileReadRequest) => Promise<PluginFileReadResult>
  /** 开始在同网段播报自己的存在；返回的 id 用于停止播报。 */
  advertiseLanService: (payload: PluginLanAdvertiseRequest) => Promise<PluginLanAdvertiseResult>
  /** 搜一轮同网段的对端；等 timeoutMs 后返回这一轮听到的清单。 */
  discoverLanService: (payload: PluginLanDiscoverRequest) => Promise<PluginLanDiscoverResult>
  /** 停止播报；不传 id 时停掉本窗口登记的全部广告。 */
  stopLanService: (payload?: { id?: string }) => Promise<{ ok: boolean }>
  /** 列出本机网卡地址（含回环），用于排查两台电脑是否在同一网段。 */
  getLocalAddresses: () => Promise<PluginLocalAddress[]>
  /** 列出当前可扫的网卡与网段（IPv4、不含回环）。 */
  getLanInterfaces: () => Promise<PluginLanInterface[]>
  /** 扫一轮指定网段。 */
  scanLan: (payload: PluginLanScanRequest) => Promise<PluginLanScanResult>
  /** 取消一轮还在跑的扫描。 */
  cancelLanScan: (payload: { requestId: string }) => Promise<boolean>
  /**
   * 枚举本机正在监听的端口，每一条带上占用它的进程。
   *
   * 主进程要起一次系统命令，几百毫秒起步，别放进轮询里高频调。进程信息是尽力而为：
   * 端口一定准，读不到属主时那一行照样回来，只是 pid 为 0、进程名与路径是空串。
   */
  listListeningPorts: () => Promise<PortListResult>
  /**
   * 结束一个占用端口的进程。
   *
   * **有破坏性**：会杀掉用户机器上正在跑的进程。插件必须自己先向用户确认再传
   * `confirmed: true`；宿主把确认做成硬性参数而不是弹窗，是因为只有插件知道用户点的是
   * 「结束 node.exe」还是「关掉这个面板」。`confirmed` 不为 true 时宿主直接拒绝。
   *
   * **只按 PID 定位，不支持按端口批量杀**：一个端口可能被多个进程共享，且端口会被快速复用，
   * 按端口杀容易误伤。`port` / `protocol` 只用于结果回报，不参与定位。
   *
   * `pluginCode` 由宿主渲染层（pluginApi）注入，插件不该也不传它——同 requestSchedule 的做法。
   */
  killPortProcess: (payload: PortKillRequest & { pluginCode: string }) => Promise<PortKillResult>
  /** 把文本渲染成二维码 PNG Data URL。 */
  renderQrCode: (payload: PluginQrCodeRequest) => Promise<PluginQrCodeResult>
  /**
   * 模拟按下并松开一个键，可同时按住若干修饰键（例如 `{ key: 'v', modifiers: ['ctrl'] }`）。
   *
   * **安全约束**：按键会落到用户**当前焦点所在的窗口**，宿主不做任何窗口切换。插件不要拿它
   * 去自动化用户没预期的程序；组合键的修饰键由宿主保证先按下、后松开。
   * 键名沿用 uTools 的小写短名（`enter` / `esc` / `f5` / 单个字母数字），不认识时回 `invalid`。
   */
  inputSimulateKey: (payload: { key: string; modifiers?: string[] }) => Promise<PluginInputSimulateResult>
  /**
   * 把鼠标移到屏幕坐标（**物理像素**，与 `getCursorScreenPoint` 同一坐标系）。
   *
   * 多显示器下负坐标合法（主屏左边的副屏就是负数），宿主不做范围检查。
   * 这会真的挪动用户的鼠标指针——别放进循环里做动画。
   */
  inputSimulateMouseMove: (payload: { x: number; y: number }) => Promise<PluginInputSimulateResult>
  /**
   * 在指定坐标点击；`x` / `y` 省略时在当前鼠标位置点。
   *
   * **安全约束**：点击会落在用户当前光标处，点错地方就是替用户点了别的窗口。宿主要求
   * `x` 与 `y` 必须同时给出或同时省略，只给一个会回 `invalid`。
   */
  inputSimulateMouseClick: (payload: { action: PluginInputMouseAction; x?: number; y?: number }) => Promise<PluginInputSimulateResult>
  /**
   * 把文本粘贴进用户刚才在用的外部程序（切走我们自己的窗口 → 交还焦点 → Ctrl+V）。
   *
   * **会动用户剪贴板**：实现是「临时写剪贴板 → 粘贴 → 立刻恢复原内容」。恢复保不住的情况只有
   * 目标程序异步读剪贴板（少数应用会拖到下一轮事件循环）。
   *
   * **失败时回 `no-focus` 表示宿主主动放弃了**：交还焦点后复核发现前台不是原来那个窗口
   * （目标已关闭、被前台锁拒绝），宿主选择**不盲打**而不是把内容打进别的窗口。插件据 code
   * 提示用户「先切到目标程序再唤起」即可，不要重试。
   *
   * `pluginCode` 由宿主渲染层（pluginApi）注入，插件不该也不传它——同 requestSchedule 的做法。
   */
  inputPasteText: (payload: { text: string; pluginCode: string }) => Promise<PluginInputSimulateResult>
  /**
   * 把文件 / 文件夹粘贴进用户刚才在用的外部程序（剪贴板里放的是文件列表，不是文本）。
   *
   * 与 `copyFiles` 的区别：那个只是把文件放进剪贴板、由用户自己粘；这个替你完成「交还焦点 + 粘贴」。
   * 会临时改写并恢复用户剪贴板；不存在的路径会被宿主过滤掉，一个都不剩时回 `invalid`。
   * `pluginCode` 由宿主渲染层注入。
   */
  inputPasteFiles: (payload: { paths: string[]; pluginCode: string }) => Promise<PluginInputSimulateResult>
  /**
   * 把图片粘贴进用户刚才在用的外部程序。
   *
   * `source` 三选一：图片文件绝对路径、`data:` URL、或字节数组。字节数组请传普通数组
   * （`Array.from(uint8)`）——**Vue 的响应式数组是 Proxy，直接过 IPC 会报
   * "An object could not be cloned."**；preload 会再兜底复制一次。
   * 会临时改写并恢复用户剪贴板；图片识别不出来时回 `invalid`。
   * `pluginCode` 由宿主渲染层注入。
   */
  inputPasteImage: (payload: { source: string | number[]; pluginCode: string }) => Promise<PluginInputSimulateResult>
  /**
   * 逐字模拟键盘输入（不走剪贴板）。
   *
   * **只支持 ASCII 可打印字符**（换行 / 制表符可用），中文、Emoji 一律回 `invalid`——
   * 底层没有这些字符对应的物理键，而且输入法会截走字符键。Unicode 内容请改用 `inputPasteText`。
   * 整段上限 500 字符：模拟按键是逐字符的，几千字会长时间占住用户的鼠标键盘。
   * `pluginCode` 由宿主渲染层注入。
   */
  inputTypeText: (payload: { text: string; pluginCode: string }) => Promise<PluginInputSimulateResult>
  /**
   * 把文件从插件拖到别的程序（交给 Electron 的 `webContents.startDrag`）。
   *
   * **硬约束：必须在 `dragstart` 事件里 `preventDefault()` 之后再调用。** Electron 的 startDrag
   * 只是把文件交给系统、然后立刻返回；真正的拖拽由系统在**鼠标按住**的状态下完成。
   * 从别处凭空调用（没有真实 mouse down）不会有任何可见效果，也不报错——这是最难排查的失败方式。
   *
   * 图标取第一个文件自己的系统图标；路径全都不存在时回 `invalid`。
   * `pluginCode` 由宿主渲染层注入。
   */
  inputStartDrag: (payload: { paths: string[]; pluginCode: string }) => Promise<PluginInputSimulateResult>
  /**
   * 当前环境是否支持输入模拟。**不需要权限**。
   *
   * 原生模块在部分环境加载不上（平台缺依赖、打包漏带二进制），插件据此提前把入口藏起来。
   * 失败按「不支持」处理，不抛。
   */
  isInputSimulationAvailable: () => Promise<boolean>
  /*
   * 文档型数据库与附件。**一律不抛错**：读不到回 null、写失败回 `{ ok: false, code }`。
   *
   * `pluginCode` 由宿主渲染层注入（同 lan:scan / schedule / ports / input 那一批）。
   * 附件字节以 `number[]` 往返——渲染层转 `Uint8Array` 再用。
   */
  dbGetDocument: (payload: { id: string; pluginCode: string }) => Promise<PluginDbDoc | null>
  dbPutDocument: (payload: { doc: unknown; pluginCode: string }) => Promise<PluginDbResult>
  dbRemoveDocument: (payload: { target: unknown; pluginCode: string }) => Promise<PluginDbResult>
  dbBulkDocuments: (payload: { docs: unknown[]; pluginCode: string }) => Promise<PluginDbResult[]>
  dbAllDocuments: (payload: { filter?: unknown; pluginCode: string }) => Promise<PluginDbDoc[]>
  dbPostAttachment: (payload: { id: string; data: number[]; type: string; pluginCode: string }) => Promise<PluginDbResult>
  dbGetAttachment: (payload: { id: string; pluginCode: string }) => Promise<number[] | null>
  dbGetAttachmentType: (payload: { id: string; pluginCode: string }) => Promise<string | null>
  dbRemoveAttachment: (payload: { id: string; pluginCode: string }) => Promise<boolean>
  dbStorageUsage: (payload: { pluginCode: string }) => Promise<{ usedBytes: number; limitBytes: number }>
  /** 要求宿主在录制等长任务期间不要做会话重置，避免插件页被卸载导致任务中断。 */
  holdSessionReset: (held: boolean) => Promise<boolean>
  /** 打开桌面级区域选区覆盖层；返回屏幕坐标（DIP）矩形，取消时为 null。 */
  selectScreenRegion: () => Promise<PluginScreenRect | null>
  /** 区域选区覆盖层回传框选结果（覆盖层内部用）。 */
  regionSelectDone: (rect: PluginScreenRect) => Promise<boolean>
  /** 区域选区覆盖层取消框选（覆盖层内部用）。 */
  regionSelectCancel: () => Promise<boolean>
  /** 打开插件的置顶悬浮窗；加载插件自己的产物并进入 float 模式。 */
  openPluginFloatWindow: (options?: PluginFloatWindowOptions) => Promise<boolean>
  /**
   * 关闭当前插件的悬浮窗。
   *
   * `payload.pluginCode` 由宿主渲染层填：主窗口替悬浮窗关时，主进程按 sender
   * 反查不到身份（主窗体不在那两张窗口表里），只能靠它。
   */
  closePluginFloatWindow: (payload?: { pluginCode?: string }) => Promise<boolean>
  /** 按内容重新量一次悬浮窗尺寸。 */
  resizePluginFloatWindow: (size: { width: number; height: number }) => Promise<boolean>
  /** 悬浮窗拖动：按下 / 拖动中 / 抬手；位移由主进程按屏幕坐标算。 */
  beginPluginFloatDrag: () => void
  updatePluginFloatDrag: () => void
  endPluginFloatDrag: () => void
  /** 在插件的两个窗口之间转发一条消息。 */
  postPluginFloatMessage: (payload: unknown) => Promise<boolean>
  /** 接收另一个插件窗口发来的消息；返回取消订阅函数。 */
  onPluginFloatMessage: (callback: (payload: unknown) => void) => () => void
  /** 读取系统剪贴板里的文件绝对路径；没有文件时返回空数组。 */
  readClipboardFiles: () => Promise<string[]>
  /** 读取一批路径的元数据（名称 / 大小 / 修改时间 / 是否目录）。 */
  fileScan: (payload: { paths: string[]; options?: PluginFileScanOptions }) => Promise<PluginFileScanResult>
  /** 读取快捷识别候选本身的元数据，不展开目录。 */
  inspectFileCandidates: (paths: string[]) => Promise<PluginFileEntry[]>
  /** 批量判断路径是否存在，exists 与入参一一对应。 */
  fileExists: (paths: string[]) => Promise<PluginFileExistsResult>
  /** 批量重命名；dryRun 只预检，applied 是真正落地的映射。 */
  fileRename: (payload: PluginFileRenameRequest) => Promise<PluginFileRenameResult>
  /** 在系统文件管理器里定位一个路径。 */
  fileReveal: (path: string) => Promise<boolean>
  /** 把一批路径登记进本次会话的授权范围。 */
  fileGrant: (paths: string[]) => Promise<PluginFileGrantResult>
  /** 交给主进程代发一次网络请求（不受 CORS 限制）；立刻返回本次请求 id，body 通过 onNetworkFetchChunk 陆续推来。 */
  networkFetchStart: (payload: PluginNetworkFetchPayload) => Promise<PluginNetworkFetchStart>
  /** 中断一次代发请求；已经结束时返回 false。 */
  networkFetchAbort: (id: string) => Promise<boolean>
  /** 订阅代发请求的响应分块；返回取消订阅函数。 */
  onNetworkFetchChunk: (callback: (payload: { id: string; chunk: Uint8Array }) => void) => () => void
  /** 订阅代发请求正常结束；返回取消订阅函数。 */
  onNetworkFetchEnd: (callback: (payload: { id: string }) => void) => () => void
  /** 订阅代发请求失败或中断；返回取消订阅函数。 */
  onNetworkFetchError: (callback: (payload: { id: string; code: string; message: string }) => void) => () => void
  /** 快捷键唤出时剪贴板里的文件路径；没有文件时回一个空数组，用来收掉上一次的候选。 */
  onShortcutClipboardFileCandidate: (callback: (paths: string[]) => void) => () => void
  /** 播放系统提示音。 */
  shellBeep: () => Promise<boolean>
  /** 使用系统默认浏览器打开 HTTP(S) 链接。 */
  shellOpenExternal: (url: string) => Promise<boolean>
  /**
   * 把一批本地文件放进系统剪贴板（是「复制」不是「移动」）。
   *
   * 与 copyClipboard 的区别：那个进的是文本，这个进的是文件——用户在资源管理器里 Ctrl+V
   * 能直接粘出这些文件的副本。路径由插件提供、宿主不校验归属，插件别拿用户没给过的路径来调。
   */
  copyFiles: (paths: string[]) => Promise<boolean>
  /**
   * 用系统默认程序打开一个本地路径（文件或目录）。
   *
   * 与 shellOpenExternal 的区别：那个只认 http(s) 链接、固定走浏览器，这个交给系统 shell 按
   * 文件关联决定用什么打开——打开 .pdf 就是 PDF 阅读器，打开目录就是文件管理器。
   */
  shellOpenPath: (path: string) => Promise<boolean>
  /**
   * 把一个文件或目录移进系统回收站。
   *
   * **有破坏性**：这是用户可见的删除动作（进回收站，不是永久删除），插件不要在用户没点确认的
   * 情况下自己调。路径已被别的程序移走时返回 false。
   */
  shellTrashItem: (path: string) => Promise<boolean>
  /**
   * 取一个文件或目录的系统图标，返回 PNG Data URL；取不到时返回空串。
   *
   * size 是期望边长（像素），省略由宿主给默认值；列表里别动辄要 256，小图取回来更快。
   */
  getFileIcon: (payload: { path: string; size?: number }) => Promise<string>
  /**
   * 读取本机的设备标识。
   *
   * 这是**设备级**标识：同一台机器上所有插件、所有账号拿到的都是同一个值，只适合用来区分
   * 「这台电脑」（例如记住本机配置）。它不是账号标识，也不是每个插件一个，别拿它当用户 ID
   * 用——换台机器就变了。
   */
  getNativeId: () => Promise<string>
  /**
   * 读取当前插件的本地数据目录（绝对路径），可读可写、长期保留。
   *
   * 目录由宿主按插件 code 隔离，插件不需要（也不应该）自己拼路径——自己拼容易拼到别的插件
   * 甚至宿主的目录上去。卸载插件时这个目录会被一并清掉。
   */
  getPluginLocalDataPath: () => Promise<string>
  /**
   * 读取当前插件的临时目录（绝对路径），适合放可随时丢弃的中间文件。
   *
   * 与 getPluginLocalDataPath 一样由宿主按插件 code 隔离；区别是这个目录的内容随时可能被系统
   * 或宿主清理，插件不该把要长期保留的东西放这儿。
   */
  getPluginTempPath: () => Promise<string>
  /** 悬浮图片：创建置顶图片窗口。 */
  showFloatImage: (dataUrl: string) => Promise<boolean>
  /** 悬浮图片窗口读取自身图片内容（仅悬浮窗使用）。 */
  getFloatImageData: () => Promise<string>
  /** 悬浮图片窗口请求等比缩放（仅悬浮窗使用）。 */
  resizeFloatImage: (size: { width: number; height: number }) => void
  /** 悬浮图片窗口开始拖拽移动 / 缩放（仅悬浮窗使用）。point 为渲染层读到的屏幕坐标。 */
  beginFloatImageDrag: (mode: string, point?: { x: number; y: number }) => void
  /** 悬浮图片窗口拖拽中跟随光标更新（仅悬浮窗使用）。 */
  updateFloatImageDrag: (point?: { x: number; y: number }) => void
  /** 悬浮图片窗口结束拖拽（仅悬浮窗使用）。 */
  endFloatImageDrag: () => void
  /** 悬浮图片窗口弹出右键菜单（仅悬浮窗使用）。 */
  showFloatImageMenu: () => void
  /** 悬浮图片窗口请求关闭自身（仅悬浮窗使用）。 */
  closeFloatImage: () => void
  /** 悬浮球窗口读取应用图标与新版本状态（仅悬浮球使用）。 */
  getFloatBallState: () => Promise<{ icon: string; updateAvailable: boolean }>
  /** 悬浮球按下，记录拖动起点（仅悬浮球使用）。 */
  beginFloatBallDrag: () => void
  /** 悬浮球拖动中跟随光标更新（仅悬浮球使用）。 */
  updateFloatBallDrag: () => void
  /** 悬浮球抬手：拖动落位或按单击处理（仅悬浮球使用）。 */
  endFloatBallDrag: () => void
  /** 悬浮球弹出右键菜单（仅悬浮球使用）。 */
  showFloatBallMenu: () => void
  /** 悬浮球监听有无新版本，用于红点提示（仅悬浮球使用）。 */
  onFloatBallUpdateState: (callback: (available: boolean) => void) => () => void
  /** 快捷键唤出时剪贴板图片候选。 */
  onShortcutClipboardImageCandidate: (callback: (dataUrl: string) => void) => () => void
  /** 快捷键唤出时剪贴板图片的读取状态：pending 已经开始读，empty 这轮没有图可读。 */
  onShortcutClipboardImageState: (callback: (phase: 'pending' | 'empty') => void) => () => void
  /** 注册插件全局快捷键（系统级）；返回值里的 reason 说明没注册上的原因。 */
  registerPluginShortcut: (accelerator: string) => Promise<{ ok: boolean; reason?: string; accelerator?: string }>
  /** 注销插件全局快捷键；不传组合键时注销当前窗口注册的全部。 */
  unregisterPluginShortcut: (accelerator?: string) => Promise<boolean>
  /** 宿主触发了插件注册的全局快捷键。 */
  onPluginShortcutTriggered: (callback: (payload: { accelerator: string }) => void) => () => void
  /** 宿主收回了插件注册的全局快捷键（被应用呼出键、或别的应用占用）。 */
  onPluginShortcutReleased: (callback: (payload: { accelerator: string; reason: string }) => void) => () => void
  /**
   * 向宿主申请一个定时任务（按 code 去重，同 code 再调就是覆盖旧规则）。
   *
   * 任务归宿主所有、由主进程调度，插件窗口关掉也照样会触发；触发时通过 onScheduleTrigger 通知
   * 本插件。是否放行由宿主按权限与配额决定，返回值里的 ok / message 说明结果。
   *
   * `pluginCode` 由宿主渲染层（pluginApi）注入，插件不该也不传它：插件跑在主窗口渲染层，
   * 主进程从 sender 认不出是哪个插件（主窗体没登记在 pluginWindowContexts 里），
   * 只能靠入参自报身份——同 lan.scan 的做法。
   */
  requestSchedule: (payload: PluginScheduleRequest & { pluginCode: string }) => Promise<PluginScheduleResult>
  /** 列出本插件已申请的全部定时任务；pluginCode 同样由 pluginApi 注入。 */
  getSchedules: (payload: { pluginCode: string }) => Promise<PluginScheduleInfo[]>
  /** 移除一个已申请的定时任务；不存在的 code 返回 false。pluginCode 同样由 pluginApi 注入。 */
  removeSchedule: (payload: { code: string; pluginCode: string }) => Promise<boolean>
  /**
   * 向宿主报到「本插件页已经挂上来了」。
   *
   * 用途是**插件未运行时也能被定时任务拉起**：主进程触发时若没有任何窗口报到过，就先把插件
   * 拉起来，等它报到后补发那次触发。所以必须在**插件页挂载时、订阅任何事件之前**调用——
   * 报到晚了会漏掉宿主补发的那一批触发。
   *
   * 不需要任何权限：它只是「我在这儿」，不读也不改用户数据。pluginCode 由 pluginApi 注入。
   */
  ackScheduleReady: (payload: { pluginCode: string }) => Promise<boolean>
  /**
   * 订阅定时任务触发（主进程推来）；返回取消订阅函数。
   *
   * 宿主会把**所有**插件的触发都广播到这个窗口（主进程分不清窗口里挂的是哪个插件），
   * 所以回调收到的 payload 带 pluginCode，由 pluginApi 侧按它过滤出自己的那条。
   */
  onScheduleTrigger: (callback: (payload: { pluginCode: string; code: string }) => void) => () => void
  /**
   * 登记 / 覆盖一条插件的「动态功能」（按 code 去重，同 code 再调就是覆盖旧定义）。
   *
   * 走 IPC 持久化到本地数据：插件下次启动时宿主得先把它读回来，才能参与搜索匹配。
   *
   * `pluginCode` 由宿主渲染层（pluginApi）注入，插件不该也不传它：插件跑在主窗口渲染层，
   * 主进程从 sender 认不出是哪个插件（主窗体没登记在 pluginWindowContexts 里），只能靠入参
   * 自报身份，主进程据此把这条动态功能归属到对应插件——同 requestSchedule 的做法。
   */
  setPluginFeature: (payload: { pluginCode: string; feature: unknown }) => Promise<boolean>
  /** 读取插件已登记的动态功能；codes 收窄要读哪几条，不传即全部。pluginCode 同样由 pluginApi 注入。 */
  getPluginFeatures: (payload: { pluginCode: string; codes?: string[] }) => Promise<PluginFeatureItem[]>
  /** 移除一条已登记的动态功能；不存在的 code 返回 false。pluginCode 同样由 pluginApi 注入。 */
  removePluginFeature: (payload: { pluginCode: string; code: string }) => Promise<boolean>
  saveSettings: (settings: Settings) => Promise<Settings>
  /** 仅预览窗口透明度（不写入设置）。 */
  previewWindowOpacity: (opacity: number) => Promise<boolean>
  getAutoLaunchStatus: () => Promise<{ configured: boolean; openAtLogin: boolean; executableWillLaunchAtLogin: boolean; wasOpenedAtLogin: boolean; isPackaged: boolean }>
  getSystemTheme: () => Promise<'light' | 'dark'>
  onThemeSettingChanged: (callback: (theme: 'light' | 'dark' | 'system') => void) => () => void
  onSystemThemeChanged: (callback: (theme: 'light' | 'dark') => void) => () => void
  /** 本机平台默认的独立窗口标题栏风格（macOS 为 mac，其余为 win）。 */
  getDefaultTitleBarStyle: () => Promise<'mac' | 'win'>
  /** 标题栏风格设置变化（保存设置后由主进程推给各独立窗口）。 */
  onTitleBarStyleChanged: (callback: (titleBarStyle: 'mac' | 'win') => void) => () => void
  onWindowHidden: (callback: () => void) => () => void
  onWindowShown: (callback: () => void) => () => void
  onApplicationsChanged: (callback: (applications: unknown) => void) => () => void
  onApplicationIconsUpdated: (callback: (icons: Record<string, string>) => void) => () => void
  onWindowSessionReset: (callback: () => void) => () => void
  notifyWindowSessionResetDone: () => void
  onWindowFocusSearch: (callback: () => void) => () => void
  getUpdateState: () => Promise<AppUpdateState>
  checkUpdate: () => Promise<UpdateCheckResult>
  downloadUpdate: () => Promise<boolean>
  /** 取消正在进行的安装包下载；未在下载中返回 false。 */
  cancelUpdate: () => Promise<boolean>
  onUpdateStateChanged: (callback: (state: AppUpdateState) => void) => () => void
  exportData: () => Promise<boolean>
  importData: () => Promise<AppData>
  testWebDavConnection: (settings: WebDavConnectionSettings) => Promise<{ connected: true; remotePath: string }>
  backupToWebDav: (settings: WebDavConnectionSettings) => Promise<WebDavBackupResult>
  listWebDavBackups: (settings: WebDavConnectionSettings) => Promise<WebDavBackupFile[]>
  restoreWebDavBackup: (payload: { settings: WebDavConnectionSettings; remoteFilePath: string }) => Promise<AppData>
  testSyncConnection: () => Promise<SyncHealth>
  loginServer: (payload: { username: string; password: string }) => Promise<Settings>
  pullServerData: () => Promise<AppData>
  listApplications: (forceRescan?: boolean) => Promise<LocalApplication[]>
  openApplication: (payload: string | ApplicationLaunchPayload) => Promise<boolean>
  showApplicationInFolder: (applicationPath: string) => Promise<boolean>
  openApplicationAsAdmin: (payload: string | ApplicationLaunchPayload) => Promise<boolean>
  openExternalUrl: (url: string) => Promise<boolean>
  /** 显示并聚焦主窗口。 */
  showMainWindow: () => Promise<boolean>
  /** 读取应用名称。 */
  getAppName: () => Promise<string>
  /** 读取应用版本。 */
  getAppVersion: () => Promise<string>
  /** 读取运行平台。 */
  getPlatform: () => string
  /** 读取系统标准目录（视频 / 下载 / 桌面…）。 */
  getStandardPaths: () => Promise<{
    videos: string
    downloads: string
    desktop: string
    documents: string
    pictures: string
    home: string
  }>
  listRecentLaunchers: () => Promise<RecentLauncher[]>
  addRecentLauncher: (payload: RecentLauncherPayload) => Promise<RecentLauncher[]>
  deleteRecentLauncher: (id: number) => Promise<RecentLauncher[]>
  listPinnedLaunchers: () => Promise<PinnedLauncher[]>
  togglePinnedLauncher: (payload: PinnedLauncherPayload) => Promise<PinnedLauncher[]>
  deletePinnedLauncher: (itemKey: string) => Promise<PinnedLauncher[]>
  reorderPinnedLaunchers: (itemKeys: string[]) => Promise<PinnedLauncher[]>
  listLogs: () => Promise<OperationLog[]>
  clearLogs: () => Promise<OperationLog[]>
  listSearchHistory: () => Promise<SearchHistoryRecord[]>
  addSearchHistory: (payload: Omit<SearchHistoryRecord, 'id' | 'createdAt'>) => Promise<SearchHistoryRecord[]>
  deleteSearchHistory: (id: number) => Promise<SearchHistoryRecord[]>
  clearSearchHistory: () => Promise<SearchHistoryRecord[]>
  suspendGlobalShortcut: () => Promise<boolean>
  resumeGlobalShortcut: () => Promise<boolean>
  onShortcutRecordingCaptured: (callback: (shortcut: string) => void) => () => void
  onShortcutClipboardCandidate: (callback: (text: string) => void) => () => void
  resizeWindowHeight: (payload: { height: number; minimumHeight?: number; animate?: boolean; durationMs?: number }) => Promise<number>
  holdWindowVisible: () => Promise<boolean>
  releaseWindowVisible: () => Promise<boolean>
  /** 声明检查更新与更新确认框是否需要主窗体保持显示；主进程侧单槽幂等。 */
  holdUpdateWindowVisible: (held: boolean) => Promise<boolean>
  /** 声明主窗体是否停在启动器主页面（搜索页）；主进程据此决定快捷键唤出读不读剪贴板。 */
  setClipboardInspectEnabled: (enabled: boolean) => Promise<boolean>
  /** 声明主窗体上有没有「用户正在办的事」（登录/注册页、待处理的更新）；按住失焦不隐藏，不强行唤出。 */
  holdWindowBlurVisible: (held: boolean) => Promise<boolean>
  /** 开始拖动窗口；point 是渲染层从指针事件读到的屏幕坐标，主进程优先用它（见 useWindowDragSurface）。 */
  beginWindowDrag: (point?: { x: number; y: number }) => void
  /** 拖动中跟上光标；point 同上。 */
  updateWindowDrag: (point?: { x: number; y: number }) => void
  endWindowDrag: () => void
  minimizeWindow: () => Promise<void>
  closeWindow: () => Promise<void>
}

interface Window {
  toolzen: ToolZenApi
}
