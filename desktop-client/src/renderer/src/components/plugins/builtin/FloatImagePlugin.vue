<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ImageIcon } from 'lucide-vue-next'

const props = withDefaults(defineProps<{ initialText?: string }>(), { initialText: '' })
// 宿主传入的图片数据。
const emit = defineEmits<{
  status: [message: string]
}>()
// 悬浮图片状态提示事件。
const fileInput = ref<HTMLInputElement | null>(null)
// 隐藏的图片文件选择框。
const isDragOver = ref(false)
// 图片是否正在拖入面板。
let dragDepth = 0
// 子元素间 dragenter 与 dragleave 的进出计数。
let visibilityHeld = false
// 主窗口可见性锁持有状态。

const seededImage = computed(() => isImageDataUrl(props.initialText))
// 当前是否带入了可直接悬浮的图片。

const pinHints = ['拖动移动', '边角等比缩放', '滚轮缩放', '右键菜单', 'Esc 关闭']
// 悬浮窗口操作提示。

/**
 * 判断文本是否为图片 Data URL。
 */
function isImageDataUrl(value: string): boolean {
  return /^data:image\//i.test(String(value || ''))
}

/**
 * 锁住主窗口，避免选择或拖入图片时因失焦隐藏。
 */
async function holdWindow(): Promise<void> {
  if (visibilityHeld) return
  visibilityHeld = true
  try {
    await window.atoolbox.holdWindowVisible()
  } catch {
    visibilityHeld = false
  }
}

/**
 * 释放主窗口可见性锁。
 */
async function releaseWindow(): Promise<void> {
  if (!visibilityHeld) return
  visibilityHeld = false
  try {
    await window.atoolbox.releaseWindowVisible()
  } catch {
    // 释放失败不阻断悬浮流程。
  }
}

/**
 * 关闭当前插件工作区。
 */
function closeWorkspace(): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

/**
 * 创建悬浮图片窗口，成功后隐藏主窗口并关闭插件工作区。
 */
async function pinImage(dataUrl: string): Promise<void> {
  try {
    const shown = await window.atoolbox.showFloatImage(dataUrl)
    // 悬浮窗口创建结果。
    if (!shown) {
      emit('status', '悬浮图片失败')
      return
    }
    await releaseWindow()
    void window.atoolbox.minimizeWindow()
    closeWorkspace()
  } catch (caught) {
    emit('status', caught instanceof Error ? caught.message : '悬浮图片失败')
  }
}

/**
 * 将图片文件读取为 Data URL 后创建悬浮窗口。
 */
function pinFile(file?: File | null): boolean {
  if (!file || !file.type.startsWith('image/')) return false
  const reader = new FileReader()
  // 图片文件读取器。
  reader.onload = () => {
    const dataUrl = String(reader.result || '')
    // 图片 Data URL。
    if (isImageDataUrl(dataUrl)) void pinImage(dataUrl)
  }
  reader.readAsDataURL(file)
  return true
}

/**
 * 处理面板打开期间粘贴的图片。
 */
function handlePaste(event: ClipboardEvent): void {
  const files = Array.from(event.clipboardData?.files || [])
  // 剪贴板文件列表。
  const file = files.find((item) => item.type.startsWith('image/'))
  // 第一张图片文件。
  if (file && pinFile(file)) event.preventDefault()
}

/**
 * 处理文件选择结果。
 */
function handleFileChange(event: Event): void {
  const target = event.target as HTMLInputElement
  // 文件选择框。
  pinFile(target.files?.[0])
  target.value = ''
}

/**
 * 打开系统图片选择器。
 */
function openFilePicker(): void {
  fileInput.value?.click()
}

/**
 * 标记图片进入拖放区。
 */
function handleDragEnter(event: DragEvent): void {
  event.preventDefault()
  dragDepth += 1
  isDragOver.value = true
}

/**
 * 允许拖放区接收图片文件。
 */
function handleDragOver(event: DragEvent): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

/**
 * 在真正离开拖放区时取消高亮。
 */
function handleDragLeave(event: DragEvent): void {
  event.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) isDragOver.value = false
}

/**
 * 接收拖入的第一张图片文件。
 */
