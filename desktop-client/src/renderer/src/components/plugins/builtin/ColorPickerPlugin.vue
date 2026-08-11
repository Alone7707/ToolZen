<script setup lang="ts">
import { onMounted } from 'vue'

type EyeDropperResult = { sRGBHex: string }
type EyeDropperConstructor = new () => { open: () => Promise<EyeDropperResult> }

const emit = defineEmits<{
  status: [message: string]
}>()
// 取色器状态提示事件。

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
 * 将取色结果复制到系统剪贴板。
 */
async function copyHex(hex: string): Promise<void> {
  await window.atoolbox.copyClipboard(hex)
}

/**
 * 隐藏主窗口并执行全屏取色，成功后复制结果并发送系统通知。
 */
async function pickAndCopy(): Promise<void> {
  const hostWindow = window as Window & { EyeDropper?: EyeDropperConstructor }
  // 带 EyeDropper 能力的宿主窗口。
  if (typeof hostWindow.EyeDropper !== 'function') {
    emit('status', '当前环境不支持屏幕取色（需要 Chromium EyeDropper）')
    return
  }
  void window.atoolbox.minimizeWindow()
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
  <div class="builtin-plugin-placeholder" aria-hidden="true"></div>
</template>

<style scoped>
.builtin-plugin-placeholder {
  min-height: 120px;
}
</style>
