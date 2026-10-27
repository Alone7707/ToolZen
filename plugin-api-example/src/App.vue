<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const DEFAULT_TEXT = 'ToolZen 插件 API 示例'
// 示例 API 使用的默认文本。
const DOCS_URL = 'https://docs.toolzen.top/'
// 插件开发文档地址。
const REDIRECT_PLUGIN_CODE = 'encoding_assistant'
// 跨插件跳转示例使用的目标插件编码。

defineOptions({ name: 'ToolZenPluginApiExample' })

/*
 * 把示例清单暴露给外部，**只为让验证脚本能真的调用每一个示例**。
 *
 * 为什么需要它：`<script setup>` 编译后 setup 返回的是渲染函数，内部状态被闭包封死；
 * 而模板里只用到 `groups` 的渲染结果，实例的 setupState 是空的（编译器 tree-shaking）。
 * 于是「这个模板里每个按钮点了都不会崩」这件事从外部根本没法验证——
 * 之前只能验到「渲染出来了」，而那测不出「点下去 is not a function」。
 *
 * `defineExpose` 是 Vue 提供的正规出口，宿主不会读它（插件只从 `api` prop 拿东西），
 * 所以对运行时没有任何影响。
 */
defineExpose({
  /** 全部示例分组；验证脚本按它逐个调用。 */
  getExampleGroups: () => groups.value
})

const props = defineProps({
  /** Manifest 配置副本。 */
  config: { type: Object, default: () => ({}) },
  /** 打开插件时由宿主传入的文本。 */
  initialText: { type: String, default: '' },
  /** 当前进入动作。 */
  enterAction: { type: Object, default: null },
  /** 宿主公开插件 API。 */
  api: { type: Object, default: null }
})
// 宿主传入的插件运行参数。
const result = ref('点击任意能力查看返回结果。事件 API 已自动注册。')
// 最近一次 API 调用或事件结果。
const resultTitle = ref('API 返回结果')
// 结果区域标题。
const isDark = ref(Boolean(props.api?.isDarkColors?.()))
// 当前宿主是否使用深色主题。
const clipboardImage = ref('')
// 最近读取到的剪贴板图片 Data URL。
const cleanupCallbacks = []
// 事件监听取消函数集合。
const sampleText = computed(() => String(props.initialText || DEFAULT_TEXT))
// 示例 API 使用的文本。

/** 把 API 返回值格式化为可读文本。 */
function formatResult(value) {
  if (typeof value === 'string') return value || '(空字符串)'
  if (value === undefined) return '(undefined)'
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** 创建一个 API 示例按钮描述。 */
function createAction(name, description, run) {
  return { name, description, run }
}

/** 显示 API 调用或事件结果。 */
function showResult(title, value) {
  resultTitle.value = title
  result.value = formatResult(value)
}

/** 执行 API 示例并捕获异常。 */
async function runExample(name, callback) {
  if (!props.api) {
    showResult(name, '当前环境未提供 api prop')
    return
  }
  try {
    const value = await callback()
    // 当前 API 返回值。
    showResult(name, value)
  } catch (error) {
    showResult(name, error instanceof Error ? error.message : String(error))
  }
}

/** 读取剪贴板图片并保存给 copyClipboardImage 示例。 */
async function readClipboardImage() {
  const value = await props.api.readClipboardImage()
  // 系统剪贴板图片 Data URL。
  clipboardImage.value = value
  return value ? `已读取图片 Data URL，长度 ${value.length}` : '剪贴板没有图片'
}

/** 把最近读取的图片重新写入剪贴板。 */
async function copyClipboardImage() {
  if (!clipboardImage.value) return '请先调用 readClipboardImage'
  return props.api.copyClipboardImage(clipboardImage.value)
}

/** 最近一次拿到的一批文件绝对路径，供 scan / exists / grant / rename / reveal 示例复用。 */
const targetFiles = ref([])
// 示例文件路径缓存。
const droppedFilePath = ref('')
// 最近一次拖放文件反查到的绝对路径。

/**
 * 解析示例用的目标路径：优先本次进入动作带来的文件（宿主判定剪贴板里是文件时会带上），
 * 其次用缓存，最后读一次剪贴板。
 */
async function resolveSampleFiles() {
  if (Array.isArray(props.enterAction?.files) && props.enterAction.files.length) return props.enterAction.files
  if (targetFiles.value.length) return targetFiles.value
  const paths = await props.api.readClipboardFiles()
  targetFiles.value = paths
  return paths
}

/** 读取剪贴板里的文件路径。 */
async function readClipboardFiles() {
  const paths = await props.api.readClipboardFiles()
  // 剪贴板文件路径。
  targetFiles.value = paths
  return paths.length ? paths : '剪贴板里没有文件：先在系统里复制几个文件再呼出插件'
}

/** 把拖进来的 File 反查成本地路径，并顺手登记授权。 */
function handleFileDrop(event) {
  const file = event.dataTransfer?.files?.[0]
  // 拖进来的第一个文件。
  const path = file && props.api ? String(props.api.getPathForFile(file) || '') : ''
  droppedFilePath.value = path
  if (path) void props.api.file.grant([path])
  return path || '(拿不到本地路径：拖的可能不是磁盘上的文件)'
}

/** 读取示例文件的元数据。 */
async function scanSampleFiles() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可扫描的文件：先复制几个文件再呼出插件'
  // 递归展开并只列带扩展名的条目，演示 options。
  return props.api.file.scan(paths, { recursive: true, match: '*.*', limit: 50 })
}

/** 批量判断示例文件是否还存在。 */
async function existsSampleFiles() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可判断的文件'
  return props.api.file.exists(paths)
}

/** 把示例路径登记进本次会话的授权范围。 */
async function grantSampleFiles() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可授权的路径'
  return props.api.file.grant(paths)
}

/** 预检批量重命名：只 dryRun，示例不会真的动用户的文件。 */
async function renameSampleFiles() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可重命名的文件'
  // 最多取三个，追加后缀作为示例目标名。
  const items = paths.slice(0, 3).map((path) => ({ from: path, to: path.replace(/(\.[^./\\]+)?$/, '（示例改名）$1') }))
  return props.api.file.rename({ items, dryRun: true })
}

/** 在系统文件管理器里定位第一个示例文件。 */
async function revealSampleFile() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可定位的文件'
  return props.api.file.reveal(paths[0])
}

/** 写入 db 示例文档。 */
function putDbValue() {
  return props.api.db.put('api-example', { text: sampleText.value, savedAt: Date.now() })
}

/** 写入 dbStorage 示例字符串。 */
function setDbStorageValue() {
  props.api.dbStorage.setItem('api-example', sampleText.value)
  return true
}

/** 读取距离鼠标最近的显示器。 */
async function getDisplayNearestPoint() {
  const point = await props.api.getCursorScreenPoint()
  // 当前鼠标屏幕坐标。
  return props.api.getDisplayNearestPoint(point)
}

