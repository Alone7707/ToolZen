<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, shallowRef, watch } from 'vue'
import { clearRemotePluginCache, exposeVueRuntimeForPlugins, loadRemotePluginComponent } from '../../utils/remotePlugins'
import { createPluginApiContext, type PluginApiContext } from '../../utils/pluginApi'

const props = defineProps<{
  entryUrl: string
  pluginName?: string
  /** 插件编码（宿主 API 存储命名空间 / 事件标识）。 */
  pluginCode?: string
  /** 插件版本（作为远程模块缓存指纹）。 */
  version?: string
  config?: Record<string, string | number | boolean>
  /** 打开插件时带入的初始文本（剪贴板识别 / 搜索）。 */
  initialText?: string
  /** 打开插件时的进入动作（feature cmds 命中信息）。 */
  enterAction?: PluginEnterAction | null
  /** 宿主当前是否深色主题。 */
  dark?: boolean
  /** 是否运行在已分离的独立插件窗口中。 */
  detached?: boolean
}>()

const emit = defineEmits<{
  status: [message: string]
}>()
// 远程插件状态提示事件。

/** 将 Vue 运行时挂到 window，供远程 ESM 插件使用。 */
onMounted(() => {
  exposeVueRuntimeForPlugins()
})

/** 当前进入动作（缺省按纯打开处理）。 */
const resolvedEnterAction = computed<PluginEnterAction>(() => {
  if (props.enterAction) return props.enterAction
  const payload = String(props.initialText || '')
  // 兜底载荷。
  return { code: 'main', type: payload ? 'text' : 'open', payload }
})

/** 每个插件 code 一个宿主 API 上下文。 */
const apiContext = computed<PluginApiContext | null>(() => {
  const code = String(props.pluginCode || '').trim()
  // 插件编码。
  if (!code) return null
  return createPluginApiContext({
    pluginCode: code,
    pluginName: props.pluginName,
    getEnterAction: () => resolvedEnterAction.value,
    isDarkColors: () => Boolean(props.dark),
    closeCurrentPlugin: props.detached ? () => { void window.atoolbox.closePluginWindow() } : undefined
  })
})

/** 组件挂载或进入动作变化时向插件派发 onPluginEnter。 */
watch(
  () => [apiContext.value, resolvedEnterAction.value] as const,
  ([context, action], previous) => {
    const previousContext = previous?.[0]
    // 上一个 API 上下文。
    if (previousContext && previousContext !== context) previousContext.emitOut()
    context?.emitEnter(action)
  },
  { flush: 'post' }
)

onUnmounted(() => {
  apiContext.value?.emitOut()
})

const loadError = shallowRef('')
// 远程模块加载错误。
const reloadToken = shallowRef(0)
// 手动重试计数（触发异步组件重建）。

const AsyncRemotePlugin = computed(() => {
  const entryUrl = props.entryUrl?.trim()
  // 当前入口。
  if (!entryUrl) return null
  void reloadToken.value
  // 依赖重试计数，点击重试后重建异步组件。
  return defineAsyncComponent({
    loader: () => loadRemotePluginComponent(entryUrl, props.version).then((component) => {
      loadError.value = ''
      return component
    }),
    delay: 80,
    timeout: 20000,
    onError: (error, _retry, fail) => {
      const message = error instanceof Error ? error.message : String(error)
      // 远程插件加载失败提示。
      loadError.value = message
      emit('status', `加载失败：${message}`)
      fail()
    }
  })
})

/**
 * 清除缓存后重新加载远程插件。
 */
function retryLoad(): void {
  const entryUrl = props.entryUrl?.trim()
  // 当前入口。
  if (entryUrl) clearRemotePluginCache(entryUrl)
  loadError.value = ''
  reloadToken.value += 1
}

watch(
  () => [props.entryUrl, props.version],
  () => {
    loadError.value = ''
    if (!props.entryUrl?.trim()) emit('status', '未配置远程插件入口')
  },
  { immediate: true }
)
</script>

<template>
  <div class="remote-plugin-host">
    <div v-if="!entryUrl" class="remote-plugin-host-empty" aria-hidden="true"></div>
    <template v-else>
      <div v-if="loadError" class="remote-plugin-host-error">
        <button type="button" class="remote-plugin-host-retry" @click="retryLoad">重新加载插件</button>
      </div>
      <Suspense v-else>
        <component
          :is="AsyncRemotePlugin"
          v-if="AsyncRemotePlugin"
          :key="entryUrl + '@' + (version || '') + '#' + reloadToken"
          :config="config || {}"
          :initial-text="initialText || ''"
          :enter-action="resolvedEnterAction"
          :api="apiContext?.api || null"
        />
        <template #fallback>
          <p class="remote-plugin-host-loading">正在加载远程插件{{ pluginName ? `「${pluginName}」` : '' }}…</p>
        </template>
      </Suspense>
    </template>
  </div>
</template>
