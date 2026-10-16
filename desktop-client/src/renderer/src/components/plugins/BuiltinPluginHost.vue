<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import AiChatPlugin from './builtin/ai-chat/AiChatPlugin.vue'
import AiTranslatePlugin from './builtin/ai-translate/AiTranslatePlugin.vue'
import ColorPickerPlugin from './builtin/ColorPickerPlugin.vue'
import FloatImagePlugin from './builtin/FloatImagePlugin.vue'
import JsonToolboxPlugin from './builtin/JsonToolboxPlugin.vue'

const props = withDefaults(defineProps<{
  pluginCode: string
  initialText?: string
  /**
   * 分离时一起带过来的、插件已经产出的内容（翻译的译文、编码助手的输出）。
   *
   * 不带过去的话，用户双击标题栏分离一下就发现「刚才译好的结果没了」。
   */
  initialOutput?: string
  detached?: boolean
  /** 本次进入的功能编码（features[].code）：取色面板靠它区分「立即全屏取色」与「开面板」。 */
  featureCode?: string
  /** 这个插件当前占用的全局快捷键展示文案（目前只有取色面板用）。 */
  featureShortcutLabel?: string
  /** 这个插件是不是正在录全局快捷键。 */
  isRecordingFeatureShortcut?: boolean
  /**
   * 分离时交接过来的那条流（只有独立窗口的窗口上下文里才有）。
   *
   * 独立窗口是全新的渲染进程，正在跑的那一轮要接着出，只能靠把主进程那条流挂回来。
   */
  handoff?: PluginStreamHandoff | null
}>(), { initialText: '', initialOutput: '', detached: false, featureCode: 'main', featureShortcutLabel: '', isRecordingFeatureShortcut: false, handoff: null })
// 当前内置插件、初始文本（与已产出的输出）、窗口形态与流交接描述。

const emit = defineEmits<{
  status: [message: string]
  detach: [options: { featureCode: string; initialText: string; initialOutput?: string; handoff?: PluginStreamHandoff | null }]
  'start-feature-shortcut-recording': []
  'clear-feature-shortcut': []
}>()
// 内置插件状态提示、分离事件与全局快捷键录制请求。

const builtinPluginComponents: Record<string, Component> = {
  json_toolbox: JsonToolboxPlugin,
  color_picker: ColorPickerPlugin,
  float_image: FloatImagePlugin,
  ai_chat: AiChatPlugin,
  ai_translate: AiTranslatePlugin
}
// 官方内置插件编码到组件的映射。

const selectedComponent = computed(() => builtinPluginComponents[props.pluginCode] || null)
// 当前插件对应的内置组件。

watch(
  selectedComponent,
  (component) => {
    if (!component) emit('status', '未找到内置插件组件')
  },
  { immediate: true }
)

/** 当前内置插件组件实例；只用来把分离动作透给宿主顶栏。 */
const activePlugin = ref<{ requestDetach?: () => void } | null>(null)

/**
 * 把「分离」透给宿主。
 *
 * 顶栏归主窗体所有（PluginFrameBar.vue），双击落在宿主身上，但分离要带走的是插件当下的内容，
 * 只有插件组件自己知道。所以统一契约是插件组件暴露 requestDetach，宿主顺着这条链路调下来，
 * 载荷仍由插件自己组装（emit('detach', …)）。没暴露的插件（取色面板 / 悬浮图片）双击不做事。
 */
defineExpose({
  requestDetach: (): void => {
    activePlugin.value?.requestDetach?.()
  }
})
</script>

<template>
  <div class="builtin-plugin-host">
    <!-- 取色面板多两个口子：进入时的功能编码，以及它自己那条全局快捷键的录制。 -->
    <ColorPickerPlugin
      v-if="selectedComponent && pluginCode === 'color_picker'"
      ref="activePlugin"
      :feature-code="featureCode"
      :shortcut-label="featureShortcutLabel"
      :is-recording-shortcut="isRecordingFeatureShortcut"
      :initial-text="initialText"
      :detached="detached"
      @status="emit('status', $event)"
      @start-feature-shortcut-recording="emit('start-feature-shortcut-recording')"
      @clear-feature-shortcut="emit('clear-feature-shortcut')"
    />
    <component
      :is="selectedComponent"
      v-else-if="selectedComponent"
      ref="activePlugin"
      :initial-text="initialText"
      :initial-output="initialOutput"
      :detached="detached"
      :handoff="handoff"
      @status="emit('status', $event)"
      @detach="emit('detach', $event)"
    />
    <div v-else class="builtin-plugin-host-empty" aria-hidden="true"></div>
  </div>
</template>
