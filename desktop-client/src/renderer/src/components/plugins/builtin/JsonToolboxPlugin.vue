<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ArrowLeft, Braces } from 'lucide-vue-next'
import { convertUrlParamsToJson } from '../../../utils/urlParams'

type SeededContent = { value: string; status: string }

const props = withDefaults(defineProps<{ initialText?: string; detached?: boolean }>(), { initialText: '', detached: false })
// 宿主传入的初始文本及窗口形态。

const emit = defineEmits<{
  close: []
  status: [message: string]
  detach: [options: { featureCode: string; initialText: string }]
}>()
// JSON 工具关闭、状态提示与分离事件。

/**
 * 请求关闭当前 JSON 工具视图。
 */
function requestClose(): void {
  emit('close')
}

/**
 * 双击工具栏时请求将 JSON 插件分离为独立窗口。
 */
function requestDetach(): void {
  if (!props.detached) emit('detach', { featureCode: 'main', initialText: content.value })
}

/**
 * 尝试格式化 JSON，解析失败时返回 null。
 */
function tryPrettyJson(text: string): string | null {
  const raw = String(text || '').trim()
  // 待解析文本。
  if (!raw) return null
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return null
  }
}

/**
 * 尝试压缩 JSON，解析失败时返回 null。
 */
function tryCompressJson(text: string): string | null {
  const raw = String(text || '').trim()
  // 待解析文本。
  if (!raw) return null
  try {
    return JSON.stringify(JSON.parse(raw))
  } catch {
    return null
  }
}

/**
 * 归一化宿主带入内容，优先识别 JSON，其次识别 URL 参数。
 */
function seedContent(text: string): SeededContent {
  const raw = String(text || '').trim()
  // 宿主初始文本。
  if (!raw) return { value: '', status: '' }
  const pretty = tryPrettyJson(raw)
  // JSON 格式化结果。
  if (pretty !== null) return { value: pretty, status: '已自动格式化' }
  const paramsJson = convertUrlParamsToJson(raw)
  // URL 参数转换结果。
  if (paramsJson !== null) return { value: paramsJson, status: '已自动将 URL Params 转为 JSON' }
  return { value: raw, status: '' }
}

const initialSeed = seedContent(props.initialText)
// 首次打开时的编辑内容与状态。
const content = ref(initialSeed.value)
// 编辑区内容。
const textareaRef = ref<HTMLTextAreaElement | null>(null)
// JSON 编辑框元素。
const gutterRef = ref<HTMLElement | null>(null)
// 行号栏元素。

const lineNumbers = computed(() => {
  const count = Math.max(1, String(content.value || '').split('\n').length)
  // 至少显示一行。
  return Array.from({ length: count }, (_, index) => index + 1)
})
// 当前编辑内容对应的行号。

const gutterWidth = computed(() => {
  const digits = String(lineNumbers.value.length).length
  // 最大行号位数。
  return Math.max(36, 12 + digits * 9)
})
// 随行号位数扩展的行号栏宽度。

const contentStats = computed(() => `${lineNumbers.value.length} 行 · ${content.value.length} 字符`)
// 当前 JSON 内容的行数与字符数摘要。

onMounted(() => {
  if (initialSeed.status) emit('status', initialSeed.status)
})

/**
 * 同步编辑框与行号栏的纵向滚动位置。
 */
function syncGutterScroll(): void {
  const textarea = textareaRef.value
  // 当前编辑框。
  const gutter = gutterRef.value
  // 当前行号栏。
  if (!textarea || !gutter) return
  gutter.scrollTop = textarea.scrollTop
}

/**
 * 应用新的宿主带入文本。
 */
function applyInitialText(text: string): void {
  if (!String(text || '').trim()) return
  const next = seedContent(text)
  // 新的编辑内容与状态。
  content.value = next.value
  if (next.status) emit('status', next.status)
  void nextTick(syncGutterScroll)
}

watch(() => props.initialText, applyInitialText)

/**
 * 更新编辑内容并清除旧状态。
 */
function handleInput(event: Event): void {
  const target = event.target as HTMLTextAreaElement
  // 当前编辑框。
  content.value = target.value
  void nextTick(syncGutterScroll)
}

/**
 * 将编辑区内容格式化为缩进 JSON。
 */
function formatInPlace(): void {
  const pretty = tryPrettyJson(content.value)
  // 格式化结果。
  if (pretty === null) {
    validateOnly()
    return
  }
  content.value = pretty
  emit('status', '已格式化')
}

/**
 * 将编辑区内容压缩为单行 JSON。
 */
function compressInPlace(): void {
  const compressed = tryCompressJson(content.value)
  // 压缩结果。
  if (compressed === null) {
    validateOnly()
    return
  }
  content.value = compressed
  emit('status', '已压缩')
}

/**
 * 校验编辑区 JSON 并显示解析结果。
 */
