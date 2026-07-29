const storageKey = 'atoolbox-browser-data'
// Browser preview storage key.
const previewApplicationIcon = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2264%22 height=%2264%22 viewBox=%220 0 64 64%22%3E%3Crect width=%2264%22 height=%2264%22 rx=%2214%22 fill=%22%231fb6ff%22/%3E%3Cpath d=%22M18 20h28v24H18z%22 fill=%22white%22 opacity=%22.92%22/%3E%3Cpath d=%22M22 24h20v4H22zm0 8h20v4H22z%22 fill=%22%231fb6ff%22/%3E%3C/svg%3E'
// Browser preview application icon.

/** 商店截图占位图（内联 SVG data URL），浏览器预览用。 */
function previewShot(tone: string, title: string, caption: string): string {
  const toneHex: Record<string, string> = { sky: '#38bdf8', violet: '#8b5cf6', rose: '#fb7185', amber: '#f59e0b', emerald: '#10b981', cyan: '#22d3ee', slate: '#64748b' }
  // tone 主色映射。
  const accent = toneHex[tone] || toneHex.slate
  // 截图主色。
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300"><rect width="480" height="300" fill="#0f172a"/><rect x="24" y="24" width="432" height="252" rx="14" fill="#f8fafc"/><rect x="24" y="24" width="432" height="46" rx="14" fill="${accent}"/><rect x="24" y="56" width="432" height="14" fill="${accent}"/><text x="240" y="53" font-family="Segoe UI,Arial" font-size="18" font-weight="700" fill="#ffffff" text-anchor="middle">${title}</text><rect x="48" y="98" width="384" height="20" rx="6" fill="#e2e8f0"/><rect x="48" y="132" width="300" height="16" rx="6" fill="#eef2f7"/><rect x="48" y="160" width="340" height="16" rx="6" fill="#eef2f7"/><rect x="48" y="230" width="128" height="30" rx="8" fill="${accent}"/><text x="240" y="285" font-family="Segoe UI,Arial" font-size="13" fill="#94a3b8" text-anchor="middle">${caption}</text></svg>`
  // 占位截图 SVG。
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}
const removedBrowserBuiltinPluginCodes = new Set(['json_formatter', 'base64_tool', 'url_codec', 'timestamp_converter', 'qrcode_generator', 'text_tool', 'calculator'])
// Removed legacy builtin plugin codes.
const initialData: AppData = {
  users: [],
  currentUserId: null,
  currentUser: null,
  quickLinks: [
    { id: 1, title: 'GitHub', url: 'https://github.com', keywords: 'github,code,repo', category: 'Dev', openCount: 0, favorite: true, createdAt: new Date().toISOString() },
    { id: 2, title: 'ChatGPT', url: 'https://chat.openai.com', keywords: 'ai,chatgpt', category: 'AI', openCount: 0, favorite: true, createdAt: new Date().toISOString() }
  ],
  clipboard: [
    { id: 1, content: 'Browser preview clipboard record', favorite: false, sourceApp: 'Browser', createdAt: new Date().toISOString() }
  ],
  commands: [
    { id: 1, name: 'Open GitHub', key: 'github', type: 'open_url', value: 'https://github.com', runCount: 0, createdAt: new Date().toISOString() }
  ],
  plugins: [
    { id: 1, name: '编码助手', code: 'encoding_assistant', description: '编码、解码、哈希与常用格式转换', keywords: ['encode', 'decode', 'base64', 'url', 'unicode', 'hash', '编码', '解码'], enabled: true, pluginType: 'builtin', official: true, version: '1.0.0', author: 'system', icon: '<>', tone: 'sky' },
    { id: 2, name: 'JSON', code: 'json_toolbox', description: '官方远程 Vue 插件：支持 JSON 美化、压缩、校验及 URL Params 转换。', keywords: ['json', 'format', 'pretty', 'compress', 'url params', 'JSON', '参数转换'], enabled: true, pluginType: 'remote', official: true, entry: 'http://localhost:3000/plugins/demo-json-toolbox/index.js', version: '1.1.0', author: 'AToolBox Official', icon: '{}', tone: 'violet', permissions: ['clipboard:write'] },
    { id: 3, name: '取色器', code: 'color_picker', description: '官方远程 Vue 插件：打开即全屏取色，取色完成自动复制 HEX 色值。', keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色', '拾色'], enabled: true, pluginType: 'remote', official: true, entry: 'http://localhost:3000/plugins/demo-color-picker/index.js', version: '1.1.0', author: 'AToolBox Official', icon: '🎨', tone: 'rose', permissions: ['clipboard:write'] },
    { id: 4, name: '悬浮图片', code: 'float_image', description: '官方远程 Vue 插件：把剪贴板或粘贴的图片悬浮在屏幕最上层。', keywords: ['image', 'pin', 'float', '悬浮', '图片', '贴图'], enabled: true, pluginType: 'remote', official: true, entry: 'http://localhost:3000/plugins/demo-float-image/index.js', version: '1.0.0', author: 'AToolBox Official', icon: '🖼️', tone: 'amber', permissions: ['clipboard:read'] }
  ],
  logs: [],
  searchHistory: [],
  recentLaunchers: [],
  pinnedLaunchers: [],
  settings: {
    shortcut: 'CommandOrControl+Space',
    theme: 'system',
    clipboardEnabled: true,
    clipboardAutoCleanup: true,
    clipboardRetentionHours: 168,
    clipboardFilterSensitive: true,
    searchHistoryEnabled: true,
    maxClipboard: 100,
    maxSearchHistory: 100,
    opacity: 96,
    sessionResetSeconds: 30,
    autoLaunch: false,
    autoUpdate: false,
    apiBaseUrl: 'http://localhost:3000',
    syncEnabled: false,
    serverToken: '',
    webdavUrl: '',
    webdavUsername: '',
    webdavPassword: '',
    webdavRemotePath: '/AToolBox/backups'
  }
}
// Default browser preview data.

/** Official remote plugin clipboard rules for legacy installs. */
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
  ]
}