/** 读取与主显示器矩形匹配的显示器。 */
async function getDisplayMatching() {
  const display = await props.api.getPrimaryDisplay()
  // 主显示器信息。
  return props.api.getDisplayMatching(display.bounds)
}

/** 把当前鼠标像素坐标转换为 DIP。 */
async function screenToDipPoint() {
  const point = await props.api.getCursorScreenPoint()
  // 当前鼠标屏幕坐标。
  return props.api.screenToDipPoint(point)
}

/** 把主显示器像素矩形转换为 DIP。 */
async function screenToDipRect() {
  const display = await props.api.getPrimaryDisplay()
  // 主显示器信息。
  return props.api.screenToDipRect(display.bounds)
}

/** 注册一个宿主事件并保存取消函数。 */
function bindEvent(name, register, callback) {
  if (typeof register !== 'function') return
  const cleanup = register((payload) => {
    callback(payload)
    showResult(name, payload === undefined ? '事件已触发' : payload)
  })
  // 当前事件的取消监听函数。
  if (typeof cleanup === 'function') cleanupCallbacks.push(cleanup)
}

/* ==================== 第 5-8 批能力：状态与辅助函数 ==================== */

const nativeId = ref('')
// 最近读取到的设备标识。
const pluginPaths = ref(null)
// 最近读取到的插件数据目录与临时目录。
const standardPaths = ref(null)
// 最近读取到的系统标准目录。
const clipboardFileCount = ref(0)
// 最近一次写入剪贴板的文件数量，供结果展示。
const lanAdvertiseId = ref('')
// 当前正在跑的局域网播报 id；为空表示没在播报。
const lanInterfaces = ref([])
// 最近枚举到的可扫网段。
const lanScanRequestId = ref('')
// 当前正在跑的扫描 id。
const captureSources = ref([])
// 最近枚举到的采集源。
const captureStream = ref(null)
// 当前打开的采集流（示例里只保持引用，便于停止轨道）。
const floatWindowOpen = ref(false)
// 置顶悬浮窗是否已打开。
const scheduleCode = ref('api-example-demo')
// 定时任务示例使用的任务编码。
const scheduleList = ref([])
// 最近一次列出的定时任务。
const dynamicFeatureCode = ref('api-example-dynamic')
// 动态入口示例使用的编码。
const aiModels = ref([])
// 最近一次读到的可用模型清单。
const aiAnswer = ref('')
// 最近一次 AI 对话的回复文本。
const aiToolRounds = ref([])
// 最近一次带工具调用的对话轮次记录。

/** 读取设备标识。 */
async function readNativeId() {
  nativeId.value = await props.api.getNativeId()
  return nativeId.value || '(宿主未返回设备标识)'
}

/** 读取本插件的专属目录。 */
async function readPluginPaths() {
  const [data, temp] = await Promise.all([
    props.api.getPluginLocalDataPath(),
    props.api.getPluginTempPath()
  ])
  pluginPaths.value = { data, temp }
  return pluginPaths.value
}

/** 读取系统标准目录。 */
async function readStandardPaths() {
  standardPaths.value = await props.api.getStandardPaths()
  return standardPaths.value
}

/** 用系统默认程序打开第一个示例文件。 */
async function openSamplePath() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可打开的路径：先复制几个文件再呼出插件'
  return props.api.shellOpenPath(paths[0])
}

/**
 * 把第一个示例文件移入回收站。
 *
 * **示例里刻意不真删**：这是破坏性操作，用户点一下按钮就少一个文件太粗暴。
 * 这里只做参数校验并说明该怎么做，真正的调用留给读者照着写。
 */
async function trashSamplePath() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可移入回收站的路径：先复制几个文件再呼出插件'
  return `示例不执行真实删除。要真的移入回收站，取消这行注释即可：\nawait api.shellTrashItem(${JSON.stringify(paths[0])})`
}

/** 取第一个示例文件（或 .txt 扩展名）的系统图标。 */
async function readSampleFileIcon() {
  const paths = await resolveSampleFiles()
  const icon = await props.api.getFileIcon(paths.length ? paths[0] : '.txt')
  return icon ? `已取到图标 Data URL，长度 ${icon.length}` : '(拿不到图标：macOS 上只支持 .app 应用包)'
}

/** 把示例文件路径写进剪贴板。 */
async function copySampleFiles() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可复制的文件：先复制几个文件再呼出插件'
  const ok = await props.api.copyFile(paths)
  clipboardFileCount.value = ok ? paths.length : 0
  return ok ? `已把 ${paths.length} 个文件路径写入剪贴板，去资源管理器粘贴看看` : '写入剪贴板失败'
}

/** 读取示例文件的**内容**（需要 file:read-content）。 */
async function readSampleFileContent() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '没有可读取的文件：先复制几个文件再呼出插件'
  const chunk = await props.api.file.read({ path: paths[0], offset: 0, length: 512 })
  if (!chunk.ok) return `读取失败：${chunk.message || chunk.code}`
  return `已读取前 ${chunk.data.byteLength} 字节（eof=${chunk.eof}）`
}

/**
 * 写入一个新文件。
 *
 * 与 shellTrashItem 不同，这个**真的会写**——但它只往用户已经交出来的目录里写一个
 * 明显是示例的文件名，不会覆盖任何东西。
 */
async function writeSampleFile() {
  const paths = await resolveSampleFiles()
  if (!paths.length) return '需要先有一个授权路径：先复制几个文件再呼出插件'
  // 用第一个示例文件的父目录，拼一个不会撞名的示例文件名。
  const parent = paths[0].replace(/[\\/][^\\/]*$/, '')
  const target = `${parent}${parent.includes('\\') ? '\\' : '/'}api-example-${Date.now()}.txt`
  const data = new TextEncoder().encode('ToolZen 插件 API 示例写入的内容')
  const result = await props.api.file.write({ path: target, data })
  return result.ok ? `已写入：${result.path}` : `写入失败：${result.message || result.code}`
}

/** 用宿主代发一次网络请求（不受 CORS 限制）。 */
async function fetchViaHost() {
  const response = await props.api.network.fetch('https://toolzen.top/', { method: 'GET' })
  return `HTTP ${response.status} ${response.statusText}（由宿主主进程代发，不受同源策略约束）`
}

/** 读一次本机网卡地址。 */
async function readLocalAddresses() {
  const addresses = await props.api.getLocalAddresses()
  return addresses.length ? addresses : '(未读到网卡地址)'
}

/** 生成一张二维码。 */
async function renderSampleQrCode() {
  const result = await props.api.renderQrCode({ text: sampleText.value, size: 240 })
  if (!result.ok) return `生成失败：${result.message || result.code}`
  // 顺手塞进剪贴板，演示两个 API 串联。
  await props.api.copyClipboardImage(result.dataUrl)
  return `已生成二维码（${result.dataUrl.length} 字符）并复制到剪贴板`
}