function validateOnly(): void {
  try {
    JSON.parse(String(content.value || '').trim() || 'null')
    emit('status', 'JSON 合法')
  } catch (caught) {
    emit('status', caught instanceof Error ? caught.message : String(caught))
  }
}

/**
 * 将编辑区中的 URL 参数转换为格式化 JSON。
 */
function convertUrlParamsInPlace(): void {
  const converted = convertUrlParamsToJson(content.value)
  // URL 参数转换结果。
  if (converted === null) {
    emit('status', '未识别到 URL Params，请输入完整 URL、?a=1&b=2 或 a=1&b=2')
    return
  }
  content.value = converted
  emit('status', '已将 URL Params 转为 JSON')
}

/**
 * 识别粘贴的 JSON 或 URL 参数并自动转换。
 */
function handlePaste(event: ClipboardEvent): void {
  const clipboardText = event.clipboardData?.getData('text') || ''
  // 剪贴板文本。
  if (!clipboardText.trim()) return
  const pretty = tryPrettyJson(clipboardText)
  // JSON 粘贴格式化结果。
  const paramsJson = pretty === null ? convertUrlParamsToJson(clipboardText) : null
  // URL 参数粘贴转换结果。
  if (pretty === null && paramsJson === null) return
  event.preventDefault()
  content.value = pretty ?? paramsJson ?? ''
  emit('status', pretty !== null ? '已粘贴并格式化' : '已粘贴并将 URL Params 转为 JSON')
}

/**
 * 将编辑区内容复制到系统剪贴板。
 */
async function copyContent(): Promise<void> {
  if (!content.value) return
  try {
    await window.atoolbox.copyClipboard(content.value)
    emit('status', '已复制')
  } catch {
    emit('status', '复制失败')
  }
}

/**
 * 清空编辑区与状态。
 */
function clearContent(): void {
  content.value = ''
}

/**
 * 处理快捷格式化与 Tab 两空格缩进。
 */
function handleKeydown(event: KeyboardEvent): void {
  if (event.ctrlKey && event.key === 'Enter') {
    event.preventDefault()
    formatInPlace()
    return
  }
  if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return
  event.preventDefault()
  const target = event.target as HTMLTextAreaElement
  // 当前编辑框。
  const start = target.selectionStart
  // 选区起点。
  const end = target.selectionEnd
  // 选区终点。
  const indent = '  '
  // 两空格缩进。
  const value = String(content.value || '')
  // 当前文本。
  content.value = value.slice(0, start) + indent + value.slice(end)
  void nextTick(() => {
    target.selectionStart = start + indent.length
    target.selectionEnd = start + indent.length
  })
}
</script>

<template>
  <div class="plugin-tool-workspace remote-json-workspace remote-json-single">
    <header class="plugin-tool-header plugin-detachable-titlebar" @dblclick="requestDetach">
      <div class="plugin-tool-tabs" aria-label="JSON 工具">
        <span class="plugin-tool-tab plugin-tool-tab-active">
          <span class="plugin-tool-tab-icon" aria-hidden="true"><Braces :size="15" :stroke-width="2.2" /></span>
          JSON
        </span>
        <span class="plugin-tool-tab plugin-tool-tab-muted">格式化与转换</span>
      </div>
      <button type="button" class="plugin-tool-return" @click.stop="requestClose" @dblclick.stop>
        <ArrowLeft :size="15" :stroke-width="2.2" />
        {{ detached ? '关闭窗口' : '返回启动器' }}
      </button>
    </header>

    <section class="plugin-code-card remote-json-single-panel">
      <div class="remote-json-editor">
        <div ref="gutterRef" class="remote-json-gutter" :style="{ width: `${gutterWidth}px` }" aria-hidden="true">
          <span v-for="line in lineNumbers" :key="line" class="remote-json-line-no">{{ line }}</span>
        </div>
        <textarea
          ref="textareaRef"
          class="remote-json-code"
          :value="content"
          spellcheck="false"
          wrap="off"
          placeholder="粘贴 JSON 或 URL Params，将自动转换填入…"
          @input="handleInput"
          @scroll="syncGutterScroll"
          @paste="handlePaste"
          @keydown="handleKeydown"
        ></textarea>
      </div>
    </section>

    <footer class="plugin-tool-footer">
      <span class="plugin-tool-status">{{ contentStats }}</span>
      <div class="plugin-tool-actions">
        <button type="button" class="plugin-tool-button" @click="convertUrlParamsInPlace">URL Params 转 JSON</button>
        <button type="button" class="plugin-tool-button" @click="compressInPlace">压缩</button>
        <button type="button" class="plugin-tool-button" @click="validateOnly">校验</button>
        <button type="button" class="plugin-tool-button" :disabled="!content" @click="copyContent">复制</button>
        <button type="button" class="plugin-tool-button" :disabled="!content" @click="clearContent">清空</button>
        <button type="button" class="plugin-tool-button plugin-tool-button-primary" @click="formatInPlace">格式化</button>
      </div>
    </footer>
  </div>
</template>
