/**
 * 插件屏幕采集能力的渲染层烟测：不启动 Electron，只把 pluginApi 直接跑起来。
 *
 * 管的是插件真正摸到的那层：
 *  - 没有 screen:capture 时枚举回空、取流抛错、权限状态回 unknown、选区回 null、hold 回 false；
 *  - 有权限时如实转发给宿主，并把宿主的结果收窄成契约形状；
 *  - 宿主不支持（老版本 / 浏览器预览）时降级而不抛插件接不住的错。
 *
 * 主进程那半边（desktopCapturer、setDisplayMediaRequestHandler、loopback、file:write-content
 * 的授权护栏）由 data/ui-shots 下的 Electron 端到端脚本负责。
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。
const calls: string[] = []
// 交给宿主的每一次调用。

let sourcesResult: unknown = [
  { id: 'screen:0:0', name: '屏幕 1', kind: 'screen', display_id: '1', thumbnail: 'data:image/png;base64,AAA', appIcon: '' },
  { id: 'window:12:0', name: '记事本', kind: 'window', display_id: '', thumbnail: '', appIcon: 'data:image/png;base64,BBB' }
]
// 宿主对下一次 getDesktopSources 的回答。
let mediaStatusResult = 'granted'
// 宿主对下一次 getMediaAccessStatus 的回答。
let regionResult: unknown = { x: 100, y: 200, width: 640, height: 480 }
// 宿主对下一次 selectScreenRegion 的回答。

/** 记一次宿主调用。 */
function record(name: string, payload?: unknown): void {
  calls.push(payload === undefined ? name : `${name}:${JSON.stringify(payload)}`)
}

const bridge: Record<string, unknown> = {
  getDesktopSources: async (payload: unknown) => {
    record('getDesktopSources', payload)
    return sourcesResult
  },
  selectCaptureSource: async (payload: unknown) => {
    record('selectCaptureSource', payload)
    return true
  },
  getMediaAccessStatus: async (type: unknown) => {
    record('getMediaAccessStatus', type)
    return mediaStatusResult
  },
  selectScreenRegion: async () => {
    record('selectScreenRegion')
    return regionResult
  },
  holdSessionReset: async (held: unknown) => {
    record('holdSessionReset', held)
    return Boolean(held)
  }
}
// 被替换成 bridge 的那部分 window.toolzen。

/** 造一个假的 MediaStream，只提供被测代码用到的方法。 */
const mediaStreamStub = {
  getVideoTracks: () => [{ label: 'screen:0:0' }],
  getAudioTracks: () => [{ label: 'System audio' }],
  getTracks: () => []
}

let displayMediaCalls: unknown[] = []
// 每次 getDisplayMedia 的约束。
let displayMediaError: Error | null = null
// 让 getDisplayMedia 抛错，用于验降级。

const mediaDevicesStub = {
  getDisplayMedia: async (constraints: unknown) => {
    displayMediaCalls.push(constraints)
    if (displayMediaError) throw displayMediaError
    return mediaStreamStub
  }
}

const windowStub = {
  toolzen: bridge,
  matchMedia: () => ({ matches: false }),
  dispatchEvent: () => true
}

/** 造一个带指定权限的 api 上下文。 */
function makeApi(createPluginApiContext: typeof import('../desktop-client/src/renderer/src/utils/pluginApi').createPluginApiContext, permissions: string[]) {
  return createPluginApiContext({
    pluginCode: 'screen_capture_smoke',
    pluginName: '屏幕采集烟测',
    permissions,
    getEnterAction: () => ({ code: 'main', type: 'none', payload: '' })
  })
}