/** 开始在同网段播报自己。 */
async function startLanAdvertise() {
  const result = await props.api.lan.advertise({ service: 'api-example', name: 'API 示例', payload: 'hello' })
  if (!result.ok) return `播报失败：${result.message || result.code}（组播可能被网络屏蔽）`
  lanAdvertiseId.value = String(result.id || '')
  return `正在播报，id=${lanAdvertiseId.value}`
}

/** 搜一轮同网段的对端。 */
async function discoverLanPeers() {
  const result = await props.api.lan.discover({ service: 'api-example', timeoutMs: 1500 })
  if (!result.ok) return `搜索失败：${result.message || result.code}（组播可能被网络屏蔽）`
  return result.peers?.length ? result.peers : '(这一轮没听到别的 ToolZen)'
}

/** 停止播报。 */
async function stopLanAdvertise() {
  const ok = await props.api.lan.stop(lanAdvertiseId.value || undefined)
  lanAdvertiseId.value = ''
  return ok
}

/** 列出可扫网段。 */
async function listLanInterfaces() {
  lanInterfaces.value = await props.api.lan.getInterfaces()
  return lanInterfaces.value.length ? lanInterfaces.value : '(没有可扫的网段)'
}

/** 扫一轮网段（示例里限制在 2 秒，避免示例按钮卡太久）。 */
async function scanLanNetwork() {
  const interfaces = lanInterfaces.value.length ? lanInterfaces.value : await props.api.lan.getInterfaces()
  if (!interfaces.length) return '没有可扫的网段'
  // 优先扫默认网卡。
  const target = interfaces.find((item) => item.isDefault) || interfaces[0]
  const requestId = `example-${Date.now()}`
  lanScanRequestId.value = requestId
  const result = await props.api.lan.scan({ requestId, interfaceId: target.interfaceId, networkId: target.networkId, timeoutMs: 2000 })
  lanScanRequestId.value = ''
  return result
}

/** 取消正在跑的扫描。 */
async function cancelLanScan() {
  if (!lanScanRequestId.value) return '当前没有正在跑的扫描'
  return props.api.lan.cancelScan(lanScanRequestId.value)
}

/** 最近一次枚举到的监听端口，供 kill 示例挑靶子。 */
const listeningPorts = ref([])

/** 枚举本机监听端口。 */
async function listPorts() {
  const result = await props.api.ports.list()
  if (!result.ok) return `读不到端口列表：${result.message || '未知原因'}（精简系统上可能没有 lsof）`
  listeningPorts.value = result.ports
  if (!result.ports.length) return '没有监听中的端口'
  // 挑一条「谁占了我的端口」这种最典型的场景展示，其余给前 10 条。
  const preview = result.ports.slice(0, 10).map((item) => `${item.processName || '(未知进程)'} (PID ${item.pid}) → ${item.address}:${item.port}/${item.protocol}`)
  return `${result.ports.length} 条监听端口：\n${preview.join('\n')}${result.ports.length > 10 ? '\n…' : ''}`
}

/**
 * 结束端口占用进程的示例。
 *
 * **刻意不真的杀任何进程。** 这是全模板里唯一有破坏性的能力，一个示例按钮不该真的把用户
 * 机器上的服务干掉。这里演示的是**正确的调用姿势**：
 *   1. 先用 list 拿到要结束的 PID（不要按端口猜）；
 *   2. 把进程名 + PID + 端口展示给用户并取得明确同意；
 *   3. 传 confirmed: true 才调用。
 *
 * 下面把「没确认」的那一次真实发出去——宿主会回 not-confirmed，正好演示这道硬门槛。
 */
async function killSamplePort() {
  const result = await props.api.ports.list()
  if (!result.ok || !result.ports.length) return '先枚举到端口才能演示'
  const target = result.ports[0]
  // 没确认就调用：宿主会明确拒绝，这是硬门槛，不存在「默认放行」。
  const refused = await props.api.ports.kill({ pid: target.pid, port: target.port, protocol: target.protocol, confirmed: false })
  return `示例不执行真实删除。宿主对「未确认」的调用回了：${JSON.stringify(refused)}\n\n正确姿势：\n1. 用 list() 拿到 ${target.processName || '(进程)'} 的 PID ${target.pid}\n2. 向用户确认「结束 ${target.processName} (PID ${target.pid})？它占的所有端口都会断开」\n3. 用户同意后再调 kill({ pid: ${target.pid}, port: ${target.port}, confirmed: true })`
}

/** 枚举可录制的屏幕与窗口。 */
async function listCaptureSources() {
  captureSources.value = await props.api.desktopCapturer.getSources({ thumbnailSize: { width: 0, height: 0 } })
  return captureSources.value.length ? captureSources.value.slice(0, 5) : '(没有枚举到采集源)'
}

/**
 * 按源取流。
 *
 * **必须在用户手势里调用**（规范要求），所以它只能挂在按钮点击上——这正是示例的用法。
 * 拿到流之后立刻把视频轨关掉：示例的目的是演示调用方式，不是真的录一段。
 */
async function startCaptureStream() {
  const sources = captureSources.value.length ? captureSources.value : await props.api.desktopCapturer.getSources({ thumbnailSize: { width: 0, height: 0 } })
  if (!sources.length) return '先枚举采集源'
  const stream = await props.api.capture.getStream({ sourceId: sources[0].id, fps: 15 })
  captureStream.value = stream
  const tracks = stream.getVideoTracks().length
  // 立刻停掉：示例不真的录制，避免留下一个一直在采的流。
  stream.getTracks().forEach((track) => track.stop())
  captureStream.value = null
  return `已取到流（${tracks} 条视频轨），示例已立刻停止采集`
}

/** 查询系统级媒体权限状态。 */
async function readMediaAccessStatus() {
  const [screen, camera, mic] = await Promise.all([
    props.api.systemPreferences.getMediaAccessStatus('screen'),
    props.api.systemPreferences.getMediaAccessStatus('camera'),
    props.api.systemPreferences.getMediaAccessStatus('microphone')
  ])
  return { screen, camera, microphone: mic }
}

/** 桌面级区域选区。 */
async function selectScreenRegion() {
  const rect = await props.api.overlay.selectRegion()
  return rect ? `选中区域：${rect.width}×${rect.height} @ (${rect.x}, ${rect.y})` : '已取消选区'
}

/** 打开置顶悬浮窗。 */
async function openFloatWindow() {
  const ok = await props.api.floatWindow.open({ width: 220, height: 60 })
  floatWindowOpen.value = ok
  return ok ? '悬浮窗已打开（同一插件只留一个）' : '打开失败'
}

/** 关闭置顶悬浮窗。 */
async function closeFloatWindow() {
  const ok = await props.api.floatWindow.close()
  floatWindowOpen.value = false
  return ok
}

/** 在插件两个窗口之间发一条消息。 */
async function postFloatMessage() {
  return props.api.postFloatMessage({ from: 'main', text: sampleText.value, at: Date.now() })
}

/** 申请会话重置持有（后台任务型插件必用）。 */
async function holdSession() {
  const held = await props.api.holdSessionReset(true)
  return held ? '已申请会话持有：主窗口收起后本页不会被卸载' : '申请失败'
}

