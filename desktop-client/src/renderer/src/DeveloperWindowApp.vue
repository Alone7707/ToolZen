<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import StatusToast from './components/common/StatusToast.vue'
import DeveloperZonePanel from './components/account/DeveloperZonePanel.vue'
import { useStatusToast } from './composables/useStatusToast'
import { useTitleBarStyle } from './composables/useTitleBarStyle'
import { useWindowDragSurface } from './composables/useWindowDragSurface'

/**
 * 开发者专区独立窗口。
 *
 * 与主窗体里那一页是同一个面板组件，区别在于承载它的是一个常规窗口：不会因为失焦而隐藏，
 * 所以「一边改代码一边点重新加载」才成立——这也是把它从启动器里搬出来的原因。
 * 另外整窗接收目录拖拽（主窗体做不到：它随时会被隐藏），拖进来就登记为调试插件。
 */

const { statusMessage, setStatus } = useStatusToast()
// 独立窗口状态提示。
const { titleBarClass } = useTitleBarStyle()
// 标题栏风格（mac 交通灯 / win 右上角按钮），跟着设置走。
const { handlers: developerWindowTitlebarDrag, dragging: isDeveloperWindowDragging } = useWindowDragSurface()
// 开发者专区标题栏拖动事件与状态。
const systemTheme = ref<'light' | 'dark'>('light')
// 当前系统主题。
const themeSetting = ref<'light' | 'dark' | 'system'>('system')
// 应用主题设置。
const isMaximized = ref(false)
// 当前窗口是否处于最大化状态。
const apiBaseUrl = ref('')
// 服务端地址，用来推导插件开发者后台地址。
const plugins = ref<PluginRecord[]>([])
// 已安装插件；打开调试前用它确认调试插件确实登记进了插件表。
const devPlugins = ref<DevPluginStatus[]>([])
// 已登记的本地调试插件。
const devPluginPort = ref(0)
// 本地静态托管端口，0 表示未就绪。
const devPluginBusyCode = ref('')
// 正在处理的调试插件编码；选目录与拖拽登记时为固定标记 'add'。
const devPluginError = ref('')
// 面板错误提示。
const isLoading = ref(false)
// 调试插件列表加载中。
const isDropActive = ref(false)
// 是否正在把目录拖到窗口上。
let dragDepth = 0
// 拖拽进入计数。子元素之间移动会连续触发 enter/leave，只按次数归零才不会闪。
let removeSystemThemeChangedListener: (() => void) | null = null
// 系统主题监听器清理方法。
let removeThemeSettingChangedListener: (() => void) | null = null
// 应用主题设置监听器清理方法。
let removeMaximizedChangedListener: (() => void) | null = null
// 窗口最大化状态监听器清理方法。
let removeDevPluginsChangedListener: (() => void) | null = null
// 调试插件变化监听器清理方法。

const themeClass = computed(() => (themeSetting.value === 'system' ? systemTheme.value : themeSetting.value))
// 当前窗口最终使用的主题。

/** 插件开发者后台地址：跟着「设置 - 服务端地址」走。 */
const adminUrl = computed(() => {
  const base = apiBaseUrl.value.trim().replace(/\/+$/, '')
  // 规范化后的服务端地址。
  return base ? `${base}/admin` : ''
})

/** 把 IPC 错误收敛成一句可读文案。 */
function toErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

/** 关闭当前窗口。 */
function closeWindow(): void {
  void window.toolzen.closeDeveloperWindow()
}

/** 最小化当前窗口。 */
function minimizeWindow(): void {
  void window.toolzen.minimizeDeveloperWindow()
}

/** 在最大化与还原之间切换当前窗口。 */
async function toggleMaximize(): Promise<void> {
  try {
    const state = await window.toolzen.toggleDeveloperWindowMaximize()
    // 主进程完成切换后的窗口状态。
    if (state) isMaximized.value = state.maximized
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '窗口状态切换失败')
  }
}

/** 拉取已登记的调试插件，并确保本地托管服务已启动。 */
async function loadDevPlugins(silent = false): Promise<void> {
  isLoading.value = true
  devPluginError.value = ''
  try {
    const result = await window.toolzen.listDevPlugins()
    devPlugins.value = result.devPlugins
    devPluginPort.value = result.port
    plugins.value = result.plugins
  } catch (error) {
    if (!silent) devPluginError.value = toErrorMessage(error, '读取调试插件失败')
  } finally {
    isLoading.value = false
  }
}

/** 选择插件构建产物目录并登记为调试插件。 */
async function addDevPlugin(): Promise<void> {
  devPluginBusyCode.value = 'add'
  devPluginError.value = ''
  try {
    const result = await window.toolzen.addDevPlugin()
    devPlugins.value = result.devPlugins
    plugins.value = result.plugins
    if (!result.canceled) setStatus(`调试插件「${result.record?.name || ''}」已加载`)
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '加载插件目录失败')
  } finally {
    devPluginBusyCode.value = ''
  }
}

