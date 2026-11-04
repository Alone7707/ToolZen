const storageKey = 'toolzen-browser-data'
// Browser preview storage key.
const donationFixtureKey = 'toolzen-browser-donation'
// Browser preview donation fixture key（见 readBrowserDonation）。
const previewApplicationIcon = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2264%22 height=%2264%22 viewBox=%220 0 64 64%22%3E%3Crect width=%2264%22 height=%2264%22 rx=%2214%22 fill=%22%231fb6ff%22/%3E%3Cpath d=%22M18 20h28v24H18z%22 fill=%22white%22 opacity=%22.92%22/%3E%3Cpath d=%22M22 24h20v4H22zm0 8h20v4H22z%22 fill=%22%231fb6ff%22/%3E%3C/svg%3E'
// Browser preview application icon.

/*
 * 浏览器预览里的文档型数据库实现。
 *
 * **真实现，而不是假桩**：文档存储是纯数据操作，浏览器完全能还原语义——包括 `_rev` 冲突。
 * 若在预览里一律回成功，插件作者会以为「不用处理冲突」，到真机上才发现。这里与
 * `pluginDb.ts` 用同一套判据（id 字符集、rev 规则、单条体积上限），只是把落盘换成内存 Map。
 */
const mockDocuments = new Map<string, Record<string, unknown>>()
// 预览里的文档表。
const mockAttachments = new Map<string, { data: number[]; type: string }>()
// 预览里的附件表。
const MOCK_DOC_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/
// 与主进程 pluginDb 同一套 id 规则（冒号等 Windows 非法字符不在其中）。

/** 生成一个 rev（预览里只需要「每次都不一样」）。 */
function mockNextRev(): string {
  return 'preview-' + Math.random().toString(36).slice(2, 10)
}

/** 写一条文档。 */
function mockDbPut(doc: unknown): PluginDbResult {
  if (!doc || typeof doc !== 'object') return { ok: false, id: '', code: 'invalid', message: '文档必须是对象' }
  const record = doc as { _id?: unknown; _rev?: unknown }
  const id = typeof record._id === 'string' ? record._id : ''
  if (!MOCK_DOC_ID_PATTERN.test(id) || id.includes('..')) {
    return { ok: false, id, code: 'invalid', message: '文档 _id 只能包含字母、数字、点、下划线、连字符，长度 1-200' }
  }
  const existing = mockDocuments.get(id)
  const givenRev = typeof record._rev === 'string' ? record._rev : ''
  if (existing) {
    if (!givenRev) return { ok: false, id, code: 'conflict', message: '更新已有文档必须带 _rev' }
    if (existing._rev !== givenRev) return { ok: false, id, code: 'conflict', message: `_rev 已过期（当前是 ${String(existing._rev)}）` }
  } else if (givenRev) {
    return { ok: false, id, code: 'conflict', message: '_rev 指向的文档已不存在' }
  }
  const { _deleted: _ignored, ...rest } = record as Record<string, unknown>
  const rev = mockNextRev()
  mockDocuments.set(id, { ...rest, _id: id, _rev: rev })
  return { ok: true, id, rev }
}

/** 删一条文档。 */
function mockDbRemove(target: unknown): PluginDbResult {
  const id = typeof target === 'string'
    ? target
    : (target && typeof target === 'object' ? String((target as { _id?: unknown })._id ?? '') : '')
  if (!MOCK_DOC_ID_PATTERN.test(id)) return { ok: false, id, code: 'invalid', message: '文档 _id 不合法' }
  const existing = mockDocuments.get(id)
  if (!existing) return { ok: false, id, code: 'not-found', message: '文档不存在' }
  const givenRev = typeof target === 'object' && target ? (target as { _rev?: unknown })._rev : undefined
  if (typeof givenRev === 'string' && givenRev !== existing._rev) {
    return { ok: false, id, code: 'conflict', message: `_rev 已过期（当前是 ${String(existing._rev)}）` }
  }
  mockDocuments.delete(id)
  return { ok: true, id }
}

/** 读一条文档。 */
function mockDbGet(id: string): PluginDbDoc | null {
  const found = mockDocuments.get(String(id ?? ''))
  return found ? (found as PluginDbDoc) : null
}

/** 批量列举，三种过滤与主进程一致。 */
function mockDbList(filter?: unknown): PluginDbDoc[] {
  let ids = [...mockDocuments.keys()]
  if (Array.isArray(filter)) {
    const wanted = new Set(filter.filter((item): item is string => typeof item === 'string'))
    ids = ids.filter((id) => wanted.has(id))
  } else if (typeof filter === 'string' && filter) {
    ids = ids.filter((id) => id.startsWith(filter))
  }
  return ids.sort().map((id) => mockDocuments.get(id) as PluginDbDoc)
}

/** 存一个附件（只建不改）。 */
function mockDbPostAttachment(id: string, data: number[], type: string): PluginDbResult {
  if (!MOCK_DOC_ID_PATTERN.test(String(id ?? ''))) return { ok: false, id: String(id ?? ''), code: 'invalid', message: '附件 id 不合法' }
  if (!Array.isArray(data)) return { ok: false, id, code: 'invalid', message: '附件必须是字节数组' }
  if (mockAttachments.has(id)) return { ok: false, id, code: 'conflict', message: '附件已存在' }
  if (data.length > 10 * 1024 * 1024) return { ok: false, id, code: 'quota', message: '单个附件最大 10 MB' }
  mockAttachments.set(id, { data: [...data], type: String(type || 'application/octet-stream') })
  return { ok: true, id }
}

const removedBrowserBuiltinPluginCodes = new Set(['json_formatter', 'base64_tool', 'url_codec', 'timestamp_converter', 'qrcode_generator', 'text_tool', 'calculator'])
// Removed legacy builtin plugin codes.
const browserBuiltinPluginCodes = new Set(['encoding_assistant', 'json_toolbox', 'color_picker', 'float_image', 'ai_chat', 'ai_translate'])
// Official builtin plugin codes available in browser preview.

/**
 * 返回浏览器预览所在平台的默认快捷键。
 */
function getBrowserPlatformDefaultShortcut(): string {
  const platformIdentity = `${navigator.platform} ${navigator.userAgent}`.toLowerCase()
  // 浏览器暴露的平台标识。
  if (platformIdentity.includes('mac')) return 'Alt+Space'
  if (platformIdentity.includes('linux')) return 'Control+Alt+Space'
  return 'CommandOrControl+Space'
}

/**
 * 迁移浏览器预览中保存的旧版统一默认快捷键。
 */
function normalizeBrowserShortcut(shortcut?: string): string {
  const platformDefault = getBrowserPlatformDefaultShortcut()
  // 当前平台默认快捷键。
  if (!shortcut || (shortcut === 'CommandOrControl+Space' && platformDefault !== 'CommandOrControl+Space')) return platformDefault
  return shortcut
}

const initialData: AppData = {
  users: [],
  currentUserId: null,
  currentUser: null,
  plugins: [
    { id: 1, name: '编码助手', code: 'encoding_assistant', description: '编码、解码、哈希与常用格式转换', keywords: ['encode', 'decode', 'base64', 'url', 'unicode', 'hash', '编码', '解码'], enabled: true, pluginType: 'builtin', official: true, version: '1.0.0', author: 'system', icon: '<>', tone: 'sky' },
    { id: 2, name: 'JSON', code: 'json_toolbox', description: '官方内置插件：支持 JSON 美化、压缩、校验及 URL Params 转换。', keywords: ['json', 'format', 'pretty', 'compress', 'url params', 'JSON', '参数转换'], enabled: true, pluginType: 'builtin', official: true, version: '1.1.0', author: 'ToolZen Official', icon: '{}', tone: 'violet', permissions: ['clipboard:write'] },
    { id: 3, name: '取色面板', code: 'color_picker', description: '官方内置插件：一键全屏取色并复制 HEX 色值，可设置全局取色快捷键。', keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色', '拾色', '面板'], enabled: true, pluginType: 'builtin', official: true, version: '1.2.0', author: 'ToolZen Official', icon: '🎨', tone: 'rose', permissions: ['clipboard:write'], features: [
      { name: '取色面板', description: '一键全屏取色，查看最近取色并复制色值', code: 'main' },
      { name: '全屏取色', description: '打开插件直接开始屏幕取色，可取任意窗口颜色', code: 'pick_color', cmds: ['取色', 'color', 'cp'] },
      { name: '取色快捷键', description: '在面板里录制一个全局快捷键，任意应用中按下即取色并复制' },
      { name: '自动复制', description: '取色完成自动复制 HEX 到剪贴板' }
    ] },
    { id: 4, name: '悬浮图片', code: 'float_image', description: '官方内置插件：把剪贴板或粘贴的图片悬浮在屏幕最上层。', keywords: ['image', 'pin', 'float', '悬浮', '图片', '贴图'], enabled: true, pluginType: 'builtin', official: true, version: '1.0.0', author: 'ToolZen Official', icon: '🖼️', tone: 'amber', permissions: ['clipboard:read'] },
    { id: 5, name: 'AI 对话', code: 'ai_chat', description: '官方内置插件：多服务商、多模型的 AI 对话助手。登录后可直接用平台内置服务（每日有免费次数），也可以添加自己的服务商与密钥。支持读取网址等内置工具。', keywords: ['ai', 'chat', '对话', '聊天', '问答', 'gpt', 'claude', 'deepseek', '大模型', '助手', '联网', '读网页'], enabled: true, pluginType: 'builtin', official: true, version: '1.1.0', author: 'ToolZen Official', icon: '💬', tone: 'violet', permissions: ['network:fetch', 'clipboard:write', 'clipboard:read'] },
    { id: 6, name: 'AI翻译', code: 'ai_translate', description: '官方内置插件：流式 AI 翻译，支持多目标语言与格式保留。模型与密钥由后台统一配置，客户端不接触。', keywords: ['translate', '翻译', 'ai翻译', '英文翻译', '中译英', 'fy'], enabled: true, pluginType: 'builtin', official: true, version: '1.0.0', author: 'ToolZen Official', icon: 'A文', tone: 'mint', permissions: ['clipboard:read', 'clipboard:write'] }
  ],
  logs: [],
  searchHistory: [],
  recentLaunchers: [],
  pinnedLaunchers: [],
  settings: {
    shortcut: getBrowserPlatformDefaultShortcut(),
    colorPickerShortcut: '',
    theme: 'system',
    titleBarStyle: 'win',
    launcherLayout: 'grid',
    searchHistoryEnabled: true,
    maxSearchHistory: 100,
    opacity: 96,
    sessionResetSeconds: 30,
    autoLaunch: false,
    autoUpdate: true,
    floatBallEnabled: true,
    floatBallAutoStart: true,
    apiBaseUrl: 'http://localhost:15192',
    syncEnabled: false,
    serverToken: '',
    webdavUrl: '',
    webdavUsername: '',
    webdavPassword: '',
    webdavRemotePath: '/ToolZen/backups'
  }
}
// Default browser preview data.

