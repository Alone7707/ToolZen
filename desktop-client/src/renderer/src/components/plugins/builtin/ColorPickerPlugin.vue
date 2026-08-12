<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ArrowLeft, Pipette } from 'lucide-vue-next'

type EyeDropperResult = { sRGBHex: string }
type EyeDropperConstructor = new () => { open: () => Promise<EyeDropperResult> }

const props = withDefaults(defineProps<{ detached?: boolean }>(), { detached: false })
// 当前取色器所在的窗口形态。
const emit = defineEmits<{
  close: []
  status: [message: string]
}>()
// 取色器关闭与状态提示事件。
const pickerUnavailable = ref(false)
// 当前运行环境是否缺少屏幕取色能力。

/**
 * 规范化取色结果为六位大写 HEX。
 */
function normalizeHex(value: string): string {
  const raw = String(value || '').trim()
  // 原始颜色值。
  if (!raw) return ''
  const withHash = raw.startsWith('#') ? raw : `#${raw}`
  // 带井号的颜色值。
  const body = withHash.slice(1)
  // HEX 主体。
  if (/^[0-9a-fA-F]{3}$/.test(body)) {
    return `#${body.split('').map((character) => character + character).join('').toUpperCase()}`
  }
  return /^[0-9a-fA-F]{6}$/.test(body) ? `#${body.toUpperCase()}` : ''
}

/**
 * 关闭当前插件工作区。
 */
function closeWorkspace(): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

/**
 * 请求关闭当前取色器视图。
 */
function requestClose(): void {
  emit('close')
}

/**
 * 将取色结果复制到系统剪贴板。
 */
async function copyHex(hex: string): Promise<void> {
  await window.atoolbox.copyClipboard(hex)
}

/**
 * 执行全屏取色，成功后复制结果并发送系统通知。
 */
async function pickAndCopy(): Promise<void> {
  const hostWindow = window as Window & { EyeDropper?: EyeDropperConstructor }
  // 带 EyeDropper 能力的宿主窗口。
  if (typeof hostWindow.EyeDropper !== 'function') {
    pickerUnavailable.value = true
    emit('status', '当前环境不支持屏幕取色（需要 Chromium EyeDropper）')
    return
  }
  try {
    const result = await new hostWindow.EyeDropper().open()
    // 取色结果。
    const hex = normalizeHex(result.sRGBHex)
    // 规范化 HEX。
    if (hex) {
      await copyHex(hex)
      void window.atoolbox.showNotification({ title: '取色器', body: `已复制 ${hex} 到剪贴板` })
    }
  } catch {
    // 用户取消时直接关闭工作区。
  }
  closeWorkspace()
}

onMounted(() => {
  void pickAndCopy()
})
</script>

<template>
  <div class="plugin-tool-workspace color-picker-workspace">
    <header class="plugin-tool-header">
      <div class="plugin-tool-tabs" aria-label="取色器">
        <span class="plugin-tool-tab plugin-tool-tab-active">
          <span class="plugin-tool-tab-icon" aria-hidden="true"><Pipette :size="15" :stroke-width="2.2" /></span>
          取色器
        </span>
        <span class="plugin-tool-tab plugin-tool-tab-muted">屏幕取色</span>
      </div>
      <button type="button" class="plugin-tool-return" @click="requestClose">
        <ArrowLeft :size="15" :stroke-width="2.2" />
        {{ props.detached ? '关闭窗口' : '返回启动器' }}
      </button>
    </header>
    <section class="plugin-code-card color-picker-launch-state" role="status">
      <span class="color-picker-launch-icon" aria-hidden="true"><Pipette :size="24" /></span>
      <strong>{{ pickerUnavailable ? '无法启动屏幕取色' : '正在启动屏幕取色…' }}</strong>
    </section>
  </div>
</template>
