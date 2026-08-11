<script setup lang="ts">
import { computed, watch, type Component } from 'vue'
import ColorPickerPlugin from './builtin/ColorPickerPlugin.vue'
import FloatImagePlugin from './builtin/FloatImagePlugin.vue'
import JsonToolboxPlugin from './builtin/JsonToolboxPlugin.vue'

const props = withDefaults(defineProps<{ pluginCode: string; initialText?: string }>(), { initialText: '' })
// 当前内置插件及其初始文本。

const emit = defineEmits<{
  status: [message: string]
}>()
// 内置插件状态提示事件。

const builtinPluginComponents: Record<string, Component> = {
  json_toolbox: JsonToolboxPlugin,
  color_picker: ColorPickerPlugin,
  float_image: FloatImagePlugin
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
</script>

<template>
  <div class="builtin-plugin-host">
    <component :is="selectedComponent" v-if="selectedComponent" :initial-text="initialText" @status="emit('status', $event)" />
    <div v-else class="builtin-plugin-host-empty" aria-hidden="true"></div>
  </div>
</template>