async function run(): Promise<void> {
  // 把 window / navigator 换成桩。pluginApi 只在调用时读它们，所以顺序没问题。
  ;(globalThis as unknown as { window: unknown }).window = windowStub
  // Node 里的全局 navigator 是只读 getter（直接赋值会静默失败），必须 defineProperty 覆盖。
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: mediaDevicesStub },
    configurable: true,
    writable: true
  })

  const { createPluginApiContext } = await import('../desktop-client/src/renderer/src/utils/pluginApi.ts')

  // ---- 1. 没声明 screen:capture：全部能力如实降级，宿主一次都不被打扰 ----
  {
    calls.length = 0
    const bare = makeApi(createPluginApiContext, [])
    const sources = await bare.api.desktopCapturer.getSources({ types: ['screen'] })
    const status = await bare.api.systemPreferences.getMediaAccessStatus('screen')
    const region = await bare.api.overlay.selectRegion()
    assert(Array.isArray(sources) && sources.length === 0, `没权限时枚举应当回空数组：${JSON.stringify(sources)}`)
    assert(status === 'unknown', `没权限时权限状态应当回 unknown：${status}`)
    assert(region === null, `没权限时选区应当回 null：${JSON.stringify(region)}`)
    // 取流是唯一「抛错」的一条：静默给一条空流会让插件以为录上了。
    let threw = ''
    try {
      await bare.api.capture.getStream({ sourceId: 'screen:0:0' })
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error)
    }
    assert(threw.includes('screen:capture'), `没权限时取流应当抛错并点明缺哪个权限：${threw}`)
    assert(calls.length === 0, `没权限时不该有任何一次宿主调用：${JSON.stringify(calls)}`)
    checks.push('未声明 screen:capture 时枚举回空、状态 unknown、选区 null、取流抛错，宿主零调用')
  }

  // ---- 1.1 会话持有不属于 screen:capture：没有声明也应当能用 ----
  // 它只是「别把我卸载掉」，不读也不改用户数据，不该被录屏权限绑住。
  {
    const { api: bareApi } = makeApi(createPluginApiContext, [])
    const held = await bareApi.holdSessionReset(true)
    assert(held === true, `没声明 screen:capture 时 holdSessionReset 仍应生效：${held}`)
    const released = await bareApi.holdSessionReset(false)
    assert(released === false, `释放应回 false：${released}`)
    checks.push('holdSessionReset 不需要 screen:capture（它不读也不改用户数据）')
  }

  // ---- 2. 声明 screen:capture：枚举与权限状态如实转发 ----
  {
    calls.length = 0
    const api = makeApi(createPluginApiContext, ['screen:capture'])
    const options = { types: ['screen', 'window'] as Array<'screen' | 'window'>, thumbnailSize: { width: 320, height: 200 } }
    const sources = await api.api.desktopCapturer.getSources(options)
    assert(sources.length === 2 && sources[0].id === 'screen:0:0' && sources[1].kind === 'window', `枚举结果应当原样交回：${JSON.stringify(sources)}`)
    assert(calls[0] === `getDesktopSources:${JSON.stringify(options)}`, `枚举参数应当原样转发：${calls[0]}`)
    const status = await api.api.systemPreferences.getMediaAccessStatus('microphone')
    assert(status === 'granted', `权限状态应当原样交回：${status}`)
    assert(calls[1] === 'getMediaAccessStatus:"microphone"', `权限类型应当原样转发：${calls[1]}`)
    // 契约外的取值要收成 unknown，别把意外字符串透给插件。
    mediaStatusResult = 'weird-value'
    const weird = await api.api.systemPreferences.getMediaAccessStatus('screen')
    assert(weird === 'unknown', `契约外的权限状态应当收成 unknown：${weird}`)
    mediaStatusResult = 'granted'
    checks.push('声明后枚举与权限状态如实转发，契约外的状态值收成 unknown')
  }

  // ---- 3. 取流：先声明源、再 getDisplayMedia，约束按参数拼 ----
  {
    calls.length = 0
    displayMediaCalls = []
    const api = makeApi(createPluginApiContext, ['screen:capture'])
    const stream = await api.api.capture.getStream({ sourceId: 'window:12:0', audio: { speaker: true }, fps: 30, width: 1280, height: 720 })
    assert(stream === mediaStreamStub, '取流应当把宿主给的 MediaStream 交回插件')
    // 顺序很重要：getDisplayMedia 按规范不接受 deviceId，必须先把选择交给主进程。
    assert(calls[0] === `selectCaptureSource:${JSON.stringify({ sourceId: 'window:12:0', speaker: true })}`, `取流前应当先声明源：${calls[0]}`)
    const constraints = displayMediaCalls[0] as { video: Record<string, unknown>; audio: boolean }
    assert(constraints.audio === true, `请求扬声器时应当要音轨：${JSON.stringify(constraints)}`)
    assert(constraints.video.frameRate === 30, `帧率应当带上：${JSON.stringify(constraints.video)}`)
    assert(JSON.stringify(constraints.video.width) === JSON.stringify({ ideal: 1280 }), `宽度应当带上：${JSON.stringify(constraints.video)}`)
    checks.push('取流先声明源再 getDisplayMedia，帧率与尺寸按参数拼进约束')
  }

  // ---- 4. 取流失败时把原始错误抛给插件，不吞 ----
  {
    displayMediaError = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    const api = makeApi(createPluginApiContext, ['screen:capture'])
    let name = ''
    try {
      await api.api.capture.getStream({ sourceId: 'screen:0:0' })
    } catch (error) {
      name = (error as { name?: string }).name || ''
    }
    assert(name === 'NotAllowedError', `取流失败应当把原始错误抛出去：${name}`)
    displayMediaError = null
    checks.push('取流失败时原样抛出浏览器错误（保留 name，便于插件分辨 NotAllowedError）')
  }

  // ---- 5. 区域选区：把宿主结果收窄，非法结果回 null ----
  {
    calls.length = 0
    const api = makeApi(createPluginApiContext, ['screen:capture'])
    const region = await api.api.overlay.selectRegion()
    assert(region && region.x === 100 && region.width === 640, `选区应当原样交回：${JSON.stringify(region)}`)
    // 宿主给 0 宽（用户只是点了一下）时按「没选」处理。
    regionResult = { x: 10, y: 10, width: 0, height: 0 }
    const empty = await api.api.overlay.selectRegion()
    assert(empty === null, `零尺寸选区应当收成 null：${JSON.stringify(empty)}`)
    // 宿主给脏数据时也不能让插件拿到 NaN。
    regionResult = { x: 'a', y: 2, width: 3, height: 4 }
    const dirty = await api.api.overlay.selectRegion()
    assert(dirty === null, `非数值选区应当收成 null：${JSON.stringify(dirty)}`)
    regionResult = { x: 100, y: 200, width: 640, height: 480 }
    checks.push('区域选区把宿主结果收窄成有限正数矩形，零尺寸与脏数据一律回 null')
  }

  // ---- 6. holdSessionReset 的完整语义在 smoke:plugin-session-hold 里验 ----
  // 它不需要 screen:capture，所以不在这份「屏幕采集权限门」烟测里重复覆盖，
  // 只在上面 1.1 保留一条「无权限也能用」的边界断言。

  // ---- 7. 宿主不支持（老客户端 / 浏览器预览）：降级不抛 ----
  {
    const api = makeApi(createPluginApiContext, ['screen:capture'])
    const saved = { ...bridge }
    // 模拟老宿主：桥接方法整体缺失。
    for (const key of Object.keys(bridge)) delete bridge[key]
    const sources = await api.api.desktopCapturer.getSources()
    const region = await api.api.overlay.selectRegion()
    assert(sources.length === 0, '老宿主上枚举应当回空数组')
    assert(region === null, '老宿主上选区应当回 null')
    // 会话持有走渲染层登记表，不依赖宿主桥接，所以老宿主上照样能用。
    const held = await api.api.holdSessionReset(true)
    assert(held === true, '老宿主上 hold 仍应生效（它不经过宿主桥接）')
    await api.api.holdSessionReset(false)
    Object.assign(bridge, saved)
    checks.push('宿主缺少桥接方法时降级回空值；会话持有不依赖桥接，老宿主上照常可用')
  }
}

run().then(() => {
  console.log(checks.map((item) => '  ✅ ' + item).join('\n'))
  console.log('\nplugin screen capture api: 渲染层验证通过')
}).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
