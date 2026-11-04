import { contextBridge, ipcRenderer, webUtils } from 'electron'

const ERROR_WRAPPER_PREFIXES = [
  /^Error invoking remote method '[^']*':\s*/,
  /^Error occurred in handler for '[^']*':\s*/,
  /^Uncaught \(in promise\)\s*/,
  /^[A-Za-z_$][\w$]*Error:\s*/,
  /^Error:\s*/
]
// IPC 错误可能出现的包装前缀。渲染层实际收到的是 "Error invoking remote method '<通道>': Error: <正文>"。

/**
 * 剥掉 Electron 对主进程错误的包装，只留最后那句可读信息。
 * 包装可能叠多层（通道名 + 错误类名），所以循环剥到不再变化为止。
 */
function unwrapHandlerError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  // 原始错误文本。
  let message = raw.split('\n')[0].trim()
  // 只取首行，丢掉主进程堆栈。
  for (let stripped = true; stripped;) {
    stripped = false
    for (const prefix of ERROR_WRAPPER_PREFIXES) {
      const next = message.replace(prefix, '').trim()
      // 去掉一层包装后的文本。
      if (next !== message) { message = next; stripped = true }
    }
  }
  return new Error(message || '操作失败')
}

/**
 * 调用主进程处理器，失败时抛出剥离包装后的可读错误。
 */
function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  return ipcRenderer.invoke(channel, ...args).catch((error: unknown) => { throw unwrapHandlerError(error) })
}

/**
 * 输入模拟类通道的调用封装。
 *
 * 与其它 invoke 不同：失败一律收成结果对象，不抛错。原生模块在部分环境加载失败、
 * 主进程还没注册处理器（老客户端）都算常态，插件作者不该为「这台机器能不能模拟输入」
 * 写 try/catch——那属于宿主的判断，插件只看 code 走降级分支。
 */
/**
 * 调一个「失败也不该抛」的通道，出错时回退到给定的默认值。
 *
 * 与 `invokeInputSimulate` 是同一路数（那边固定回 InputResult 形状），只是这里的返回值
 * 形态因通道而异（文档 / 数组 / 布尔），所以把默认值做成参数。插件作者要的是「这次成没成」，
 * 不该为一次磁盘写入去包 try/catch。
 */
async function invokeSafely<T>(channel: string, payload: unknown, fallback: T): Promise<T> {
  try {
    return (await invoke(channel, payload)) as T
  } catch (error) {
    // 老宿主没这条通道（No handler registered）也走这里，插件拿到的是默认值而不是异常。
    console.warn(`[plugin-db] ${channel} 调用失败：` + (error instanceof Error ? error.message : String(error)))
    return fallback
  }
}

