<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import AiChatPlugin from './builtin/ai-chat/AiChatPlugin.vue'
import ColorPickerPlugin from './builtin/ColorPickerPlugin.vue'
import FloatImagePlugin from './builtin/FloatImagePlugin.vue'
import JsonToolboxPlugin from './builtin/JsonToolboxPlugin.vue'

const props = withDefaults(defineProps<{ pluginCode: string; initialText?: string; detached?: boolean }>(), { initialText: '', detached: false })
// 当前内置插件、初始文本及窗口形态。

const emit = defineEmits<{
  status: [message: string]
  detach: [options: { featureCode: string; initialText: string }]
}>()
// 内置插件状态提示与分离事件。

const builtinPluginComponents: Record<string, Component> = {
  json_toolbox: JsonToolboxPlugin,
  color_picker: ColorPickerPlugin,
  float_image: FloatImagePlugin,
  ai_chat: AiChatPlugin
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
 * 载荷仍由插件自己组装（emit('detach', …)）。没暴露的插件（取色器 / 悬浮图片）双击不做事。
 */
defineExpose({
  requestDetach: (): void => {
    activePlugin.value?.requestDetach?.()
  }
})
</script>

<template>
  <div class="builtin-plugin-host">
    <component
      :is="selectedComponent"
      v-if="selectedComponent"
      ref="activePlugin"
      :initial-text="initialText"
      :detached="detached"
      @status="emit('status', $event)"
      @detach="emit('detach', $event)"
    />
    <div v-else class="builtin-plugin-host-empty" aria-hidden="true"></div>
  </div>
</template>