/** 释放会话重置持有。 */
async function releaseSession() {
  const held = await props.api.holdSessionReset(false)
  return held ? '仍持有' : '已释放：主窗口收起后会照常重置'
}

/** 收起主窗口但保持插件页活着。 */
async function hideKeepAlive() {
  props.api.hideMainWindowKeepAlive(true)
  return '已收起主窗口并申请保持（30 秒后不会重置）'
}

/* ---- 定时任务 ---- */

/** 申请一个「每分钟一次」的示例任务（不真跑，只为演示调用）。 */
async function requestSampleSchedule() {
  const result = await props.api.requestSchedule({
    code: scheduleCode.value,
    title: 'API 示例：每分钟一次',
    trigger: { cron: '* * * * *' }
  })
  return result.ok ? `已申请任务 ${result.code}` : `申请失败：${result.message}`
}

/** 列出本插件的定时任务。 */
async function listSchedules() {
  scheduleList.value = await props.api.getSchedules()
  return scheduleList.value.length ? scheduleList.value : '(还没有任务)'
}

/** 移除示例任务。 */
async function removeSampleSchedule() {
  return props.api.removeSchedule(scheduleCode.value)
}

/* ---- 动态搜索入口 ---- */

/** 新增（或覆盖）一条动态搜索入口。 */
async function setDynamicFeature() {
  const ok = await props.api.setFeature({
    name: 'API 示例动态入口',
    description: '由 api.setFeature 在运行期创建',
    code: dynamicFeatureCode.value,
    cmds: ['api-demo', '示例入口']
  })
  return ok ? `已登记入口「${dynamicFeatureCode.value}」，去搜索框输入 api-demo 试试` : '登记失败'
}

/** 列出动态入口。 */
async function listDynamicFeatures() {
  const list = await props.api.getFeatures()
  return list.length ? list : '(还没有动态入口)'
}

/** 移除动态入口。 */
async function removeDynamicFeature() {
  return props.api.removeFeature(dynamicFeatureCode.value)
}

/* ---- AI ---- */

/** 读取可用模型清单。 */
async function listAiModels() {
  aiModels.value = await props.api.allAiModels()
  if (!aiModels.value.length) return '(没有可用模型：可能未登录，或平台 AI 未启用)'
  return aiModels.value
}

/** 一次性 AI 对话。 */
async function askAi() {
  const result = await props.api.ai({
    messages: [
      { role: 'system', content: '你是 ToolZen 插件 API 示例里的助手，回答保持一句话。' },
      { role: 'user', content: '用一句话说明什么是插件 API。' }
    ]
  })
  aiAnswer.value = result.content
  return `模型 ${result.model}，${result.rounds} 轮：\n${result.content}`
}

/** 流式 AI 对话（结果通过 aiAnswer 实时刷新）。 */
async function askAiStream() {
  aiAnswer.value = ''
  const call = props.api.ai(
    { messages: [{ role: 'user', content: '用三句话介绍你自己。' }], stream: true },
    (chunk) => { aiAnswer.value += chunk.delta }
  )
  const result = await call
  return `流式结束，共 ${result.content.length} 字符（模型 ${result.model}）`
}

/** 注册一个 AI 工具，并带工具发起一次对话。 */
async function registerAiToolAndAsk() {
  const registered = props.api.registerTool(
    {
      name: 'get_example_time',
      description: '返回当前的示例时间字符串。当用户询问时间时调用它。',
      parameters: { type: 'object', properties: {}, required: [] }
    },
    () => ({ now: new Date().toISOString(), note: '由 api.registerTool 注册的工具返回' })
  )
  if (!registered) return '注册工具失败（检查是否声明了 ai:tools 权限）'
  const result = await props.api.ai({
    messages: [{ role: 'user', content: '现在几点？请调用工具查询。' }],
    tools: ['get_example_time']
  })
  aiToolRounds.value = result.rounds
  return `工具已注册；对话用了 ${result.rounds} 轮：\n${result.content}`
}

/**
 * 检查当前环境是否支持输入模拟。
 *
 * **不需要权限**，所以这是这一组里唯一可以在任何环境放心调的方法。
 * 原生模块在部分环境加载不上，插件应当先用它问一句，再把相关入口显示出来。
 */
async function checkInputAvailable() {
  const available = await props.api.input.isAvailable()
  return available
    ? '当前环境支持输入模拟（原生模块已加载）'
    : '当前环境不支持输入模拟：原生模块没加载上，或浏览器预览模式'
}

/**
 * 模拟按键的示例。
 *
 * **刻意只按一个无害的键**：示例按钮不该在用户的文档里敲进内容。这里用的是 `shift`
 * ——按下再松开，不产生任何字符。真实的组合键写法看返回文本里的说明。
 */
async function tapSampleKey() {
  const result = await props.api.input.tapKey('shift')
  const usage = [
    '真实用法（键名沿用 uTools 的小写短名）：',
    "  await api.input.tapKey('v', ['ctrl'])      // Windows/Linux 粘贴",
    "  await api.input.tapKey('v', ['command'])   // macOS 粘贴",
    "  await api.input.tapKey('enter')            // 回车",
    '修饰键认不出来会整次拒绝——半个组合键比不按更糟。'
  ].join('\n')
  return `示例只按了一下 shift（不产生字符）：${JSON.stringify(result)}\n\n${usage}`
}

/** 移动鼠标，演示坐标是物理像素。 */
async function moveSampleMouse() {
  const result = await props.api.input.moveMouse(120, 120)
  return `moveMouse(120, 120)：${JSON.stringify(result)}\n\n坐标是物理像素，多显示器下负坐标合法；只接受真正的数字，"100" 这种字符串会被拒。`
}

/** 在当前位置点击（不动鼠标）。 */
async function clickSampleMouse(kind) {
  const call = kind === 'double' ? props.api.input.doubleClick : kind === 'right' ? props.api.input.rightClick : props.api.input.click
  const result = await call()
  const note = '坐标省略 = 在当前鼠标位置点。x / y 必须同时给或同时省略，只给一个会被拒。'
  return `${kind || 'click'}（当前位置）：${JSON.stringify(result)}\n\n${note}`
}

/** 逐字输入 ASCII。示例只打几个无害字符。 */
async function typeSampleText() {
  const result = await props.api.input.typeText('toolzen')
  return `typeText('toolzen')：${JSON.stringify(result)}\n\n只支持 ASCII 可打印字符；中文与 Emoji 会被拒，请改用 paste.text。`
}

/**
 * 演示「中文被逐字输入拒绝」这条契约。
 *
 * 这是模板里最有价值的一条：它让插件作者亲眼看到 `code: 'invalid'` 与可读的 `message`，
 * 而不是在真机上才第一次遇到。
 */