async function invokeInputSimulate(channel: string, payload: unknown): Promise<PluginInputSimulateResult> {
  try {
    return (await invoke(channel, payload)) as PluginInputSimulateResult
  } catch (error) {
    return { ok: false, code: 'unsupported', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 复制成普通数组再交给 IPC。
 *
 * 插件侧常常把 Vue 的响应式数组直接递过来，而**响应式数组是 Proxy，原样过 IPC 会抛
 * "An object could not be cloned."**。Array.from 会产出一个普通数组，跨进程就序列化得动；
 * 元素本身是字符串，不必担心还有嵌套的代理对象。
 */
function toPlainArray<T>(value: readonly T[] | undefined | null): T[] {
  return Array.isArray(value) ? Array.from(value) : []
}

/**
 * 把图片字节归一化成 number[]。
 *
 * Uint8Array / ArrayBuffer 在 Electron 的结构化克隆里能直传，但主进程那边要同时认 Buffer、
 * 普通数组和带 byteOffset 的视图，统一转成 number[] 少一处「这个平台怎么表现」的猜测。
 * 视图的 buffer 可能比视图本身大（subarray），所以按 byteOffset / byteLength 取，而不是整块复制。
 */
function toImageSource(value: unknown): string | number[] {
  if (typeof value === 'string') return value
  if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value))
  if (ArrayBuffer.isView(value)) return Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
  // 已经是数组但可能是 Vue 的响应式 Proxy：必须复制成普通数组，理由同 toPlainArray。
  return Array.isArray(value) ? Array.from(value as number[]) : []
}

const api = {
  getData: () => invoke('app:data'),
  /** 读取平台 AI 服务配置（模型清单与今日剩余额度）；票据与签名密钥留在主进程，不下发。 */
  getAiChatConfig: () => invoke('ai:config'),
  /** 只读平台 AI 服务的今日额度，用于对话结束后刷新显示。 */
  getAiChatUsage: () => invoke('ai:usage'),
  /** 发起一次平台 AI 流式对话，立刻返回本次请求 id；内容通过 onAiChatChunk 陆续推来。 */
  startAiChat: (payload: unknown) => invoke('ai:chat-start', payload),
  /** 中断一次平台 AI 对话；用户点「停止」时调用。 */
  abortAiChat: (requestId: string) => invoke('ai:chat-abort', requestId),
  /** 生成图片；返回 base64 内嵌的 data URL 列表。 */
  generateAiImage: (payload: unknown) => invoke('ai:image', payload),
  /** 提交一个生视频任务；视频是异步生成的，拿到 videoId 之后靠 pollAiVideo 轮询。 */
  createAiVideo: (payload: unknown) => invoke('ai:video-create', payload),
  /** 轮询生视频任务；completed 时返回里会带一个可直接播放的 contentUrl。 */
  pollAiVideo: (payload: { videoId: string; model: string }) => invoke('ai:video-status', payload),
  /** 上传参考图，换回上游能公开取到的地址。 */
  uploadAiVideoMedia: (payload: { dataUrl: string }) => invoke('ai:video-media-upload', payload),
  /** 把成品视频另存到本地。 */
  saveAiVideo: (payload: { contentUrl: string; suggestedName?: string }) => invoke('ai:video-save', payload),
  /** 把生成的图片保存到本地文件；用户取消返回 false。 */
  saveAiImage: (payload: unknown) => invoke('ai:image-save', payload),
  /** 读回一张已落盘的生成图（data URL）；文件不在了返回空串。 */
  readAiImage: (payload: unknown) => invoke('ai:image-read', payload),
  /** 订阅平台 AI 的流式增量；返回取消订阅函数。 */
  onAiChatChunk: (callback: (payload: { requestId: string; chunk: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; chunk: string }) => callback(payload)
    // 主进程推来的分块内容。
    ipcRenderer.on('ai:chat-chunk', listener)
    return () => ipcRenderer.removeListener('ai:chat-chunk', listener)
  },
  /** 订阅平台 AI 对话结束（含用户主动中断）；返回取消订阅函数。 */
  onAiChatDone: (callback: (payload: { requestId: string; aborted: boolean }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; aborted: boolean }) => callback(payload)
    // 主进程推来的结束事件。
    ipcRenderer.on('ai:chat-done', listener)
    return () => ipcRenderer.removeListener('ai:chat-done', listener)
  },
  /** 订阅平台 AI 对话失败；返回取消订阅函数。 */
  onAiChatError: (callback: (payload: { requestId: string; message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; message: string }) => callback(payload)
    // 主进程推来的失败事件。
    ipcRenderer.on('ai:chat-error', listener)
    return () => ipcRenderer.removeListener('ai:chat-error', listener)
  },
  /**
   * 发起一次插件侧的平台 AI 流式对话，立刻返回本次请求 id；内容通过 onPluginAiChunk 陆续推来。
   *
   * 走独立通道而不是复用 ai:chat-start：**插件额度与用户对话额度是分开的两档**。插件走单独的
   * 额度表，一个循环调用的插件不会把用户的对话额度吃光——两档共用一条通道的话，主进程就没法
   * 分辨这次请求该记在谁的账上。
   */
  startPluginAiChat: (payload: unknown) => invoke('ai:plugin-stream-start', payload),
  /** 中断一次插件侧 AI 对话；已经结束时返回 false。 */
  abortPluginAiChat: (requestId: string) => invoke('ai:plugin-stream-abort', requestId),
  /** 读取插件可用的模型清单（每条带插件额度的剩余次数）；额度与内置对话分开算。 */
  getPluginAiModels: () => invoke('ai:plugin-models'),
  /** 订阅插件 AI 的流式增量；返回取消订阅函数。 */
  onPluginAiChunk: (callback: (payload: { requestId: string; chunk: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; chunk: string }) => callback(payload)
    // 主进程推来的分块内容。
    ipcRenderer.on('ai:plugin-chunk', listener)
    return () => ipcRenderer.removeListener('ai:plugin-chunk', listener)
  },
  /** 订阅插件 AI 对话结束（含用户主动中断）；返回取消订阅函数。 */
  onPluginAiDone: (callback: (payload: { requestId: string; aborted: boolean }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; aborted: boolean }) => callback(payload)
    // 主进程推来的结束事件。
    ipcRenderer.on('ai:plugin-done', listener)
    return () => ipcRenderer.removeListener('ai:plugin-done', listener)
  },
  /** 订阅插件 AI 对话失败；返回取消订阅函数。 */
  onPluginAiError: (callback: (payload: { requestId: string; message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; message: string }) => callback(payload)
    // 主进程推来的失败事件。
    ipcRenderer.on('ai:plugin-error', listener)
    return () => ipcRenderer.removeListener('ai:plugin-error', listener)
  },
  /**
   * 读取翻译服务状态：开没开、用的哪个模型、今天还剩几次。
   *
   * 上游地址与密钥只在服务端，这里拿不到也不需要——客户端只管把原文发出去、把译文收回来。
   */
  getTranslateConfig: () => invoke('translate:config'),
  /** 发起一次翻译流，立刻返回本次请求 id；内容通过 onTranslateChunk 陆续推来。 */
  startTranslateStream: (payload: unknown) => invoke('translate:stream-start', payload),
  /** 中断一次翻译流；已经结束时返回 false。 */
  abortTranslateStream: (requestId: string) => invoke('translate:stream-abort', requestId),
  /** 订阅翻译流的增量；返回取消订阅函数。 */
  onTranslateChunk: (callback: (payload: { requestId: string; chunk: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; chunk: string }) => callback(payload)
    // 主进程推来的分块内容。
    ipcRenderer.on('translate:chunk', listener)
    return () => ipcRenderer.removeListener('translate:chunk', listener)
  },
  /** 订阅翻译结束（含用户主动中断）；返回取消订阅函数。 */
  onTranslateDone: (callback: (payload: { requestId: string; aborted: boolean }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; aborted: boolean }) => callback(payload)
    // 主进程推来的结束事件。
    ipcRenderer.on('translate:done', listener)
    return () => ipcRenderer.removeListener('translate:done', listener)
  },
  /** 订阅翻译失败；返回取消订阅函数。 */
  onTranslateError: (callback: (payload: { requestId: string; message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string; message: string }) => callback(payload)
    // 主进程推来的失败事件。
    ipcRenderer.on('translate:error', listener)
    return () => ipcRenderer.removeListener('translate:error', listener)
  },
  registerUser: (payload: unknown) => invoke('auth:register', payload),
  /** 注册前请求邮箱验证码。 */
  sendRegisterEmailCode: (payload: unknown) => invoke('auth:send-email-code', payload),
  loginUser: (payload: unknown) => invoke('auth:login', payload),
  /** 上报本地客户端日志；登录页可匿名提交，已登录时自动绑定当前账号。 */
  uploadClientLogs: (payload?: { username?: string }) => invoke('client-logs:upload', payload),
  logoutUser: () => invoke('auth:logout'),
  /** 服务端拒绝了本地令牌（过期 / 账号被停用）时触发，此时本地登录态已被清空。 */
  onSessionExpired: (callback: () => void) => {
    const listener = () => callback()
    // 登录态失效事件监听器。
    ipcRenderer.on('auth:session-expired', listener)
    return () => ipcRenderer.removeListener('auth:session-expired', listener)
  },
  updateUserProfile: (payload: unknown) => invoke('auth:update-profile', payload),
  /** 重新拉取当前账号资料；未登录时返回 null。 */
  refreshUserProfile: () => invoke('auth:refresh-profile'),
  updateUserPassword: (payload: unknown) => invoke('auth:update-password', payload),
  uploadAvatar: (payload: unknown) => invoke('avatar:upload', payload),
  resolveAvatar: (remoteUrl: string) => invoke('avatar:resolve', remoteUrl),
  onAvatarCacheReady: (callback: (payload: { sourceUrl: string; dataUrl: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { sourceUrl: string; dataUrl: string }) => callback(payload)
    // 头像本地缓存就绪事件监听器。
    ipcRenderer.on('avatar:cache-ready', listener)
    return () => ipcRenderer.removeListener('avatar:cache-ready', listener)
  },
  copyClipboard: (text: string) => invoke('clipboard:copy', text),
  /** 读取系统剪贴板中的纯文本。 */
  readClipboardText: () => invoke('clipboard:read-text'),
  /** 读取系统剪贴板中的图片 Data URL；没有图片时返回空串。 */
  readClipboardImage: () => invoke('clipboard:read-image'),
  /** 清空系统剪贴板。 */
  clearClipboard: () => invoke('clipboard:clear'),
  /** 将图片 Data URL 写入系统剪贴板。 */
  copyClipboardImage: (dataUrl: string) => invoke('clipboard:copy-image', dataUrl),
  /**
   * 读取系统剪贴板里的文件绝对路径；没有文件时返回空数组。
   *
   * Windows 上多文件列表只在 CF_HDROP 里，Electron 读不到，主进程会起一次 PowerShell 去取
   * （约 0.5s，外面有 1 秒缓存），所以别在循环里调。
   */
  readClipboardFiles: () => invoke('clipboard:read-files'),
  /** 读取快捷识别候选本身的元数据，供宿主按扩展名过滤并排除目录。 */
  inspectFileCandidates: (paths: string[]) => invoke('file:inspect-candidates', paths),
  /** 读取一批路径的元数据（名称 / 大小 / 修改时间 / 是否目录）。 */
  fileScan: (payload: { paths: string[]; options?: PluginFileScanOptions }) => invoke('file:scan', payload),
  /** 批量判断路径是否存在，返回与入参一一对应的布尔数组。 */
  fileExists: (paths: string[]) => invoke('file:exists', paths),
  /** 批量重命名；dryRun 只预检，applied 是真正落地的映射（反着再调一次即回滚）。 */
  fileRename: (payload: PluginFileRenameRequest) => invoke('file:rename', payload),
  /** 在系统文件管理器里定位一个路径；路径已被删掉时退回打开它所在的目录。 */
  fileReveal: (path: string) => invoke('file:reveal', path),
  /** 把一批路径登记进本次会话的授权范围（rename 只肯动这些路径）。 */
  fileGrant: (paths: string[]) => invoke('file:grant', paths),
  /**
   * 交给主进程代发一次网络请求：渲染进程里的 fetch 受同源策略约束，模型网关大多不支持 CORS，
   * 主进程没有这层限制。立刻返回本次请求 id，响应体通过 onNetworkFetchChunk 陆续推来。
   */
  networkFetchStart: (payload: unknown) => invoke('network:fetch-start', payload),
  /** 中断一次代发请求（用户点「停止」）；已经结束时返回 false。 */
  networkFetchAbort: (id: string) => invoke('network:fetch-abort', id),
  /** 订阅代发请求的响应分块；返回取消订阅函数。 */
  onNetworkFetchChunk: (callback: (payload: { id: string; chunk: Uint8Array }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { id: string; chunk: Uint8Array }) => callback(payload)
    // 主进程推来的响应分块。
    ipcRenderer.on('network:fetch-chunk', listener)
    return () => ipcRenderer.removeListener('network:fetch-chunk', listener)
  },
  /** 订阅代发请求正常结束；返回取消订阅函数。 */
  onNetworkFetchEnd: (callback: (payload: { id: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { id: string }) => callback(payload)
    // 主进程推来的结束事件。
    ipcRenderer.on('network:fetch-end', listener)
    return () => ipcRenderer.removeListener('network:fetch-end', listener)
  },
  /** 订阅代发请求失败或中断；返回取消订阅函数。 */
  onNetworkFetchError: (callback: (payload: { id: string; code: string; message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { id: string; code: string; message: string }) => callback(payload)
    // 主进程推来的失败事件。
    ipcRenderer.on('network:fetch-error', listener)
    return () => ipcRenderer.removeListener('network:fetch-error', listener)
  },
  /** 读取当前账号的插件开发者申请与最新角色。 */
  getDeveloperApplication: () => invoke('developer:application'),
  /** 提交插件开发者申请。 */
  submitDeveloperApplication: (payload: unknown) => invoke('developer:apply', payload),
  /** 读取当前账号提交过的全部反馈。 */
  listFeedback: () => invoke('feedback:list'),
  /** 读取一条反馈的完整对话。 */
  getFeedbackDetail: (id: number) => invoke('feedback:detail', id),
  /** 提交一条新反馈；环境信息由主进程补齐。 */
  submitFeedback: (payload: unknown) => invoke('feedback:submit', payload),
  /** 在一条反馈里追问。 */
  replyFeedback: (payload: unknown) => invoke('feedback:reply', payload),
  /** 主动查一次反馈未读数。 */
  getFeedbackUnread: () => invoke('feedback:unread'),
  /** 上传一张反馈截图，返回图床地址。 */
  uploadFeedbackShot: (payload: unknown) => invoke('feedback:upload-shot', payload),
  onFeedbackUnreadChanged: (callback: (unread: number) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, unread: number) => callback(unread)
    // 反馈未读数变更事件监听器。
    ipcRenderer.on('feedback:unread-changed', listener)
    return () => ipcRenderer.removeListener('feedback:unread-changed', listener)
  },
  /** 读取打赏配置：开关与两张收款码地址，由后台系统设置下发，无需登录。 */
  getDonationConfig: (force = false) => invoke('donation:config', force),
  /** 列出本地调试插件，并确保静态托管服务已启动。 */
  listDevPlugins: () => invoke('dev-plugin:list'),
  /** 选择插件构建产物目录并登记为调试插件。 */
  addDevPlugin: () => invoke('dev-plugin:add'),
  /** 把拖入的目录（或目录下的 manifest.json）登记为调试插件；仅开发者专区窗口可用。 */
  addDevPluginPaths: (paths: string[]) => invoke('dev-plugin:add-paths', paths),
  /**
   * 读取拖拽项对应的本地绝对路径。
   *
   * Electron 32 起移除了 File.path，拖进来的目录只能靠 webUtils 反查；
   * 拿不到路径（例如拖的是浏览器内的选区）时返回空串，由调用方给出提示。
   */
  getDroppedPath: (file: File) => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  /** 调试插件登记发生变化（另一个窗口登记 / 移除 / 重载后由主进程推送）。 */
  onDevPluginsChanged: (callback: () => void) => {
    const listener = () => callback()
    // 调试插件列表变化事件监听器。
    ipcRenderer.on('dev-plugin:changed', listener)
    return () => ipcRenderer.removeListener('dev-plugin:changed', listener)
  },
  /** 移除一个调试插件登记。 */
  removeDevPlugin: (code: string) => invoke('dev-plugin:remove', code),
  /** 重新读取该调试插件目录下的 manifest.json。 */
  reloadDevPlugin: (code: string) => invoke('dev-plugin:reload', code),
  /** 在系统文件管理器中打开该调试插件目录。 */
  openDevPluginDirectory: (code: string) => invoke('dev-plugin:open-directory', code),
  /** 唤出主窗体并在其中打开该调试插件；仅开发者专区窗口可用。 */
  openDevPluginInMainWindow: (code: string) => invoke('dev-plugin:open-in-main', code),
  /** 主进程要求本窗口打开某个插件（开发者专区点「打开调试」时推给主窗体）。 */
  onPluginOpenRequest: (callback: (payload: { pluginCode: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { pluginCode: string }) => callback(payload)
    // 打开插件请求监听器。
    ipcRenderer.on('plugin:open-request', listener)
    return () => ipcRenderer.removeListener('plugin:open-request', listener)
  },
  togglePlugin: (code: string) => invoke('plugin:toggle', code),
  importPlugin: () => invoke('plugin:import'),
  installRemotePlugin: (payload: unknown) => invoke('plugin:install-remote', payload),
  /** 将历史商店安装保存到本地，返回更新后的插件列表。 */
  ensureLocalPlugin: (code: string) => invoke('plugin:ensure-local', code),
  listStorePlugins: (query?: unknown) => invoke('store:list-plugins', query),
  /** 拉取待审核插件（仅管理员 / 创始人；商店「审核专区」用）。 */
  listStoreReviewPlugins: () => invoke('store:list-review-plugins'),
  /** 拉取商店分类（公开接口）；拉不到回空数组，渲染层自行回落。 */
  getStoreCategories: () => invoke('store:categories'),
  getStorePlugin: (code: string) => invoke('store:get-plugin', code),
  reportStoreDownload: (code: string) => invoke('store:report-download', code),
  deletePlugin: (code: string) => invoke('plugin:delete', code),
  savePluginConfig: (payload: unknown) => invoke('plugin:save-config', payload),
  updatePluginIcon: (payload: unknown) => invoke('plugin:update-icon', payload),
  hashText: (payload: { algorithm: string; text: string }) => invoke('encoding:hash', payload),
  /** 为已安装且启用的插件打开受控独立窗口。 */
  openPluginWindow: (payload: unknown) => invoke('plugin-window:open', payload),
  /** 把插件已开着的独立窗口调到前面；返回是否命中（没命中就该在主窗体里打开）。 */
  enterPluginWindow: (payload: { pluginCode: string; initialText?: string }) => invoke('plugin-window:enter', payload),
  /** 监听主窗体推给本窗口的进入文本（插件已开着时再点「进入」）。 */
  onPluginWindowEnterText: (callback: (text: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, text: string) => callback(String(text || ''))
    // 进入文本监听器。
    ipcRenderer.on('plugin-window:enter-text', listener)
    return () => ipcRenderer.removeListener('plugin-window:enter-text', listener)
  },
  /**
   * 监听「把一条正在跑的流交给本窗口接续」。
   *
   * 只在插件已经开着独立窗口时才会来：那种情况下新窗口是现成的，交接只能作为一条事件推给
   * 已经跑着的插件。刚开出来的窗口走的是窗口上下文（getPluginWindowContext 里的 handoff）。
   */
  onPluginWindowHandoff: (callback: (payload: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    // 流交接监听器。
    ipcRenderer.on('plugin-window:handoff', listener)
    return () => ipcRenderer.removeListener('plugin-window:handoff', listener)
  },
  /**
   * 把一条正在跑的流挂到本窗口上（分离独立窗口时用）。
   *
   * 主进程会把这条流已经推过的分块**从头重放**一遍，再把后续增量改推给本窗口，
   * 所以调用方必须先把监听挂好再调它，否则重放的那段整段收不到。
   */
  attachPluginStream: (payload: { id: string }) => invoke('plugin-stream:attach', payload),
  /** 监听「本窗口那条流已经交给别的窗口了，请收手」。 */
  onPluginStreamHandoffCommitted: (callback: (payload: { id: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { id: string }) => callback(payload)
    // 流交接完成监听器。
    ipcRenderer.on('plugin-stream:handoff-committed', listener)
    return () => ipcRenderer.removeListener('plugin-stream:handoff-committed', listener)
  },
  /** 获取当前独立插件窗口的可信上下文。 */
  getPluginWindowContext: () => invoke('plugin-window:context'),
  /** 获取当前独立插件窗口的原生状态。 */
  getPluginWindowState: () => invoke('plugin-window:state'),
  /** 最小化当前独立插件窗口。 */
  minimizePluginWindow: () => invoke('plugin-window:minimize'),
  /** 切换当前独立插件窗口的最大化与还原状态。 */
  togglePluginWindowMaximize: () => invoke('plugin-window:toggle-maximize'),
  /** 监听当前独立插件窗口的最大化状态变化。 */
  onPluginWindowMaximizedChanged: (callback: (maximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized)
    // 独立插件窗口最大化状态监听器。
    ipcRenderer.on('plugin-window:maximized-changed', listener)
    return () => ipcRenderer.removeListener('plugin-window:maximized-changed', listener)
  },
  /** 关闭当前独立插件窗口。 */
  closePluginWindow: () => invoke('plugin-window:close'),
  /**
   * 把插件自己的 logo 交给主进程当窗口（任务栏）图标。
   *
   * 传图片的绝对地址（file:// 打包产物 / http(s) 远程 logo / PNG data URL）；
   * 主进程取不到就继续用 ToolZen 图标，所以拿不准时传空串也可以。
   */
  setPluginWindowIcon: (source: string) => invoke('plugin-window:set-icon', source),
  /** 打开（或聚焦）开发者专区独立窗口；非开发者账号会被主进程拒绝。 */
  openDeveloperWindow: () => invoke('developer-window:open'),
  /** 获取开发者专区窗口的原生状态。 */
  getDeveloperWindowState: () => invoke('developer-window:state'),
  /** 最小化开发者专区窗口。 */
  minimizeDeveloperWindow: () => invoke('developer-window:minimize'),
  /** 切换开发者专区窗口的最大化与还原状态。 */
  toggleDeveloperWindowMaximize: () => invoke('developer-window:toggle-maximize'),
  /** 监听开发者专区窗口的最大化状态变化。 */
  onDeveloperWindowMaximizedChanged: (callback: (maximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized)
    // 开发者专区窗口最大化状态监听器。
    ipcRenderer.on('developer-window:maximized-changed', listener)
    return () => ipcRenderer.removeListener('developer-window:maximized-changed', listener)
  },
  /** 关闭开发者专区窗口。 */
  closeDeveloperWindow: () => invoke('developer-window:close'),
  /** 打开（或聚焦）个人中心独立窗口，可指定进来停在哪个子页。 */
  openAccountWindow: (view?: string) => invoke('account-window:open', view),
  /** 读取个人中心窗口状态：open 给主窗体判断头像该聚焦还是内嵌打开，maximized 给窗口自己对标题栏图形。 */
  getAccountWindowState: () => invoke('account-window:state'),
  /** 最小化个人中心窗口。 */
  minimizeAccountWindow: () => invoke('account-window:minimize'),
  /** 切换个人中心窗口的最大化与还原状态。 */
  toggleAccountWindowMaximize: () => invoke('account-window:toggle-maximize'),
  /** 关闭个人中心窗口。 */
  closeAccountWindow: () => invoke('account-window:close'),
  /** 把个人中心收回启动器：主窗体按同一子页打开个人中心，独立窗口随即关闭。 */
  reattachAccountWindow: (view?: string) => invoke('account-window:reattach', view),
  /** 监听个人中心窗口的最大化状态变化。 */
  onAccountWindowMaximizedChanged: (callback: (maximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized)
    // 个人中心窗口最大化状态监听器。
    ipcRenderer.on('account-window:maximized-changed', listener)
    return () => ipcRenderer.removeListener('account-window:maximized-changed', listener)
  },
  /** 主窗体侧：监听个人中心窗口的开关，用来切换头像的行为。 */
  onAccountWindowChanged: (callback: (open: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, open: boolean) => callback(open)
    // 个人中心窗口开关监听器。
    ipcRenderer.on('account-window:changed', listener)
    return () => ipcRenderer.removeListener('account-window:changed', listener)
  },
  /** 个人中心窗口侧：已经开着时又被请求打开，切到请求的子页。 */
  onAccountWindowViewRequest: (callback: (view: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, view: string) => callback(view)
    // 个人中心窗口子页切换请求监听器。
    ipcRenderer.on('account-window:view-request', listener)
    return () => ipcRenderer.removeListener('account-window:view-request', listener)
  },
  /** 主窗体侧：收回启动器时按指定子页打开内嵌个人中心。 */
  onPersonalCenterOpenRequest: (callback: (view: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, view: string) => callback(view)
    // 内嵌个人中心打开请求监听器。
    ipcRenderer.on('personal-center:open', listener)
    return () => ipcRenderer.removeListener('personal-center:open', listener)
  },
  /** 监听「本地数据被另一个窗口改了」，据此重新拉一次数据。 */
  onAppDataChanged: (callback: (reason: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, reason: string) => callback(reason)
    // 本地数据变更监听器。
    ipcRenderer.on('app:data-changed', listener)
    return () => ipcRenderer.removeListener('app:data-changed', listener)
  },
  /** 全屏取色（主进程 desktopCapturer 抓屏 + 覆盖窗点选）。 */
  pickScreenColor: () => invoke('screen:pick-color'),
  /** 读取主屏幕信息，供插件布局与多屏适配使用。 */
  getPrimaryDisplay: () => invoke('screen:primary-display'),
  /** 读取全部屏幕信息，供插件布局与多屏适配使用。 */
  getAllDisplays: () => invoke('screen:all-displays'),
  /** 读取当前鼠标的屏幕坐标。 */
  getCursorScreenPoint: () => invoke('screen:cursor-point'),
  /** 读取距离指定点最近的屏幕信息。 */
  getDisplayNearestPoint: (point: { x: number; y: number }) => invoke('screen:display-nearest-point', point),
  /** 读取与指定矩形相交最多的屏幕信息。 */
  getDisplayMatching: (rect: { x: number; y: number; width: number; height: number }) => invoke('screen:display-matching', rect),
  /** 将屏幕像素坐标转换为 DIP 坐标。 */
  screenToDipPoint: (point: { x: number; y: number }) => invoke('screen:screen-to-dip-point', point),
  /** 将 DIP 坐标转换为屏幕像素坐标。 */
  dipToScreenPoint: (point: { x: number; y: number }) => invoke('screen:dip-to-screen-point', point),
  /** 将屏幕像素矩形转换为 DIP 矩形。 */
  screenToDipRect: (rect: { x: number; y: number; width: number; height: number }) => invoke('screen:screen-to-dip-rect', rect),
  /** 将 DIP 矩形转换为屏幕像素矩形。 */
  dipToScreenRect: (rect: { x: number; y: number; width: number; height: number }) => invoke('screen:dip-to-screen-rect', rect),
  /** 读取取色覆盖窗当前光标附近的小块像素。 */
  sampleScreenPick: (payload: { x: number; y: number }) => invoke('screen-pick:sample', payload),
  /** 接收取色截图就绪、清理状态与首帧光标位置。 */
  onScreenPickState: (callback: (state: { ready: boolean; x?: number; y?: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: { ready: boolean; x?: number; y?: number }) => callback(state)
    // 取色覆盖窗截图状态事件监听器。
    ipcRenderer.on('screen-pick:state', listener)
    return () => ipcRenderer.removeListener('screen-pick:state', listener)
  },
  /** 取色覆盖窗回传取色结果（null 表示取消）。 */
  completeScreenPick: (hex: string | null) => { ipcRenderer.send('screen-pick:complete', hex) },
  /** 发送系统通知。 */
  showNotification: (payload: { title: string; body?: string }) => invoke('notification:show', payload),
  /** 当前调用方所在窗口此刻是否处于激活状态（已聚焦、可见、未最小化）。 */
  isWindowActive: () => invoke('window:is-active') as Promise<boolean>,
  /** 注册插件全局快捷键（系统级，主窗口收起也有效）；返回值里的 reason 说明没注册上的原因。 */
  registerPluginShortcut: (accelerator: string) => invoke('plugin-shortcut:register', { accelerator }),
  /** 注销插件全局快捷键；不传组合键时注销当前窗口注册的全部。 */
  unregisterPluginShortcut: (accelerator?: string) => invoke('plugin-shortcut:unregister', { accelerator: accelerator || '' }),
  /** 宿主触发了插件注册的全局快捷键。 */
  onPluginShortcutTriggered: (callback: (payload: { accelerator: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { accelerator: string }) => callback(payload)
    // 插件全局快捷键触发监听器。
    ipcRenderer.on('plugin-shortcut:triggered', listener)
    return () => ipcRenderer.removeListener('plugin-shortcut:triggered', listener)
  },
  /** 宿主收回了插件注册的全局快捷键（被应用呼出键、或别的应用占用）。 */
  onPluginShortcutReleased: (callback: (payload: { accelerator: string; reason: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { accelerator: string; reason: string }) => callback(payload)
    // 插件全局快捷键失效监听器。
    ipcRenderer.on('plugin-shortcut:released', listener)
    return () => ipcRenderer.removeListener('plugin-shortcut:released', listener)
  },
  /** 显示插件文件选择对话框。 */
  showOpenDialog: (options?: unknown) => invoke('plugin:show-open-dialog', options || {}),
  /** 显示插件文件保存对话框。 */
  showSaveDialog: (options?: unknown) => invoke('plugin:show-save-dialog', options || {}),
  /**
   * 枚举可录制的屏幕与窗口（插件侧由 screen:capture 权限拦截）。
   *
   * 渲染层永远枚举不到采集源（W3C 禁止），窗口录制只能靠主进程这一次调用。
   */
  getDesktopSources: (options?: unknown) => invoke('plugin:desktop-sources', options || {}),
  /** 声明这次要采集哪个源；随后的 getDisplayMedia 由主进程据此授权。 */
  selectCaptureSource: (payload: unknown) => invoke('plugin:capture-select', payload || {}),
  /** 查询系统级媒体权限状态：'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'。 */
  getMediaAccessStatus: (type: string) => invoke('plugin:media-access-status', type),
  /** 把二进制内容写入磁盘；只受理本次会话授权过的路径。 */
  writeFileContent: (payload: unknown) => invoke('file:write-content', payload),
  /** 按偏移读取文件内容；同样只受理本次会话授权过的路径。 */
  readFileContent: (payload: unknown) => invoke('file:read-content', payload),
  /**
   * 开始在同网段播报自己的存在，返回一个 id 供 stopLanService 使用。
   *
   * 广告挂在**发起调用的窗口**上：窗口销毁时主进程自动撤下，插件不必在卸载时额外收尾。
   */
  advertiseLanService: (payload: unknown) => invoke('lan:advertise', payload),
  /** 搜一轮同网段的对端；等 timeoutMs 后返回这一轮听到的清单。 */
  discoverLanService: (payload: unknown) => invoke('lan:discover', payload),
  /** 停止播报；不传 id 时停掉本窗口登记的全部广告。 */
  stopLanService: (payload?: unknown) => invoke('lan:stop', payload || {}),
  /** 列出本机网卡地址（含回环），用于排查两台电脑是否在同一网段。 */
  getLocalAddresses: () => invoke('system:local-addresses'),
  /**
   * 列出当前已连接的网卡（只含 IPv4、不含回环）。
   *
   * 与 getLocalAddresses 的区别：那个是「这台机器有哪些地址」的老接口，含回环、含 IPv6；
   * 这个只列**可扫的网段**，每条都带 networkId 与 isDefault，插件据此选网段并识别换网。
   */
  getLanInterfaces: () => invoke('lan:interfaces'),
  /** 扫一轮指定网段；等这一轮结束（或超时、或被取消）后返回结果。 */
  scanLan: (payload: unknown) => invoke('lan:scan', payload),
  /** 取消一轮还在跑的扫描；只取消得动本窗口里本插件实例发起的那些。 */
  cancelLanScan: (payload: unknown) => invoke('lan:scan-cancel', payload),
  /**
   * 枚举本机正在监听的端口，每一条带上占用它的进程。
   *
   * 主进程要起一次系统命令（Windows 走 netstat，Linux 走 ss，macOS 走 lsof），几百毫秒起步，
   * 别放进轮询里高频调。进程信息是尽力而为：端口一定准，读不到属主时那一行照样回来，
   * 只是 pid 为 0、进程名与路径是空串。
   */
  listListeningPorts: () => invoke('ports:list'),
  /**
   * 结束一个占用端口的进程。
   *
   * **有破坏性**：这是这批插件能力里唯一会杀掉用户机器上正在跑的进程的接口，调错了就是别人的
   * 构建或调试会话凭空消失。插件必须自己先向用户确认再传 `confirmed: true`；宿主把确认做成
   * 硬性参数而不是弹窗，是因为只有插件知道用户点的是「结束 node.exe」还是「关掉这个面板」，
   * 宿主兜底弹一个通用确认框替不了这个判断。`confirmed` 不为 true 时宿主直接拒绝，不执行。
   *
   * **只按 PID 定位，不支持按端口批量杀**：一个端口可能同时被多个进程监听（SO_REUSEPORT、
   * 双栈下 tcp/tcp6 各占一条），而且端口会被快速复用——从「列出端口」到「用户点确认」之间，
   * 3000 后面很可能已经换了一个进程。按端口杀在这种场景下必然误伤，所以 `port` / `protocol`
   * 只用于结果回报，不参与定位。
   *
   * `pluginCode` 由宿主渲染层（pluginApi）注入，插件不该也不传它：同 requestSchedule，
   * 主进程从 sender 认不出是哪个插件（主窗体没登记在 pluginWindowContexts 里），只能靠入参
   * 自报身份，主进程据此按插件做权限门与审计。
   */
  killPortProcess: (payload: PortKillRequest & { pluginCode: string }) => invoke('ports:kill', payload),
  /** 把文本渲染成二维码 PNG Data URL，可直接喂给 copyClipboardImage 或 <img src>。 */
  renderQrCode: (payload: unknown) => invoke('qrcode:render', payload),
  /*
   * 输入模拟这一组：模拟按键 / 鼠标、把内容粘贴进用户正在用的外部程序、从插件拖出文件。
   *
   * 三条共同约定：
   * 1. **一律不抛错**，结果统一是 `{ ok, code?, message? }`。失败原因（原生模块没加载上、
   *    焦点交还不过、参数不合法）都属于插件该据以降级的正常分支，让插件作者去 catch 没有意义。
   * 2. **pluginCode 由渲染层注入**：插件跑在主窗口渲染层，主进程从 sender 认不出是哪个插件
   *    （主窗体没登记在 pluginWindowContexts 里），只能靠入参自报身份——同 lan:scan / schedule:*。
   * 3. **数组参数在这里复制成普通数组**：插件常把 Vue 的响应式数组直接递过来，而响应式数组是
   *    Proxy，原样过 IPC 会报 "An object could not be cloned."。
   */
  /** 模拟按下并松开一个键，可同时按住若干修饰键（键名沿用 uTools 的小写短名）。 */
  inputSimulateKey: (payload: { key: string; modifiers?: string[] }) => invokeInputSimulate('input:simulate-key', {
    key: payload.key,
    modifiers: toPlainArray(payload.modifiers)
  }),
  /** 移动鼠标到屏幕坐标（物理像素，多显示器下负坐标合法）。 */
  inputSimulateMouseMove: (payload: { x: number; y: number }) => invokeInputSimulate('input:simulate-mouse-move', {
    x: payload.x,
    y: payload.y
  }),
  /** 在指定坐标点击；坐标省略时在当前鼠标位置点。 */
  inputSimulateMouseClick: (payload: { action: 'click' | 'double-click' | 'right-click'; x?: number; y?: number }) => invokeInputSimulate('input:simulate-mouse-click', {
    action: payload.action,
    x: payload.x,
    y: payload.y
  }),
  /** 把文本粘贴进用户刚才在用的程序（临时改写剪贴板，粘完恢复）。 */
  inputPasteText: (payload: { text: string; pluginCode: string }) => invokeInputSimulate('input:paste-text', {
    text: payload.text,
    pluginCode: payload.pluginCode
  }),
  /** 把文件（或文件夹）粘贴进外部程序；路径列表会先过滤掉不存在的项。 */
  inputPasteFiles: (payload: { paths: string[]; pluginCode: string }) => invokeInputSimulate('input:paste-files', {
    paths: toPlainArray(payload.paths),
    pluginCode: payload.pluginCode
  }),
  /** 把图片粘贴进外部程序；source 可以是文件路径、data: URL 或字节数组。 */
  inputPasteImage: (payload: { source: string | number[]; pluginCode: string }) => invokeInputSimulate('input:paste-image', {
    source: toImageSource(payload.source),
    pluginCode: payload.pluginCode
  }),
  /** 逐字模拟键盘输入；只支持 ASCII 可打印字符，中文请改用 inputPasteText。 */
  inputTypeText: (payload: { text: string; pluginCode: string }) => invokeInputSimulate('input:type-text', {
    text: payload.text,
    pluginCode: payload.pluginCode
  }),
  /**
   * 把文件从插件拖到别的程序。
   *
   * **必须在 dragstart 里 preventDefault() 之后再调**：Electron 的 startDrag 只负责把文件
   * 交给系统、然后立刻返回，真正的拖拽由系统在鼠标按住的状态下完成；没有真实的 mouse down
   * 时调用不会有任何可见效果，也不报错。
   */
  inputStartDrag: (payload: { paths: string[]; pluginCode: string }) => invokeInputSimulate('input:start-drag', {
    paths: toPlainArray(payload.paths),
    pluginCode: payload.pluginCode
  }),
  /**
   * 当前环境是否支持输入模拟。**不需要权限**（只回答问题，不产生动作）。
   *
   * 原生模块在部分环境加载不上（平台缺依赖、打包漏带二进制），插件据此提前把入口藏起来，
   * 而不是等用户点了才报一句看不懂的错误。失败按「不支持」处理，不抛。
   */
  isInputSimulationAvailable: async () => {
    try {
      return Boolean(await invoke('input:available'))
    } catch {
      return false
    }
  },
  /*
   * 文档型数据库与附件。
   *
   * 与其它通道的差别：**一律不抛错**。读不到回 null、写失败回 `{ ok: false, code }`，
   * 与 `db.get/put` 的老口径一致——插件作者不该为一次磁盘写入包 try/catch，
   * 他要知道的是「这次成没成、为什么没成」。
   *
   * 附件字节走 `getAttachmentBytes` 这个单独的名字（而不是塞进 db 对象里）：
   * 它回来的是一串数字，渲染层要自己转 `Uint8Array`，混在普通查询里容易忘。
   */
  dbGetDocument: (payload: { id: string; pluginCode: string }) => invokeSafely('db:get-document', payload, null),
  dbPutDocument: (payload: { doc: unknown; pluginCode: string }) => invokeSafely('db:put-document', payload, { ok: false, id: '', code: 'failed', message: '写入失败' }),
  dbRemoveDocument: (payload: { target: unknown; pluginCode: string }) => invokeSafely('db:remove-document', payload, { ok: false, id: '', code: 'failed', message: '删除失败' }),
  dbBulkDocuments: (payload: { docs: unknown[]; pluginCode: string }) => invokeSafely('db:bulk-documents', payload, []),
  dbAllDocuments: (payload: { filter?: unknown; pluginCode: string }) => invokeSafely('db:all-documents', payload, []),
  dbPostAttachment: (payload: { id: string; data: number[]; type: string; pluginCode: string }) => invokeSafely('db:post-attachment', payload, { ok: false, id: '', code: 'failed', message: '写入附件失败' }),
  dbGetAttachment: (payload: { id: string; pluginCode: string }) => invokeSafely('db:get-attachment', payload, null),
  dbGetAttachmentType: (payload: { id: string; pluginCode: string }) => invokeSafely('db:get-attachment-type', payload, null),
  dbRemoveAttachment: (payload: { id: string; pluginCode: string }) => invokeSafely('db:remove-attachment', payload, false),
  dbStorageUsage: (payload: { pluginCode: string }) => invokeSafely('db:storage-usage', payload, { usedBytes: 0, limitBytes: 0 }),
  /** 要求宿主在录制期间不要做会话重置（避免插件页被卸载导致录制中断）。 */
  holdSessionReset: (held: boolean) => invoke('window:hold-session-reset', held),
  /** 打开桌面级区域选区覆盖层；返回屏幕坐标矩形，取消时为 null。 */
  selectScreenRegion: () => invoke('overlay:select-region'),
  /** 区域选区覆盖层回传框选结果。 */
  regionSelectDone: (rect: { x: number; y: number; width: number; height: number }) => invoke('overlay:region-done', rect),
  /** 区域选区覆盖层取消框选。 */
  regionSelectCancel: () => invoke('overlay:region-cancel'),
  /** 打开插件的置顶悬浮窗（加载插件自己的产物，进入 float 模式）。 */
  openPluginFloatWindow: (options?: unknown) => invoke('plugin-float:open', options || {}),
  /** 关闭当前插件的悬浮窗。 */
  closePluginFloatWindow: (payload?: unknown) => invoke('plugin-float:close', payload || {}),
  /** 按内容重新量一次悬浮窗尺寸。 */
  resizePluginFloatWindow: (size: unknown) => invoke('plugin-float:resize', size),
  /** 悬浮窗拖动：按下 / 拖动中 / 抬手；位移由主进程按屏幕坐标算。 */
  beginPluginFloatDrag: () => { ipcRenderer.send('plugin-float:drag-begin') },
  updatePluginFloatDrag: () => { ipcRenderer.send('plugin-float:drag-update') },
  endPluginFloatDrag: () => { ipcRenderer.send('plugin-float:drag-end') },
  /** 在插件的两个窗口之间转发一条消息（方向由主进程按发送者身份判定）。 */
  postPluginFloatMessage: (payload: unknown) => invoke('plugin-float:post', payload),
  /** 接收另一个插件窗口发来的消息；返回取消订阅函数。 */
  onPluginFloatMessage: (callback: (payload: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    // 悬浮窗消息监听器。
    ipcRenderer.on('plugin-float:message', listener)
    return () => ipcRenderer.removeListener('plugin-float:message', listener)
  },
  /** 播放系统提示音。 */
  shellBeep: () => invoke('system:beep'),
  /** 使用系统默认浏览器打开 HTTP(S) 链接。 */
  shellOpenExternal: (url: string) => invoke('system:open-external', url),
  /**
   * 把一批本地文件放进系统剪贴板（是「复制」不是「移动」）。
   *
   * 与 copyClipboard 的区别：那个进的是文本，这个进的是文件——用户在资源管理器里 Ctrl+V
   * 能直接粘出这些文件的副本。路径由插件提供、宿主不校验归属，插件别拿用户没给过的路径来调。
   */
  copyFiles: (paths: string[]) => invoke('clipboard:copy-files', paths),
  /**
   * 用系统默认程序打开一个本地路径（文件或目录）。
   *
   * 与 shellOpenExternal 的区别：那个只认 http(s) 链接、固定走浏览器，这个交给系统 shell 按
   * 文件关联决定用什么打开——打开 .pdf 就是 PDF 阅读器，打开目录就是文件管理器。
   */
  shellOpenPath: (path: string) => invoke('system:open-path', path),
  /**
   * 把一个文件或目录移进系统回收站。
   *
   * **有破坏性**：这是用户可见的删除动作（进回收站，不是永久删除），插件不要在用户没点确认的
   * 情况下自己调。路径已被别的程序移走时返回 false。
   */
  shellTrashItem: (path: string) => invoke('system:trash-item', path),
  /**
   * 取一个文件或目录的系统图标，返回 PNG Data URL；取不到时返回空串。
   *
   * size 是期望边长（像素），省略由宿主给默认值；列表里别动辄要 256，小图取回来更快。
   */
  getFileIcon: (payload: { path: string; size?: number }) => invoke('system:file-icon', payload),
  /**
   * 读取本机的设备标识。
   *
   * 这是**设备级**标识：同一台机器上所有插件、所有账号拿到的都是同一个值，只适合用来区分
   * 「这台电脑」（例如记住本机配置）。它不是账号标识，也不是每个插件一个，别拿它当用户 ID
   * 用——换台机器就变了。
   */
  getNativeId: () => invoke('system:native-id'),
  /**
   * 读取当前插件的本地数据目录（绝对路径），可读可写、长期保留。
   *
   * 目录由宿主按插件 code 隔离，插件不需要（也不应该）自己拼路径——自己拼容易拼到别的插件
   * 甚至宿主的目录上去。卸载插件时这个目录会被一并清掉。
   */
  getPluginLocalDataPath: () => invoke('system:plugin-data-path'),
  /**
   * 读取当前插件的临时目录（绝对路径），适合放可随时丢弃的中间文件。
   *
   * 与 getPluginLocalDataPath 一样由宿主按插件 code 隔离；区别是这个目录的内容随时可能被系统
   * 或宿主清理，插件不该把要长期保留的东西放这儿。
   */
  getPluginTempPath: () => invoke('system:plugin-temp-path'),
  /** 悬浮图片：创建置顶图片窗口。 */
  showFloatImage: (dataUrl: string) => invoke('float-image:show', dataUrl),
  /** 悬浮图片窗口读取自身图片内容。 */
  getFloatImageData: () => invoke('float-image:data'),
  /** 悬浮图片窗口请求等比缩放。 */
  resizeFloatImage: (size: { width: number; height: number }) => { ipcRenderer.send('float-image:resize', size) },
  /** 悬浮图片窗口按下后开始拖拽：'move' 移动窗口，方位值为等比缩放。point 为渲染层读到的屏幕坐标。 */
  beginFloatImageDrag: (mode: string, point?: { x: number; y: number }) => { ipcRenderer.send('float-image:drag-begin', mode, point) },
  /** 悬浮图片窗口拖拽中跟随光标移动 / 等比缩放。point 同上（主进程的 getCursorScreenPoint 在 XWayland 下会变陈旧）。 */
  updateFloatImageDrag: (point?: { x: number; y: number }) => { ipcRenderer.send('float-image:drag-update', point) },
  /** 悬浮图片窗口结束拖拽。 */
  endFloatImageDrag: () => { ipcRenderer.send('float-image:drag-end') },
  /** 悬浮图片窗口弹出右键菜单（复制 / 还原大小 / 关闭）。 */
  showFloatImageMenu: () => { ipcRenderer.send('float-image:menu') },
  /** 悬浮图片窗口请求关闭自身。 */
  closeFloatImage: () => { ipcRenderer.send('float-image:close') },
  /** 悬浮球窗口读取应用图标与新版本状态（一次拉齐，避免漏掉建窗时那一次推送）。 */
  getFloatBallState: () => invoke('float-ball:state'),
  /** 悬浮球按下：记录拖动起点。单击与拖动由主进程按光标位移区分。 */
  beginFloatBallDrag: () => { ipcRenderer.send('float-ball:drag-begin') },
  /** 悬浮球拖动中跟随光标移动。 */
  updateFloatBallDrag: () => { ipcRenderer.send('float-ball:drag-update') },
  /** 悬浮球抬手：走出阈值算拖动并吸边，没走出算单击呼出主窗体。 */
  endFloatBallDrag: () => { ipcRenderer.send('float-ball:drag-end') },
  /** 悬浮球弹出右键菜单（显示主窗体 / 设置 / 隐藏悬浮球 / 退出）。 */
  showFloatBallMenu: () => { ipcRenderer.send('float-ball:menu') },
  /** 悬浮球监听「有没有新版本」，用来点亮右上角红点。 */
  onFloatBallUpdateState: (callback: (available: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, available: boolean) => callback(available)
    // 悬浮球新版本提示监听器。
    ipcRenderer.on('float-ball:update-state', listener)
    return () => ipcRenderer.removeListener('float-ball:update-state', listener)
  },
  onShortcutClipboardImageCandidate: (callback: (dataUrl: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, dataUrl: string) => callback(dataUrl)
    // 快捷键唤出时剪贴板图片候选监听器。
    ipcRenderer.on('shortcut:clipboard-image-candidate', listener)
    return () => ipcRenderer.removeListener('shortcut:clipboard-image-candidate', listener)
  },
  /**
   * 快捷键唤出时剪贴板图片的读取状态。
   *
   * 读图与 PNG 编码要等窗口稳定之后才做，这中间有一两秒空档，渲染层靠这条事件先把
   * 「正在读取」亮起来；真没有图可读时主进程也会补一条 empty，不留一个转不完的圈。
   */
  onShortcutClipboardImageState: (callback: (phase: 'pending' | 'empty') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, phase: 'pending' | 'empty') => callback(phase)
    // 快捷键唤出时剪贴板图片读取状态监听器。
    ipcRenderer.on('shortcut:clipboard-image-state', listener)
    return () => ipcRenderer.removeListener('shortcut:clipboard-image-state', listener)
  },
  /**
   * 快捷键唤出时剪贴板里的文件路径。
   *
   * 读文件要起一次 PowerShell，所以这条事件来得比窗口晚：读到文件才发路径，没有文件（或读的过程中
   * 窗口已经被收起）就发一个空数组，让渲染层把上一次的候选收掉。
   */
  onShortcutClipboardFileCandidate: (callback: (paths: string[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, paths: string[]) => callback(Array.isArray(paths) ? paths : [])
    // 快捷键唤出时剪贴板文件候选监听器。
    ipcRenderer.on('shortcut:clipboard-file-candidate', listener)
    return () => ipcRenderer.removeListener('shortcut:clipboard-file-candidate', listener)
  },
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
  requestSchedule: (payload: unknown) => invoke('schedule:request', payload),
  /** 列出本插件已申请的全部定时任务；pluginCode 同样由 pluginApi 注入。 */
  getSchedules: (payload: unknown) => invoke('schedule:list', payload),
  /** 移除一个已申请的定时任务；不存在的 code 返回 false。pluginCode 同样由 pluginApi 注入。 */
  removeSchedule: (payload: unknown) => invoke('schedule:remove', payload),
  /**
   * 向宿主报到「本插件页已经挂上来了」。
   *
   * 用途是**插件未运行时也能被定时任务拉起**：主进程触发时若没有任何窗口报到过，就先把插件
   * 拉起来，等它报到后补发那次触发。所以必须在**插件页挂载时、订阅任何事件之前**调用——
   * 报到晚了会漏掉宿主补发的那一批触发。
   *
   * 不需要任何权限：它只是「我在这儿」，不读也不改用户数据。pluginCode 由 pluginApi 注入。
   */
  ackScheduleReady: (payload: unknown) => invoke('schedule:ready', payload),
  /**
   * 订阅定时任务触发（主进程推来）；返回取消订阅函数。
   *
   * 宿主会把**所有**插件的触发都广播到这个窗口（主进程分不清窗口里挂的是哪个插件），
   * 所以回调收到的 payload 带 pluginCode，由 pluginApi 侧按它过滤出自己的那条。
   */
  onScheduleTrigger: (callback: (payload: { pluginCode: string; code: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { pluginCode: string; code: string }) => callback(payload)
    // 定时任务触发事件监听器。
    ipcRenderer.on('schedule:trigger', listener)
    return () => ipcRenderer.removeListener('schedule:trigger', listener)
  },
  /**
   * 登记 / 覆盖一条插件的「动态功能」（按 code 去重，同 code 再调就是覆盖旧定义）。
   *
   * 走 IPC 而不是留在渲染层，是因为动态功能要持久化到本地数据：插件下次启动时宿主得先把它
   * 读回来，才能参与搜索匹配。
   *
   * `pluginCode` 由宿主渲染层（pluginApi）注入，插件伪造不了：插件跑在主窗口渲染层，主进程从
   * sender 认不出是哪个插件（主窗体没登记在 pluginWindowContexts 里），只能靠入参自报身份，
   * 主进程据此把这条动态功能归属到对应插件——同 requestSchedule 的做法。
   */
  setPluginFeature: (payload: unknown) => invoke('plugin-feature:set', payload),
  /** 读取插件已登记的动态功能；`codes` 收窄要读哪几条，不传即全部。pluginCode 同样由 pluginApi 注入。 */
  getPluginFeatures: (payload: unknown) => invoke('plugin-feature:list', payload),
  /** 移除一条已登记的动态功能；不存在的 code 返回 false。pluginCode 同样由 pluginApi 注入。 */
  removePluginFeature: (payload: unknown) => invoke('plugin-feature:remove', payload),
  saveSettings: (settings: unknown) => invoke('settings:save', settings),
  /** 仅预览窗口透明度，不落盘。 */
  previewWindowOpacity: (opacity: number) => invoke('window:set-opacity', opacity),
  getAutoLaunchStatus: () => invoke('settings:auto-launch-status'),
  getSystemTheme: () => invoke('theme:system'),
  onThemeSettingChanged: (callback: (theme: 'light' | 'dark' | 'system') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, theme: 'light' | 'dark' | 'system') => callback(theme)
    // 应用主题设置变化事件监听器。
    ipcRenderer.on('theme:setting-changed', listener)
    return () => ipcRenderer.removeListener('theme:setting-changed', listener)
  },
  onSystemThemeChanged: (callback: (theme: 'light' | 'dark') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, theme: 'light' | 'dark') => callback(theme)
    // 系统主题变化事件监听器。
    ipcRenderer.on('theme:system-changed', listener)
    return () => ipcRenderer.removeListener('theme:system-changed', listener)
  },
  getDefaultTitleBarStyle: () => invoke('settings:default-titlebar-style'),
  onTitleBarStyleChanged: (callback: (titleBarStyle: 'mac' | 'win') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, titleBarStyle: 'mac' | 'win') => callback(titleBarStyle)
    // 标题栏风格设置变化事件监听器。
    ipcRenderer.on('titlebar:style-changed', listener)
    return () => ipcRenderer.removeListener('titlebar:style-changed', listener)
  },
  getUpdateState: () => invoke('settings:update-state'),
  checkUpdate: () => invoke('settings:check-update'),
  downloadUpdate: () => invoke('settings:download-update'),
  cancelUpdate: () => invoke('settings:cancel-update'),
  onUpdateStateChanged: (callback: (state: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state)
    // 应用更新状态变化事件监听器。
    ipcRenderer.on('settings:update-state-changed', listener)
    return () => ipcRenderer.removeListener('settings:update-state-changed', listener)
  },
  exportData: () => invoke('data:export'),
  importData: () => invoke('data:import'),
  testWebDavConnection: (settings: unknown) => invoke('webdav:test', settings),
  backupToWebDav: (settings: unknown) => invoke('webdav:backup', settings),
  listWebDavBackups: (settings: unknown) => invoke('webdav:list-backups', settings),
  restoreWebDavBackup: (payload: unknown) => invoke('webdav:restore', payload),
  testSyncConnection: () => invoke('sync:test'),
  loginServer: (payload: unknown) => invoke('sync:login', payload),
  pullServerData: () => invoke('sync:pull'),
  listApplications: (forceRescan?: boolean) => invoke('application:list', Boolean(forceRescan)),
  openApplication: (payload: unknown) => invoke('application:open', payload),
  showApplicationInFolder: (applicationPath: string) => invoke('application:show-item-in-folder', applicationPath),
  openApplicationAsAdmin: (payload: unknown) => invoke('application:open-as-admin', payload),
  openExternalUrl: (url: string) => invoke('web:open-external', url),
  /** 显示并聚焦 ToolZen 主窗口。 */
  showMainWindow: () => invoke('window:show'),
  /** 读取应用名称。 */
  getAppName: () => invoke('app:name'),
  /** 读取应用版本。 */
  getAppVersion: () => invoke('app:version'),
  /** 读取当前运行平台。 */
  getPlatform: () => process.platform,
  /** 读取系统标准目录（视频 / 下载 / 桌面…），插件做自动保存时要用。 */
  getStandardPaths: () => invoke('system:standard-paths'),
  listRecentLaunchers: () => invoke('recent-launcher:list'),
  addRecentLauncher: (payload: unknown) => invoke('recent-launcher:add', payload),
  deleteRecentLauncher: (id: number) => invoke('recent-launcher:delete', id),
  listPinnedLaunchers: () => invoke('launcher-pin:list'),
  togglePinnedLauncher: (payload: unknown) => invoke('launcher-pin:toggle', payload),
  deletePinnedLauncher: (itemKey: string) => invoke('launcher-pin:delete', itemKey),
  reorderPinnedLaunchers: (itemKeys: string[]) => invoke('launcher-pin:reorder', itemKeys),
  listLogs: () => invoke('log:list'),
  clearLogs: () => invoke('log:clear'),
  listSearchHistory: () => invoke('search-history:list'),
  addSearchHistory: (payload: unknown) => invoke('search-history:add', payload),
  deleteSearchHistory: (id: number) => invoke('search-history:delete', id),
  clearSearchHistory: () => invoke('search-history:clear'),
  suspendGlobalShortcut: () => invoke('shortcut:suspend-recording'),
  resumeGlobalShortcut: () => invoke('shortcut:resume-recording'),
  onShortcutRecordingCaptured: (callback: (shortcut: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, shortcut: string) => callback(shortcut)
    // 主进程快捷键捕获事件监听器。
    ipcRenderer.on('shortcut:recording-captured', listener)
    return () => ipcRenderer.removeListener('shortcut:recording-captured', listener)
  },
  onShortcutClipboardCandidate: (callback: (text: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, text: string) => callback(text)
    // 快捷键唤出时剪贴板候选内容监听器。
    ipcRenderer.on('shortcut:clipboard-candidate', listener)
    return () => ipcRenderer.removeListener('shortcut:clipboard-candidate', listener)
  },
  onWindowHidden: (callback: () => void) => {
    const listener = () => callback()
    // 主窗口隐藏事件监听器。
    ipcRenderer.on('window:hidden', listener)
    return () => ipcRenderer.removeListener('window:hidden', listener)
  },
  onWindowShown: (callback: () => void) => {
    const listener = () => callback()
    // 主窗口显示事件监听器。
    ipcRenderer.on('window:shown', listener)
    return () => ipcRenderer.removeListener('window:shown', listener)
  },
  onApplicationsChanged: (callback: (applications: unknown) => void) => {
    const listener = (_event: unknown, applications: unknown) => callback(applications)
    // 应用入口目录变更事件监听器：新装/卸载软件后主进程主动推来最新列表。
    ipcRenderer.on('application:changed', listener)
    return () => ipcRenderer.removeListener('application:changed', listener)
  },
  onApplicationIconsUpdated: (callback: (icons: Record<string, string>) => void) => {
    const listener = (_event: unknown, icons: Record<string, string>) => callback(icons)
    // 图标后台补齐事件监听器：按图标缓存键增量下发，不重传整份列表。
    ipcRenderer.on('application:icons-updated', listener)
    return () => ipcRenderer.removeListener('application:icons-updated', listener)
  },
  onWindowSessionReset: (callback: () => void) => {
    const listener = () => callback()
    // 主进程要求在窗口显示前完成会话重置的事件监听器。
    ipcRenderer.on('window:session-reset', listener)
    return () => ipcRenderer.removeListener('window:session-reset', listener)
  },
  notifyWindowSessionResetDone: () => ipcRenderer.send('window:session-reset-done'),
  onWindowFocusSearch: (callback: () => void) => {
    const listener = () => callback()
    // 快捷键唤出后请求聚焦搜索框事件监听器。
    ipcRenderer.on('window:focus-search', listener)
    return () => ipcRenderer.removeListener('window:focus-search', listener)
  },
  resizeWindowHeight: (payload: { height: number; minimumHeight?: number; animate?: boolean; durationMs?: number }) => invoke('window:resize-height', payload),
  holdWindowVisible: () => invoke('window:hold-visible'),
  releaseWindowVisible: () => invoke('window:release-visible'),
  /**
   * 声明「检查更新 / 更新确认框」是否需要主窗体保持显示。
   *
   * 与上面那对计数锁分开：确认框会一直开着等用户按，占锁与还锁跨了多次往返，只能由渲染层
   * 按状态声明。主进程侧是单槽幂等的，重复声明同一个值不做事。
   */
  holdUpdateWindowVisible: (held: boolean) => invoke('window:hold-update-visible', held),
  /**
   * 声明主窗体当前是不是停在启动器主页面（搜索页）。
   *
   * 主进程据此决定快捷键唤出时读不读剪贴板：用户在插件页、个人中心或商店里，唤出是回来看手上
   * 那摊事的，不该被剪贴板内容顶掉。只有主窗体那一路的声明算数，独立窗口推过来会被忽略。
   */
  setClipboardInspectEnabled: (enabled: boolean) => invoke('window:clipboard-inspect-enabled', enabled),
  /**
   * 声明主窗体上有没有「用户正在办的事」（登录/注册页、待处理的更新）。
   *
   * 按住的是「失焦不隐藏」这把挡板，不会把窗口拽上屏幕：登录框里正敲密码、或者只是查到个新版本，
   * 都不该让隐藏着的启动器自己弹出来。只有主窗体那一路的声明算数。
   */
  holdWindowBlurVisible: (held: boolean) => invoke('window:hold-blur-visible', held),
  /**
   * 按住主窗体上某片区域开始拖动窗口。
   *
   * 这条通道是给「同一片区域既要拖窗口、又要接双击」的地方用的：换成
   * -webkit-app-region: drag 的话按下就被系统当成拖原生标题栏，DOM 侧一点事件都收不到。
   *
   * `point` 是渲染层从指针事件里读到的屏幕坐标（`event.screenX/screenY`）。带上它是因为
   * 主进程的 `screen.getCursorScreenPoint()` 在 XWayland 下会变陈旧，窗口会拖不动。
   */
  beginWindowDrag: (point?: Electron.Point) => { ipcRenderer.send('window:drag-begin', point) },
  /** 拖动中让主窗体跟上光标，位移按渲染层给的屏幕坐标算（理由见 beginWindowDrag）。 */
  updateWindowDrag: (point?: Electron.Point) => { ipcRenderer.send('window:drag-update', point) },
  /** 结束主窗体拖动。 */
  endWindowDrag: () => { ipcRenderer.send('window:drag-end') },
  minimizeWindow: () => invoke('window:minimize'),
  closeWindow: () => invoke('window:close'),
}
// 渲染进程可访问的安全 API。

contextBridge.exposeInMainWorld('toolzen', api)
