/**
 * 三方插件宿主 API（对齐 uTools window.utools 概念）：
 * - 每个打开的插件实例获得独立 api 对象（按插件 code 隔离存储命名空间）
 * - 通过 RemotePluginHost 以 prop `api` 传入远程组件
 * - onPluginEnter / onPluginOut 由宿主在挂载/进入动作变化/卸载时触发
 *
 * 能力 ↔ uTools 对照：
 *   copyText            ← utools.copyText
 *   hideMainWindow      ← utools.hideMainWindow
 *   outPlugin           ← utools.outPlugin
 *   detachWindow        ← AToolBox 独立插件窗口
 *   redirect            ← utools.redirect
 *   showNotification    ← utools.showNotification
 *   onPluginEnter/Out   ← utools.onPluginEnter / onPluginOut
 *   db / dbStorage      ← utools.db / utools.dbStorage（localStorage 按插件隔离）
 *   screenColorPick     ← utools.screenColorPick
 *   shellOpenExternal   ← utools.shellOpenExternal
 *   isDarkColors        ← utools.isDarkColors
 */

/** 插件进入动作（见 vite-env.d.ts 的 PluginEnterAction）。 */
export type PluginApiEnterAction = PluginEnterAction

/** 跨插件跳转事件名（App.vue 监听并打开目标插件）。 */
export const PLUGIN_REDIRECT_EVENT = 'atoolbox:plugin-redirect'

/** 跨插件跳转事件载荷。 */
export type PluginRedirectDetail = { code: string; payload?: string }

/** 插件请求分离窗口时可配置的受控参数。 */
export type PluginDetachWindowOptions = {
  title?: string
  featureCode?: string
  initialText?: string
  width?: number
  height?: number
}

/** 插件本地存储 key 前缀（按插件 code 隔离）。 */
const PLUGIN_DB_PREFIX = 'atoolbox-plugin-db:'

/** 传给远程插件组件的宿主 API 形态。 */
export type AToolBoxPluginApi = {
  /** 当前插件 code。 */
  pluginCode: string
  /** 复制文本（走主进程，窗口失焦也可用）。 */
  copyText: (text: string) => Promise<boolean>
  /** 系统通知。 */
  showNotification: (body: string, title?: string) => Promise<boolean>
  /** 最小化主窗口。 */
  hideMainWindow: () => void
  /** 退出当前插件（返回搜索首页）。 */
  outPlugin: () => void
  /** 将当前插件分离为可调整尺寸且不随主窗体失焦隐藏的独立窗口。 */
  detachWindow: (options?: PluginDetachWindowOptions) => Promise<boolean>
  /** 当前插件实例是否已经运行在独立窗口中。 */
  isDetachedWindow: () => boolean
  /** 跳转到另一个已安装插件，payload 作为其 initialText。 */
  redirect: (code: string, payload?: string) => void
  /** 当前进入动作（等价 onPluginEnter 首次参数）。 */
  getEnterAction: () => PluginApiEnterAction
  /** 注册进入回调（挂载与再次进入均触发）；返回取消函数。 */
  onPluginEnter: (callback: (action: PluginApiEnterAction) => void) => () => void
  /** 注册退出回调（组件卸载触发）；返回取消函数。 */
  onPluginOut: (callback: () => void) => () => void
  /** 键值文档存储（JSON 序列化，按插件隔离）。 */
  db: {
    get: <T = unknown>(key: string) => T | null
    put: (key: string, value: unknown) => boolean
    remove: (key: string) => boolean
  }
  /** 字符串存储（localStorage 语义，按插件隔离）。 */
  dbStorage: {
    getItem: (key: string) => string | null
    setItem: (key: string, value: string) => void
    removeItem: (key: string) => void
  }
  /** 全屏取色；取消返回 null。 */
  screenColorPick: () => Promise<{ hex: string } | null>
  /** 用系统默认方式打开外部链接。 */
  shellOpenExternal: (url: string) => void
  /** 当前是否深色主题。 */
  isDarkColors: () => boolean
}

/** 宿主侧持有的插件 API 上下文（含触发入口）。 */
export type PluginApiContext = {
  api: AToolBoxPluginApi
  /** 宿主触发进入回调。 */
  emitEnter: (action: PluginApiEnterAction) => void
  /** 宿主触发退出回调并清空监听。 */
  emitOut: () => void
}

/**
 * 插件隔离存储 key。
 */
function scopedStorageKey(pluginCode: string, key: string): string {
  return PLUGIN_DB_PREFIX + pluginCode + ':' + String(key || '')
}

/**
 * 创建一个插件实例的宿主 API 上下文。
 */
