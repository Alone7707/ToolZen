import { contextBridge, ipcRenderer } from 'electron'

const ERROR_WRAPPER_PREFIXES = [
  /^Error invoking remote method '[^']*':\s*/,
  /^Error occurred in handler for '[^']*':\s*/,
  /^Uncaught \(in promise\)\s*/,
  /^[A-Za-z_$][\w$]*Error:\s*/,
  /^Error:\s*/
]
// IPC 错误可能出现的包装前缀。Electron 33 渲染层实际收到的是 "Error invoking remote method '<通道>': Error: <正文>"。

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

const api = {
  getData: () => invoke('app:data'),
  registerUser: (payload: unknown) => invoke('auth:register', payload),
  /** 注册前请求邮箱验证码。 */
  sendRegisterEmailCode: (payload: unknown) => invoke('auth:send-email-code', payload),
  loginUser: (payload: unknown) => invoke('auth:login', payload),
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
  /** 读取当前账号的插件开发者申请与最新角色。 */
  getDeveloperApplication: () => invoke('developer:application'),
  /** 提交插件开发者申请。 */
  submitDeveloperApplication: (payload: unknown) => invoke('developer:apply', payload),
  /** 列出本地调试插件，并确保静态托管服务已启动。 */
  listDevPlugins: () => invoke('dev-plugin:list'),
  /** 选择插件根目录并登记为调试插件。 */
  addDevPlugin: () => invoke('dev-plugin:add'),
  /** 移除一个调试插件登记。 */
  removeDevPlugin: (code: string) => invoke('dev-plugin:remove', code),
  /** 重新读取该调试插件目录下的 manifest.json。 */
  reloadDevPlugin: (code: string) => invoke('dev-plugin:reload', code),
  /** 在系统文件管理器中打开该调试插件目录。 */
  openDevPluginDirectory: (code: string) => invoke('dev-plugin:open-directory', code),
  togglePlugin: (code: string) => invoke('plugin:toggle', code),
  importPlugin: () => invoke('plugin:import'),
  installRemotePlugin: (payload: unknown) => invoke('plugin:install-remote', payload),
  listStorePlugins: (query?: unknown) => invoke('store:list-plugins', query),
  getStorePlugin: (code: string) => invoke('store:get-plugin', code),
  reportStoreDownload: (code: string) => invoke('store:report-download', code),
  deletePlugin: (code: string) => invoke('plugin:delete', code),
  savePluginConfig: (payload: unknown) => invoke('plugin:save-config', payload),
  hashText: (payload: { algorithm: string; text: string }) => invoke('encoding:hash', payload),
  /** 为已安装且启用的插件打开受控独立窗口。 */
  openPluginWindow: (payload: unknown) => invoke('plugin-window:open', payload),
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
  /** 全屏取色（主进程 desktopCapturer 抓屏 + 覆盖窗点选）。 */
  pickScreenColor: () => invoke('screen:pick-color'),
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
  /** 悬浮图片：创建置顶图片窗口。 */
  showFloatImage: (dataUrl: string) => invoke('float-image:show', dataUrl),
  /** 悬浮图片窗口读取自身图片内容。 */
  getFloatImageData: () => invoke('float-image:data'),
  /** 悬浮图片窗口请求等比缩放。 */
  resizeFloatImage: (size: { width: number; height: number }) => { ipcRenderer.send('float-image:resize', size) },
  /** 悬浮图片窗口按下后开始拖拽：'move' 移动窗口，方位值为等比缩放。 */
  beginFloatImageDrag: (mode: string) => { ipcRenderer.send('float-image:drag-begin', mode) },
  /** 悬浮图片窗口拖拽中跟随光标移动 / 等比缩放。 */
  updateFloatImageDrag: () => { ipcRenderer.send('float-image:drag-update') },
  /** 悬浮图片窗口结束拖拽。 */
  endFloatImageDrag: () => { ipcRenderer.send('float-image:drag-end') },
  /** 悬浮图片窗口弹出右键菜单（复制 / 还原大小 / 关闭）。 */
  showFloatImageMenu: () => { ipcRenderer.send('float-image:menu') },
  /** 悬浮图片窗口请求关闭自身。 */
  closeFloatImage: () => { ipcRenderer.send('float-image:close') },
  onShortcutClipboardImageCandidate: (callback: (dataUrl: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, dataUrl: string) => callback(dataUrl)
    // 快捷键唤出时剪贴板图片候选监听器。
    ipcRenderer.on('shortcut:clipboard-image-candidate', listener)
    return () => ipcRenderer.removeListener('shortcut:clipboard-image-candidate', listener)
  },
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
  getUpdateState: () => invoke('settings:update-state'),
  checkUpdate: () => invoke('settings:check-update'),
  downloadUpdate: () => invoke('settings:download-update'),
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
  listRecentLaunchers: () => invoke('recent-launcher:list'),
  addRecentLauncher: (payload: unknown) => invoke('recent-launcher:add', payload),
  deleteRecentLauncher: (id: number) => invoke('recent-launcher:delete', id),
  listPinnedLaunchers: () => invoke('launcher-pin:list'),
  togglePinnedLauncher: (payload: unknown) => invoke('launcher-pin:toggle', payload),
  deletePinnedLauncher: (itemKey: string) => invoke('launcher-pin:delete', itemKey),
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
  minimizeWindow: () => invoke('window:minimize'),
  closeWindow: () => invoke('window:close'),
}
// 渲染进程可访问的安全 API。

contextBridge.exposeInMainWorld('atoolbox', api)
