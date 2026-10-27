import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as Vue from 'vue'
import { renderToString } from '@vue/server-renderer'
import {
  buildDevPluginEntryUrl,
  ensureDevPluginServer,
  setDevPluginRoots,
  stopDevPluginServer
} from '../desktop-client/src/main/devPluginServer'
// 能力表是权限白名单的唯一事实来源：脚本复刻一份就一定会漂（本文件踩过这个坑）。
import * as clientCapabilities from '../desktop-client/src/shared/pluginCapabilities'

/**
 * 这个能力名是否同时也是「权限名」（即插件需要在 manifest 里声明它）。
 *
 * 两者同名但不是一回事：能力 ⊇ 权限。像 `qrcode:render` / `plugin:ready` 这类
 * 「宿主得有、但不需要授权」的能力只登记在能力表里，不该要求插件去声明。
 * 服务端的权限白名单就是那个子集，这里按同一份口径判断。
 */
function isPermissionCapability(name: string): boolean {
  return name !== 'qrcode:render' && name !== 'plugin:ready'
}

/**
 * 从组件里读出示例清单（每个分组的 actions 列表）。
 *
 * **为什么要走 `defineExpose`。** `<script setup>` 编译后，setup 返回的是**渲染函数**，
 * 内部状态被闭包封死；而模板里只用到 `groups` 的渲染结果，实例的 `setupState` 是空的
 * （编译器只保留模板真正引用到的绑定）。实测过：直接调 `setup()` 拿到的是个函数，
 * 从实例上读 `setupState` 一个键都没有。
 *
 * 所以模板主动用 `defineExpose` 把清单暴露出来——这是 Vue 的正规出口，宿主不会读它，
 * 对运行时零影响，但它让「每个示例点下去都不会崩」这件事变成可验证的。
 *
 * 取法：外面包一层组件，渲染完之后从 `subTree.component.exposed` 上读。
 * SSR 环境下这条路不依赖 DOM（`createApp().mount()` 会因为没有 DOM 而抛错）。
 */
async function readExampleGroups(
  component: unknown,
  hostProps: Record<string, unknown>
): Promise<{ title: string; actions: { name: string; run: () => unknown }[] }[]> {
  let wrapperInstance: { subTree?: { component?: { exposed?: Record<string, unknown> } } } | null = null
  // 外层包装组件的实例，用来从它的 subTree 里取内层组件实例。
  const Wrapper = {
    setup() {
      wrapperInstance = Vue.getCurrentInstance() as unknown as typeof wrapperInstance
      return () => Vue.h(component as never, hostProps)
    }
  }
  await renderToString(Vue.createSSRApp(Wrapper))
  const exposed = wrapperInstance?.subTree?.component?.exposed
  // 内层组件 defineExpose 出来的东西。
  assert(exposed, '拿不到组件的 exposed：模板是否漏了 defineExpose({ getExampleGroups })？')
  const getter = exposed.getExampleGroups
  // 模板暴露的取清单函数。
  assert(typeof getter === 'function', 'defineExpose 里应当有 getExampleGroups 方法')
  const groups = (getter as () => unknown)()
  return (Array.isArray(groups) ? groups : []) as { title: string; actions: { name: string; run: () => unknown }[] }[]
}

/**
 * 覆盖**全部**公开 API 形状的 mock。
 *
 * 为什么必须是全量：模板是「每个能力一个按钮」，用户（以及这个脚本）会真的去点。
 * mock 缺一个方法，那个按钮一点就是 `is not a function`——而 SSR 只渲染、不点击，
 * 所以「渲染正常」根本测不出这件事。下面第 6 节会把每个示例的 run() 真的调一遍。
 *
 * 返回值的形状按各 API 的契约给（`ok` / `entries` / `peers` / `data` …），
 * 这样示例里对返回值的解构也能走到。
 */

/** 示例验证期间的文档表（够用：示例只写几条）。 */
const mockDbDocs = new Map<string, Record<string, unknown>>()