async function typeChineseRejected() {
  const result = await props.api.input.typeText('你好')
  if (result.ok) return `意外：中文竟然通过了 —— ${JSON.stringify(result)}`
  return [
    `逐字输入中文被拒绝（这是正确行为）：${JSON.stringify(result)}`,
    '',
    '原因：中文没有对应的物理键，底层打不出来；输入法还会截走字符键（z 变成 z\'）。',
    '正确做法：用 api.input.paste.text()，那条路走剪贴板，对中文、Emoji、多行完全可靠。'
  ].join('\n')
}

/**
 * 把文件拖出去。
 *
 * **在按钮点击里调用不会有可见效果**——Electron 的 drag 需要真实鼠标按下，
 * 所以这里只演示调用姿势与返回值，并说明正确用法。
 */
async function dragSampleFile() {
  const result = await props.api.input.startDrag(['C:\\Windows\\win.ini'])
  return [
    `startDrag 返回：${JSON.stringify(result)}`,
    '',
    '注意：在按钮点击里调用不会有可见的拖拽效果——Electron 的 startDrag 只是把文件交给系统，',
    '真正的拖动由系统在「鼠标按住」的状态下完成。正确用法是在真实的 dragstart 事件里调用：',
    '',
    '  function onDragStart(event) {',
    '    event.preventDefault()',
    "    api.input.startDrag(['C:\\\\path\\\\to\\\\file.txt'])",
    '  }'
  ].join('\n')
}

/** 把文本粘贴进用户刚才在用的外部程序。 */
async function pasteSampleText() {
  const result = await props.api.input.paste.text('来自 ToolZen 插件示例的文本')
  if (!result.ok) {
    const hints = {
      'no-target': '没有可粘贴的目标窗口：先在别的程序里操作，再唤起插件',
      'no-focus': '交还焦点失败，宿主已中止以免内容打进别的窗口（目标程序可能已关闭）',
      unsupported: '当前环境不支持输入模拟'
    }
    return `粘贴失败（${result.code || '未知'}）：${result.message || ''}\n\n${hints[result.code] || ''}`
  }
  return '已粘贴。宿主会把焦点交还给刚才那个程序并复核，通过后才模拟粘贴；剪贴板粘完已恢复。'
}

/** 把剪贴板里的图片粘贴进外部程序。 */
async function pasteSampleImage() {
  const dataUrl = await props.api.readClipboardImage()
  if (!dataUrl) return '剪贴板里没有图片，无法演示（先用截图工具复制一张图）'
  const result = await props.api.input.paste.image(dataUrl)
  return `paste.image(剪贴板图片)：${JSON.stringify(result)}\n\n入参也可以是文件路径，或字节数组。`
}

/**
 * 文档型数据库的完整演示：新建 → 带 rev 更新 → 用旧 rev 制造冲突 → 批量。
 *
 * 冲突那一步是重点：它让插件作者亲眼看到 `conflict` 长什么样，
 * 而不是等到真机上两个人同时改同一条时才发现没处理。
 */
async function dbDocumentRoundtrip() {
  const created = await props.api.db.documents.put({ _id: 'example.note', text: '第一版', at: Date.now() })
  if (!created.ok) return `新建失败：${JSON.stringify(created)}`

  const updated = await props.api.db.documents.put({ _id: 'example.note', _rev: created.rev, text: '第二版', at: Date.now() })
  // 拿第一次的 rev 再写一次：宿主会明确拒绝，这正是 _rev 的全部意义。
  const stale = await props.api.db.documents.put({ _id: 'example.note', _rev: created.rev, text: '用旧版本硬覆盖' })

  const read = await props.api.db.documents.get('example.note')
  return [
    `新建：${JSON.stringify(created)}`,
    `带新 rev 更新：${JSON.stringify(updated)}`,
    `用旧 rev 再写：${JSON.stringify(stale)}  ← 这就是 conflict，正常的并发保护`,
    `当前内容：${JSON.stringify(read)}`,
    '',
    '处理冲突的正确姿势：重新 get 一次 → 合并 → 用新 rev 再写。'
  ].join('\n')
}

/** 批量写入 + 按前缀查询。 */
async function dbBulkAndQuery() {
  const stamp = Date.now().toString(36)
  const docs = [1, 2, 3].map((n) => ({ _id: `example.bulk.${stamp}.${String(n)}`, n }))
  const results = await props.api.db.documents.bulkDocs(docs)
  const okCount = results.filter((item) => item.ok).length
  const listed = await props.api.db.documents.allDocs(`example.bulk.${stamp}.`)
  return [
    `批量写入 3 条，成功 ${String(okCount)} 条：${JSON.stringify(results)}`,
    `按前缀查回 ${String(listed.length)} 条：${JSON.stringify(listed.map((doc) => doc._id))}`,
    '',
    'bulkDocs 逐条独立：一条失败不影响其它条，结果按入参顺序一一对应。',
    '删除用 { _id, _deleted: true }。'
  ].join('\n')
}

/** 附件往返：存字节 → 读回 → 查 MIME → 删除。 */
async function dbAttachmentRoundtrip() {
  // 一个最小的 PNG（1×1 透明像素），不依赖任何外部文件。
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
  const id = 'example.att.' + Date.now().toString(36)

  const posted = await props.api.db.attachments.post(id, png, 'image/png')
  const read = await props.api.db.attachments.get(id)
  const type = await props.api.db.attachments.getType(id)
  const again = await props.api.db.attachments.post(id, png, 'image/png')
  const removed = await props.api.db.attachments.remove(id)

  return [
    `存入：${JSON.stringify(posted)}`,
    `读回 ${String(read?.length ?? 0)} 字节（原始 ${String(png.length)}），MIME=${String(type)}`,
    `重复存同 id：${JSON.stringify(again)}  ← 附件只建不改`,
    `删除：${removed ? '成功' : '失败'}`
  ].join('\n')
}

/** 读当前插件的存储占用。 */
async function dbStorageUsage() {
  const usage = await props.api.db.usage()
  const mb = (bytes) => (bytes / 1024 / 1024).toFixed(2)
  return [
    `已用 ${mb(usage.usedBytes)} MB / 上限 ${mb(usage.limitBytes)} MB`,
    '',
    '**不需要权限**——只是读一个数字。写入前先看一眼还剩多少，比写到一半才发现满了要好。'
  ].join('\n')
}