/**
 * 把拖入的目录登记为调试插件。
 *
 * 逐个目录登记，成功与失败分别汇总：一次拖进来好几个时，不该因为其中一个没有 manifest.json
 * 就把其余的也丢掉。
 */
async function registerDevPluginPaths(paths: string[]): Promise<void> {
  devPluginBusyCode.value = 'add'
  devPluginError.value = ''
  try {
    const result = await window.toolzen.addDevPluginPaths(paths)
    devPlugins.value = result.devPlugins
    plugins.value = result.plugins
    devPluginError.value = result.failures.map((item) => `${item.path}：${item.message}`).join('；')
    if (result.records.length) setStatus(`已登记调试插件「${result.records.map((item) => item.name).join('、')}」`)
    else if (!result.failures.length) setStatus('没有识别到可登记的插件目录')
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '登记插件目录失败')
  } finally {
    devPluginBusyCode.value = ''
  }
}

/** 重新读取 manifest.json 并换发入口地址。 */
async function reloadDevPlugin(code: string): Promise<void> {
  devPluginBusyCode.value = code
  devPluginError.value = ''
  try {
    const result = await window.toolzen.reloadDevPlugin(code)
    devPlugins.value = result.devPlugins
    plugins.value = result.plugins
    setStatus(`「${result.record.name}」已重新加载`)
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '重新加载失败')
  } finally {
    devPluginBusyCode.value = ''
  }
}

/** 移除一个调试插件登记。 */
async function removeDevPlugin(code: string): Promise<void> {
  devPluginBusyCode.value = code
  devPluginError.value = ''
  try {
    const result = await window.toolzen.removeDevPlugin(code)
    devPlugins.value = result.devPlugins
    plugins.value = result.plugins
    setStatus('已移除调试插件')
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '移除失败')
  } finally {
    devPluginBusyCode.value = ''
  }
}

/** 在系统文件管理器中打开该调试插件目录。 */
async function openDevPluginDirectory(code: string): Promise<void> {
  try {
    await window.toolzen.openDevPluginDirectory(code)
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '打开目录失败')
  }
}

/**
 * 让主窗体打开这个调试插件。
 *
 * 调试要看的是插件在主窗体里的样子——自适应高度、返回搜索、进入动作都在那条链上。
 * 代价是主窗体失焦即隐藏：切回编辑器它就收起来了，再点一次「打开调试」即可唤回。
 * 本窗口是独立窗口，不受主窗体的显隐影响。
 */
async function openDevPluginInMain(code: string): Promise<void> {
  const plugin = plugins.value.find((item) => item.code === code)
  // 目标调试插件在插件表中的记录。
  if (!plugin) {
    devPluginError.value = '该插件尚未加载，请先重新加载目录'
    return
  }
  devPluginError.value = ''
  try {
    await window.toolzen.openDevPluginInMainWindow(code)
    setStatus(`已在主窗体打开「${plugin.name}」`)
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '打开调试失败')
  }
}

/** 用系统浏览器打开插件开发者后台。 */
async function openDeveloperAdmin(): Promise<void> {
  if (!adminUrl.value) return
  try {
    await window.toolzen.openExternalUrl(adminUrl.value)
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '打开后台失败')
  }
}

/** 用系统浏览器打开插件开发文档。 */
async function openDeveloperDocs(): Promise<void> {
  try {
    await window.toolzen.openExternalUrl('https://docs.toolzen.top/')
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '打开开发文档失败')
  }
}

/** 这次拖拽是否携带文件（拖选中的文字、图片链接都不算）。 */
function hasDraggedFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types || []).includes('Files')
}

/** 目录拖进窗口。 */
function handleDragEnter(event: DragEvent): void {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  dragDepth += 1
  isDropActive.value = true
}

/** 拖拽悬停。必须阻止默认行为，否则浏览器不认这里可以放下。 */
function handleDragOver(event: DragEvent): void {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  isDropActive.value = true
}

/** 拖拽离开。 */
function handleDragLeave(): void {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) isDropActive.value = false
}

/** 放下目录：取出本地路径后交给主进程登记。 */
async function handleDrop(event: DragEvent): Promise<void> {
  event.preventDefault()
  dragDepth = 0
  isDropActive.value = false
  const files = Array.from(event.dataTransfer?.files || [])
  // 拖入的文件 / 目录。
  if (!files.length) {
    setStatus('没有识别到拖入的文件夹')
    return
  }
  const paths = files.map((file) => window.toolzen.getDroppedPath(file)).filter((path) => Boolean(path))
  // 拖入项对应的本地绝对路径。
  if (!paths.length) {
    setStatus('读不到拖入项的本地路径，请改用「选择插件目录」', 5000)
    return
  }
  await registerDevPluginPaths(paths)
}