function handleDrop(event: DragEvent): void {
  event.preventDefault()
  dragDepth = 0
  isDragOver.value = false
  const files = Array.from(event.dataTransfer?.files || [])
  // 本次拖入的文件列表。
  const file = files.find((item) => item.type.startsWith('image/'))
  // 第一张图片文件。
  if (!file) {
    emit('status', '只支持图片文件，换一张再试')
    return
  }
  pinFile(file)
}

/**
 * 阻止 Electron 将窗口导航到拖入的本地文件。
 */
function swallowWindowDrag(event: DragEvent): void {
  event.preventDefault()
}

watch(
  () => props.initialText,
  (value) => {
    if (isImageDataUrl(value)) void pinImage(value)
  }
)

onMounted(() => {
  if (seededImage.value) {
    void pinImage(props.initialText)
    return
  }
  void holdWindow()
  window.addEventListener('paste', handlePaste)
  window.addEventListener('dragover', swallowWindowDrag)
  window.addEventListener('drop', swallowWindowDrag)
})

onUnmounted(() => {
  void releaseWindow()
  window.removeEventListener('paste', handlePaste)
  window.removeEventListener('dragover', swallowWindowDrag)
  window.removeEventListener('drop', swallowWindowDrag)
})
</script>

<template>
  <div v-if="seededImage" class="float-image-placeholder" aria-hidden="true"></div>
  <div v-else class="float-image-plugin">
    <div
      class="float-image-drop-zone"
      :class="{ active: isDragOver }"
      @dragenter="handleDragEnter"
      @dragover="handleDragOver"
      @dragleave="handleDragLeave"
      @drop="handleDrop"
    >
      <span class="float-image-icon" aria-hidden="true"><ImageIcon :size="27" /></span>
      <h2>{{ isDragOver ? '松开即可悬浮这张图片' : '把图片拖到这里' }}</h2>
      <p>也可以按 Ctrl+V 粘贴，或从本地选择一张</p>
      <button type="button" @click="openFilePicker">选择图片</button>
      <input ref="fileInput" type="file" accept="image/*" hidden @change="handleFileChange" />
    </div>
    <footer>
      <p>面板打开期间窗口保持可见</p>
      <div class="float-image-hints">
        <span v-for="hint in pinHints" :key="hint">{{ hint }}</span>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.float-image-plugin {
  display: flex;
  flex-direction: column;
  gap: 14px;
  height: 100%;
  min-height: 0;
  padding: 4px;
}

.float-image-drop-zone {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 208px;
  padding: 28px 24px;
  color: var(--ps-on-surface, #141b2b);
  background: var(--ps-surface-low, #f7f8fd);
  border: 2px dashed var(--ps-outline-variant, #c8c5d3);
  border-radius: 8px;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.float-image-drop-zone.active {
  background: color-mix(in srgb, var(--ps-primary, #4f86ef) 8%, transparent);
  border-color: var(--ps-primary, #4f86ef);
}

.float-image-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  margin-bottom: 4px;
  color: var(--ps-on-primary-container, #1a146b);
  background: var(--ps-primary-container, #e8efff);
  border-radius: 8px;
}

.active .float-image-icon {
  color: var(--ps-on-primary, #ffffff);
  background: var(--ps-primary, #4f86ef);
}

.float-image-drop-zone h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.float-image-drop-zone p,
.float-image-plugin footer p {
  margin: 8px 0 0;
  color: var(--ps-on-surface-variant, #474651);
  font-size: 12px;
}

.float-image-drop-zone button {
  margin-top: 14px;
  padding: 8px 20px;
  color: var(--ps-on-primary, #ffffff);
  font-size: 13px;
  font-weight: 500;
  background: var(--ps-primary, #4f86ef);
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}

.float-image-plugin footer {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 10px;
  align-items: center;
  padding-bottom: 2px;
}

.float-image-hints {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: center;
}

.float-image-hints span {
  padding: 3px 9px;
  color: var(--ps-on-surface-variant, #474651);
  font-size: 11.5px;
  background: var(--ps-surface-container, #e9edff);
  border-radius: 6px;
}

.float-image-placeholder {
  min-height: 120px;
}
</style>