/** Official remote plugin tones for legacy installs (match store catalog). */
const browserOfficialTones: Record<string, string> = { json_toolbox: 'violet', color_picker: 'rose', float_image: 'amber' }

/**
 * Merge builtin preview plugins with stored plugins.
 */
function mergeBrowserPlugins(plugins: PluginRecord[]): PluginRecord[] {
  const pluginMap = new Map<string, PluginRecord>()
  // Plugin map by code.
  for (const plugin of initialData.plugins) pluginMap.set(plugin.code, plugin)
  for (const plugin of plugins) {
    if (plugin.pluginType === 'builtin' && plugin.code !== 'encoding_assistant') continue
    pluginMap.set(plugin.code, { ...pluginMap.get(plugin.code), ...plugin })
  }
  return Array.from(pluginMap.values()).map((plugin) => {
    const officialSeed = initialData.plugins.find((item) => item.code === plugin.code && item.official)
    // Official seeds stay default-installed even if an older preview state omitted the flag.
    const withOfficial = officialSeed ? { ...plugin, official: true, pluginType: officialSeed.pluginType, entry: officialSeed.entry } : plugin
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
 * Remove legacy plugin entries from preview recent usage.
 */
function normalizeBrowserRecentLaunchers(items: RecentLauncher[], plugins: PluginRecord[]): RecentLauncher[] {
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
function normalizeBrowserPinnedLaunchers(items: PinnedLauncher[]): PinnedLauncher[] {
  return items.filter((item) => {
    if (item.itemType !== 'plugin' || !item.itemKey.startsWith('plugin:')) return true
    const pluginCode = item.itemKey.replace('plugin:', '')
    // Plugin code represented by the pinned item.
    return pluginCode !== 'encoding_assistant' && !removedBrowserBuiltinPluginCodes.has(pluginCode)
  })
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
    quickLinks: parsedData.quickLinks || initialData.quickLinks,
    clipboard: parsedData.clipboard || initialData.clipboard,
    commands: parsedData.commands || initialData.commands,
    plugins,
    logs: parsedData.logs || [],
    searchHistory,
    recentLaunchers,
    pinnedLaunchers: normalizeBrowserPinnedLaunchers(parsedData.pinnedLaunchers || []),
    settings: { ...initialData.settings, ...(parsedData.settings || {}), shortcut: !parsedData.settings?.shortcut || parsedData.settings.shortcut === 'Alt+Space' ? initialData.settings.shortcut : parsedData.settings.shortcut }
  }
  if (
    JSON.stringify(recentLaunchers) !== JSON.stringify(parsedData.recentLaunchers || [])
    || JSON.stringify(searchHistory) !== JSON.stringify(parsedData.searchHistory || [])
    || JSON.stringify(plugins) !== JSON.stringify(parsedData.plugins || [])
  ) writeBrowserData(data)
  return data
}

/**
 * Persist browser preview data.
 */
function writeBrowserData(data: AppData): void {
  localStorage.setItem(storageKey, JSON.stringify(data))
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

/**
 * Build browser preview API compatible with preload API.
 */
function createBrowserApi(): AToolBoxApi {
  return {
    getData: async () => readBrowserData(),
    registerUser: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      data.currentUserId = 1
      data.currentUser = makePreviewUser(payload)
      appendBrowserLog(data, 'auth', payload.username, 'Register and login')
      writeBrowserData(data)
      return data.currentUser
    },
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
    updateUserPassword: async () => {
      const data = readBrowserData()
      // Current preview data.
      if (!data.currentUser) throw new Error('Please login first')
      appendBrowserLog(data, 'auth', data.currentUser.username, 'Update password')
      writeBrowserData(data)
      return true
    },
    saveQuickLink: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      if (payload.id) data.quickLinks = data.quickLinks.map((item) => item.id === payload.id ? { ...item, ...payload } as QuickLink : item)
      else data.quickLinks.unshift({ id: nextBrowserId(data.quickLinks), title: payload.title || 'Untitled link', url: payload.url || 'https://example.com', keywords: payload.keywords || '', category: payload.category || 'Default', openCount: 0, favorite: Boolean(payload.favorite), createdAt: new Date().toISOString() })
      appendBrowserLog(data, 'quick_link', payload.title || 'Quick link', payload.id ? 'Update quick link' : 'Create quick link')
      writeBrowserData(data)
      return data.quickLinks
    },
    deleteQuickLink: async (id) => {
      const data = readBrowserData()
      // Current preview data.
      data.quickLinks = data.quickLinks.filter((item) => item.id !== id)
      appendBrowserLog(data, 'quick_link', String(id), 'Delete quick link')
      writeBrowserData(data)
      return data.quickLinks
    },
    openQuickLink: async (id) => {
      const data = readBrowserData()
      // Current preview data.
      data.quickLinks = data.quickLinks.map((item) => item.id === id ? { ...item, openCount: item.openCount + 1 } : item)
      appendBrowserLog(data, 'quick_link', String(id), 'Open quick link')
      writeBrowserData(data)
      return data.quickLinks
    },
    saveCommand: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
      if (payload.id) data.commands = data.commands.map((item) => item.id === payload.id ? { ...item, ...payload } as CommandRecord : item)
      else data.commands.unshift({ id: nextBrowserId(data.commands), name: payload.name || 'Untitled command', key: payload.key || 'new', type: payload.type || 'open_url', value: payload.value || 'https://example.com', runCount: 0, createdAt: new Date().toISOString() })
      appendBrowserLog(data, 'command', payload.name || 'Command', payload.id ? 'Update command' : 'Create command')
      writeBrowserData(data)
      return data.commands
    },
    deleteCommand: async (id) => {
      const data = readBrowserData()
      // Current preview data.
      data.commands = data.commands.filter((item) => item.id !== id)
      appendBrowserLog(data, 'command', String(id), 'Delete command')
      writeBrowserData(data)
      return data.commands
    },
    runCommand: async (id) => {
      const data = readBrowserData()
      // Current preview data.
      data.commands = data.commands.map((item) => item.id === id ? { ...item, runCount: item.runCount + 1 } : item)
      appendBrowserLog(data, 'command', String(id), 'Run command')
      writeBrowserData(data)
      return data.commands
    },
    copyClipboard: async (text) => {
      await navigator.clipboard?.writeText(text)
      return true
    },
    favoriteClipboard: async (id) => {
      const data = readBrowserData()
      // Current preview data.
      data.clipboard = data.clipboard.map((item) => item.id === id ? { ...item, favorite: !item.favorite } : item)
      writeBrowserData(data)
      return data.clipboard
    },
    deleteClipboard: async (id) => {
      const data = readBrowserData()
      // Current preview data.
      data.clipboard = data.clipboard.filter((item) => item.id !== id)
      writeBrowserData(data)
      return data.clipboard
    },
    clearClipboard: async () => {
      const data = readBrowserData()
      // Current preview data.
      data.clipboard = []
      appendBrowserLog(data, 'clipboard', 'all', 'Clear clipboard')
      writeBrowserData(data)
      return data.clipboard
    },
    togglePlugin: async (code) => {
      const data = readBrowserData()
      // Current preview data.
      // Official plugins ship enabled by default and cannot be toggled off.
      if (data.plugins.some((item) => item.code === code && item.official)) return data.plugins
      data.plugins = data.plugins.map((item) => item.code === code ? { ...item, enabled: !item.enabled } : item)
      writeBrowserData(data)
      return data.plugins
    },
    importPlugin: async () => {
      const data = readBrowserData()
      // Current preview data.
      const plugin: PluginRecord = { id: nextBrowserId(data.plugins), name: 'Preview Local Plugin', code: 'preview_local_plugin', description: 'Imported preview plugin', keywords: ['preview', 'local'], enabled: true, pluginType: 'local', icon: 'tool', version: '1.0.0', author: 'preview', permissions: ['clipboard:read'] }
      // Preview plugin.
      data.plugins = data.plugins.filter((item) => item.code !== plugin.code)
      data.plugins.push(plugin)
      appendBrowserLog(data, 'plugin', plugin.code, 'Import local plugin')
      writeBrowserData(data)
      return data.plugins
    },
    installRemotePlugin: async (payload) => {
      const data = readBrowserData()
      // Current preview data.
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
        icon: payload.icon,
        version: payload.version || '1.0.0',
        author: payload.author || 'preview',
        permissions: payload.permissions || [],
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
    listStorePlugins: async () => {
      return [
        {
          id: 'store-encoding',
          homepage: 'https://github.com/atoolbox/plugins',
          platform: ['win32', 'darwin', 'linux'],
          rating: 4.8,
          ratingCount: 326,
          downloadCount: 0,
          publishedAt: '2024-11-01T08:00:00.000Z',
          updatedAt: '2025-05-12T08:00:00.000Z',
          screenshots: [previewShot('sky', '编码助手', 'Base64 / URL / Unicode / Hash')],
          changelog: [{ version: '1.0.0', date: '2024-11-01', notes: '首个版本：编解码与转换工具合集。' }],
          name: '编码助手',
          code: 'encoding_assistant',
          description: '内置编解码工具',
          author: 'AToolBox Official',
          version: '1.0.0',
          category: '开发工具',
          downloads: '内置',
          icon: '<>',
          tone: 'sky',
          tags: ['官方'],
          official: true,
          builtin: true,
          runtime: 'builtin' as const,
          features: [],
          clipboardRules: [],
          packageHint: '内置'
        },
        {
          id: 'store-json',
          homepage: 'https://github.com/atoolbox/plugins',
          platform: ['win32', 'darwin', 'linux'],
          rating: 4.9,
          ratingCount: 512,
          downloadCount: 1840,
          publishedAt: '2024-12-05T08:00:00.000Z',
          updatedAt: '2025-06-20T08:00:00.000Z',
          screenshots: [previewShot('violet', 'JSON 美化', '缩进格式化 / 压缩'), previewShot('violet', 'URL Params', '参数串转 JSON')],
          changelog: [
            { version: '1.1.0', date: '2025-06-20', notes: '新增 URL Params 转 JSON。' },
            { version: '1.0.0', date: '2024-12-05', notes: '首个版本：JSON 美化 / 压缩 / 校验。' }
          ],
          name: 'JSON',
          code: 'json_toolbox',
          description: '支持 JSON 格式化与 URL Params 转 JSON',
          author: 'AToolBox Official',
          version: '1.1.0',
          category: '开发工具',
          downloads: '官方',
          icon: '{}',
          tone: 'violet',
          tags: ['JSON', 'URL Params'],
          official: true,
          runtime: 'vue' as const,
          features: [{ name: '美化', description: '格式化 JSON' }, { name: 'URL Params 转 JSON', description: '查询参数转换为 JSON' }],
          clipboardRules: [{ name: 'JSON', pattern: 'JSON 对象/数组', example: '{}', action: '打开 JSON', matchType: 'json' as const }, { name: 'URL Params', pattern: 'key=value 参数串', example: 'id=1&tag=a', action: '打开 JSON 转换', matchType: 'regex' as const, regex: '^(?:https?:\\/\\/[^\\s]+\\?[^\\s#]+(?:#[^\\s]*)?|\\??[^\\s?&#=]+=[^\\s#]*(?:&[^\\s#]*)*)$', regexFlags: 'i' }],
          packageHint: '远程 Vue',
          entryUrl: 'http://localhost:3000/plugins/demo-json-toolbox/index.js',
          keywords: ['json', 'url params', 'query string'],
          permissions: ['clipboard:write']
        },
        {
          id: 'store-color-picker',
          homepage: 'https://github.com/atoolbox/plugins',
          platform: ['win32', 'darwin', 'linux'],
          rating: 4.7,
          ratingCount: 288,
          downloadCount: 1520,
          publishedAt: '2025-01-10T08:00:00.000Z',
          updatedAt: '2025-06-01T08:00:00.000Z',
          screenshots: [previewShot('rose', '全屏取色', '可取任意窗口颜色')],
          changelog: [
            { version: '1.1.0', date: '2025-06-01', notes: '取色完成自动复制 HEX。' },
            { version: '1.0.0', date: '2025-01-10', notes: '首个版本：打开即全屏取色。' }
          ],
          name: '取色器',
          code: 'color_picker',
          description: '打开即全屏取色，自动复制 HEX',
          author: 'AToolBox Official',
          version: '1.1.0',
          category: '开发工具',
          downloads: '官方',
          icon: '🎨',
          tone: 'rose',
          tags: ['取色', '官方'],
          official: true,
          runtime: 'vue' as const,
          features: [{ name: '全屏取色', description: '打开插件直接开始屏幕取色' }, { name: '自动复制', description: '取色完成自动复制 HEX' }],
          clipboardRules: [],
          packageHint: '远程 Vue',
          entryUrl: 'http://localhost:3000/plugins/demo-color-picker/index.js',
          keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色'],
          permissions: ['clipboard:write']
        },
        {
          id: 'store-float-image',
          homepage: 'https://github.com/atoolbox/plugins',
          platform: ['win32', 'darwin'],
          rating: 4.6,
          ratingCount: 174,
          downloadCount: 980,
          publishedAt: '2025-02-14T08:00:00.000Z',
          updatedAt: '2025-04-18T08:00:00.000Z',
          screenshots: [previewShot('amber', '悬浮贴图', '图片置顶显示')],
          changelog: [{ version: '1.0.0', date: '2025-02-14', notes: '首个版本：剪贴板图片悬浮贴图。' }],
          name: '悬浮图片',
          code: 'float_image',
          description: '图片悬浮屏幕最上层，可拖动缩放',
          author: 'AToolBox Official',
          version: '1.0.0',
          category: '效率办公',
          downloads: '官方',
          icon: '🖼️',
          tone: 'amber',
          tags: ['贴图', '官方'],
          official: true,
          runtime: 'vue' as const,
          features: [{ name: '置顶悬浮', description: '图片悬浮在所有窗口之上' }, { name: '拖动缩放', description: '拖动移动，滚轮缩放，Esc 关闭' }],
          clipboardRules: [{ name: '剪贴板图片', pattern: '剪贴板中的图片内容', example: '截图后唤出主窗口', action: '悬浮显示图片', matchType: 'image' as const }],
          packageHint: '远程 Vue',
          entryUrl: 'http://localhost:3000/plugins/demo-float-image/index.js',
          keywords: ['image', 'pin', 'float', '悬浮', '图片', '贴图'],
          permissions: ['clipboard:read']
        }
      ]
    },
    getStorePlugin: async (code) => {
      const catalog: StoreCatalogItem[] = [
        {
          id: 'store-encoding',
          homepage: 'https://github.com/atoolbox/plugins',
          platform: ['win32', 'darwin', 'linux'],
          rating: 4.8,
          ratingCount: 326,
          downloadCount: 0,
          publishedAt: '2024-11-01T08:00:00.000Z',
          updatedAt: '2025-05-12T08:00:00.000Z',
          screenshots: [previewShot('sky', '编码助手', 'Base64 / URL / Unicode / Hash')],
          changelog: [{ version: '1.0.0', date: '2024-11-01', notes: '首个版本：编解码与转换工具合集。' }],
          name: '编码助手',
          code: 'encoding_assistant',
          description: '内置编解码工具',
          author: 'AToolBox Official',
          version: '1.0.0',
          category: '开发工具',
          downloads: '内置',
          icon: '<>',
          tone: 'sky',
          tags: ['官方'],
          official: true,
          builtin: true,
          runtime: 'builtin',
          features: [],
          clipboardRules: [],
          packageHint: '内置'
        },
        {
          id: 'store-json',
          homepage: 'https://github.com/atoolbox/plugins',
          platform: ['win32', 'darwin', 'linux'],
          rating: 4.9,
          ratingCount: 512,
          downloadCount: 1840,
          publishedAt: '2024-12-05T08:00:00.000Z',
          updatedAt: '2025-06-20T08:00:00.000Z',
          screenshots: [previewShot('violet', 'JSON 美化', '缩进格式化 / 压缩'), previewShot('violet', 'URL Params', '参数串转 JSON')],
          changelog: [
            { version: '1.1.0', date: '2025-06-20', notes: '新增 URL Params 转 JSON。' },
            { version: '1.0.0', date: '2024-12-05', notes: '首个版本：JSON 美化 / 压缩 / 校验。' }
          ],
          name: 'JSON',
          code: 'json_toolbox',
          description: '支持 JSON 格式化与 URL Params 转 JSON',
          author: 'AToolBox Official',
          version: '1.1.0',
          category: '开发工具',
          downloads: '官方',
          icon: '{}',
          tone: 'violet',
          tags: ['JSON', 'URL Params'],
          official: true,
          runtime: 'vue',
          features: [{ name: '美化', description: '格式化 JSON' }, { name: 'URL Params 转 JSON', description: '查询参数转换为 JSON' }],
          clipboardRules: [{ name: 'JSON', pattern: 'JSON 对象/数组', example: '{}', action: '打开 JSON', matchType: 'json' }, { name: 'URL Params', pattern: 'key=value 参数串', example: 'id=1&tag=a', action: '打开 JSON 转换', matchType: 'regex', regex: '^(?:https?:\\/\\/[^\\s]+\\?[^\\s#]+(?:#[^\\s]*)?|\\??[^\\s?&#=]+=[^\\s#]*(?:&[^\\s#]*)*)$', regexFlags: 'i' }],
          packageHint: '远程 Vue',
          entryUrl: 'http://localhost:3000/plugins/demo-json-toolbox/index.js',
          keywords: ['json', 'url params', 'query string'],
          permissions: ['clipboard:write']
        },
        {
          id: 'store-color-picker',
          homepage: 'https://github.com/atoolbox/plugins',
          platform: ['win32', 'darwin', 'linux'],
          rating: 4.7,
          ratingCount: 288,
          downloadCount: 1520,
          publishedAt: '2025-01-10T08:00:00.000Z',
          updatedAt: '2025-06-01T08:00:00.000Z',
          screenshots: [previewShot('rose', '全屏取色', '可取任意窗口颜色')],
          changelog: [
            { version: '1.1.0', date: '2025-06-01', notes: '取色完成自动复制 HEX。' },
            { version: '1.0.0', date: '2025-01-10', notes: '首个版本：打开即全屏取色。' }
          ],
          name: '取色器',
          code: 'color_picker',
          description: '打开即全屏取色，自动复制 HEX',
          author: 'AToolBox Official',
          version: '1.1.0',
          category: '开发工具',
          downloads: '官方',
          icon: '🎨',
          tone: 'rose',
          tags: ['取色', '官方'],
          official: true,
          runtime: 'vue',
          features: [{ name: '全屏取色', description: '打开插件直接开始屏幕取色' }, { name: '自动复制', description: '取色完成自动复制 HEX' }],
          clipboardRules: [],
          packageHint: '远程 Vue',
          entryUrl: 'http://localhost:3000/plugins/demo-color-picker/index.js',
          keywords: ['color', 'eyedropper', 'hex', 'rgb', '取色'],
          permissions: ['clipboard:write']
        },
        {
          id: 'store-float-image',
          homepage: 'https://github.com/atoolbox/plugins',
          platform: ['win32', 'darwin'],
          rating: 4.6,
          ratingCount: 174,
          downloadCount: 980,
          publishedAt: '2025-02-14T08:00:00.000Z',
          updatedAt: '2025-04-18T08:00:00.000Z',
          screenshots: [previewShot('amber', '悬浮贴图', '图片置顶显示')],
          changelog: [{ version: '1.0.0', date: '2025-02-14', notes: '首个版本：剪贴板图片悬浮贴图。' }],
          name: '悬浮图片',
          code: 'float_image',
          description: '图片悬浮屏幕最上层，可拖动缩放',
          author: 'AToolBox Official',
          version: '1.0.0',
          category: '效率办公',
          downloads: '官方',
          icon: '🖼️',
          tone: 'amber',
          tags: ['贴图', '官方'],
          official: true,
          runtime: 'vue',
          features: [{ name: '置顶悬浮', description: '图片悬浮在所有窗口之上' }, { name: '拖动缩放', description: '拖动移动，滚轮缩放，Esc 关闭' }],
          clipboardRules: [{ name: '剪贴板图片', pattern: '剪贴板中的图片内容', example: '截图后唤出主窗口', action: '悬浮显示图片', matchType: 'image' }],
          packageHint: '远程 Vue',
          entryUrl: 'http://localhost:3000/plugins/demo-float-image/index.js',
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
    deletePlugin: async (code) => {
      const data = readBrowserData()
      // Current preview data.
      const plugin = data.plugins.find((item) => item.code === code)
      // Plugin to delete.
      if (!plugin || plugin.pluginType === 'builtin') return data.plugins
      // Official plugins are default-installed and cannot be uninstalled.
      if (plugin.official) throw new Error('官方插件不可卸载')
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
    hashText: async (payload) => {
      const encoded = new TextEncoder().encode(payload.text)
      // 待计算哈希的 UTF-8 字节。
      if (payload.algorithm.toLowerCase() === 'md5' || payload.algorithm.toLowerCase() === 'sha224') throw new Error('浏览器预览不支持该哈希算法，请使用桌面应用')
      const digest = await crypto.subtle.digest(payload.algorithm.toUpperCase().replace('SHA', 'SHA-'), encoded)
      // Web Crypto 返回的哈希字节。
      return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('')
    },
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
    getScreenPickImage: async () => '',
    completeScreenPick: () => undefined,
    /** Browser preview uses the Web Notification API when granted. */
    showNotification: async (payload) => {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
      new Notification(payload.title, { body: payload.body })
      return true
    },
    /** Float image windows require the desktop shell. */
    showFloatImage: async () => false,
    getFloatImageData: async () => '',
    resizeFloatImage: () => undefined,
    beginFloatImageDrag: () => undefined,
    updateFloatImageDrag: () => undefined,
    endFloatImageDrag: () => undefined,
    showFloatImageMenu: () => undefined,
    closeFloatImage: () => undefined,
    onShortcutClipboardImageCandidate: () => () => undefined,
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
    onSystemThemeChanged: () => () => undefined,
    onWindowHidden: () => () => undefined,
    onWindowShown: () => () => undefined,
    onWindowFocusSearch: () => () => undefined,
    checkUpdate: async () => ({ currentVersion: '1.0.0', updateAvailable: false, message: 'No preview update available', checkedAt: new Date().toISOString() }),
    exportData: async () => true,
    importData: async () => readBrowserData(),
    testWebDavConnection: async (settings) => ({ connected: true, remotePath: settings.remotePath || '/AToolBox/backups' }),
    backupToWebDav: async (settings) => ({ fileName: 'AToolBox-backup-preview.zip', remotePath: (settings.remotePath || '/AToolBox/backups') + '/AToolBox-backup-preview.zip', size: 1024, createdAt: new Date().toISOString() }),
    listWebDavBackups: async (settings) => [{ fileName: 'AToolBox-backup-preview.zip', remotePath: (settings.remotePath || '/AToolBox/backups') + '/AToolBox-backup-preview.zip', size: 1024, lastModified: new Date().toISOString() }],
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
    listLogs: async () => readBrowserData().logs,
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
    minimizeWindow: async () => undefined,
    closeWindow: async () => undefined,
    onClipboardChanged: () => undefined
  }
}

/**
 * Ensure browser preview has an API when Electron preload is unavailable.
 */
export function ensureBrowserMock(): void {
  if (window.atoolbox) return
  window.atoolbox = createBrowserApi()
  writeBrowserData(readBrowserData())
}
