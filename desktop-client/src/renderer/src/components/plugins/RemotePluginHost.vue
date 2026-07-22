<script setup lang="ts">
import * as Vue from 'vue'
import { computed, defineAsyncComponent, onMounted, shallowRef, watch } from 'vue'

const props = defineProps<{
  entryUrl: string
  pluginName?: string
  config?: Record<string, string | number | boolean>
  /** 打开插件时带入的初始文本（剪贴板识别 / 搜索）。 */
  initialText?: string
}>()

/** 将 Vue 运行时挂到 window，供远程 ESM 插件使用。 */
onMounted(() => {
  ;(window as Window & { Vue?: typeof Vue }).Vue = Vue
})

const loadError = shallowRef('')
// 远程模块加载错误。

/**
 * 从远程 ESM 入口加载 Vue 组件。
 */
async function loadRemoteComponent(entryUrl: string) {
  loadError.value = ''
  // 清空上一轮错误。
  const module = await import(/* @vite-ignore */ entryUrl)
  // 远程 ESM 模块。
  const component = module.default || module.Plugin || module
  // 默认导出组件。
  if (!component) throw new Error('远程插件未导出默认组件')
  return component
}

const AsyncRemotePlugin = computed(() => {
  const entryUrl = props.entryUrl?.trim()
  // 当前入口。
  if (!entryUrl) {
    return null
  }
  // 带时间戳避免开发期缓存旧版远程包。
  const cacheBustedUrl = entryUrl.includes('?') ? `${entryUrl}&_t=${Date.now()}` : `${entryUrl}?_t=${Date.now()}`
  return defineAsyncComponent({
    loader: () => loadRemoteComponent(cacheBustedUrl).catch((error) => {
      loadError.value = error instanceof Error ? error.message : String(error)
      throw error
    }),
    delay: 80,
    timeout: 20000,
    onError: (error, _retry, fail) => {
      loadError.value = error instanceof Error ? error.message : String(error)
      fail()
    }
  })
})

watch(
  () => props.entryUrl,
  () => {
    loadError.value = ''
  }
)
</script>

<template>
  <div class="remote-plugin-host">
    <p v-if="!entryUrl" class="remote-plugin-host-empty">未配置远程插件入口</p>
    <template v-else>
      <p v-if="loadError" class="remote-plugin-host-error">加载失败：{{ loadError }}</p>
      <Suspense v-else>
        <component
          :is="AsyncRemotePlugin"
          v-if="AsyncRemotePlugin"
          :config="config || {}"
          :initial-text="initialText || ''"
        />
        <template #fallback>
          <p class="remote-plugin-host-loading">正在加载远程插件{{ pluginName ? `「${pluginName}」` : '' }}…</p>
        </template>
      </Suspense>
    </template>
  </div>
</template>