const groups = computed(() => [
  {
    title: '事件',
    actions: [
      createAction('getEnterAction', '读取当前进入动作', () => props.api.getEnterAction()),
      createAction('onPluginEnter', '已自动注册进入事件', () => '已注册，重新进入插件时触发'),
      createAction('onPluginOut', '已自动注册退出事件', () => '已注册，退出插件时触发'),
      createAction('onPluginDetach', '已自动注册分离事件', () => '已注册，分离窗口时触发'),
      createAction('onThemeChange', '已自动注册主题事件', () => `已注册，当前主题 ${isDark.value ? 'dark' : 'light'}`),
      createAction('onWindowShow', '已自动注册显示事件', () => '已注册，显示主窗口时触发'),
      createAction('onWindowHide', '已自动注册隐藏事件', () => '已注册，隐藏主窗口时触发')
    ]
  },
  {
    title: '窗口',
    actions: [
      createAction('hideMainWindow', '隐藏主窗口', () => props.api.hideMainWindow()),
      createAction('showMainWindow', '显示并聚焦主窗口', () => props.api.showMainWindow()),
      createAction('outPlugin', '退出当前插件', () => props.api.outPlugin()),
      createAction('detachWindow', '分离为独立窗口', () => props.api.detachWindow({ title: '插件 API 示例', width: 760, height: 680 })),
      createAction('setExpendHeight', '调整主窗口高度', () => props.api.setExpendHeight(640, { minimumHeight: 420, animate: true, durationMs: 180 })),
      createAction('isDetachedWindow', '判断是否为独立窗口', () => props.api.isDetachedWindow()),
      createAction('getWindowType', '读取窗口类型', () => props.api.getWindowType()),
      createAction('redirect', '跳转到编码助手', () => props.api.redirect(REDIRECT_PLUGIN_CODE, sampleText.value)),
      createAction('setSubtitle', '设置宿主标题栏副标题', () => props.api.setSubtitle('API 示例')),
      createAction('setDetachPayload', '设置分离窗口载荷', () => props.api.setDetachPayload(() => ({ initialText: sampleText.value, width: 760, height: 680 }))),
      createAction('isDarkColors', '读取当前深色主题状态', () => props.api.isDarkColors())
    ]
  },
  {
    title: '快捷键',
    actions: [
      createAction('registerShortcut', '注册全局快捷键 Ctrl/Cmd+Shift+F8', () => props.api.registerShortcut('CommandOrControl+Shift+F8', () => showResult('registerShortcut', '全局快捷键被按下'))),
      createAction('unregisterShortcut', '注销全局快捷键', () => props.api.unregisterShortcut('CommandOrControl+Shift+F8'))
    ]
  },
  {
    title: '复制',
    actions: [
      createAction('copyText', '复制示例文本', () => props.api.copyText(sampleText.value)),
      createAction('readClipboardText', '读取剪贴板文本', () => props.api.readClipboardText()),
      createAction('readClipboardImage', '读取剪贴板图片', readClipboardImage),
      createAction('clearClipboard', '清空剪贴板', () => props.api.clearClipboard()),
      createAction('copyClipboardImage', '复制最近读取的图片', copyClipboardImage)
    ]
  },
  {
    title: '文件',
    actions: [
      createAction('readClipboardFiles', '读取剪贴板里的文件路径', readClipboardFiles),
      createAction('getPathForFile', '把拖进来的文件反查成本地路径', () => droppedFilePath.value || '把文件拖到下面的拖放区，再点这个按钮'),
      createAction('file.scan', '读取文件元数据（名称 / 大小 / 修改时间 / 是否目录）', scanSampleFiles),
      createAction('file.exists', '批量判断路径是否还存在', existsSampleFiles),
      createAction('file.grant', '把路径登记进本次会话的授权范围', grantSampleFiles),
      createAction('file.rename', 'dryRun 预检批量重命名', renameSampleFiles),
      createAction('file.reveal', '在资源管理器里定位文件', revealSampleFile)
    ]
  },
  {
    title: '输入与动态指令',
    actions: [
      createAction('initialText', '读取组件 initialText prop', () => props.initialText),
      createAction('enterAction', '读取组件 enterAction prop（文件进入时带 files）', () => props.enterAction),
      createAction('features[].cmds', '查看 Manifest 指令示例', () => ['字符串', 'regex', 'over', 'img', 'file']),
      createAction('clipboardRules', '查看 Manifest 剪贴板规则', () => ['json', 'regex', 'url', 'timestamp', 'color', 'image', 'file'])
    ]
  },
  {
    title: '系统',
    actions: [
      createAction('toast', '显示主应用 Toast', () => props.api.toast('插件 Toast 示例', 3000)),
      createAction('showNotification', '发送系统通知', () => props.api.showNotification('插件 API 示例通知', 'ToolZen')),
      createAction('showOpenDialog', '打开文件选择对话框', () => props.api.showOpenDialog({ title: '选择文件', properties: ['openFile', 'multiSelections'] })),
      createAction('showSaveDialog', '打开文件保存对话框', () => props.api.showSaveDialog({ title: '选择保存位置', defaultPath: 'toolzen-api-example.txt' })),
      createAction('shellBeep', '播放系统提示音', () => props.api.shellBeep()),
      createAction('shellOpenExternal', '在浏览器打开开发文档', () => props.api.shellOpenExternal(DOCS_URL)),
      createAction('getAppName', '读取宿主应用名称', () => props.api.getAppName()),
      createAction('getAppVersion', '读取宿主应用版本', () => props.api.getAppVersion()),
      createAction('getPlatform', '读取 Electron 平台标识', () => props.api.getPlatform()),
      createAction('isDev', '判断是否为本地调试插件', () => props.api.isDev()),
      createAction('isMacOS', '判断当前系统是否为 macOS', () => props.api.isMacOS()),
      createAction('isWindows', '判断当前系统是否为 Windows', () => props.api.isWindows()),
      createAction('isLinux', '判断当前系统是否为 Linux', () => props.api.isLinux())
    ]
  },
  {
    title: '屏幕',
    actions: [
      createAction('screenColorPick', '调用全屏取色器', () => props.api.screenColorPick()),
      createAction('getPrimaryDisplay', '读取主显示器信息', () => props.api.getPrimaryDisplay()),
      createAction('getAllDisplays', '读取全部显示器信息', () => props.api.getAllDisplays()),
      createAction('getCursorScreenPoint', '读取鼠标屏幕坐标', () => props.api.getCursorScreenPoint()),
      createAction('getDisplayNearestPoint', '读取距离鼠标最近的显示器', getDisplayNearestPoint),
      createAction('getDisplayMatching', '读取匹配指定矩形的显示器', getDisplayMatching),
      createAction('screenToDipPoint', '屏幕像素点转换为 DIP', screenToDipPoint),
      createAction('dipToScreenPoint', 'DIP 点转换为屏幕像素', () => props.api.dipToScreenPoint({ x: 100, y: 100 })),
      createAction('screenToDipRect', '屏幕像素矩形转换为 DIP', screenToDipRect),
      createAction('dipToScreenRect', 'DIP 矩形转换为屏幕像素', () => props.api.dipToScreenRect({ x: 100, y: 100, width: 320, height: 240 }))
    ]
  },
  {
    title: '插件身份',
    actions: [
      createAction('pluginCode', '读取当前插件稳定编码', () => props.api.pluginCode),
      createAction('getPluginInfo', '读取插件身份与运行类型', () => props.api.getPluginInfo()),
      createAction('getPluginConfig', '读取 Manifest 配置副本', () => props.api.getPluginConfig())
    ]
  },
  {
    title: '数据存储',
    actions: [
      createAction('db.put', '写入 JSON 文档', putDbValue),
      createAction('db.get', '读取 JSON 文档', () => props.api.db.get('api-example')),
      createAction('db.remove', '删除 JSON 文档', () => props.api.db.remove('api-example')),
      createAction('dbStorage.setItem', '写入字符串', setDbStorageValue),
      createAction('dbStorage.getItem', '读取字符串', () => props.api.dbStorage.getItem('api-example')),
      createAction('dbStorage.removeItem', '删除字符串', () => props.api.dbStorage.removeItem('api-example'))
    ]
  },
  {
    title: '系统外壳（system:shell / clipboard:write-files）',
    actions: [
      createAction('shellOpenPath', '用系统默认程序打开第一个示例文件', openSamplePath),
      createAction('shellTrashItem', '移入回收站（示例只演示，不真删）', trashSamplePath),
      createAction('getFileIcon', '取文件或扩展名的系统图标', readSampleFileIcon),
      createAction('copyFile', '把文件路径写进剪贴板（去资源管理器粘贴）', copySampleFiles)
    ]
  },
  {
    title: '文件内容与写入（file:read-content / file:write）',
    actions: [
      createAction('file.read', '按偏移读取文件内容（前 512 字节）', readSampleFileContent),
      createAction('file.write', '往授权目录写一个新文件', writeSampleFile)
    ]
  },
  {
    title: '设备与目录',
    actions: [
      createAction('getNativeId', '读取设备标识（同机所有插件一致）', readNativeId),
      createAction('getPluginLocalDataPath / getPluginTempPath', '读取本插件专属目录', readPluginPaths),
      createAction('getStandardPaths', '读取系统标准目录（视频/下载/桌面…）', readStandardPaths)
    ]
  },
  {
    title: '能力协商',
    actions: [
      createAction('getApiLevel', '读取宿主 API 级别', () => props.api.getApiLevel()),
      createAction('hasCapability', '查询宿主是否具备某项能力', () => props.api.hasCapability('ai:chat')),
      createAction('getCapabilities', '列出宿主全部能力名', () => props.api.getCapabilities())
    ]
  },
  {
    title: '网络与二维码',
    actions: [
      createAction('network.fetch', '由宿主主进程代发一次请求（不受 CORS 限制）', fetchViaHost),
      createAction('renderQrCode', '把示例文本生成二维码并复制到剪贴板', renderSampleQrCode),
      createAction('getLocalAddresses', '读取本机网卡地址', readLocalAddresses)
    ]
  },
  {
    title: '局域网（lan:discover / lan:scan）',
    actions: [
      createAction('lan.advertise', '开始在同网段播报自己', startLanAdvertise),
      createAction('lan.discover', '搜一轮同网段的其它 ToolZen', discoverLanPeers),
      createAction('lan.stop', '停止播报', stopLanAdvertise),
      createAction('lan.getInterfaces', '列出可扫的网卡与网段', listLanInterfaces),
      createAction('lan.scan', '扫一轮默认网段（限 2 秒）', scanLanNetwork),
      createAction('lan.cancelScan', '取消正在跑的扫描', cancelLanScan)
    ]
  },
  {
    title: '端口与进程（ports:read / ports:kill）',
    actions: [
      createAction('ports.list', '枚举本机监听端口（地址、端口、协议、PID、进程名）', listPorts),
      createAction('ports.kill', '结束端口占用进程（示例拒绝执行：未确认）', killSamplePort)
    ]
  },
  {
    title: '屏幕采集与悬浮窗（screen:capture）',
    actions: [
      createAction('desktopCapturer.getSources', '枚举可录制的屏幕与窗口', listCaptureSources),
      createAction('capture.getStream', '按源取流（示例取到后立刻停止）', startCaptureStream),
      createAction('systemPreferences.getMediaAccessStatus', '查询系统媒体权限状态', readMediaAccessStatus),
      createAction('overlay.selectRegion', '桌面级区域选区', selectScreenRegion),
      createAction('floatWindow.open', '打开置顶悬浮窗', openFloatWindow),
      createAction('floatWindow.close', '关闭置顶悬浮窗', closeFloatWindow),
      createAction('postFloatMessage', '向插件的另一个窗口发消息', postFloatMessage),
      createAction('holdSessionReset', '申请会话持有（后台任务必用）', holdSession),
      createAction('holdSessionReset(false)', '释放会话持有', releaseSession),
      createAction('hideMainWindowKeepAlive', '收起主窗口但保持本页活着', hideKeepAlive)
    ]
  },
  {
    title: '定时任务（schedule:request）',
    actions: [
      createAction('requestSchedule', '申请一个每分钟触发的示例任务', requestSampleSchedule),
      createAction('getSchedules', '列出本插件的定时任务', listSchedules),
      createAction('removeSchedule', '移除示例任务', removeSampleSchedule),
      createAction('onScheduleTrigger', '已自动注册触发事件', () => '已注册，任务到点时触发')
    ]
  },
  {
    title: '搜索框集成（feature:dynamic / feature:mainpush）',
    actions: [
      createAction('setFeature', '新增一条动态搜索入口', setDynamicFeature),
      createAction('getFeatures', '列出本插件的动态入口', listDynamicFeatures),
      createAction('removeFeature', '移除动态入口', removeDynamicFeature),
      createAction('onMainPush', '已自动注册推送回调', () => '已注册，在搜索框输入时会推结果'),
      createAction('onPluginReady', '已自动注册就绪回调', () => '已注册，插件代码就绪时触发')
    ]
  },
  {
    title: 'AI 能力（ai:chat / ai:tools）',
    actions: [
      createAction('allAiModels', '列出可用模型（不需要权限）', listAiModels),
      createAction('ai', '一次性对话', askAi),
      createAction('ai(stream)', '流式对话（结果实时刷新）', askAiStream),
      createAction('registerTool + ai', '注册一个工具并带工具对话', registerAiToolAndAsk)
    ]
  },
  {
    title: '输入模拟（input:simulate / input:paste）',
    actions: [
      createAction('input.isAvailable', '检查当前环境是否支持（不需要权限）', checkInputAvailable),
      createAction('input.tapKey', '模拟按键（示例只按 shift，不产生字符）', tapSampleKey),
      createAction('input.moveMouse', '把鼠标移到 (120, 120)', moveSampleMouse),
      createAction('input.click', '在当前位置单击', () => clickSampleMouse('click')),
      createAction('input.doubleClick', '在当前位置双击', () => clickSampleMouse('double')),
      createAction('input.rightClick', '在当前位置右键', () => clickSampleMouse('right')),
      createAction('input.typeText', '逐字输入 ASCII', typeSampleText),
      createAction('input.typeText(中文)', '演示中文被拒（改用 paste.text）', typeChineseRejected),
      createAction('input.startDrag', '拖出文件（须在 dragstart 里调用）', dragSampleFile),
      createAction('input.paste.text', '把文本粘贴进刚才的程序', pasteSampleText),
      createAction('input.paste.image', '把剪贴板图片粘贴进刚才的程序', pasteSampleImage)
    ]
  },
  {
    title: '文档型数据库（db:documents / db:attachments）',
    actions: [
      createAction('db.documents.put', '新建 → 带 rev 更新 → 旧 rev 冲突', dbDocumentRoundtrip),
      createAction('db.documents.bulkDocs', '批量写入并按前缀查回', dbBulkAndQuery),
      createAction('db.attachments.post', '附件往返（存 → 读 → 查 MIME → 删）', dbAttachmentRoundtrip),
      createAction('db.usage', '读当前插件的存储占用（不需要权限）', dbStorageUsage)
    ]
  }
])
// 按文档分类生成的全部公开能力示例。

