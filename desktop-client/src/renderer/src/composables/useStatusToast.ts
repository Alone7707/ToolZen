import { ref } from 'vue'

/**
 * 全局状态提示。
 */
export function useStatusToast() {
  const statusMessage = ref('')
  // 顶部状态提示。

  /**
   * 设置短暂状态提示。
   */
  function setStatus(message: string, durationMs = 3000): void {
    statusMessage.value = message
    window.setTimeout(() => {
      if (statusMessage.value === message) statusMessage.value = ''
    }, durationMs)
  }

  return {
    statusMessage,
    setStatus
  }
}
