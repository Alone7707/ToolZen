/**
 * Electron 渲染层的全屏取色 EyeDropper 替身。
 * Electron 未实现 Chromium 的系统级 EyeDropper（原生实现只能取本窗口内部像素），
 * 这里把 window.EyeDropper 替换为主进程 desktopCapturer 抓屏 + 覆盖窗取色的实现，
 * 插件继续按标准 EyeDropper API 调用即可取到全屏任意位置的颜色。
 */
export function installScreenEyeDropper(): void {
  if (!navigator.userAgent.includes('Electron')) return
  const api = window.atoolbox
  // 桌面端 IPC 接口。
  if (typeof api?.pickScreenColor !== 'function') return
  class ScreenEyeDropper {
    async open(): Promise<{ sRGBHex: string }> {
      const result = await api.pickScreenColor()
      // 主进程取色结果（null 表示取消）。
      if (!result?.sRGBHex) throw new DOMException('取色已取消', 'AbortError')
      return { sRGBHex: result.sRGBHex }
    }
  }
  window.EyeDropper = ScreenEyeDropper as unknown as EyeDropperConstructor
}