onMounted(() => {
  if (!props.api) return
  bindEvent('onPluginEnter', props.api.onPluginEnter, () => undefined)
  bindEvent('onPluginOut', props.api.onPluginOut, () => undefined)
  bindEvent('onPluginDetach', props.api.onPluginDetach, () => undefined)
  bindEvent('onThemeChange', props.api.onThemeChange, (theme) => { isDark.value = theme === 'dark' })
  bindEvent('onWindowShow', props.api.onWindowShow, () => undefined)
  bindEvent('onWindowHide', props.api.onWindowHide, () => undefined)
  // 定时任务触发：宿主在插件没运行时也会把插件拉起来再补发这次事件。
  bindEvent('onScheduleTrigger', props.api.onScheduleTrigger, () => undefined)
  // 搜索推送：用户每敲一个字都会被调用。它有两个参数（provider 与 onSelect），
  // 不能走 bindEvent 那条单回调的路，这里单独注册。
  // 示例里返回空数组：不往搜索框推任何东西，只演示形状与清理。
  if (typeof props.api.onMainPush === 'function') {
    const cleanupMainPush = props.api.onMainPush(() => [], (id) => showResult('onMainPush(onSelect)', id))
    if (typeof cleanupMainPush === 'function') cleanupCallbacks.push(cleanupMainPush)
  }
  // 就绪回调：注册时若已经就绪会立刻触发一次，不必担心注册晚了。
  bindEvent('onPluginReady', props.api.onPluginReady, () => undefined)
  // 悬浮窗消息：另一个窗口发来的内容。
  bindEvent('onFloatMessage', props.api.onFloatMessage, () => undefined)
  props.api.setSubtitle?.('API 示例')
  props.api.setDetachPayload?.(() => ({ initialText: sampleText.value, width: 760, height: 680 }))
})