/** Official builtin plugin clipboard rules for legacy installs. */
const browserOfficialClipboardRules: Record<string, PluginClipboardRule[]> = {
  json_toolbox: [
    { name: 'JSON 对象/数组', pattern: 'JSON 对象/数组', example: '{}', action: '打开 JSON', matchType: 'json' },
    {
      name: 'URL Params',
      pattern: 'key=value 参数串',
      example: 'id=1&tag=a',
      action: '打开 JSON 转换',
      matchType: 'regex',
      regex: '^(?:https?:\\/\\/[^\\s]+\\?[^\\s#]+(?:#[^\\s]*)?|\\??[^\\s?&#=]+=[^\\s#]*(?:&[^\\s#]*)*)$',
      regexFlags: 'i'
    }
  ],
  // 与客户端种子里的那条保持一致：外文文本（不含中日韩字符、且含字母）落在搜索框里就算命中。
  ai_translate: [
    {
      name: '外文文本',
      pattern: '不含中日韩字符、且含字母的文本（纯数字不算）',
      example: 'Command failed with exit code',
      action: '调用 AI翻译',
      matchType: 'regex',
      regex: '^(?![\\[{<])(?!https?:\\/\\/)[^\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]*[A-Za-z\\u00c0-\\u024f\\u0370-\\u03ff\\u0400-\\u04ff][^\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]*$'
    }
  ]
}

/** Official builtin plugin tones for legacy installs (match store catalog). */
const browserOfficialTones: Record<string, string> = { json_toolbox: 'violet', color_picker: 'rose', float_image: 'amber' }

/**
 * Merge builtin preview plugins with stored plugins.
 */
function mergeBrowserPlugins(plugins: PluginRecord[]): PluginRecord[] {
  const pluginMap = new Map<string, PluginRecord>()
  // Plugin map by code.
  for (const plugin of initialData.plugins) pluginMap.set(plugin.code, plugin)
  for (const plugin of plugins) {
    if (plugin.pluginType === 'builtin' && !browserBuiltinPluginCodes.has(plugin.code)) continue
    pluginMap.set(plugin.code, { ...pluginMap.get(plugin.code), ...plugin })
  }
  return Array.from(pluginMap.values()).map((plugin) => {
    const officialSeed = initialData.plugins.find((item) => item.code === plugin.code && item.official)
    // Official seeds stay default-installed even if an older preview state omitted the flag.
    const withOfficial = officialSeed
      ? { ...plugin, ...officialSeed, id: plugin.id, config: plugin.config || {}, entry: undefined }
      : plugin
    const withTone = !withOfficial.tone && browserOfficialTones[withOfficial.code] ? { ...withOfficial, tone: browserOfficialTones[withOfficial.code] } : withOfficial
    // Legacy installs get the official store tone.
    const defaults = browserOfficialClipboardRules[withTone.code]
    // Official defaults for this plugin.
    if (!defaults?.length) return withTone
    const existing = withTone.clipboardRules || []
    // Existing rules.
    const names = new Set(existing.map((rule) => String(rule.name || '').trim().toLowerCase()))
    // Existing rule names.
    const missing = defaults.filter((rule) => !names.has(String(rule.name || '').trim().toLowerCase()))
    // Missing official rules.
    if (!missing.length) return withTone
    return { ...withTone, clipboardRules: [...existing, ...missing] }
  })
}

/**
 * 清理浏览器预览未登录状态下的插件安装记录，只保留官方内置插件。
 */
function normalizeBrowserUnauthenticatedPluginState(data: AppData): void {
  if (data.currentUserId != null && data.currentUser) return
  data.currentUserId = null
  data.currentUser = null
  data.plugins = mergeBrowserPlugins(data.plugins.filter((plugin) => plugin.pluginType === 'builtin' || browserBuiltinPluginCodes.has(plugin.code)))
}

/**
 * Remove legacy plugin entries from preview recent usage.
 */
function normalizeBrowserRecentLaunchers(items: RecentLauncher[], plugins: PluginRecord[]): RecentLauncher[] {
  const installedCodes = new Set(plugins.map((plugin) => plugin.code))
  // 当前仍保留的插件编码。
  const seenPluginKeys = new Set<string>()
  // Plugin keys already retained.
  return items.flatMap((item) => {
    if (item.itemType !== 'plugin') return [item]
    const cleanItem = { ...item } as RecentLauncher & { seedText?: string }
    // Remove input content persisted by older preview builds.
    delete cleanItem.seedText
    const pluginCode = (item.pluginCode || item.itemKey.replace('plugin:', '')).split('#')[0]
    // Plugin code represented by the recent item.
    if (pluginCode === 'encoding_assistant' || removedBrowserBuiltinPluginCodes.has(pluginCode)) return []
    if (!installedCodes.has(pluginCode)) return []
    const itemKey = `plugin:${pluginCode}`
    // Keep one recent record per plugin.
    if (seenPluginKeys.has(itemKey)) return []
    seenPluginKeys.add(itemKey)
    const plugin = plugins.find((candidate) => candidate.code === pluginCode)
    return [{ ...cleanItem, itemKey, pluginCode, description: plugin?.description || cleanItem.description }]
  })
}

/**
 * Remove legacy plugin entries from preview pinned launchers.
 */
function normalizeBrowserPinnedLaunchers(items: PinnedLauncher[], plugins: PluginRecord[]): PinnedLauncher[] {
  const installedCodes = new Set(plugins.map((plugin) => plugin.code))
  // 当前仍保留的插件编码。
  return items.filter((item) => {
    if (item.itemType !== 'plugin' || !item.itemKey.startsWith('plugin:')) return true
    const pluginCode = item.itemKey.replace('plugin:', '')
    // Plugin code represented by the pinned item.
    return pluginCode !== 'encoding_assistant' && !removedBrowserBuiltinPluginCodes.has(pluginCode) && installedCodes.has(pluginCode)
  })
}

/**
 * Read the donation fixture from preview storage.
 *
 * 预览模式没有服务端可问，默认按「后台没开打赏」处理：菜单不出现，与真机上关掉开关时一致。
 * 单独留一个存储键是为了取证脚本（scripts/shot-donation-panel.mjs）——window.toolzen 在模块
 * 初始化时就装好了，脚本没办法在应用启动之前替换掉它，只能靠启动前写进去的这份样本。
 */
function readBrowserDonation(): DonationConfig {
  const empty: DonationConfig = { enabled: false, alipayQr: '', wechatQr: '' }
  // 没有样本时的兜底。
  try {
    const stored = localStorage.getItem(donationFixtureKey)
    // 序列化的打赏样本。
    if (!stored) return empty
    const parsed = JSON.parse(stored) as Partial<DonationConfig>
    // 解析后的样本。
    return {
      enabled: Boolean(parsed.enabled),
      alipayQr: String(parsed.alipayQr || ''),
      wechatQr: String(parsed.wechatQr || '')
    }
  } catch {
    // 样本坏了就当没配：预览模式下不值得为它抛错。
    return empty
  }
}

/**
 * Read browser preview data from localStorage.
 */
function readBrowserData(): AppData {
  const storedData = localStorage.getItem(storageKey)
  // Serialized local preview data.
  if (!storedData) return structuredClone(initialData)
  const parsedData = JSON.parse(storedData) as Partial<AppData>
  // Parsed preview data.
  const plugins = mergeBrowserPlugins(parsedData.plugins || [])
  // Installed preview plugins.
  const recentLaunchers = normalizeBrowserRecentLaunchers(parsedData.recentLaunchers || [], plugins)
  // Recent records without legacy input content.
  const searchHistory = (parsedData.searchHistory || []).filter((item) => item.resultType !== '快捷识别')
  // Remove raw plugin input saved by older preview builds.
  const data: AppData = {
    ...structuredClone(initialData),
    ...parsedData,
    users: parsedData.users || [],
    plugins,
    logs: parsedData.logs || [],
    searchHistory,
    recentLaunchers,
    pinnedLaunchers: normalizeBrowserPinnedLaunchers(parsedData.pinnedLaunchers || [], plugins),
    settings: { ...initialData.settings, ...(parsedData.settings || {}), shortcut: normalizeBrowserShortcut(parsedData.settings?.shortcut) }
  }
  normalizeBrowserUnauthenticatedPluginState(data)
  // 未登录时只保留官方内置插件。
  data.recentLaunchers = normalizeBrowserRecentLaunchers(data.recentLaunchers, data.plugins)
  // 按当前插件列表清理最近使用记录。
  data.pinnedLaunchers = normalizeBrowserPinnedLaunchers(data.pinnedLaunchers, data.plugins)
  // 按当前插件列表清理固定记录。
  if (
    JSON.stringify(data.recentLaunchers) !== JSON.stringify(parsedData.recentLaunchers || [])
    || JSON.stringify(searchHistory) !== JSON.stringify(parsedData.searchHistory || [])
    || JSON.stringify(data.plugins) !== JSON.stringify(parsedData.plugins || [])
    || JSON.stringify(data.pinnedLaunchers) !== JSON.stringify(parsedData.pinnedLaunchers || [])
  ) writeBrowserData(data)
  return data
}