/** 拖到窗口空白处松手时，浏览器默认会把窗口导航到那个文件，必须整窗兜住。 */
function preventWindowDrop(event: DragEvent): void {
  event.preventDefault()
}

/** 读取主题、服务端地址与调试插件列表。 */
async function initializeDeveloperWindow(): Promise<void> {
  document.title = '开发者专区'
  try {
    systemTheme.value = await window.toolzen.getSystemTheme()
    const data = await window.toolzen.getData()
    // 应用数据：这里只用它的主题与服务端地址。
    themeSetting.value = data.settings.theme
    apiBaseUrl.value = data.settings.apiBaseUrl || ''
    const windowState = await window.toolzen.getDeveloperWindowState()
    // 当前窗口的原生状态。
    isMaximized.value = Boolean(windowState?.maximized)
  } catch (error) {
    devPluginError.value = toErrorMessage(error, '读取应用状态失败')
  }
  await loadDevPlugins()
}

onMounted(() => {
  removeThemeSettingChangedListener = window.toolzen.onThemeSettingChanged((theme) => {
    themeSetting.value = theme
  })
  removeSystemThemeChangedListener = window.toolzen.onSystemThemeChanged((theme) => {
    systemTheme.value = theme
  })
  removeMaximizedChangedListener = window.toolzen.onDeveloperWindowMaximizedChanged((maximized) => {
    isMaximized.value = maximized
  })
  removeDevPluginsChangedListener = window.toolzen.onDevPluginsChanged(() => {
    void loadDevPlugins(true)
  })
  window.addEventListener('dragover', preventWindowDrop)
  window.addEventListener('drop', preventWindowDrop)
  void initializeDeveloperWindow()
})

onUnmounted(() => {
  removeThemeSettingChangedListener?.()
  removeThemeSettingChangedListener = null
  removeSystemThemeChangedListener?.()
  removeSystemThemeChangedListener = null
  removeMaximizedChangedListener?.()
  removeMaximizedChangedListener = null
  removeDevPluginsChangedListener?.()
  removeDevPluginsChangedListener = null
  window.removeEventListener('dragover', preventWindowDrop)
  window.removeEventListener('drop', preventWindowDrop)
})
</script>

<template>
  <main
    class="app-shell toolzen-client plugin-window-shell developer-window-shell"
    :class="[themeClass, titleBarClass, { 'is-maximized': isMaximized, 'is-drop-active': isDropActive }]"
    @dragenter="handleDragEnter"
    @dragover="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDrop"
  >
    <StatusToast :message="statusMessage" />
    <header
      class="plugin-window-titlebar"
      :class="{ 'is-window-dragging': isDeveloperWindowDragging }"
      v-on="developerWindowTitlebarDrag"
      @dblclick="toggleMaximize"
    >
      <div class="plugin-window-traffic-lights" role="group" aria-label="窗口控制" @dblclick.stop>
        <button type="button" class="plugin-window-control plugin-window-control-close" title="关闭" aria-label="关闭窗口" @click.stop="closeWindow"></button>
        <button type="button" class="plugin-window-control plugin-window-control-minimize" title="最小化" aria-label="最小化窗口" @click.stop="minimizeWindow"></button>
        <button
          type="button"
          class="plugin-window-control plugin-window-control-zoom"
          :class="{ 'is-maximized': isMaximized }"
          :title="isMaximized ? '还原' : '最大化'"
          :aria-label="isMaximized ? '还原窗口' : '最大化窗口'"
          @click.stop="toggleMaximize"
        ></button>
      </div>
      <strong class="plugin-window-title">开发者专区</strong>
      <span class="plugin-window-titlebar-balance" aria-hidden="true"></span>
    </header>
    <section class="plugin-window-content developer-window-content">
      <div class="settings-modal personal-center-page developer-window-page" :class="themeClass" aria-label="开发者专区">
        <div class="settings-center-main">
          <header class="settings-modal-header personal-center-header">
            <div>
              <strong>开发者专区</strong>
              <span>进入插件开发者后台并调试本地插件</span>
            </div>
          </header>
          <main class="settings-center-content">
            <section class="settings-view settings-account-view">
              <DeveloperZonePanel
                :dev-plugins="devPlugins"
                :admin-url="adminUrl"
                :server-port="devPluginPort"
                :is-loading="isLoading"
                :busy-code="devPluginBusyCode"
                :error="devPluginError"
                :drop-active="isDropActive"
                @add-plugin="addDevPlugin"
                @open-plugin="openDevPluginInMain"
                @reload-plugin="reloadDevPlugin"
                @remove-plugin="removeDevPlugin"
                @open-directory="openDevPluginDirectory"
                @open-admin="openDeveloperAdmin"
                @open-docs="openDeveloperDocs"
                @refresh="loadDevPlugins()"
              />
            </section>
          </main>
        </div>
      </div>
    </section>
  </main>
</template>
