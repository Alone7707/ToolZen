<script setup lang="ts">
import { computed, watch } from 'vue'
import type { EncodingOperation } from '../../../types/ui'
import { encodingOperations, executeEncodingOperation } from '../../../utils/encoding'

const props = withDefaults(defineProps<{ operation: EncodingOperation; initialText?: string; detached?: boolean }>(), { initialText: '', detached: false })
// 当前编码操作、初始文本及窗口形态。
const emit = defineEmits<{
  detach: [options: { featureCode: string; initialText: string; initialOutput: string }]
  status: [message: string]
}>()
// 编码助手分离与状态事件。
const input = defineModel<string>('input', { default: '' })
// 当前待转换文本。
const output = defineModel<string>('output', { default: '' })
// 当前转换结果。
const selectedOperation = computed(() => encodingOperations.find((operation) => operation.code === props.operation) || encodingOperations[0])
// 当前编码操作定义。
const conversionStats = computed(() => `输入 ${input.value.length} · 输出 ${output.value.length} 字符`)
// 当前编码转换的输入与输出字符数摘要。

watch(
  () => props.initialText,
  (value) => {
    if (value !== input.value) input.value = value
  },
  { immediate: true }
)

/**
 * 执行当前编码转换并写入结果区。
 */
async function run(): Promise<void> {
  try {
    output.value = await executeEncodingOperation(props.operation, input.value, (payload) => window.atoolbox.hashText(payload))
  } catch (error) {
    output.value = error instanceof Error ? error.message : '插件执行失败'
  }
}

/**
 * 复制当前转换结果。
 */
async function copyOutput(): Promise<void> {
  if (!output.value) return
  await window.atoolbox.copyClipboard(output.value)
  emit('status', '插件输出已复制')
}

/**
 * 请求把当前功能分离为独立窗口。
 *
 * 入口是双击宿主标题栏（components/plugins/PluginFrameBar.vue），双击落在宿主身上，
 * 但要带走的是当下的输入与结果——只有本组件知道，所以由宿主顺着 requestDetach 调下来。
 */
function requestDetach(): void {
  if (props.detached) return
  emit('detach', { featureCode: props.operation, initialText: input.value, initialOutput: output.value })
}

defineExpose({ run, requestDetach })
</script>

<template>
  <div class="plugin-tool-workspace encoding-workspace">
    <div class="plugin-tool-dual-pane">
      <section class="plugin-text-card encoding-input-panel">
        <header class="plugin-text-card-header">
          <span>输入</span>
          <span>{{ input.length }} 字符</span>
        </header>
        <textarea v-model="input" :placeholder="selectedOperation.inputPlaceholder" @keydown.ctrl.enter.prevent="run"></textarea>
      </section>
      <section class="plugin-text-card encoding-result-panel">
        <header class="plugin-text-card-header">
          <span>结果</span>
          <span>{{ output.length }} 字符</span>
        </header>
        <pre :class="{ empty: !output }">{{ output || selectedOperation.outputPlaceholder }}</pre>
      </section>
    </div>

    <footer class="plugin-tool-footer">
      <span class="plugin-tool-status">{{ conversionStats }}</span>
      <div class="plugin-tool-actions">
        <button type="button" class="plugin-tool-button" :disabled="!output" @click="copyOutput">复制结果</button>
        <button type="button" class="plugin-tool-button plugin-tool-button-primary" @click="run">执行转换</button>
      </div>
    </footer>
  </div>
</template>