export function createPluginApiContext(options: {
  pluginCode: string
  pluginName?: string
  getEnterAction: () => PluginApiEnterAction
  isDarkColors?: () => boolean
  closeCurrentPlugin?: () => void
}): PluginApiContext {
  const { pluginCode } = options
  // 目标插件编码。
  const enterCallbacks = new Set<(action: PluginApiEnterAction) => void>()
  // 进入回调集合。
  const outCallbacks = new Set<() => void>()
  // 退出回调集合。

  const api: AToolBoxPluginApi = {
    pluginCode,
    copyText: async (text) => {
      const value = String(text ?? '')
      // 待复制文本。
      if (!value) return false
      if (window.atoolbox?.copyClipboard) return window.atoolbox.copyClipboard(value)
      await navigator.clipboard.writeText(value)
      return true
    },
    showNotification: async (body, title) => {
      return window.atoolbox.showNotification({ title: title || options.pluginName || pluginCode, body: String(body ?? '') })
    },
    hideMainWindow: () => {
      void window.atoolbox.minimizeWindow()
    },
    outPlugin: () => {
      if (options.closeCurrentPlugin) {
        options.closeCurrentPlugin()
        return
      }
      // 宿主全局监听 Escape 关闭插件工作区（与官方取色器一致的退出方式）。
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    },
    detachWindow: async (windowOptions = {}) => {
      const action = options.getEnterAction()
      // 当前插件进入动作，用于补齐独立窗口上下文。
      const request: PluginWindowOpenPayload = {
        pluginCode,
        title: windowOptions.title,
        featureCode: windowOptions.featureCode || action.code,
        initialText: windowOptions.initialText ?? action.payload,
        width: windowOptions.width,
        height: windowOptions.height
      }
      // 仅包含当前插件身份与受控窗口参数的分离请求。
      const opened = await window.atoolbox.openPluginWindow(request)
      // 独立窗口是否已创建或聚焦。
      if (opened && !options.closeCurrentPlugin) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      }
      return opened
    },
    isDetachedWindow: () => Boolean(options.closeCurrentPlugin),
    redirect: (code, payload) => {
      const detail: PluginRedirectDetail = { code: String(code || '').trim(), payload: payload == null ? undefined : String(payload) }
      // 跳转载荷。
      if (!detail.code) return
      window.dispatchEvent(new CustomEvent<PluginRedirectDetail>(PLUGIN_REDIRECT_EVENT, { detail }))
    },
    getEnterAction: () => options.getEnterAction(),
    onPluginEnter: (callback) => {
      enterCallbacks.add(callback)
      return () => enterCallbacks.delete(callback)
    },
    onPluginOut: (callback) => {
      outCallbacks.add(callback)
      return () => outCallbacks.delete(callback)
    },
    db: {
      get: <T = unknown>(key: string): T | null => {
        try {
          const raw = localStorage.getItem(scopedStorageKey(pluginCode, key))
          // 序列化文档。
          return raw == null ? null : (JSON.parse(raw) as T)
        } catch {
          return null
        }
      },
      put: (key, value) => {
        try {
          localStorage.setItem(scopedStorageKey(pluginCode, key), JSON.stringify(value ?? null))
          return true
        } catch {
          return false
        }
      },
      remove: (key) => {
        localStorage.removeItem(scopedStorageKey(pluginCode, key))
        return true
      }
    },
    dbStorage: {
      getItem: (key) => localStorage.getItem(scopedStorageKey(pluginCode, key)),
      setItem: (key, value) => localStorage.setItem(scopedStorageKey(pluginCode, key), String(value ?? '')),
      removeItem: (key) => localStorage.removeItem(scopedStorageKey(pluginCode, key))
    },
    screenColorPick: async () => {
      const result = await window.atoolbox.pickScreenColor()
      // 主进程取色结果。
      return result?.sRGBHex ? { hex: result.sRGBHex } : null
    },
    shellOpenExternal: (url) => {
      const target = String(url || '').trim()
      // 外链地址。
      if (/^https?:\/\//i.test(target)) window.open(target, '_blank', 'noopener,noreferrer')
    },
    isDarkColors: () => (options.isDarkColors ? options.isDarkColors() : window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false)
  }

  return {
    api,
    emitEnter: (action) => {
      for (const callback of enterCallbacks) {
        try {
          callback(action)
        } catch (error) {
          console.error('[plugin:' + pluginCode + '] onPluginEnter 回调异常', error)
        }
      }
    },
    emitOut: () => {
      for (const callback of outCallbacks) {
        try {
          callback()
        } catch (error) {
          console.error('[plugin:' + pluginCode + '] onPluginOut 回调异常', error)
        }
      }
      enterCallbacks.clear()
      outCallbacks.clear()
    }
  }
}