/**
 * Persist browser preview data.
 */
function writeBrowserData(data: AppData): void {
  localStorage.setItem(storageKey, JSON.stringify(data))
}

/** 构造浏览器预览使用的单显示器信息。 */
function getBrowserPreviewDisplay(): PluginDisplayInfo {
  const width = window.innerWidth
  // 预览视口宽度。
  const height = window.innerHeight
  // 预览视口高度。
  const scaleFactor = window.devicePixelRatio || 1
  // 预览视口缩放比例。
  return { id: 1, bounds: { x: 0, y: 0, width: window.screen.width, height: window.screen.height }, workArea: { x: 0, y: 0, width, height }, workAreaSize: { width, height }, scaleFactor, rotation: 0, touchSupport: 'unknown' }
}

/**
 * Generate next numeric id.
 */
function nextBrowserId<T extends { id: number }>(items: T[]): number {
  const maxId = items.reduce((currentMax, item) => Math.max(currentMax, item.id), 0)
  // Current maximum id.
  return maxId + 1
}

/**
 * Append preview operation log.
 */
function appendBrowserLog(data: AppData, type: string, target: string, detail: string): void {
  const record: OperationLog = { id: nextBrowserId(data.logs), type, target, detail, createdAt: new Date().toISOString() }
  // New log record.
  data.logs = [record, ...data.logs].slice(0, 500)
}

/**
 * Convert payload to current preview user.
 */
function makePreviewUser(payload: { username: string; nickname?: string; email?: string; avatar?: string }): UserProfile {
  const user: UserProfile = { id: 1, username: payload.username, nickname: payload.nickname || payload.username, email: payload.email || null, avatar: payload.avatar || null }
  // Preview user profile.
  return user
}

/** 预览模式下翻译流的订阅者。放模块级：假流由定时器推，跨多次 API 调用也得认得同一批订阅。 */
const previewTranslateChunkListeners: Array<(payload: { requestId: string; chunk: string }) => void> = []
const previewTranslateDoneListeners: Array<(payload: { requestId: string; aborted: boolean }) => void> = []

/** 预览模式下生视频的假进度，每轮轮询推进一截。 */
let previewVideoProgress = 0

/**
 * Build browser preview API compatible with preload API.
 */
