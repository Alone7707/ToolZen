import type { ReleaseArch, ReleasePlatform } from './types'
import { ARCH_LABELS } from './format'

/** 一个平台在下载页上的全部展示信息。 */
export type PlatformDefinition = {
  key: ReleasePlatform
  name: string
  /** 系统版本要求。与桌面端 electron-builder 的实际最低支持版本对齐。 */
  requirement: string
  /** 安装包形态，用在还没有发布记录时的占位文案里。 */
  installer: string
}

/**
 * 支持的平台，顺序即下载页标签页的顺序。
 *
 * 与服务端 VALID_PLATFORMS 的三个值一一对应。服务端加平台时这里要跟着加，
 * 否则新平台的发布记录在官网上不可见——接口会返回，但页面没有对应标签页去展示。
 */
export const PLATFORMS: PlatformDefinition[] = [
  { key: 'win32', name: 'Windows', requirement: '系统要求：Windows 10 1809 及以上', installer: '.exe 安装程序' },
  { key: 'darwin', name: 'macOS', requirement: '系统要求：macOS 11 及以上', installer: '.dmg 安装程序' },
  { key: 'linux', name: 'Linux', requirement: '系统要求：Ubuntu 20.04 及以上', installer: '.AppImage 安装程序' }
]

/** 支持的架构，顺序即每个平台下版本行的顺序。 */
export const ARCHITECTURES: { key: ReleaseArch; name: string }[] = [
  { key: 'x64', name: ARCH_LABELS.x64 },
  { key: 'arm64', name: ARCH_LABELS.arm64 }
]

/** 按编码取平台定义。取不到时退回 Windows，保证下载页永远有内容可渲染。 */
export function findPlatform(key: string): PlatformDefinition {
  return PLATFORMS.find((item) => item.key === key) || PLATFORMS[0]
}
