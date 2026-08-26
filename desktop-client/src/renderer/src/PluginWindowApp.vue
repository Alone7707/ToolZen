<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import StatusToast from './components/common/StatusToast.vue'
import BuiltinPluginHost from './components/plugins/BuiltinPluginHost.vue'
import RemotePluginHost from './components/plugins/RemotePluginHost.vue'
import EncodingAssistantPlugin from './components/plugins/builtin/EncodingAssistantPlugin.vue'
import { useStatusToast } from './composables/useStatusToast'
import { useTitleBarStyle } from './composables/useTitleBarStyle'
import type { EncodingOperation } from './types/ui'
import { encodingOperations } from './utils/encoding'

const { statusMessage, setStatus } = useStatusToast()
// 独立插件窗口状态提示。
const { titleBarClass } = useTitleBarStyle()
// 标题栏风格（mac 交通灯 / win 右上角按钮），跟着设置走。
const context = ref<PluginWindowContext | null>(null)
// 主进程绑定到当前窗口的插件上下文。
const loadError = ref('')
// 独立窗口上下文加载错误。
const systemTheme = ref<'light' | 'dark'>('light')
// 当前系统主题。
const isMaximized = ref(false)
// 当前独立插件窗口是否处于最大化状态。
let removeSystemThemeChangedListener: (() => void) | null = null
// 系统主题监听器清理方法。
let removeThemeSettingChangedListener: (() => void) | null = null
// 应用主题设置监听器清理方法。
let removePluginWindowMaximizedListener: (() => void) | null = null
// 独立插件窗口最大化状态监听器清理方法。
const themeClass = computed(() => context.value?.theme === 'system' ? systemTheme.value : context.value?.theme || systemTheme.value)
// 独立窗口最终使用的主题。
const encodingOperation = computed<EncodingOperation>(() => {
  const featureCode = context.value?.featureCode || ''
  // 独立编码助手功能编码。
  return encodingOperations.some((operation) => operation.code === featureCode) ? featureCode as EncodingOperation : 'base64_decode'
})
// 独立编码助手当前功能。
const encodingInput = ref('')
// 独立编码助手输入。
const encodingOutput = ref('')
// 独立编码助手输出。
const enterAction = computed<PluginEnterAction>(() => {
  const payload = context.value?.initialText || ''
  // 独立插件进入时携带的内容。
  return { code: context.value?.featureCode || 'main', type: payload ? 'text' : 'open', payload }
})
// 第三方插件进入动作。

/**
 * 关闭当前独立插件窗口。
 */
function closePluginWindow(): void {
  void window.atoolbox.closePluginWindow()
}

/**
 * 最小化当前独立插件窗口。
 */
function minimizePluginWindow(): void {
  void window.atoolbox.minimizePluginWindow()
}

/**
 * 在最大化与还原之间切换当前独立插件窗口。
 */
async function togglePluginWindowMaximize(): Promise<void> {
  const state = await window.atoolbox.togglePluginWindowMaximize()
  // 主进程完成切换后的独立窗口状态。
  if (state) isMaximized.value = state.maximized
}

/**
 * 初始化主进程为当前窗口保存的插件上下文与主题。
 */
async function initializePluginWindow(): Promise<void> {
  try {
    systemTheme.value = await window.atoolbox.getSystemTheme()
    context.value = await window.atoolbox.getPluginWindowContext()
    if (!context.value) throw new Error('未找到独立插件窗口上下文')
    const windowState = await window.atoolbox.getPluginWindowState()
    // 当前独立插件窗口的原生状态。
    isMaximized.value = Boolean(windowState?.maximized)
    encodingInput.value = context.value.initialText
    encodingOutput.value = context.value.initialOutput
    document.title = context.value.title
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '独立插件窗口加载失败'
  }
}

onMounted(() => {
  removeThemeSettingChangedListener = window.atoolbox.onThemeSettingChanged((theme) => {
    if (context.value) context.value = { ...context.value, theme }
  })
  removeSystemThemeChangedListener = window.atoolbox.onSystemThemeChanged((theme) => {
    systemTheme.value = theme
  })
  removePluginWindowMaximizedListener = window.atoolbox.onPluginWindowMaximizedChanged((maximized) => {
    isMaximized.value = maximized
  })
  void initializePluginWindow()
})

onUnmounted(() => {
  removeThemeSettingChangedListener?.()
  removeThemeSettingChangedListener = null
  removeSystemThemeChangedListener?.()
  removeSystemThemeChangedListener = null
  removePluginWindowMaximizedListener?.()
  removePluginWindowMaximizedListener = null
})
</script>

<template>
  <main class="app-shell plugin-window-shell" :class="[themeClass, titleBarClass, { 'is-maximized': isMaximized }]">
    <StatusToast :message="statusMessage" />
    <header class="plugin-window-titlebar">
      <div class="plugin-window-traffic-lights" role="group" aria-label="窗口控制" @dblclick.stop>
        <button type="button" class="plugin-window-control plugin-window-control-close" title="关闭" aria-label="关闭窗口" @click="closePluginWindow"></button>
        <button type="button" class="plugin-window-control plugin-window-control-minimize" title="最小化" aria-label="最小化窗口" @click="minimizePluginWindow"></button>
        <button
          type="button"
          class="plugin-window-control plugin-window-control-zoom"
          :class="{ 'is-maximized': isMaximized }"
          :title="isMaximized ? '还原' : '最大化'"
          :aria-label="isMaximized ? '还原窗口' : '最大化窗口'"
          @click="togglePluginWindowMaximize"
        ></button>
      </div>
      <!-- 标题落在拖动区里，收不到鼠标事件：双击放大与 tooltip 都归系统管，这里不要再挂 no-drag 的处理器。 -->
      <strong class="plugin-window-title">{{ context?.title || 'AToolBox' }}</strong>
      <span class="plugin-window-titlebar-balance" aria-hidden="true"></span>
    </header>
    <div v-if="loadError" class="plugin-window-state">{{ loadError }}</div>
    <div v-else-if="!context" class="plugin-window-state">正在打开插件…</div>
    <section v-else class="plugin-window-content">
      <EncodingAssistantPlugin
        v-if="context.pluginCode === 'encoding_assistant'"
        v-model:input="encodingInput"
        v-model:output="encodingOutput"
        :operation="encodingOperation"
        :initial-text="context.initialText"
        detached
        @status="setStatus"
      />
      <BuiltinPluginHost
        v-else-if="context.pluginType === 'builtin'"
        class="builtin-plugin-page-host"
        :plugin-code="context.pluginCode"
        :initial-text="context.initialText"
        detached
        @status="setStatus"
      />
      <RemotePluginHost
        v-else-if="(context.pluginType === 'remote' || context.pluginType === 'local') && context.entry"
        class="remote-plugin-page-host"
        :entry-url="context.entry"
        :plugin-name="context.pluginName"
        :plugin-code="context.pluginCode"
        :version="context.version"
        :plugin-type="context.pluginType"
        :config="context.config"
        :permissions="context.permissions"
        :initial-text="context.initialText"
        :enter-action="enterAction"
        :dark="themeClass === 'dark'"
        detached
        @status="setStatus"
      />
      <div v-else class="plugin-window-state">该插件暂不支持独立窗口</div>
    </section>
  </main>
</template>
