import type { ReleaseArch, ReleasePlatform } from './types'

/** 识别出的设备平台、架构与设备形态。 */
export type DetectedDevice = { platform: ReleasePlatform; arch: ReleaseArch; mobile: boolean }

/**
 * User-Agent Client Hints 的高熵字段。
 *
 * navigator.userAgentData 至今没进 TS 的标准库（只有 Chromium 系实现），所以在这里自己声明，
 * 而不是往全局 Window 上打补丁——只有这一个文件用得到。
 */
type UserAgentData = {
  getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; platform?: string }>
}

/**
 * 识别当前设备的平台与架构。
 *
 * **只能在浏览器里调用**。下载页在组件挂载后读取 navigator，首帧先展示「正在识别…」，
 * 避免在浏览器环境尚未准备好时访问设备信息。
 *
 * 架构判断有个绕不过去的坑：Windows / Linux 的 UA 里根本不含架构信息，而 Apple Silicon 的
 * Safari 会谎报成 Intel。所以优先要 Client Hints 的 architecture，拿不到才退回正则猜，
 * 猜不出按 x64——x64 是覆盖面最大的那个，猜错了用户还能自己切标签页。
 */
export async function detectDevice(): Promise<DetectedDevice> {
  const ua = navigator.userAgent.toLowerCase()
  // 用户代理字符串。
  const navPlatform = String(navigator.platform || '').toLowerCase()
  // 浏览器平台字段，已被标准标记为废弃，但仍是非 Chromium 浏览器唯一的来源。
  const agentData = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData
  // 可选的客户端提示接口。
  let hints: { architecture?: string; platform?: string } | null = null
  // 客户端提示结果。
  if (agentData?.getHighEntropyValues) {
    try {
      hints = await agentData.getHighEntropyValues(['architecture', 'platform'])
    } catch {
      // 权限策略可能拒绝高熵字段，拒了就走正则回退。
      hints = null
    }
  }
  const hintedPlatform = String(hints?.platform || '').toLowerCase()
  // 提示里的平台。
  const hintedArch = String(hints?.architecture || '').toLowerCase()
  // 提示里的架构。
  const mobile =
    /android|iphone|ipad|ipod|mobile/.test(ua) ||
    (navPlatform === 'macintel' && navigator.maxTouchPoints > 1)
  // 当前设备是否为不提供安装包的手机或平板。
  const platform: ReleasePlatform =
    /mac/.test(hintedPlatform) || /mac/.test(navPlatform) || /mac os/.test(ua)
      ? 'darwin'
      : /linux/.test(hintedPlatform) || /linux/.test(navPlatform) || /linux/.test(ua)
        ? 'linux'
        : 'win32'
  // 归一化平台。
  const arch: ReleaseArch =
    /arm|aarch64/.test(hintedArch) || /arm64|aarch64/.test(ua) || /arm/.test(navPlatform) ? 'arm64' : 'x64'
  // 归一化架构。
  return { platform, arch, mobile }
}