function createFullMockApi(): Record<string, unknown> {
  return {
    pluginCode: 'plugin_api_example',
    copyText: async () => true,
    copyFile: async () => true,
    readClipboardText: async () => 'mock 文本',
    readClipboardImage: async () => '',
    clearClipboard: async () => true,
    copyClipboardImage: async () => true,
    showNotification: async () => true,
    toast: () => {},
    shellBeep: async () => true,
    shellOpenExternal: async () => true,
    shellOpenPath: async () => true,
    shellTrashItem: async () => true,
    getFileIcon: async () => '',
    getNativeId: async () => 'mock-native-id',
    getPluginLocalDataPath: async () => '/mock/plugin-data/plugin_api_example',
    getPluginTempPath: async () => '/mock/plugin-temp/plugin_api_example',
    getStandardPaths: async () => ({ videos: '/mock/Videos', downloads: '/mock/Downloads', desktop: '/mock/Desktop', documents: '/mock/Documents', pictures: '/mock/Pictures', home: '/mock' }),
    getApiLevel: () => 8,
    hasCapability: () => true,
    getCapabilities: () => [],
    getAppName: async () => 'ToolZen',
    getAppVersion: async () => '0.0.36',
    getPlatform: () => 'win32',
    isDev: () => false,
    isMacOS: () => false,
    isWindows: () => true,
    isLinux: () => false,
    isDarkColors: () => true,
    showOpenDialog: async () => [],
    showSaveDialog: async () => '',
    readClipboardFiles: async () => [],
    getPathForFile: () => '',
    getPrimaryDisplay: async () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, rotation: 0 }),
    getAllDisplays: async () => [],
    getCursorScreenPoint: async () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: async () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, rotation: 0 }),
    getDisplayMatching: async () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, rotation: 0 }),
    screenToDipPoint: async (p: unknown) => p,
    dipToScreenPoint: async (p: unknown) => p,
    screenToDipRect: async (r: unknown) => r,
    dipToScreenRect: async (r: unknown) => r,
    screenColorPick: async () => null,
    renderQrCode: async () => ({ ok: true, dataUrl: 'data:image/png;base64,MOCK' }),
    getLocalAddresses: async () => [{ address: '192.168.1.10', family: 'IPv4', internal: false }],
    holdSessionReset: async (held: boolean) => Boolean(held),
    hideMainWindow: () => {},
    hideMainWindowKeepAlive: () => {},
    showMainWindow: async () => true,
    outPlugin: () => {},
    detachWindow: async () => true,
    setExpendHeight: async () => 640,
    isDetachedWindow: () => false,
    getWindowType: () => 'main',
    redirect: () => {},
    getEnterAction: () => ({ code: 'main', type: 'open', payload: '' }),
    registerShortcut: async () => true,
    unregisterShortcut: async () => true,
    setSubtitle: () => {},
    setDetachPayload: () => {},
    getPluginInfo: () => ({ code: 'plugin_api_example', name: '插件 API 示例', version: '1.0.0', type: 'local' }),
    getPluginConfig: () => ({}),
    isWindowActive: async () => true,
    // ---- 事件订阅：都返回取消函数 ----
    onPluginEnter: () => () => {},
    onPluginOut: () => () => {},
    onPluginDetach: () => () => {},
    onThemeChange: () => () => {},
    onWindowShow: () => () => {},
    onWindowHide: () => () => {},
    onScheduleTrigger: () => () => {},
    onMainPush: () => () => {},
    onPluginReady: () => () => {},
    onFloatMessage: () => () => {},
    // ---- 分组能力 ----
    db: { get: () => null, put: () => true, remove: () => true },
    dbStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    file: {
      scan: async () => ({ ok: true, entries: [], errors: [], truncated: false }),
      exists: async () => ({ ok: true, exists: [] }),
      rename: async (request: { dryRun?: boolean }) => ({ ok: true, dryRun: request?.dryRun === true, results: [], succeeded: 0, failed: 0, items: [], applied: [] }),
      grant: async () => ({ ok: true, granted: [], rejected: [] }),
      reveal: async () => false,
      read: async () => ({ ok: true, data: new Uint8Array([1, 2, 3]), offset: 0, eof: true }),
      write: async () => ({ ok: true, path: '/mock/out.txt', bytes: 3 })
    },
    network: { fetch: async () => new Response('mock', { status: 200 }) },
    lan: {
      advertise: async () => ({ ok: true, id: 'mock-advertise' }),
      discover: async () => ({ ok: true, peers: [] }),
      stop: async () => true,
      getInterfaces: async () => [{ interfaceId: 'mock-if', networkId: '192.168.0.0/24', address: '192.168.0.5', isDefault: true, kind: 'wired' }],
      scan: async () => ({
        ok: true,
        requestId: 'mock',
        devices: [],
        scannedAt: Date.now(),
        coverage: { interfaceId: 'mock', networkId: '192.168.0.0/24', total: 0, probed: 0, truncated: false, elapsedMs: 1 }
      }),
      cancelScan: async () => true
    },
    desktopCapturer: { getSources: async () => [] },
    capture: { getStream: async () => ({ getVideoTracks: () => [{ stop: () => {} }], getAudioTracks: () => [], getTracks: () => [{ stop: () => {} }] }) },
    systemPreferences: { getMediaAccessStatus: async () => 'granted' },
    overlay: { selectRegion: async () => null },
    floatWindow: { open: async () => true, close: async () => true, resize: async () => true, beginDrag: () => {}, updateDrag: () => {}, endDrag: () => {} },
    postFloatMessage: async () => true,
    // ---- 定时任务 ----
    requestSchedule: async () => ({ ok: true, code: 'api-example-demo' }),
    getSchedules: async () => [],
    removeSchedule: async () => true,
    // ---- 搜索与动态入口 ----
    setFeature: async () => true,
    getFeatures: async () => [],
    removeFeature: async () => true,
    // ---- AI ----
    allAiModels: async () => [{ id: 'mock-model', label: 'Mock 模型', remaining: 42, unlimited: false }],
    ai: async () => ({ content: 'mock 回复', model: 'mock-model', rounds: 1 }),
    registerTool: () => true,
    // ---- 端口与进程 ----
    ports: {
      list: async () => ({
        ok: true,
        ports: [
          { address: '127.0.0.1', port: 3000, protocol: 'tcp', pid: 1234, processName: 'node.exe', processPath: 'C:\\node.exe' },
          { address: '0.0.0.0', port: 9222, protocol: 'tcp', pid: 5678, processName: 'chrome.exe', processPath: 'C:\\chrome.exe' }
        ]
      }),
      // 与真实宿主一致：未确认就拒绝。示例正是靠这个演示「硬门槛」。
      kill: async (request: { confirmed?: boolean }) => (request?.confirmed === true
        ? { ok: true, pid: 1234 }
        : { ok: false, code: 'not-confirmed', message: '需要 confirmed: true' })
    },
    /*
     * ---- 输入模拟 ----
     *
     * mock 必须**复刻真实宿主的收窄规则**，不能一律回 { ok: true }：
     * 模板里有一个示例专门演示「逐字输入中文被拒」，若 mock 无脑放行，
     * 那条示例就成了「看起来在验证、其实什么都没验」——正是要防的那种假绿。
     */
    input: {
      isAvailable: async () => true,
      tapKey: async () => ({ ok: true }),
      moveMouse: async () => ({ ok: true }),
      click: async () => ({ ok: true }),
      doubleClick: async () => ({ ok: true }),
      rightClick: async () => ({ ok: true }),
      typeText: async (text: string) => {
        // 与 inputSimulateCore.validateTypeText 同一套判据：非 ASCII 可打印字符（除换行制表）一律拒。
        for (const char of String(text ?? '')) {
          if (char === '\n' || char === '\r' || char === '\t') continue
          const code = char.codePointAt(0)!
          if (code < 0x20 || code > 0x7e) {
            return { ok: false, code: 'invalid', message: '逐字输入只支持 ASCII 可打印字符（中文、Emoji 请改用 pasteText）' }
          }
        }
        return { ok: true }
      },
      startDrag: async () => ({ ok: true }),
      paste: {
        text: async () => ({ ok: true }),
        files: async () => ({ ok: true }),
        image: async () => ({ ok: true })
      }
    },
    /*
     * ---- 文档型数据库 ----
     *
     * mock 必须**真实现 `_rev` 语义**，不能一律回成功：模板里有一个示例专门演示
     * 「拿旧 rev 再写会被拒」，若 mock 无脑放行，那条示例就成了「看起来在验证、
     * 其实什么都没验」。这里用内存 Map 复刻真实宿主的判据。
     */
    db: {
      get: () => null,
      put: () => true,
      remove: () => true,
      documents: {
        get: async (id: string) => mockDbDocs.get(id) ?? null,
        put: async (doc: { _id: string; _rev?: string }) => {
          const existing = mockDbDocs.get(doc._id)
          if (existing) {
            if (!doc._rev) return { ok: false, id: doc._id, code: 'conflict', message: '更新已有文档必须带 _rev' }
            if (doc._rev !== existing._rev) return { ok: false, id: doc._id, code: 'conflict', message: '_rev 已过期' }
          } else if (doc._rev) {
            return { ok: false, id: doc._id, code: 'conflict', message: '_rev 指向的文档已不存在' }
          }
          const rev = 'mock-' + String(mockDbDocs.size + Date.now())
          mockDbDocs.set(doc._id, { ...doc, _rev: rev })
          return { ok: true, id: doc._id, rev }
        },
        remove: async (target: string | { _id: string }) => {
          const id = typeof target === 'string' ? target : target._id
          const existed = mockDbDocs.delete(id)
          return existed ? { ok: true, id } : { ok: false, id, code: 'not-found', message: '文档不存在' }
        },
        bulkDocs: async (docs: Array<{ _id: string; _deleted?: boolean }>) => docs.map((doc) => {
          if (doc._deleted === true) {
            mockDbDocs.delete(doc._id)
            return { ok: true, id: doc._id }
          }
          const rev = 'mock-' + String(Date.now())
          mockDbDocs.set(doc._id, { ...doc, _rev: rev })
          return { ok: true, id: doc._id, rev }
        }),
        allDocs: async (filter?: string | string[]) => {
          let ids = [...mockDbDocs.keys()]
          if (Array.isArray(filter)) {
            const wanted = new Set(filter)
            ids = ids.filter((id) => wanted.has(id))
          } else if (typeof filter === 'string' && filter) {
            ids = ids.filter((id) => id.startsWith(filter))
          }
          return ids.sort().map((id) => mockDbDocs.get(id))
        }
      },
      attachments: {
        post: async () => ({ ok: true, id: '' }),
        get: async () => new Uint8Array([1, 2, 3]),
        getType: async () => 'image/png',
        remove: async () => true
      },
      usage: async () => ({ usedBytes: 1024, limitBytes: 100 * 1024 * 1024 })
    }
  }
}


