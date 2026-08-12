<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import StatusToast from './components/common/StatusToast.vue'
import BuiltinPluginHost from './components/plugins/BuiltinPluginHost.vue'
import RemotePluginHost from './components/plugins/RemotePluginHost.vue'
import EncodingAssistantPlugin from './components/plugins/builtin/EncodingAssistantPlugin.vue'
import { useStatusToast } from './composables/useStatusToast'
import type { EncodingOperation } from './types/ui'
import { encodingOperations } from './utils/encoding'

const { statusMessage, setStatus } = useStatusToast()
// 独立插件窗口状态提示。
const context = ref<PluginWindowContext | null>(null)
// 主进程绑定到当前窗口的插件上下文。
const loadError = ref('')
// 独立窗口上下文加载错误。
const systemTheme = ref<'light' | 'dark'>('light')
// 当前系统主题。
let removeSystemThemeChangedListener: (() => void) | null = null
// 系统主题监听器清理方法。
let removeThemeSettingChangedListener: (() => void) | null = null
// 应用主题设置监听器清理方法。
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
 * 初始化主进程为当前窗口保存的插件上下文与主题。
 */
async function initializePluginWindow(): Promise<void> {
  try {
    systemTheme.value = await window.atoolbox.getSystemTheme()
    context.value = await window.atoolbox.getPluginWindowContext()
    if (!context.value) throw new Error('未找到独立插件窗口上下文')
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
  void initializePluginWindow()
})

onUnmounted(() => {
  removeThemeSettingChangedListener?.()
  removeThemeSettingChangedListener = null
  removeSystemThemeChangedListener?.()
  removeSystemThemeChangedListener = null
})
</script>

<template>
  <main class="app-shell plugin-window-shell" :class="themeClass">
    <StatusToast :message="statusMessage" />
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
        @close="closePluginWindow"
        @status="setStatus"
      />
      <BuiltinPluginHost
        v-else-if="context.pluginType === 'builtin'"
        class="builtin-plugin-page-host"
        :plugin-code="context.pluginCode"
        :initial-text="context.initialText"
        detached
        @close="closePluginWindow"
        @status="setStatus"
      />
      <RemotePluginHost
        v-else-if="context.pluginType === 'remote' && context.entry"
        class="remote-plugin-page-host"
        :entry-url="context.entry"
        :plugin-name="context.pluginName"
        :plugin-code="context.pluginCode"
        :version="context.version"
        :config="context.config"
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
