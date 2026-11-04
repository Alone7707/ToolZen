import * as Vue from 'vue'
import type { Component } from 'vue'

/**
 * 远程插件加载工具：
 * - 把 Vue 运行时挂到 window.Vue（三方插件规格 v2 约定，插件不打包 Vue）
 * - 按 entryUrl + version 缓存已加载模块，同版本只加载一次
 * - 校验远程模块导出形态，给出可读错误
 */

/** 已加载远程组件缓存：cacheKey → 组件 Promise。 */
const remoteComponentCache = new Map<string, Promise<Component>>()

/**
 * 把 Vue 运行时暴露给远程 ESM 插件（幂等）。
 */
export function exposeVueRuntimeForPlugins(): void {
  const host = window as Window & { Vue?: typeof Vue }
  // 宿主 window。
  if (!host.Vue) host.Vue = Vue
}

/**
 * 构造实际加载的入口 URL：
 * - 附加 v=<version> 作为缓存指纹（发布版本内容不可变，可长缓存）
 * - 开发模式附加时间戳，避免调试期命中旧包
 */
export function buildRemoteEntryUrl(entryUrl: string, version?: string): string {
  const url = new URL(entryUrl)
  // 入口 URL 对象。
  if (version) url.searchParams.set('v', version)
  if (import.meta.env.DEV) url.searchParams.set('_t', String(Date.now()))
  return url.toString()
}

/**
 * 加载远程 ESM 插件组件（default 或具名 Plugin 导出）。
 */
async function importRemoteComponent(resolvedUrl: string): Promise<Component> {
  exposeVueRuntimeForPlugins()
  const module = await import(/* @vite-ignore */ resolvedUrl)
  // 远程 ESM 模块。
  const component = module.default || module.Plugin
  // 约定导出的组件。
  if (!component || (typeof component !== 'object' && typeof component !== 'function')) {
    throw new Error('远程插件未按规范导出组件（需 export default 或 export { Plugin }）')
  }
  return component as Component
}

/**
 * 加载并缓存远程插件组件；同 entryUrl + version 复用同一 Promise。
 * 加载失败会移除缓存，允许重试。
 */
export function loadRemotePluginComponent(entryUrl: string, version?: string): Promise<Component> {
  const trimmed = String(entryUrl || '').trim()
  // 规范化入口。
  if (!/^(?:https?|toolzen-plugin):\/\//i.test(trimmed)) {
    return Promise.reject(new Error('插件入口须为本地安装地址或 http(s) 地址'))
  }
  const cacheKey = `${trimmed}@${version || ''}`
  // 缓存键。
  const cached = remoteComponentCache.get(cacheKey)
  // 已有加载 Promise。
  if (cached) return cached
  const pending = importRemoteComponent(buildRemoteEntryUrl(trimmed, version)).catch((error) => {
    remoteComponentCache.delete(cacheKey)
    throw error
  })
  // 本次加载 Promise。
  remoteComponentCache.set(cacheKey, pending)
  return pending
}

/**
 * 清空远程组件缓存（entryUrl 省略时全清），用于强制重新加载。
 */
export function clearRemotePluginCache(entryUrl?: string): void {
  if (!entryUrl) {
    remoteComponentCache.clear()
    return
  }
  for (const key of Array.from(remoteComponentCache.keys())) {
    if (key.startsWith(`${entryUrl}@`)) remoteComponentCache.delete(key)
  }
}