onBeforeUnmount(() => {
  cleanupCallbacks.splice(0).forEach((cleanup) => cleanup())
  props.api?.setDetachPayload?.(null)
})
</script>

<template>
  <main class="plugin-api-example" :class="{ 'is-dark': isDark }">
    <header class="plugin-api-example__header">
      <h1>ToolZen 全量插件 API 示例</h1>
      <p>每个公开能力独立展示。点击方法即可调用，事件能力会在生命周期触发时自动输出结果。</p>
    </header>

    <section class="plugin-api-example__result">
      <strong>{{ resultTitle }}</strong>
      <pre>{{ result }}</pre>
    </section>

    <div
      class="plugin-api-example__drop"
      @dragover.prevent
      @drop.prevent="showResult('getPathForFile', handleFileDrop($event))"
    >
      把文件拖到这里 → <code>api.getPathForFile(file)</code> 反查本地路径并登记授权
      <span v-if="droppedFilePath">{{ droppedFilePath }}</span>
    </div>

    <div class="plugin-api-example__groups">
      <section v-for="group in groups" :key="group.title" class="plugin-api-example__group">
        <h2>{{ group.title }}</h2>
        <div class="plugin-api-example__actions">
          <button
            v-for="item in group.actions"
            :key="item.name"
            class="plugin-api-example__action"
            type="button"
            @click="runExample(item.name, item.run)"
          >
            <code>{{ item.name }}</code>
            <span>{{ item.description }}</span>
          </button>
        </div>
      </section>
    </div>
  </main>
</template>

<style>
.plugin-api-example {
  box-sizing: border-box;
  display: grid;
  grid-template-rows: auto auto auto minmax(0, 1fr);
  gap: 16px;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 18px;
  overflow: hidden;
  color: #1f2328;
  background: #f6f8fa;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13px;
}

.plugin-api-example.is-dark {
  color: #f0f2f5;
  background: #24262b;
}

.plugin-api-example__header {
  display: grid;
  gap: 6px;
}

.plugin-api-example__header h1 {
  margin: 0;
  font-size: 20px;
}

.plugin-api-example__header p {
  margin: 0;
  color: #667085;
  line-height: 1.6;
}

.plugin-api-example.is-dark .plugin-api-example__header p {
  color: #aeb4bf;
}

.plugin-api-example__result,
.plugin-api-example__group,
.plugin-api-example__drop {
  display: grid;
  gap: 10px;
  padding: 12px;
  background: #ffffff;
  border: 1px solid #d8dee4;
  border-radius: 8px;
}

.plugin-api-example__drop {
  gap: 6px;
  color: #667085;
  border-style: dashed;
  line-height: 1.6;
}

.plugin-api-example__drop span {
  color: #1f2328;
  font-family: Consolas, "Cascadia Code", monospace;
  word-break: break-all;
}

.plugin-api-example.is-dark .plugin-api-example__drop {
  color: #aeb4bf;
  background: #303238;
  border-color: #484b53;
}

.plugin-api-example.is-dark .plugin-api-example__drop span {
  color: #f0f2f5;
}

.plugin-api-example.is-dark .plugin-api-example__result,
.plugin-api-example.is-dark .plugin-api-example__group {
  background: #303238;
  border-color: #484b53;
}

.plugin-api-example__result strong,
.plugin-api-example__group h2 {
  margin: 0;
  font-size: 14px;
}

.plugin-api-example__result pre {
  min-height: 42px;
  max-height: 180px;
  margin: 0;
  overflow: auto;
  color: #475467;
  font-family: Consolas, "Cascadia Code", monospace;
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}

.plugin-api-example.is-dark .plugin-api-example__result pre {
  color: #c7cad1;
}

.plugin-api-example__groups {
  display: grid;
  gap: 12px;
  min-height: 0;
  padding-right: 4px;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.plugin-api-example__actions {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
}

.plugin-api-example__action {
  display: grid;
  gap: 3px;
  min-width: 0;
  min-height: 58px;
  padding: 9px 10px;
  color: inherit;
  font: inherit;
  text-align: left;
  background: #f6f8fa;
  border: 1px solid #d8dee4;
  border-radius: 7px;
  cursor: pointer;
}

.plugin-api-example__action:hover {
  border-color: #2f81f7;
}

.plugin-api-example.is-dark .plugin-api-example__action {
  background: #3a3d44;
  border-color: #50545d;
}

.plugin-api-example__action code {
  overflow: hidden;
  color: #0969da;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-api-example.is-dark .plugin-api-example__action code {
  color: #72a7ff;
}

.plugin-api-example__action span {
  overflow: hidden;
  color: #667085;
  font-size: 11px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-api-example.is-dark .plugin-api-example__action span {
  color: #aeb4bf;
}
</style>