/** 临时验证脚本：确认 plugin-api-example 能被本地调试链路真实加载并渲染。 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const pluginDir = resolve('plugin-api-example', 'dist')
// API 示例构建产物目录。
const checks: string[] = []
// 已通过的检查项。

async function run(): Promise<void> {
  // ---- 1. 清单层：复刻 buildDevPluginRecord 的校验口径 ----
  const manifest = JSON.parse(readFileSync(join(pluginDir, 'manifest.json'), 'utf8'))
  assert(manifest.name && manifest.code, 'manifest 必须有 name 与 code')
  assert(/^[a-z][a-z0-9_]{1,49}$/.test(manifest.code), `code 不符合 snake_case 规则：${manifest.code}`)
  const entryFile = String(manifest.entry || 'index.js')
  assert(/\.(js|mjs)$/i.test(entryFile), '入口必须是 .js 或 .mjs')
  assert(!entryFile.split('/').some((s) => s === '..'), '入口路径不能跳出目录')
  assert(/^\d+\.\d+\.\d+$/.test(manifest.version), `version 必须是 semver 三段式：${manifest.version}`)
  assert(typeof manifest.category === 'string' && manifest.category.trim().length > 0, `category 不能为空：${manifest.category}`)
  assert(manifest.runtime === 'vue', 'runtime 必须是 vue')
  /*
   * 权限白名单**从能力表现读**，不再硬编码。
   *
   * 硬编码的版本在这里踩过一次真实的坑：能力表加到 5 级之后，这个脚本还在用只到 4 级的
   * 旧清单，于是模板本身合规、脚本却报「权限不在白名单内」。白名单只有一个事实来源
   * （shared/pluginCapabilities.ts），复刻一份就一定会漂。
   */
  const allowedPermissions = Object.keys(clientCapabilities.HOST_CAPABILITY_LEVELS)
  for (const p of manifest.permissions || []) assert(allowedPermissions.includes(p), `权限不在白名单内：${p}`)
  // 反过来也要查：模板自称「全量 API 示例」，那它就该把每一项需要授权的能力都声明上，
  // 否则演示到那一项时只会拿到空值，看起来像 API 坏了。
  for (const capability of allowedPermissions) {
    if (!isPermissionCapability(capability)) continue
    assert((manifest.permissions || []).includes(capability), `模板演示全量 API，却没有声明能力「${capability}」`)
  }
  assert((manifest.keywords || []).length <= 10, 'keywords 最多 10 项')
  for (const [k, v] of Object.entries(manifest.config || {})) {
    assert(['string', 'number', 'boolean'].includes(typeof v), `config.${k} 必须是 string/number/boolean`)
  }
  assert(String(manifest.icon).length <= 8, 'icon 字符图标不得超过 8 字符')
  checks.push('manifest 通过本地调试与 spec v2 的字段校验')

  // ---- 2. HTTP 层：真实托管并取回入口 ----
  setDevPluginRoots([[manifest.code, pluginDir]])
  const port = await ensureDevPluginServer()
  assert(port > 0, '静态服务未拿到端口')
  const entryUrl = buildDevPluginEntryUrl(manifest.code, entryFile, 1)
  const response = await fetch(entryUrl)
  assert(response.status === 200, `入口取回失败：HTTP ${response.status}`)
  assert((response.headers.get('content-type') || '').startsWith('text/javascript'), '入口 MIME 必须是 text/javascript')
  const source = await response.text()
  // 打包器把唯一一个 default 导出写成 `export default X` 还是 `export { X as default }` 都有可能，
  // 这里只要求「有 default 导出」；真正的判定在下一步按宿主的方式 import 一次。
  assert(source.includes('export default') || /export\s*\{[^}]*\bas\s+default\b/.test(source), `入口必须有 default 导出：${source.slice(-200)}`)
  checks.push(`入口经 127.0.0.1:${port} 取回，MIME 与内容正确`)

  // ---- 3. 模块层：按宿主的方式加载（window.Vue + import） ----
  ;(globalThis as unknown as { window: unknown }).window = { Vue }
  const module = await import(pathToFileURL(join(pluginDir, entryFile)).href)
  const component = module.default || module.Plugin
  assert(component && typeof component === 'object', '未按规范导出 Vue 组件')
  assert(component.name, '组件应声明 name')
  checks.push(`模块加载成功，导出组件 ${component.name}`)

  // ---- 4. 渲染层：api 为 null（浏览器预览）与 api 齐全（宿主内）两条路径都要能渲染 ----
  const withoutApi = await renderToString(
    Vue.createSSRApp(component, { config: manifest.config, initialText: '', enterAction: null, api: null })
  )
  assert(withoutApi.includes('ToolZen 全量插件 API 示例'), 'api 为 null 时应正常渲染 API 示例标题')
  assert(withoutApi.includes('getEnterAction'), '应展示进入动作 API')
  checks.push('api=null 时渲染正常（判空路径没有崩）')

  const mockApi = createFullMockApi()
  const hostProps = {
    config: manifest.config,
    initialText: 'hello 世界\n第二行',
    enterAction: { code: 'main', type: 'text', payload: 'hello 世界' },
    api: mockApi
  }
  // 宿主内的一整套 props，独立窗口那次对照渲染要用同一份。
  const withApi = await renderToString(Vue.createSSRApp(component, hostProps))
  assert(withApi.includes('is-dark'), 'isDarkColors() 为 true 时应挂上深色 class')
  assert(withApi.includes('copyText'), '应展示剪贴板 API 示例')
  assert(withApi.includes('getAllDisplays'), '应展示屏幕 API 示例')
  assert(withApi.includes('registerShortcut'), '应展示全局快捷键 API 示例')
  assert(withApi.includes('readClipboardFiles'), '应展示剪贴板文件 API 示例')
  assert(withApi.includes('file.scan'), '应展示文件元数据 API 示例')
  checks.push('api 齐全时渲染正常，公开 API 分组已输出')

  // ---- 5. 顶栏契约：标题栏归宿主，插件不许自绘 ----
  assert(!withApi.includes('返回启动器'), '返回启动器归宿主顶栏，插件不该自己摆这个按钮')
  // 注释里提到这个属性是在警告别用，不算违规，所以先把注释剥掉再查真实声明。
  const codeWithoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  // 去掉块注释与整行行注释后的源码。
  assert(!codeWithoutComments.includes('-webkit-app-region'), '窗口拖动归宿主顶栏，插件不该再自己声明拖动区')
  assert(source.includes('setSubtitle('), '模板应演示 api.setSubtitle 写顶栏副标题')
  assert(source.includes('setDetachPayload('), '模板应演示 api.setDetachPayload 交出分离载荷')
  // 插件不再关心自己跑在哪种窗口里，同一份 props 换成独立窗口形态应当渲染出完全一样的内容。
  const detached = await renderToString(
    Vue.createSSRApp(component, { ...hostProps, api: { ...mockApi, isDetachedWindow: () => true } })
  )
  assert(detached === withApi, '标题栏归宿主后，插件内容不该再随窗口形态变化')
  checks.push('顶栏契约正确：不自绘标题栏，改用 setSubtitle / setDetachPayload')

  /*
   * ---- 6. 逐个真的调用每个示例（本脚本最有价值的一节）----
   *
   * 前面几节都只到「渲染出来没有」。而模板的每个按钮背后是一段真实调用，其中任何一个
   * 写错了（方法名打错、返回值解构错、mock 缺方法）都只会在**用户点下去的那一刻**炸。
   * SSR 不执行点击，所以「渲染正常」完全测不出这件事。
   *
   * 取清单的方式见 readExampleGroups 的注释（模板 defineExpose 暴露 + SSR 包装层取实例）。
   * 注意**不能**用 createApp().mount()——SSR 环境没有 DOM，挂载会抛
   * 「SVGElement is not defined」。
   */
  const groups = await readExampleGroups(component, hostProps)
  assert(Array.isArray(groups) && groups.length > 0, 'groups 应当是一个非空数组')

  const failures: string[] = []
  // 调用失败或返回异常值的示例。
  let invoked = 0
  // 实际调用过的示例数量。
  for (const group of groups) {
    for (const action of group.actions) {
      invoked += 1
      try {
        const value = await action.run()
        // 把返回值转成文本，检查里面有没有「明显的失败信号」。
        const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
        if (/\bis not a function\b|\bundefined is not\b|Cannot read propert/.test(text)) {
          failures.push(`${group.title} / ${action.name} 返回了错误文本：${text.slice(0, 160)}`)
        }
      } catch (error) {
        failures.push(`${group.title} / ${action.name} 抛异常：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  assert(invoked >= 60, `应当调用到 60 个以上示例，实际 ${invoked}`)
  assert(failures.length === 0, `有 ${failures.length} 个示例调用失败：\n    - ${failures.join('\n    - ')}`)
  checks.push(`逐个调用全部 ${invoked} 个 API 示例，无异常、无错误文本`)

  /*
   * ---- 7. 反向检查：模板有没有漏掉某个公开 API ----
   *
   * 模板自称「全量 API 示例」，那它的按钮名里就该出现每一项需要权限的能力所对应的方法。
   * 漏了不会报错，只会让读者以为「这个 API 不存在」——所以在这里钉住。
   */
  const renderedNames = groups.flatMap((group) => group.actions.map((action) => action.name)).join(' ')
  const expectedApis = [
    'copyFile', 'shellOpenPath', 'shellTrashItem', 'getFileIcon', 'getNativeId',
    'getPluginLocalDataPath', 'getPluginTempPath', 'getStandardPaths',
    'file.read', 'file.write', 'network.fetch', 'renderQrCode', 'getLocalAddresses',
    'lan.advertise', 'lan.discover', 'lan.stop', 'lan.getInterfaces', 'lan.scan', 'lan.cancelScan',
    'desktopCapturer.getSources', 'capture.getStream', 'systemPreferences.getMediaAccessStatus',
    'overlay.selectRegion', 'floatWindow.open', 'floatWindow.close', 'postFloatMessage',
    'holdSessionReset', 'hideMainWindowKeepAlive',
    'requestSchedule', 'getSchedules', 'removeSchedule', 'onScheduleTrigger',
    'setFeature', 'getFeatures', 'removeFeature', 'onMainPush', 'onPluginReady',
    'allAiModels', 'ai', 'registerTool',
    'ports.list', 'ports.kill',
    'input.isAvailable', 'input.tapKey', 'input.moveMouse', 'input.click', 'input.doubleClick',
    'input.rightClick', 'input.typeText', 'input.startDrag', 'input.paste.text', 'input.paste.image',
    'db.documents.put', 'db.documents.bulkDocs', 'db.attachments.post', 'db.usage',
    'getApiLevel', 'hasCapability', 'getCapabilities'
  ]
  const missing = expectedApis.filter((name) => !renderedNames.includes(name))
  assert(missing.length === 0, `模板漏掉了这些 API 示例：${missing.join('、')}`)
  checks.push(`模板覆盖全部 ${expectedApis.length} 项新增 API，无遗漏`)

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin-api-example: 端到端验证通过')
}

run()
  .catch((error) => {
    for (const item of checks) console.log(`  ✅ ${item}`)
    console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
  .finally(() => stopDevPluginServer())
