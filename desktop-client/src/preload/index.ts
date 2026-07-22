import { contextBridge, ipcRenderer } from 'electron'

const api = {
  getData: () => ipcRenderer.invoke('app:data'),
  registerUser: (payload: unknown) => ipcRenderer.invoke('auth:register', payload),
  loginUser: (payload: unknown) => ipcRenderer.invoke('auth:login', payload),
  logoutUser: () => ipcRenderer.invoke('auth:logout'),
  updateUserProfile: (payload: unknown) => ipcRenderer.invoke('auth:update-profile', payload),
  updateUserPassword: (payload: unknown) => ipcRenderer.invoke('auth:update-password', payload),
  uploadAvatar: (payload: unknown) => ipcRenderer.invoke('avatar:upload', payload),
  resolveAvatar: (remoteUrl: string) => ipcRenderer.invoke('avatar:resolve', remoteUrl),
  onAvatarCacheReady: (callback: (payload: { sourceUrl: string; dataUrl: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { sourceUrl: string; dataUrl: string }) => callback(payload)
    // 头像本地缓存就绪事件监听器。
    ipcRenderer.on('avatar:cache-ready', listener)
    return () => ipcRenderer.removeListener('avatar:cache-ready', listener)
  },
  saveQuickLink: (payload: unknown) => ipcRenderer.invoke('quick-link:save', payload),
  deleteQuickLink: (id: number) => ipcRenderer.invoke('quick-link:delete', id),
  openQuickLink: (id: number) => ipcRenderer.invoke('quick-link:open', id),
  saveCommand: (payload: unknown) => ipcRenderer.invoke('command:save', payload),
  deleteCommand: (id: number) => ipcRenderer.invoke('command:delete', id),
  runCommand: (id: number) => ipcRenderer.invoke('command:run', id),
  copyClipboard: (text: string) => ipcRenderer.invoke('clipboard:copy', text),
  favoriteClipboard: (id: number) => ipcRenderer.invoke('clipboard:favorite', id),
  deleteClipboard: (id: number) => ipcRenderer.invoke('clipboard:delete', id),
  clearClipboard: () => ipcRenderer.invoke('clipboard:clear'),
  togglePlugin: (code: string) => ipcRenderer.invoke('plugin:toggle', code),
  importPlugin: () => ipcRenderer.invoke('plugin:import'),
  installRemotePlugin: (payload: unknown) => ipcRenderer.invoke('plugin:install-remote', payload),
  listStorePlugins: (query?: unknown) => ipcRenderer.invoke('store:list-plugins', query),
  getStorePlugin: (code: string) => ipcRenderer.invoke('store:get-plugin', code),
  deletePlugin: (code: string) => ipcRenderer.invoke('plugin:delete', code),
  savePluginConfig: (payload: unknown) => ipcRenderer.invoke('plugin:save-config', payload),
  hashText: (payload: { algorithm: string; text: string }) => ipcRenderer.invoke('encoding:hash', payload),
  saveSettings: (settings: unknown) => ipcRenderer.invoke('settings:save', settings),
  /** 仅预览窗口透明度，不落盘。 */
  previewWindowOpacity: (opacity: number) => ipcRenderer.invoke('window:set-opacity', opacity),
  getAutoLaunchStatus: () => ipcRenderer.invoke('settings:auto-launch-status'),
  getSystemTheme: () => ipcRenderer.invoke('theme:system'),
  onSystemThemeChanged: (callback: (theme: 'light' | 'dark') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, theme: 'light' | 'dark') => callback(theme)
    // 系统主题变化事件监听器。
    ipcRenderer.on('theme:system-changed', listener)
    return () => ipcRenderer.removeListener('theme:system-changed', listener)
  },
  checkUpdate: () => ipcRenderer.invoke('settings:check-update'),
  exportData: () => ipcRenderer.invoke('data:export'),
  importData: () => ipcRenderer.invoke('data:import'),
  testWebDavConnection: (settings: unknown) => ipcRenderer.invoke('webdav:test', settings),
  backupToWebDav: (settings: unknown) => ipcRenderer.invoke('webdav:backup', settings),
  listWebDavBackups: (settings: unknown) => ipcRenderer.invoke('webdav:list-backups', settings),
  restoreWebDavBackup: (payload: unknown) => ipcRenderer.invoke('webdav:restore', payload),
  testSyncConnection: () => ipcRenderer.invoke('sync:test'),
  loginServer: (payload: unknown) => ipcRenderer.invoke('sync:login', payload),
  pullServerData: () => ipcRenderer.invoke('sync:pull'),
  listApplications: () => ipcRenderer.invoke('application:list'),
  openApplication: (applicationPath: string) => ipcRenderer.invoke('application:open', applicationPath),
  showApplicationInFolder: (applicationPath: string) => ipcRenderer.invoke('application:show-item-in-folder', applicationPath),
  openApplicationAsAdmin: (applicationPath: string) => ipcRenderer.invoke('application:open-as-admin', applicationPath),
  listRecentLaunchers: () => ipcRenderer.invoke('recent-launcher:list'),
  addRecentLauncher: (payload: unknown) => ipcRenderer.invoke('recent-launcher:add', payload),
  deleteRecentLauncher: (id: number) => ipcRenderer.invoke('recent-launcher:delete', id),
  listPinnedLaunchers: () => ipcRenderer.invoke('launcher-pin:list'),
  togglePinnedLauncher: (payload: unknown) => ipcRenderer.invoke('launcher-pin:toggle', payload),
  deletePinnedLauncher: (itemKey: string) => ipcRenderer.invoke('launcher-pin:delete', itemKey),
  listLogs: () => ipcRenderer.invoke('log:list'),
  clearLogs: () => ipcRenderer.invoke('log:clear'),
  listSearchHistory: () => ipcRenderer.invoke('search-history:list'),
  addSearchHistory: (payload: unknown) => ipcRenderer.invoke('search-history:add', payload),
  deleteSearchHistory: (id: number) => ipcRenderer.invoke('search-history:delete', id),
  clearSearchHistory: () => ipcRenderer.invoke('search-history:clear'),
  suspendGlobalShortcut: () => ipcRenderer.invoke('shortcut:suspend-recording'),
  resumeGlobalShortcut: () => ipcRenderer.invoke('shortcut:resume-recording'),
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
  onWindowFocusSearch: (callback: () => void) => {
    const listener = () => callback()
    // 快捷键唤出后请求聚焦搜索框事件监听器。
    ipcRenderer.on('window:focus-search', listener)
    return () => ipcRenderer.removeListener('window:focus-search', listener)
  },
  resizeWindowHeight: (payload: { height: number; minimumHeight?: number; animate?: boolean }) => ipcRenderer.invoke('window:resize-height', payload),
  holdWindowVisible: () => ipcRenderer.invoke('window:hold-visible'),
  releaseWindowVisible: () => ipcRenderer.invoke('window:release-visible'),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  onClipboardChanged: (callback: (items: unknown) => void) => ipcRenderer.on('clipboard:changed', (_event, items) => callback(items))
}
// 渲染进程可访问的安全 API。

contextBridge.exposeInMainWorld('atoolbox', api)
