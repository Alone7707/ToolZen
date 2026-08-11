import { ref } from 'vue'

/**
 * 全局状态提示。
 */
export function useStatusToast() {
  const statusMessage = ref('')
  // 顶部状态提示。
  let statusTimer: number | null = null
  // 当前提示的自动关闭定时器。

  /**
   * 设置短暂状态提示。
   */
  function setStatus(message: string, durationMs = 3000): void {
    if (statusTimer !== null) window.clearTimeout(statusTimer)
    statusMessage.value = message
    statusTimer = window.setTimeout(() => {
      statusMessage.value = ''
      statusTimer = null
    }, durationMs)
  }

  return {
    statusMessage,
    setStatus
  }
}