function createBrowserApi(): ToolZenApi {
  return {
    getData: async () => readBrowserData(),
    // 浏览器预览没有服务端可以代理，平台 AI 服务统一按「未开启」处理：
    // 插件里的平台服务商会显示不可用，用户自备密钥的那条路照常能跑。
    getAiChatConfig: async () => ({
      loggedIn: Boolean(readBrowserData().currentUser),
      enabled: false,
      reason: '浏览器预览模式没有服务端，平台 AI 服务不可用',
      models: [],
      defaultModel: ''
    }),
    getAiChatUsage: async () => ({ enabled: false, models: [] }),
    startAiChat: async () => { throw new Error('浏览器预览模式不支持平台 AI 对话') },
    abortAiChat: async () => false,
    generateAiImage: async () => { throw new Error('浏览器预览模式不支持生图') },
    saveAiImage: async () => false,
    /*
     * 生视频这一组也是预览桩。
     *
     * 与翻译那个「真的推一段假流」不同，这里**不伪造视频**：一个能播的 mp4 没法凭空造，
     * 给个坏地址只会让界面卡在加载失败上，比什么都不给更难看出问题。
     * 所以照真实节奏走完「排队 → 生成中 → 完成」三态（进度条与状态文案都能验到），
     * 只是完成时不给 contentUrl，面板那边会显示一句「预览模式不提供视频」。
     */
    createAiVideo: async () => ({
      videoId: 'preview-video-task',
      status: 'pending',
      seconds: '5',
      size: '720P'
    }),
    pollAiVideo: async () => {
      previewVideoProgress += 34
      // 每轮推进三分之一：三次轮询走完一轮。
      if (previewVideoProgress >= 100) {
        previewVideoProgress = 0
        return { videoId: 'preview-video-task', status: 'completed', progress: 100, seconds: '5', size: '720P', contentUrl: '', error: '' }
      }
      return { videoId: 'preview-video-task', status: 'processing', progress: previewVideoProgress, seconds: '5', size: '720P', contentUrl: '', error: '' }
    },
    uploadAiVideoMedia: async () => ({ url: 'about:blank#preview-reference-image' }),
    saveAiVideo: async () => false,
    readAiImage: async () => '',    onAiChatChunk: () => () => {},
    onAiChatDone: () => () => {},
    onAiChatError: () => () => {},
    /*
     * 插件 AI 这一组是给「界面预览」用的桩。
     *
     * 预览模式没有主进程，对话发不出去：startPluginAiChat 只回一个固定的假 requestId，
     * 三个订阅也永远收不到事件，插件界面照常渲染、能看清长什么样，但不会真的聊起来。
     * getPluginAiModels 回一条非空清单（而不是空数组）：模型选择器在预览里得有东西可选，
     * 空数组会让整块界面只剩一句空态、截不到真实布局——同 getSchedules 的做法。
     */
    startPluginAiChat: async () => 'preview-ai-stream',
    abortPluginAiChat: async () => true,
    getPluginAiModels: async () => [
      { id: 'preview-unlimited', label: '预览模型（不限量）', remaining: 0, unlimited: true, vision: true },
      { id: 'preview-daily', label: '预览模型（每日额度）', remaining: 42, unlimited: false }
    ],
    onPluginAiChunk: () => () => {},
    onPluginAiDone: () => () => {},
    onPluginAiError: () => () => {},
    /*
     * AI 翻译这一组也是预览桩，但**真的推一段假流**。
     *
     * 与插件 AI 那三个「永不触发」的订阅不同：翻译插件的整个界面就是为「逐字出译文」设计的，
     * 只回一个假 requestId 不推内容的话，预览里会永远停在「正在翻译…」，等于什么也看不到。
     * 所以这里按 40ms 一个字把示例译文推完，再补一个 done——预览里能看到完整的开始到结束。
     */
    getTranslateConfig: async () => ({
      enabled: true,
      reason: '',
      quota: { dailyLimit: 50, usedToday: 0, remaining: 50, unlimited: false },
      loggedIn: Boolean(readBrowserData().currentUser)
    }),
    startTranslateStream: async () => {
      const id = 'preview-translate-stream'
      // 本次预览流的假 id。
      // 刻意以换行开头：真实模型经常在正文前先吐几个换行，插件那边必须把它 trim 掉，
      // 预览里也照这个形状走，烟测才能验到「前导空行不会显示出来」。
      const text = '\n\nThis is a preview translation. 真实译文由服务端代调上游模型返回。'
      // 逐字推出的示例译文。
      let index = 0
      // 已经推出去的字数。
      const timer = setInterval(() => {
        if (index >= text.length) {
          clearInterval(timer)
          for (const callback of previewTranslateDoneListeners) callback({ requestId: id, aborted: false })
          return
        }
        const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: text[index] } }] })}\n\n`
        // 一个符合 OpenAI SSE 形状的分块。
        index += 1
        for (const callback of previewTranslateChunkListeners) callback({ requestId: id, chunk })
      }, 40)
      return id
    },
    abortTranslateStream: async () => {
      for (const callback of previewTranslateDoneListeners) callback({ requestId: 'preview-translate-stream', aborted: true })
      return true
    },
    onTranslateChunk: (callback) => {
      previewTranslateChunkListeners.push(callback)
      return () => {
        const at = previewTranslateChunkListeners.indexOf(callback)
        // 订阅在清单里的位置。
        if (at >= 0) previewTranslateChunkListeners.splice(at, 1)
      }
    },
    onTranslateDone: (callback) => {
      previewTranslateDoneListeners.push(callback)
      return () => {
        const at = previewTranslateDoneListeners.indexOf(callback)
        // 订阅在清单里的位置。
        if (at >= 0) previewTranslateDoneListeners.splice(at, 1)
      }
    },
    onTranslateError: () => () => {},
    registerUser: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      data.currentUserId = 1
      data.currentUser = makePreviewUser(payload)
      appendBrowserLog(data, 'auth', payload.username, 'Register and login')
      writeBrowserData(data)
      return data.currentUser
    },
    // Preview mode has no backend: pretend the code was sent so the register form stays walkable.
    sendRegisterEmailCode: async () => ({ ttlSeconds: 600, resendSeconds: 60, devCodeLogged: true }),
    loginUser: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      data.currentUserId = 1
      data.currentUser = makePreviewUser(payload)
      appendBrowserLog(data, 'auth', payload.username, 'Login')
      writeBrowserData(data)
      return data.currentUser
    },
    logoutUser: async () => {
      const data = readBrowserData()
      // Current preview data.
      data.currentUserId = null
      data.currentUser = null
      normalizeBrowserUnauthenticatedPluginState(data)
      // 退出后清理所有非内置插件安装记录。
      appendBrowserLog(data, 'auth', 'preview', 'Logout')
      writeBrowserData(data)
      return true
    },
    uploadAvatar: async (payload) => {
      const mimeType = (payload.mimeType || 'image/jpeg').split(';')[0]
      // Preview avatar mime type.
      const dataUrl = payload.dataBase64.startsWith('data:')
        ? payload.dataBase64
        : `data:${mimeType};base64,${payload.dataBase64}`
      // Preview uses data URL as avatar source.
      return { url: dataUrl, src: dataUrl }
    },
    resolveAvatar: async (remoteUrl) => remoteUrl,
    onAvatarCacheReady: () => () => undefined,
    updateUserProfile: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.currentUser) throw new Error('Please login first')
      data.currentUser = { ...data.currentUser, nickname: payload.nickname || data.currentUser.nickname, email: payload.email ?? data.currentUser.email, avatar: payload.avatar ?? data.currentUser.avatar }
      appendBrowserLog(data, 'auth', data.currentUser.username, 'Update profile')
      writeBrowserData(data)
      return data.currentUser
    },
    // 预览模式没有服务端，「重新拉取」只能把本地这份原样回给调用方。
    refreshUserProfile: async () => readBrowserData().currentUser,
    updateUserPassword: async () => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.currentUser) throw new Error('Please login first')
      appendBrowserLog(data, 'auth', data.currentUser.username, 'Update password')
      writeBrowserData(data)
      return true
    },
    // 预览模式没有服务端，令牌永远不会被拒；返回一个空的取消函数即可。
    onSessionExpired: () => () => undefined,
    copyClipboard: async (text) => {
      await navigator.clipboard?.writeText(text)
      return true
    },
    /** Browser preview reads clipboard text through the standard API. */
    readClipboardText: async () => navigator.clipboard?.readText?.() || '',
    /** Browser preview cannot reliably read image clipboard payloads. */
    readClipboardImage: async () => '',
    /** Browser preview clears text clipboard content when permitted. */
    clearClipboard: async () => {
      await navigator.clipboard?.writeText?.('')
      return true
    },
    /** Browser preview keeps image clipboard writes as an unsupported no-op. */
    copyClipboardImage: async (_dataUrl) => false,
    // 浏览器预览拿不到「剪贴板里的文件」也动不了本地文件：这几个能力一律回空态，
    // 界面能照常打开，但不会假装真的读到了文件列表。
    readClipboardFiles: async () => [],
    /** 浏览器预览无法检查本地文件类型，返回空候选元数据。 */
    inspectFileCandidates: async () => [],
    fileScan: async () => ({ ok: true, entries: [], errors: [], truncated: false }),
    fileExists: async () => ({ ok: true, exists: [] }),
    fileRename: async (payload) => ({ ok: true, dryRun: payload?.dryRun === true, results: [], succeeded: 0, failed: 0, items: [], applied: [] }),
    fileReveal: async () => false,
    fileGrant: async () => ({ ok: true, granted: [], rejected: [] }),
    // 浏览器预览没有主进程，代发网络请求这件事做不了：如实回绝，别假装发成功了。
    networkFetchStart: async () => ({ ok: false as const, code: 'NOT_SUPPORTED', message: '浏览器预览模式没有主进程，无法代发网络请求' }),
    networkFetchAbort: async () => false,
    onNetworkFetchChunk: () => () => undefined,
    onNetworkFetchEnd: () => () => undefined,
    onNetworkFetchError: () => () => undefined,
    // 预览模式没有服务端也没有主进程：开发者相关能力一律返回空态，
    // 让个人中心那一栏可以走通，但不假装申请真的提交出去了。
    getDeveloperApplication: async () => {
      const data = readBrowserData()
      // Current preview data.
      return { application: null, role: 'user', isDeveloper: false, currentUser: data.currentUser }
    },
    submitDeveloperApplication: async () => {
      throw new Error('浏览器预览模式无法提交申请，请在桌面客户端中操作')
    },
    // 反馈同理：列表能打开、能看清界面长什么样，但不假装提交真的发出去了。
    listFeedback: async () => ({ items: [], unread: 0 }),
    getFeedbackDetail: async () => {
      throw new Error('浏览器预览模式没有反馈数据，请在桌面客户端中操作')
    },
    submitFeedback: async () => {
      throw new Error('浏览器预览模式无法提交反馈，请在桌面客户端中操作')
    },
    replyFeedback: async () => {
      throw new Error('浏览器预览模式无法提交追问，请在桌面客户端中操作')
    },
    getFeedbackUnread: async () => 0,
    uploadFeedbackShot: async () => {
      throw new Error('浏览器预览模式无法上传截图，请在桌面客户端中操作')
    },
    onFeedbackUnreadChanged: (_callback) => () => undefined,
    // 浏览器预览模式没有服务端可问，默认按「后台没开打赏」处理；样本见 readBrowserDonation。
    getDonationConfig: async (_force) => readBrowserDonation(),
    listDevPlugins: async () => ({ devPlugins: [], plugins: readBrowserData().plugins, port: 0 }),
    addDevPlugin: async () => {
      throw new Error('浏览器预览模式无法读取本地目录，请在桌面客户端中操作')
    },
    addDevPluginPaths: async () => {
      throw new Error('浏览器预览模式无法读取本地目录，请在桌面客户端中操作')
    },
    getDroppedPath: () => '',
    onDevPluginsChanged: (_callback) => () => undefined,
    removeDevPlugin: async () => ({ devPlugins: [], plugins: readBrowserData().plugins }),
    reloadDevPlugin: async () => {
      throw new Error('浏览器预览模式无法读取本地目录，请在桌面客户端中操作')
    },
    openDevPluginDirectory: async () => false,
    openDevPluginInMainWindow: async () => false,
    onPluginOpenRequest: (_callback) => () => undefined,
    togglePlugin: async (code) => {
      const data = readBrowserData()
      // Current preview data.
      // Builtin plugins ship enabled by default and cannot be toggled off.
      if (data.plugins.some((item) => item.code === code && item.pluginType === 'builtin')) return data.plugins
      data.plugins = data.plugins.map((item) => item.code === code ? { ...item, enabled: !item.enabled } : item)
      writeBrowserData(data)
      return data.plugins
    },
    importPlugin: async () => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.currentUser) throw new Error('Please login first')
      const plugin: PluginRecord = { id: nextBrowserId(data.plugins), name: 'Preview Local Plugin', code: 'preview_local_plugin', description: 'Imported preview plugin', keywords: ['preview', 'local'], enabled: true, pluginType: 'local', icon: 'tool', version: '1.0.0', author: 'preview', permissions: ['clipboard:read'] }
      // Preview plugin.
      data.plugins = data.plugins.filter((item) => item.code !== plugin.code)
      data.plugins.push(plugin)
      appendBrowserLog(data, 'plugin', plugin.code, 'Import local plugin')
      writeBrowserData(data)
      return data.plugins
    },
    /** 浏览器预览沿用当前记录，实际文件留存由 Electron 主进程负责。 */
    ensureLocalPlugin: async () => readBrowserData().plugins,
    installRemotePlugin: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.currentUser) throw new Error('Please login first')
      const code = String(payload.code || '').trim()
      // Plugin code.
      const entryUrl = String(payload.entryUrl || '').trim()
      // Remote ESM entry.
      if (!code || !entryUrl) throw new Error('远程插件信息不完整')
      const plugin: PluginRecord = {
        id: nextBrowserId(data.plugins),
        name: payload.name || code,
        code,
        description: payload.description || 'Remote Vue plugin',
        keywords: payload.keywords || [code],
        enabled: true,
        pluginType: 'remote',
        entry: entryUrl,
        official: Boolean(payload.official),
        icon: payload.icon,
        version: payload.version || '1.0.0',
        author: payload.author || 'preview',
        permissions: payload.permissions || [],
        minApiLevel: payload.minApiLevel,
        requires: payload.requires || [],
        optional: payload.optional || [],
        config: payload.config || {},
        tone: payload.tone,
        clipboardRules: payload.clipboardRules || [],
        features: payload.features || []
      }
      // Preview remote plugin.
      data.plugins = data.plugins.filter((item) => item.code !== plugin.code)
      data.plugins.push(plugin)
      appendBrowserLog(data, 'plugin', plugin.code, 'Install remote store plugin')
      writeBrowserData(data)
      return data.plugins
    },
    // 浏览器预览没有服务端与登录态，拿不到待审插件；如实回空数组（审核专区会显示空态）。
    listStoreReviewPlugins: async () => [],
    listStorePlugins: async () => {
      return [
        {
          id: 'store-encoding',
          name: '编码助手',
          code: 'encoding_assistant',
          description: '内置编解码工具',
          author: 'ToolZen Official',
          version: '1.0.0',
          category: '开发工具',
          downloads: '内置',
          icon: '<>',
          tone: 'sky',
          tags: ['官方'],
          official: true,
          featured: true,
          builtin: true,
          runtime: 'builtin' as const,
          features: [],
          clipboardRules: [],
          packageHint: '内置'
        },
        {
          id: 'store-json',
          name: 'JSON',
          code: 'json_toolbox',
          description: '支持 JSON 格式化与 URL Params 转 JSON',
          author: 'ToolZen Official',
          version: '1.1.0',
          category: '开发工具',
          downloads: '内置',
          icon: '{}',
          tone: 'violet',
          tags: ['JSON', 'URL Params'],
          official: true,
          featured: true,
          builtin: true,
          runtime: 'builtin' as const,
          features: [{ name: '美化', description: '格式化 JSON' }, { name: 'URL Params 转 JSON', description: '查询参数转换为 JSON' }],
          clipboardRules: [{ name: 'JSON', pattern: 'JSON 对象/数组', example: '{}', action: '打开 JSON', matchType: 'json' as const }, { name: 'URL Params', pattern: 'key=value 参数串', example: 'id=1&tag=a', action: '打开 JSON 转换', matchType: 'regex' as const, regex: '^(?:https?:\\/\\/[^\\s]+\\?[^\\s#]+(?:#[^\\s]*)?|\\??[^\\s?&#=]+=[^\\s#]*(?:&[^\\s#]*)*)$', regexFlags: 'i' }],
          packageHint: '随客户端内置，无需下载',
          keywords: ['json', 'url params', 'query string'],
          permissions: ['clipboard:write']
        },
        {
          id: 'store-color-picker',
          name: '取色面板',
          code: 'color_picker',
          description: '一键全屏取色并复制 HEX，可设置全局取色快捷键',
          author: 'ToolZen Official',
          version: '1.2.0',
          category: '开发工具',
          downloads: '内置',
          icon: '🎨',
          tone: 'rose',
          tags: ['取色', '官方'],
          official: true,
          builtin: true,
          runtime: 'builtin' as const,
          features: [{ name: '取色面板', description: '一键全屏取色，查看最近取色并复制色值' }, { name: '全屏取色', description: '打开插件直接开始屏幕取色' }, { name: '取色快捷键', description: '录制一个全局快捷键，任意应用中按下即取色并复制' }, { name: '自动复制', description: '取色完成自动复制 HEX' }],
          clipboardRules: [],
          packageHint: '随客户端内置，无需下载',
          keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色', '面板'],
          permissions: ['clipboard:write']
        },
        {
          id: 'store-float-image',
          name: '悬浮图片',
          code: 'float_image',
          description: '图片悬浮屏幕最上层，可拖动缩放',
          author: 'ToolZen Official',
          version: '1.0.0',
          category: '效率办公',
          downloads: '内置',
          icon: '🖼️',
          tone: 'amber',
          tags: ['贴图', '官方'],
          official: true,
          builtin: true,
          runtime: 'builtin' as const,
          features: [{ name: '置顶悬浮', description: '图片悬浮在所有窗口之上' }, { name: '拖动缩放', description: '拖动移动，滚轮缩放，Esc 关闭' }],
          clipboardRules: [{ name: '剪贴板图片', pattern: '剪贴板中的图片内容', example: '截图后唤出主窗口', action: '悬浮显示图片', matchType: 'image' as const }],
          packageHint: '随客户端内置，无需下载',
          keywords: ['image', 'pin', 'float', '悬浮', '图片', '贴图'],
          permissions: ['clipboard:read']
        },
        {
          // 浏览器预览专用：演示「当前客户端跑不动」的商店卡片。
          // 真实环境下 compatible 由服务端按客户端自报的 apiLevel 算出来（见 server/src/store.ts
          // 的 annotateCatalogCompatibility），预览里没有服务端，就给一条写死的样本，
          // 好让这条 UI 在浏览器直开时也看得见、截得到。
          id: 'store-screen-recorder',
          name: '屏幕录制',
          code: 'screen_recorder',
          description: '录制屏幕与窗口，支持系统声音与区域选区',
          author: 'ToolZen Community',
          version: '1.2.0',
          category: '媒体处理',
          downloads: '1.2k',
          icon: '⏺',
          tone: 'sky',
          tags: ['录屏', '社区'],
          official: false,
          builtin: false,
          runtime: 'vue' as const,
          entryUrl: 'https://example.com/screen-recorder/index.js',
          features: [{ name: '屏幕录制', description: '选择屏幕或窗口开始录制' }],
          clipboardRules: [],
          packageHint: '第三方远程 Vue ESM',
          keywords: ['record', 'screen', '录屏'],
          permissions: ['screen:capture'],
          requires: ['screen:capture'],
          minApiLevel: 2,
          compatible: false,
          requiredApiLevel: 2,
          missingCapabilities: ['screen:capture'],
          upgradeRecommended: true
        }
      ]
    },
    getStorePlugin: async (code) => {
      const catalog: StoreCatalogItem[] = [
        {
          id: 'store-encoding',
          name: '编码助手',
          code: 'encoding_assistant',
          description: '内置编解码工具',
          author: 'ToolZen Official',
          version: '1.0.0',
          category: '开发工具',
          downloads: '内置',
          icon: '<>',
          tone: 'sky',
          tags: ['官方'],
          official: true,
          featured: true,
          builtin: true,
          runtime: 'builtin',
          features: [],
          clipboardRules: [],
          packageHint: '内置'
        },
        {
          id: 'store-json',
          name: 'JSON',
          code: 'json_toolbox',
          description: '支持 JSON 格式化与 URL Params 转 JSON',
          author: 'ToolZen Official',
          version: '1.1.0',
          category: '开发工具',
          downloads: '内置',
          icon: '{}',
          tone: 'violet',
          tags: ['JSON', 'URL Params'],
          official: true,
          featured: true,
          builtin: true,
          runtime: 'builtin',
          features: [{ name: '美化', description: '格式化 JSON' }, { name: 'URL Params 转 JSON', description: '查询参数转换为 JSON' }],
          clipboardRules: [{ name: 'JSON', pattern: 'JSON 对象/数组', example: '{}', action: '打开 JSON', matchType: 'json' }, { name: 'URL Params', pattern: 'key=value 参数串', example: 'id=1&tag=a', action: '打开 JSON 转换', matchType: 'regex', regex: '^(?:https?:\\/\\/[^\\s]+\\?[^\\s#]+(?:#[^\\s]*)?|\\??[^\\s?&#=]+=[^\\s#]*(?:&[^\\s#]*)*)$', regexFlags: 'i' }],
          packageHint: '随客户端内置，无需下载',
          keywords: ['json', 'url params', 'query string'],
          permissions: ['clipboard:write']
        },
        {
          id: 'store-color-picker',
          name: '取色面板',
          code: 'color_picker',
          description: '一键全屏取色并复制 HEX，可设置全局取色快捷键',
          author: 'ToolZen Official',
          version: '1.2.0',
          category: '开发工具',
          downloads: '内置',
          icon: '🎨',
          tone: 'rose',
          tags: ['取色', '官方'],
          official: true,
          builtin: true,
          runtime: 'builtin',
          features: [{ name: '取色面板', description: '一键全屏取色，查看最近取色并复制色值' }, { name: '全屏取色', description: '打开插件直接开始屏幕取色' }, { name: '取色快捷键', description: '录制一个全局快捷键，任意应用中按下即取色并复制' }, { name: '自动复制', description: '取色完成自动复制 HEX' }],
          clipboardRules: [],
          packageHint: '随客户端内置，无需下载',
          keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色', '面板'],
          permissions: ['clipboard:write']
        },
        {
          id: 'store-float-image',
          name: '悬浮图片',
          code: 'float_image',
          description: '图片悬浮屏幕最上层，可拖动缩放',
          author: 'ToolZen Official',
          version: '1.0.0',
          category: '效率办公',
          downloads: '内置',
          icon: '🖼️',
          tone: 'amber',
          tags: ['贴图', '官方'],
          official: true,
          builtin: true,
          runtime: 'builtin',
          features: [{ name: '置顶悬浮', description: '图片悬浮在所有窗口之上' }, { name: '拖动缩放', description: '拖动移动，滚轮缩放，Esc 关闭' }],
          clipboardRules: [{ name: '剪贴板图片', pattern: '剪贴板中的图片内容', example: '截图后唤出主窗口', action: '悬浮显示图片', matchType: 'image' }],
          packageHint: '随客户端内置，无需下载',
          keywords: ['image', 'pin', 'float', '悬浮', '图片', '贴图'],
          permissions: ['clipboard:read']
        }
      ]
      // Store catalog from mock list.
      const item = catalog.find((entry) => entry.code === code)
      // Matched item.
      if (!item) throw new Error('商店中未找到该插件')
      return item
    },
    reportStoreDownload: async () => true,
    // 浏览器预览没有后端可问，直接给内置四类。
    getStoreCategories: async () => ['开发工具', '效率办公', '媒体处理', '系统工具'],
    deletePlugin: async (code) => {
      const data = readBrowserData()
      // Current preview data.
      const plugin = data.plugins.find((item) => item.code === code)
      // Plugin to delete.
      if (!plugin || plugin.pluginType === 'builtin') return data.plugins
      data.plugins = data.plugins.filter((item) => item.code !== code)
      data.recentLaunchers = data.recentLaunchers.filter((item) => {
        if (item.itemType !== 'plugin') return true
        const base = String(item.pluginCode || item.itemKey || '').replace(/^plugin:/, '').split('#')[0]
        // Base plugin code.
        return base !== code
      })
      data.pinnedLaunchers = data.pinnedLaunchers.filter((item) => {
        if (item.itemType !== 'plugin') return true
        return !String(item.itemKey || '').startsWith('plugin:' + code)
      })
      data.searchHistory = data.searchHistory.filter((item) => item.title !== plugin.name)
      writeBrowserData(data)
      return data.plugins
    },
    savePluginConfig: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      data.plugins = data.plugins.map((item) => item.code === payload.code ? { ...item, config: payload.config } : item)
      writeBrowserData(data)
      return data.plugins
    },
    updatePluginIcon: async (payload) => {
      const data = readBrowserData()
      // 与主进程同口径：只接受真能当图片用的地址。
      if (!/^(https?:\/\/|data:image\/|file:\/\/)/i.test(String(payload.icon || ''))) return data.plugins
      data.plugins = data.plugins.map((item) => item.code === payload.code ? { ...item, icon: payload.icon } : item)
      writeBrowserData(data)
      return data.plugins
    },
    hashText: async (payload) => {
      const encoded = new TextEncoder().encode(payload.text)
      // 待计算哈希的 UTF-8 字节。
      if (payload.algorithm.toLowerCase() === 'md5' || payload.algorithm.toLowerCase() === 'sha224') throw new Error('浏览器预览不支持该哈希算法，请使用桌面应用')
      const digest = await crypto.subtle.digest(payload.algorithm.toUpperCase().replace('SHA', 'SHA-'), encoded)
      // Web Crypto 返回的哈希字节。
      return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('')
    },
    openPluginWindow: async () => false,
    // 浏览器预览没有独立窗口，永远「没命中」，主窗体照常在页内打开插件。
    enterPluginWindow: async () => false,
    onPluginWindowEnterText: (_callback) => () => undefined,
    getPluginWindowContext: async () => null,
    getPluginWindowState: async () => ({ maximized: false }),
    minimizePluginWindow: async () => false,
    togglePluginWindowMaximize: async () => ({ maximized: false }),
    onPluginWindowMaximizedChanged: (_callback) => () => undefined,
    closePluginWindow: async () => false,
    setPluginWindowIcon: async () => false,
    openDeveloperWindow: async () => false,
    getDeveloperWindowState: async () => ({ maximized: false }),
    minimizeDeveloperWindow: async () => false,
    toggleDeveloperWindowMaximize: async () => ({ maximized: false }),
    onDeveloperWindowMaximizedChanged: (_callback) => () => undefined,
    closeDeveloperWindow: async () => false,
    // 浏览器预览没有多窗口：分离请求直接失败，个人中心留在页面里（App.vue 先开成功才关内嵌）。
    openAccountWindow: async () => false,
    getAccountWindowState: async () => ({ open: false, maximized: false }),
    minimizeAccountWindow: async () => false,
    toggleAccountWindowMaximize: async () => ({ maximized: false }),
    closeAccountWindow: async () => false,
    reattachAccountWindow: async () => false,
    onAccountWindowMaximizedChanged: (_callback) => () => undefined,
    onAccountWindowChanged: (_callback) => () => undefined,
    onAccountWindowViewRequest: (_callback) => () => undefined,
    onPersonalCenterOpenRequest: (_callback) => () => undefined,
    onAppDataChanged: (_callback) => () => undefined,
    // 流交接只在多窗口下才有意义：浏览器预览里没有第二个窗口，挂回一律失败。
    onPluginWindowHandoff: (_callback) => () => undefined,
    attachPluginStream: async () => ({ ok: false, reason: 'unsupported' }),
    onPluginStreamHandoffCommitted: (_callback) => () => undefined,
    /** Browser preview keeps the native Chromium EyeDropper. */
    pickScreenColor: async () => {
      if (typeof window.EyeDropper !== 'function') return null
      try {
        const result = await new window.EyeDropper().open()
        // Native eyedropper result.
        return { sRGBHex: result.sRGBHex }
      } catch {
        return null
      }
    },
    /** Browser preview returns the current browser viewport as a single display. */
    getPrimaryDisplay: async () => getBrowserPreviewDisplay(),
    /** Browser preview exposes a single synthetic display. */
    getAllDisplays: async () => [getBrowserPreviewDisplay()],
    /** Browser preview exposes the page cursor in viewport coordinates. */
    getCursorScreenPoint: async () => ({ x: 0, y: 0 }),
    /** Browser preview maps every point to the single synthetic display. */
    getDisplayNearestPoint: async () => getBrowserPreviewDisplay(),
    /** Browser preview maps every rectangle to the single synthetic display. */
    getDisplayMatching: async () => getBrowserPreviewDisplay(),
    /** Browser preview uses CSS pixels as DIP coordinates. */
    screenToDipPoint: async (point) => ({ x: Number(point.x), y: Number(point.y) }),
    /** Browser preview uses CSS pixels as screen coordinates. */
    dipToScreenPoint: async (point) => ({ x: Number(point.x), y: Number(point.y) }),
    /** Browser preview keeps rectangle coordinates unchanged. */
    screenToDipRect: async (rect) => ({ ...rect }),
    /** Browser preview keeps rectangle coordinates unchanged. */
    dipToScreenRect: async (rect) => ({ ...rect }),
    sampleScreenPick: async () => null,
    onScreenPickState: (_callback) => () => undefined,
    completeScreenPick: () => undefined,
    /** Browser preview uses the Web Notification API when granted. */
    showNotification: async (payload) => {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
      new Notification(payload.title, { body: payload.body })
      return true
    },
    /**
     * Browser preview has no OS window of its own, so the page focus state is the closest
     * honest answer to "is this window in front of the user".
     */
    isWindowActive: async () => (typeof document === 'undefined' ? true : document.hasFocus()),
    /** Float image windows require the desktop shell. */
    showFloatImage: async () => false,    getFloatImageData: async () => '',
    resizeFloatImage: () => undefined,
    beginFloatImageDrag: () => undefined,
    updateFloatImageDrag: () => undefined,
    endFloatImageDrag: () => undefined,
    showFloatImageMenu: () => undefined,
    closeFloatImage: () => undefined,
    /** The float ball is a desktop-only window, so the browser mock keeps every hook inert. */
    getFloatBallState: async () => ({ icon: '', updateAvailable: false }),
    beginFloatBallDrag: () => undefined,
    updateFloatBallDrag: () => undefined,
    endFloatBallDrag: () => undefined,
    showFloatBallMenu: () => undefined,
    onFloatBallUpdateState: () => () => undefined,
    onShortcutClipboardImageCandidate: () => () => undefined,
    /** Browser preview never summons the window through the global shortcut. */
    onShortcutClipboardImageState: () => () => undefined,
    /** 浏览器预览没有系统剪贴板文件列表，这条事件永远不会来。 */
    onShortcutClipboardFileCandidate: () => () => undefined,
    /** 浏览器预览没有系统级全局快捷键，注册一律拒绝（插件得能优雅降级）。 */
    registerPluginShortcut: async () => ({ ok: false, reason: 'unavailable' }),
    unregisterPluginShortcut: async () => false,
    onPluginShortcutTriggered: () => () => undefined,
    onPluginShortcutReleased: () => () => undefined,
    /*
     * 浏览器预览里没有主进程调度器，定时任务不会真的被触发。
     *
     * getSchedules 回一条示例记录（而不是空数组）：任务列表页在预览里也能看出这一栏长什么样，
     * 空数组会让整块界面只剩一句空态、截不到真实布局。申请 / 移除则按「没这一步」处理，
     * 让插件走自己的降级分支，而不是以为任务真的登记上了。
     */
    requestSchedule: async () => ({ ok: false, message: '浏览器预览模式没有任务调度器，请在桌面客户端中使用' }),
    getSchedules: async () => [{
      code: 'preview_schedule',
      title: '浏览器预览示例任务',
      trigger: { cron: '0 9 * * *' },
      successCount: 0,
      failCount: 0,
      lastRunAt: null,
      lastStatus: null
    }],
    removeSchedule: async () => false,
    /** 预览里没有调度器，报到与触发都没有意义：报到当作成功，触发事件永远不会来。 */
    ackScheduleReady: async () => true,
    onScheduleTrigger: () => () => undefined,
    /*
     * 浏览器预览没有主进程数据可写，动态功能只能给「界面预览」用的桩。
     *
     * getPluginFeatures 回一条示例功能（而不是空数组）：功能列表页在预览里也能看出这一栏长
     * 什么样，空数组会让整块界面只剩一句空态、截不到真实布局。申请 / 移除按「没这一步」处理，
     * 让插件走自己的降级分支，而不是以为功能真的登记上了——同 requestSchedule 的做法。
     */
    setPluginFeature: async () => true,
    getPluginFeatures: async () => [{
      name: '全屏取色',
      description: '打开插件直接开始屏幕取色，可取任意窗口颜色',
      code: 'preview_feature',
      cmds: ['取色', 'color'],
      mainPush: true
    }],
    removePluginFeature: async () => false,
    saveSettings: async (settings) => {
      const data = readBrowserData()
      // Current preview data.
      const sessionResetSeconds = Number(settings.sessionResetSeconds)
      // Preview session reset seconds.
      data.settings = {
        ...settings,
        sessionResetSeconds: Number.isNaN(sessionResetSeconds)
          ? 30
          : Math.min(3600, Math.max(0, Math.round(sessionResetSeconds)))
      }
      writeBrowserData(data)
      return data.settings
    },
    /** 浏览器预览：无法改系统窗口透明度，仅占位。 */
    previewWindowOpacity: async (_opacity: number) => {
      return true
    },
    getAutoLaunchStatus: async () => {
      const data = readBrowserData()
      // Current preview data.
      return {
        configured: Boolean(data.settings.autoLaunch),
        openAtLogin: Boolean(data.settings.autoLaunch),
        executableWillLaunchAtLogin: Boolean(data.settings.autoLaunch),
        wasOpenedAtLogin: false,
        isPackaged: false
      }
    },
    getSystemTheme: async () => window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    onThemeSettingChanged: () => () => undefined,
    onSystemThemeChanged: () => () => undefined,
    getDefaultTitleBarStyle: async () => /mac/i.test(navigator.platform) ? 'mac' : 'win',
    onTitleBarStyleChanged: () => () => undefined,
    onWindowHidden: () => () => undefined,
    onWindowShown: () => () => undefined,
    onApplicationsChanged: () => () => undefined,
    onApplicationIconsUpdated: () => () => undefined,
    onWindowSessionReset: () => () => undefined,
    notifyWindowSessionResetDone: () => undefined,
    onWindowFocusSearch: () => () => undefined,
    /*
     * 预览开关：`localStorage['toolzen-preview-upgrade-required'] === '1'` 时，
     * 假装服务端要求升级。
     *
     * 「必须升级」这条提示的判据来自服务端（见 server/src/app-releases.ts 的
     * describeSupportThresholds），浏览器预览没有服务端，默认就永远是 false，
     * 那条 UI 在预览里根本看不见、也截不到。做成显式开关而不是恒为 true：
     * 后者会让日常预览一直挂着一条假的升级警告，比看不见更糟。
     */
    getUpdateState: async () => ({
      currentVersion: '1.0.0',
      latestVersion: null,
      updateAvailable: false,
      notes: '',
      sizeBytes: 0,
      sha256: '',
      downloadUrl: null,
      publishedAt: null,
      message: '',
      checkedAt: '',
      upgradeRequired: localStorage.getItem('toolzen-preview-upgrade-required') === '1',
      upgradeReason: localStorage.getItem('toolzen-preview-upgrade-required') === '1'
        ? '当前客户端能力级别为 1，已低于最低要求的 2'
        : '',
      phase: 'idle',
      progress: 0,
      downloadedBytes: 0
    }),
    checkUpdate: async () => {
      const upgradeRequired = localStorage.getItem('toolzen-preview-upgrade-required') === '1'
      // 预览开关是否打开。
      return {
        currentVersion: '1.0.0',
        latestVersion: null,
        updateAvailable: false,
        notes: '',
        sizeBytes: 0,
        sha256: '',
        downloadUrl: null,
        publishedAt: null,
        message: '当前已是最新版本',
        checkedAt: new Date().toISOString(),
        upgradeRequired,
        upgradeReason: upgradeRequired ? '当前客户端能力级别为 1，已低于最低要求的 2' : ''
      }
    },
    downloadUpdate: async () => true,
    cancelUpdate: async () => false,
    onUpdateStateChanged: () => () => undefined,
    exportData: async () => true,
    importData: async () => readBrowserData(),
    testWebDavConnection: async (settings) => ({ connected: true, remotePath: settings.remotePath || '/ToolZen/backups' }),
    backupToWebDav: async (settings) => ({ fileName: 'ToolZen-backup-preview.zip', remotePath: (settings.remotePath || '/ToolZen/backups') + '/ToolZen-backup-preview.zip', size: 1024, createdAt: new Date().toISOString() }),
    listWebDavBackups: async (settings) => [{ fileName: 'ToolZen-backup-preview.zip', remotePath: (settings.remotePath || '/ToolZen/backups') + '/ToolZen-backup-preview.zip', size: 1024, lastModified: new Date().toISOString() }],
    restoreWebDavBackup: async () => readBrowserData(),
    testSyncConnection: async () => ({ connected: true, storageMode: 'browser-mock', database: 'preview' }),
    loginServer: async () => {
      const data = readBrowserData()
      // Current preview data.
      data.settings.syncEnabled = true
      data.settings.serverToken = 'browser-preview-token'
      writeBrowserData(data)
      return data.settings
    },
    pullServerData: async () => readBrowserData(),
    listApplications: async () => [
      { id: 'app-preview-1', name: 'Visual Studio Code', path: 'C:/Program Files/Microsoft VS Code/Code.exe', keywords: 'code vscode', icon: previewApplicationIcon },
      { id: 'app-preview-2', name: 'Windows Terminal', path: 'wt.exe', keywords: 'terminal shell', icon: previewApplicationIcon }
    ],
    openApplication: async () => true,
    showApplicationInFolder: async () => true,
    openApplicationAsAdmin: async () => true,
    openExternalUrl: async (url) => {
      window.open(url, '_blank', 'noopener')
      return true
    },
    /** Browser preview uses the browser file picker when available. */
    showOpenDialog: async () => [],
    /** Browser preview cannot write to a native save dialog. */
    showSaveDialog: async () => '',
    /**
     * 浏览器预览里没有主进程，屏幕采集相关的桥接一律如实回「不支持」。
     *
     * 不返回假数据：插件据此走降级分支（提示「需要宿主开放」），而不是以为能录屏却拿到空流。
     */
    getDesktopSources: async () => [],
    selectCaptureSource: async () => false,
    getMediaAccessStatus: async () => 'unknown' as const,
    writeFileContent: async () => ({ ok: false, code: 'not-granted' as const, message: '浏览器预览不支持写入本地文件' }),
    readFileContent: async () => ({ ok: false, code: 'not-granted' as const, message: '浏览器预览不支持读取本地文件' }),
    /**
     * 浏览器预览里没有主进程，也就没有组播套接字，局域网发现一律如实回「不可用」。
     *
     * 不返回假数据：插件据此走「退回手工交换连接码」的降级分支，
     * 而不是显示一个永远搜不到人的「正在搜索」。
     */
    advertiseLanService: async () => ({ ok: false, code: 'unavailable' as const, message: '浏览器预览不支持局域网发现' }),
    discoverLanService: async () => ({ ok: false, code: 'unavailable' as const, message: '浏览器预览不支持局域网发现', peers: [] }),
    stopLanService: async () => ({ ok: false }),
    /** 浏览器里拿不到网卡地址，如实回空数组。 */
    getLocalAddresses: async () => [],
    /**
     * 网段扫描同样没有：浏览器预览读不到网卡，也发不出原始 TCP 连接。
     *
     * 三条一起如实回「不可用」，插件据此走「这台机器扫不了」的降级分支。
     * 空接口列表 + 直接失败的扫描，比回一个假的 127.0.0.1 网段诚实。
     */
    getLanInterfaces: async () => [],
    scanLan: async (payload: { requestId?: string; interfaceId?: string; networkId?: string }) => ({
      ok: false,
      requestId: String(payload?.requestId || ''),
      devices: [],
      scannedAt: Date.now(),
      coverage: {
        interfaceId: String(payload?.interfaceId || ''),
        networkId: String(payload?.networkId || ''),
        total: 0,
        probed: 0,
        truncated: false,
        elapsedMs: 0
      },
      code: 'unavailable' as const,
      message: '浏览器预览不支持网段扫描'
    }),
    cancelLanScan: async () => false,
    /*
     * 端口与进程这一组是给「界面预览」用的桩。
     *
     * listListeningPorts 回两条**非空**样本（而不是空数组）：端口列表页在预览里得有内容可看，
     * 空数组会让整块界面只剩一句空态、截不到真实布局——同 getSchedules / getPluginFeatures 的做法。
     *
     * killPortProcess **刻意不返回成功**：预览环境里根本没有进程可杀，回 ok: true 会让人以为
     * 真的结束了什么，是最危险的一种「假通过」。回 not-confirmed 还顺带演示了宿主拒绝执行的
     * 那条分支，插件据此能验到自己的错误提示。
     */
    listListeningPorts: async () => ({
      ok: true,
      ports: [
        { address: '127.0.0.1', port: 3000, protocol: 'tcp' as const, pid: 4820, processName: 'node.exe', processPath: 'C:\\Program Files\\nodejs\\node.exe' },
        { address: '127.0.0.1', port: 9222, protocol: 'tcp' as const, pid: 9136, processName: 'chrome.exe', processPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' }
      ]
    }),
    killPortProcess: async () => ({ ok: false as const, code: 'not-confirmed' as const, message: '预览环境不执行结束进程' }),
    /*
     * 输入模拟：浏览器里没有系统级输入，这一组全都**没有真实效果**。
     *
     * 按键 / 鼠标 / 逐字输入回 ok: true：插件靠它来「按下后按自己的流程继续」，回 false 会让
     * 一段本来与界面无关的逻辑在预览里直接断掉；预览环境本来就没有真实输入效果，插件作者看
     * 界面能不能跑通就够了。
     *
     * 粘贴与拖拽则**必须如实回 unsupported**：浏览器里根本没有「外部程序」这回事，假装成功
     * 会让插件作者在预览里一路调通、到真机上才发现内容根本没粘出去——那是最难排查的一种假通过。
     */
    inputSimulateKey: async () => ({ ok: true }),
    inputSimulateMouseMove: async () => ({ ok: true }),
    inputSimulateMouseClick: async () => ({ ok: true }),
    inputPasteText: async () => ({ ok: false as const, code: 'unsupported' as const, message: '浏览器预览不支持粘贴到外部程序' }),
    inputPasteFiles: async () => ({ ok: false as const, code: 'unsupported' as const, message: '浏览器预览不支持粘贴到外部程序' }),
    inputPasteImage: async () => ({ ok: false as const, code: 'unsupported' as const, message: '浏览器预览不支持粘贴到外部程序' }),
    inputTypeText: async () => ({ ok: true }),
    inputStartDrag: async () => ({ ok: false as const, code: 'unsupported' as const, message: '浏览器预览不支持把文件拖到外部程序' }),
    /**
     * 预览里明确回 false：浏览器**没有**操作操作系统输入设备的能力。
     *
     * 这里如果回 true，插件会在预览里把按钮显示成可用、点下去却什么都不发生——
     * 把「预览通过」变成一句空话。回 false 能让插件作者在预览阶段就看到降级分支长什么样。
     */
    isInputSimulationAvailable: async () => false,
    /**
     * 文档型数据库：预览里**真实现**，跑在内存 Map 上。
     *
     * 与输入模拟不同——那边浏览器确实做不到，只能回 false；而文档存储是纯数据操作，
     * 预览里完全能还原语义（包括 `_rev` 冲突）。假实现会让插件作者在预览里看到
     * 「总是成功」而到真机上才发现冲突处理没写。
     */
    dbGetDocument: async (payload: { id: string }) => mockDbGet(payload.id),
    dbPutDocument: async (payload: { doc: unknown }) => mockDbPut(payload.doc),
    dbRemoveDocument: async (payload: { target: unknown }) => mockDbRemove(payload.target),
    dbBulkDocuments: async (payload: { docs: unknown[] }) => (Array.isArray(payload.docs) ? payload.docs.map((doc) => (
      doc && typeof doc === 'object' && (doc as { _deleted?: boolean })._deleted === true ? mockDbRemove(doc) : mockDbPut(doc)
    )) : [{ ok: false, id: '', code: 'invalid', message: 'bulkDocs 需要数组' }]),
    dbAllDocuments: async (payload: { filter?: unknown }) => mockDbList(payload.filter),
    dbPostAttachment: async (payload: { id: string; data: number[]; type: string }) => mockDbPostAttachment(payload.id, payload.data, payload.type),
    dbGetAttachment: async (payload: { id: string }) => mockAttachments.get(payload.id)?.data ?? null,
    dbGetAttachmentType: async (payload: { id: string }) => mockAttachments.get(payload.id)?.type ?? null,
    dbRemoveAttachment: async (payload: { id: string }) => mockAttachments.delete(payload.id),
    dbStorageUsage: async () => ({ usedBytes: 0, limitBytes: 100 * 1024 * 1024 }),
    /**
     * 二维码是纯计算，浏览器预览里**真渲染**，与宿主返回同一种东西（PNG Data URL）。
     *
     * 这里不用假图糊弄：预览的作用就是让人看清真实布局与真实内容，
     * 画一张扫不出来的网格图，等于把「预览通过」变成一句空话。
     * 同文件里的 hashText 也是这个口径——用 Web Crypto 真算，而不是回一串占位字符。
     *
     * qrcode 走**动态 import**：这段代码只有浏览器预览会走到，
     * 静态引入会让它的 80 多 KB 进真实应用的渲染包（那里用的是主进程的 qrcode，用不上这份）。
     */
    renderQrCode: async (payload) => {
      const body = (payload && typeof payload === 'object' ? payload : {}) as { text?: unknown; size?: unknown; margin?: unknown; level?: unknown }
      const text = typeof body.text === 'string' ? body.text : ''
      if (!text) return { ok: false, code: 'invalid' as const, message: 'text 不能为空' }
      // 尺寸与留白按宿主同一套规则收窄，预览才不会画出一个和真机不一样的版式。
      const requestedSize = Number(body.size)
      const size = Number.isFinite(requestedSize) && requestedSize > 0 ? Math.max(64, Math.min(1024, Math.floor(requestedSize))) : 320
      const requestedMargin = Number(body.margin)
      const margin = Number.isFinite(requestedMargin) && requestedMargin >= 0 ? Math.max(0, Math.min(8, Math.floor(requestedMargin))) : 2
      // 纠错级别：与宿主一致，默认 M。
      const level = body.level === 'L' || body.level === 'Q' || body.level === 'H' ? body.level : 'M'
      try {
        // 浏览器构建：走 canvas 渲染器，不需要 Node 的 pngjs / zlib。
        const qrcode = await import('qrcode/lib/browser')
        const canvas = document.createElement('canvas')
        await qrcode.toCanvas(canvas, text, { margin, width: size, errorCorrectionLevel: level })
        return { ok: true, dataUrl: canvas.toDataURL('image/png'), size }
      } catch (error) {
        // 文本超出二维码容量时编码器会抛，如实回报而不是给一张扫不出来的图。
        return { ok: false, code: 'failed' as const, message: error instanceof Error ? error.message : '生成二维码失败' }
      }
    },
    holdSessionReset: async () => false,
    selectScreenRegion: async () => null,
    regionSelectDone: async () => false,
    regionSelectCancel: async () => false,
    /**
     * 浏览器预览里没有主进程窗口能力，置顶悬浮窗如实回「不支持」。
     *
     * 不假装成功：插件据此退回「插件窗口内的控制条」，而不是以为开出了悬浮窗、
     * 结果用户屏幕上什么都没有。
     */
    openPluginFloatWindow: async () => false,
    closePluginFloatWindow: async () => false,
    resizePluginFloatWindow: async () => false,
    beginPluginFloatDrag: () => undefined,
    updatePluginFloatDrag: () => undefined,
    endPluginFloatDrag: () => undefined,
    postPluginFloatMessage: async () => false,
    onPluginFloatMessage: () => () => undefined,
    /** Browser preview has no native system beep. */
    shellBeep: async () => false,
    /** Browser preview opens external HTTP(S) links in a new tab. */
    shellOpenExternal: async (url) => {
      try {
        const target = new URL(String(url || ''))
        // 经过浏览器解析的外部链接。
        if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
        window.open(target.toString(), '_blank', 'noopener')
        return true
      } catch {
        return false
      }
    },
    /*
     * 浏览器预览里没有系统外壳，也碰不到本地文件系统：这几个能力一律回空态。
     * 界面能照常打开、走完自己的分支，但不会假装真的复制了文件、打开了路径或删掉了东西
     * ——尤其是 shellTrashItem，绝不能在预览里假装「删成功」。
     */
    copyFiles: async () => false,
    shellOpenPath: async () => false,
    shellTrashItem: async () => false,
    /** 没有真图标可取，回空串，让调用方走「无图标」的回落显示。 */
    getFileIcon: async () => '',
    /** 设备标识在预览里固定，免得每次刷新界面都像换了台机器。 */
    getNativeId: async () => 'browser-preview',
    /*
     * 预览没有真实的宿主数据目录，但插件的设置面板 / 文件列表要靠这个路径把界面渲染出来，
     * 回空串会让它显示成一片空白。给一个形如真路径的假地址（按插件 code 拼），
     * 只为了「有内容可看」，**不是**能真读写的路径。
     */
    getPluginLocalDataPath: async () => '/preview/plugins/preview_plugin',
    getPluginTempPath: async () => '/preview/plugins/preview_plugin/temp',
    /** Browser preview has no native main window to show. */
    showMainWindow: async () => true,
    /** Browser preview application name. */
    getAppName: async () => 'ToolZen',
    /** Browser preview application version. */
    getAppVersion: async () => '1.0.0',
    /** Browser preview platform identifier. */
    getPlatform: () => navigator.platform,
    /*
     * 浏览器预览里没有真实的系统目录，一律回空串。
     * 插件据此走降级链（提示用户自己选目录），不会拿到假路径去写盘。
     */
    getStandardPaths: async () => ({
      videos: '',
      downloads: '',
      desktop: '',
      documents: '',
      pictures: '',
      home: ''
    }),
    listRecentLaunchers: async () => readBrowserData().recentLaunchers,
    addRecentLauncher: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      const itemKey = String(payload.itemKey || '').trim()
      // Recent launcher dedup key.
      const existingItem = data.recentLaunchers.find((item) => item.itemKey === itemKey)
      // Existing recent launcher.
      const recentItem: RecentLauncher = {
        ...payload,
        itemKey,
        id: existingItem?.id || nextBrowserId(data.recentLaunchers),
        lastUsedAt: new Date().toISOString()
      }
      // Updated recent launcher.
      data.recentLaunchers = [recentItem, ...data.recentLaunchers.filter((item) => item.itemKey !== itemKey)].slice(0, 100)
      writeBrowserData(data)
      return data.recentLaunchers
    },
    deleteRecentLauncher: async (id) => {
      const data = readBrowserData()
      // Current preview data.
      data.recentLaunchers = data.recentLaunchers.filter((item) => item.id !== id)
      writeBrowserData(data)
      return data.recentLaunchers
    },
    listPinnedLaunchers: async () => readBrowserData().currentUser ? readBrowserData().pinnedLaunchers : [],
    togglePinnedLauncher: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.currentUser) throw new Error('Please login first')
      const existingItem = data.pinnedLaunchers.find((item) => item.itemKey === payload.itemKey && item.userId === data.currentUser?.id)
      // Existing pinned launcher.
      if (existingItem) data.pinnedLaunchers = data.pinnedLaunchers.filter((item) => item.id !== existingItem.id)
      else data.pinnedLaunchers.unshift({ ...payload, id: nextBrowserId(data.pinnedLaunchers), userId: data.currentUser.id, createdAt: new Date().toISOString() })
      writeBrowserData(data)
      return data.pinnedLaunchers.filter((item) => item.userId === data.currentUser?.id)
    },
    deletePinnedLauncher: async (itemKey) => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.currentUser) throw new Error('Please login first')
      data.pinnedLaunchers = data.pinnedLaunchers.filter((item) => item.itemKey !== itemKey || item.userId !== data.currentUser?.id)
      writeBrowserData(data)
      return data.pinnedLaunchers.filter((item) => item.userId === data.currentUser?.id)
    },
    reorderPinnedLaunchers: async (itemKeys) => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.currentUser) throw new Error('Please login first')
      const order = new Map<string, number>()
      // Target order: itemKey → position.
      for (const itemKey of itemKeys) if (itemKey && !order.has(itemKey)) order.set(itemKey, order.size)
      const slots: number[] = []
      // Slots the current user's records occupy in the shared array.
      data.pinnedLaunchers.forEach((item, index) => { if (item.userId === data.currentUser?.id) slots.push(index) })
      const sorted = slots.map((index) => data.pinnedLaunchers[index]).sort((left, right) => (order.get(left.itemKey) ?? Number.MAX_SAFE_INTEGER) - (order.get(right.itemKey) ?? Number.MAX_SAFE_INTEGER))
      // Records missing from the list keep their previous relative order at the end.
      slots.forEach((index, position) => { data.pinnedLaunchers[index] = sorted[position] })
      writeBrowserData(data)
      return data.pinnedLaunchers.filter((item) => item.userId === data.currentUser?.id)
    },
    listLogs: async () => readBrowserData().logs,
    /** Browser preview simulates a successful client-log upload locally. */
    uploadClientLogs: async () => {
      const data = readBrowserData()
      // 当前预览数据。
      const logCount = data.logs.length
      // 本次上报前的本地日志条数。
      const reportId = nextBrowserId(data.logs)
      // 浏览器预览生成的上报编号。
      data.logs = [{
        id: reportId,
        type: 'client_log_report',
        target: String(reportId),
        detail: `已模拟上报 ${logCount} 条应用日志`,
        createdAt: new Date().toISOString()
      }, ...data.logs].slice(0, 500)
      writeBrowserData(data)
      return { id: reportId, logCount }
    },
    clearLogs: async () => {
      const data = readBrowserData()
      // Current preview data.
      data.logs = []
      writeBrowserData(data)
      return data.logs
    },
    listSearchHistory: async () => readBrowserData().searchHistory,
    addSearchHistory: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.settings.searchHistoryEnabled || !payload.keyword.trim()) return data.searchHistory
      const record: SearchHistoryRecord = { id: nextBrowserId(data.searchHistory), keyword: payload.keyword.trim(), resultType: payload.resultType, title: payload.title, description: payload.description, createdAt: new Date().toISOString() }
      // Preview search history record.
      data.searchHistory = [record, ...data.searchHistory.filter((item) => !(item.keyword === record.keyword && item.title === record.title))].slice(0, Math.max(1, data.settings.maxSearchHistory || 100))
      writeBrowserData(data)
      return data.searchHistory
    },
    deleteSearchHistory: async (id) => {
      const data = readBrowserData()
      // Current preview data.
      data.searchHistory = data.searchHistory.filter((item) => item.id !== id)
      writeBrowserData(data)
      return data.searchHistory
    },
    clearSearchHistory: async () => {
      const data = readBrowserData()
      // Current preview data.
      data.searchHistory = []
      writeBrowserData(data)
      return data.searchHistory
    },
    suspendGlobalShortcut: async () => true,
    resumeGlobalShortcut: async () => true,
    onShortcutRecordingCaptured: () => () => undefined,
    onShortcutClipboardCandidate: () => () => undefined,
    resizeWindowHeight: async (payload) => payload.height,
    holdWindowVisible: async () => true,
    releaseWindowVisible: async () => true,
    holdUpdateWindowVisible: async (held) => held,
    setClipboardInspectEnabled: async (enabled) => enabled,
    holdWindowBlurVisible: async (held) => held,
    // 浏览器里没有窗口可拖，三个都是空实现：插件工具栏照样能收到双击。
    beginWindowDrag: (point?: { x: number; y: number }) => { void point },
    updateWindowDrag: (point?: { x: number; y: number }) => { void point },
    endWindowDrag: () => {},
    minimizeWindow: async () => undefined,
    closeWindow: async () => undefined
  }
}

/**
 * Ensure browser preview has an API when Electron preload is unavailable.
 */
export function ensureBrowserMock(): void {
  if (window.toolzen) return
  window.toolzen = createBrowserApi()
  writeBrowserData(readBrowserData())
}
