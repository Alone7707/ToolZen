<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, shallowRef, watch } from 'vue'
// shallowRef 是给异步组件定义用的：组件定义本身是复杂对象，不需要（也不该）被深度代理。
import { clearRemotePluginCache, exposeVueRuntimeForPlugins, loadRemotePluginComponent } from '../../utils/remotePlugins'
import { createPluginApiContext, evaluatePluginCompatibility, HOST_API_LEVEL, type PluginApiContext } from '../../utils/pluginApi'
import { armPendingHandoff } from '../../utils/streamHandoff'

const props = defineProps<{
  entryUrl: string
  pluginName?: string
  /** 插件编码（宿主 API 存储命名空间 / 事件标识）。 */
  pluginCode?: string
  /** 插件版本（作为远程模块缓存指纹）。 */
  version?: string
  /** 插件运行类型。 */
  pluginType?: 'builtin' | 'local' | 'remote'
  config?: Record<string, string | number | boolean>
  /** 插件声明的宿主权限。 */
  permissions?: string[]
  /** 插件要求的宿主 API 级别下限；不传表示不挑宿主。 */
  minApiLevel?: number
  /** 插件硬依赖的宿主能力；当前客户端缺任一项就拒绝加载并提示升级。 */
  requires?: string[]
  /** 插件声明的可选能力；缺失不拦截，仅供宿主提示。 */
  optional?: string[]
  /** 打开插件时带入的初始文本（剪贴板识别 / 搜索）。 */
  initialText?: string
  /** 打开插件时的进入动作（feature cmds 命中信息）。 */
  enterAction?: PluginEnterAction | null
  /**
   * 预挂载模式：只让插件代码跑起来并注册回调（onMainPush / onPluginReady），
   * 不派发 onPluginEnter、不渲染界面。
   *
   * 搜索框要在用户打字时同步拿到插件推的结果，这就要求插件**已经在运行**；
   * 但「挂载即进入」的旧语义会让插件收到 onPluginEnter、开始渲染完整界面——那正是预挂载要避免的。
   */
  preload?: boolean
  /** 宿主当前是否深色主题。 */
  dark?: boolean
  /** 是否运行在已分离的独立插件窗口中。 */
  detached?: boolean
  /**
   * 本实例所在的窗口形态；缺省时按 detached 推断。
   *
   * 置顶悬浮窗必须显式传 'float'：插件靠 `getWindowType()` 认出自己那一侧，
   * 只渲染控制条而不是完整界面。
   */
  windowType?: 'main' | 'detach' | 'float'
  /**
   * 分离时交接过来的那条流（只有独立窗口的窗口上下文里才有）。
   *
   * 武装之后，插件在挂载时若重新发起同一条请求，宿主会把它挂回主进程那条流（从头重放 + 继续推），
   * 而不是再向服务商发一次；插件侧不必改任何代码就能接着出内容。
   */
  handoff?: PluginStreamHandoff | null
}>()

const emit = defineEmits<{
  status: [message: string, durationMs?: number]
  subtitle: [text: string]
  /** 插件的会话重置持有发生了变化（申请或释放）。 */
  'session-hold-change': []
  ready: []
  /**
   * 远程模块加载失败，附上原始错误文案。
   *
   * 宿主用它做「旧版本入口被服务端清理掉」的兜底：本地记录的 entry 指向的版本文件
   * 可能已经不在了（服务端只保留最近几版），这时报给用户一句 Failed to fetch 没有意义——
   * 该做的是去商店问一下最新版入口，自动切过去重试。
   */
  'load-failed': [message: string]
  /**
   * 插件代码真的跑起来了（preload 与正常进入都会发）。
   *
   * 与 ready 的分工：ready 是给「过场遮罩」用的，成功 / 失败 / 无入口都发，表示遮罩可以撤了；
   * plugin-ready 只表示**插件代码已加载并挂载**，宿主据此给插件派发 onPluginReady。
   * 没有入口 / 不兼容这两条分支插件代码压根没跑，但宿主也得收到这个事件——
   * 否则预挂载列表里会永远挂着一个等不到就绪的插件。
   */
  'plugin-ready': []
}>()
// 远程插件状态提示、顶栏副标题，以及「模块已出结果」事件。
// ready 是给宿主那层过场遮罩用的：成功、失败、压根没有入口都算出了结果，遮罩到这里该撤了，
// 只报成功的话一次加载失败就能把遮罩永久卡在屏幕上（错误提示还被它盖着，用户连重试都点不到）。

/** 将 Vue 运行时挂到 window，供远程 ESM 插件使用。 */
onMounted(() => {
  exposeVueRuntimeForPlugins()
  // 分离过来的窗口：把交接描述武装起来。插件挂载时若重新发起同一条请求，
  // hostNetworkFetch 会认领它、挂回主进程那条流，而不是再向服务商发第二次。
  if (props.handoff) armPendingHandoff(props.handoff)
})

/** 当前进入动作（缺省按纯打开处理）。 */
const resolvedEnterAction = computed<PluginEnterAction>(() => {
  if (props.enterAction) return props.enterAction
  const payload = String(props.initialText || '')
  // 兜底载荷。
  return { code: 'main', type: payload ? 'text' : 'open', payload }
})

/**
 * 兼容性判定：这台客户端够不够跑这个插件。
 *
 * 这是唯一能救「停留在旧版本的用户」的闸门——服务端的商店过滤管不到已装插件的打开动作，
 * 只有加载前在这里拦一道，旧用户看到的才是「请升级客户端」而不是加载到一半的 TypeError。
 *
 * 判定走 pluginApi 里的纯函数，与烟测同一份实现，避免提示页和实际加载两套口径。
 */
const compatibility = computed(() => evaluatePluginCompatibility(
  { minApiLevel: props.minApiLevel, requires: props.requires, optional: props.optional },
  HOST_API_LEVEL
))

/** 缺失的可选能力：不拦加载，但值得让插件作者和用户知道「这项降级了」。 */
const missingOptionalHint = computed(() => {
  const missing = compatibility.value.missingOptional
  // 本机缺的可选能力。
  if (!missing.length) return ''
  return `此插件有 ${missing.length} 项可选功能在当前客户端不可用`
})

/** 唤出客户端更新入口。 */
function openClientUpdate(): void {
  void window.toolzen?.openAccountWindow?.('settings')
}

/** 每个插件 code 一个宿主 API 上下文。 */
const apiContext = computed<PluginApiContext | null>(() => {
  const code = String(props.pluginCode || '').trim()
  // 插件编码。
  if (!code) return null
  return createPluginApiContext({
    pluginCode: code,
    pluginName: props.pluginName,
    pluginVersion: props.version,
    pluginType: props.pluginType,
    // 窗口形态：悬浮窗显式给 'float'，独立窗口按 detached 推断，其余是主窗体。
    windowType: props.windowType || (props.detached ? 'detach' : 'main'),
    pluginConfig: props.config,
    permissions: props.permissions,
    getEnterAction: () => resolvedEnterAction.value,
    isDarkColors: () => Boolean(props.dark),
    getPlatform: () => window.toolzen?.getPlatform?.() || navigator.platform,
    isDev: props.pluginType === 'local',
    closeCurrentPlugin: props.detached ? () => { void window.toolzen.closePluginWindow() } : undefined,
    // 插件写的副标题要落到主窗体那条顶栏上；独立窗口里没人接这个事件，自然是空操作。
    onSubtitleChange: (text) => emit('subtitle', text),
    // 插件 Toast 复用宿主当前窗口的全局状态提示。
    onToast: (message, durationMs) => emit('status', message, durationMs),
    // 插件申请 / 释放会话持有：宿主据此取消或重排隐藏后的重置计时。
    onSessionHoldChange: () => emit('session-hold-change')
  })
})

/**
 * 把「分离」透给宿主顶栏。
 *
 * 顶栏的双击落在宿主身上，但带走什么由插件说：注册过 api.setDetachPayload 就用它给的载荷，
 * 没注册就按 detachWindow 的老规矩落回本次进入动作的默认值——三方插件不写一行代码也能被分离。
 */
defineExpose({
  requestDetach: (): void => {
    const context = apiContext.value
    // 当前插件的 API 上下文。
    if (!context) return
    void context.api.detachWindow(context.getDetachPayload() ?? undefined)
  }
})

/** 组件挂载或进入动作变化时向插件派发 onPluginEnter。 */
watch(
  () => [apiContext.value, resolvedEnterAction.value] as const,
  ([context, action], previous) => {
    const previousContext = previous?.[0]
    // 上一个 API 上下文。
    if (previousContext && previousContext !== context) {
      previousContext.emitOut()
      // 换插件了：上一个插件写的副标题不能留在顶栏上。
      emit('subtitle', '')
    }
    /*
     * 预挂载只让插件代码跑起来，不进入：onPluginEnter 一触发插件就会开始渲染完整界面，
     * 而这正是预挂载要避免的。上一步的 emitOut 照常做——上一个插件的回调得清干净。
     */
    if (props.preload) return
    context?.emitEnter(action)
  },
  { flush: 'post' }
)

/** 宿主最终主题变化时向插件派发明暗主题。 */
watch(
  () => Boolean(props.dark),
  (dark) => apiContext.value?.emitTheme(dark ? 'dark' : 'light'),
  { flush: 'post', immediate: true }
)

onUnmounted(() => {
  apiContext.value?.emitOut()
  emit('subtitle', '')
})

const loadError = shallowRef('')
// 远程模块加载错误。
const reloadToken = shallowRef(0)
// 手动重试计数（触发异步组件重建）。

/**
 * 异步组件定义缓存：`entry@version#reloadToken` → defineAsyncComponent 的产物。
 *
 * 为什么必须有这个缓存：`defineAsyncComponent()` **每次调用都返回一个全新的组件定义对象**，
 * 而模板里 `:is` 是拿这个对象当组件类型用的——对象一变，Vue 就认为「换了个组件」，
 * 把旧插件整个卸载、把新的挂载一遍。
 *
 * 而本组件的 props（`requires` / `optional` / `config` 这些数组与对象）在宿主刷新插件表时
 * 会换成新引用（`plugins.value = data.plugins` 是整表替换），`compatibility` 这个 computed
 * 因此重算并产出新对象，任何依赖它的 computed 都会跟着重算。于是只要插件定义写在 computed 里，
 * 插件就会被**反复重建**：实测零交互静置 8 秒被重建 3 次。
 *
 * 后果不是性能问题，而是功能坏掉：重建会把插件组件里的 `ref` 全部清回初始值，
 * 用户点出来的界面（向导进行到第二步、正在跑的传输）会在下一次重建时凭空消失，
 * 表现出来就是「插件界面点哪个都没反应」。这是本文件曾经的真实缺陷。
 *
 * 所以这里按 key 缓存：只有入口 / 版本 / 重试计数**真的变了**才换新定义。
 */
const asyncComponentCache = new Map<string, ReturnType<typeof defineAsyncComponent>>()

/** 当前挂到模板上的异步组件定义。 */
const AsyncRemotePlugin = shallowRef<ReturnType<typeof defineAsyncComponent> | null>(null)

/**
 * 重建异步组件定义。
 *
 * 用 `watch` 而不是 `computed`：watch 的数组源逐项按 `Object.is` 比较，
 * props 换新引用但**值没变**时不会触发回调，异步组件的身份因此保持稳定。
 * computed 没有这层保护——依赖一重算就换新对象，正是上面说的那个坑。
 */
watch(
  () => [props.entryUrl, props.version, reloadToken.value, compatibility.value.ok] as const,
  ([rawEntry, version, token, compatible]) => {
    const entryUrl = String(rawEntry || '').trim()
    // 没有入口，或当前客户端跑不动这个插件：都不去碰网络。
    // 加载一个注定跑不动的模块只会把它炸在插件代码里，报出来的错还跟真正原因（客户端太旧）毫无关系。
    if (!entryUrl || !compatible) {
      AsyncRemotePlugin.value = null
      return
    }
    const key = `${entryUrl}@${version || ''}#${token}`
    const cached = asyncComponentCache.get(key)
    if (cached) {
      AsyncRemotePlugin.value = cached
      return
    }
    const created = defineAsyncComponent({
      loader: () => loadRemotePluginComponent(entryUrl, version).then((component) => {
        loadError.value = ''
        emit('ready')
        // 模块已解析：插件代码跑起来了（loader 只是把模块拿到手，setup() 还没跑），
        // 告诉宿主这个插件会就绪——预挂载列表据此把它从「等待中」摘掉。
        emit('plugin-ready')
        /*
         * 就绪信号要等一次 nextTick：loader resolve 时插件组件的 setup() 还没跑
         * （Vue 是在 Suspense 解析后的这次渲染里才执行 setup），此刻 emitReady 太早，
         * 插件那会儿还没注册回调。
         *
         * 不过顺序两边都兜得住——onPluginReady 是「注册时若已就绪就立刻触发」的握手
         * （照 onThemeChange 的既有做法），所以早一点晚一点都不会漏事件；
         * nextTick 只是让「插件刚挂载就能拿到就绪」这条常见路径更及时。
         */
        void nextTick(() => apiContext.value?.emitReady())
        return component
      }),
      delay: 80,
      timeout: 20000,
      onError: (error, _retry, fail) => {
        const message = error instanceof Error ? error.message : String(error)
        // 远程插件加载失败提示。
        loadError.value = message
        emit('status', `加载失败：${message}`)
        // 通知宿主：宿主可能知道这个插件的更新入口，能自动切过去重试。
        emit('load-failed', message)
        emit('ready')
        fail()
      }
    })
    /*
     * 只留当前这一份：换插件 / 换版本后旧定义不会再被用到，
     * 留着既占内存，也会让「同一个 entry 的不同版本」在缓存里悄悄堆积。
     */
    asyncComponentCache.clear()
    asyncComponentCache.set(key, created)
    AsyncRemotePlugin.value = created
  },
  { immediate: true }
)

/**
 * 清除缓存后重新加载远程插件。
 */
function retryLoad(): void {
  const entryUrl = props.entryUrl?.trim()
  // 当前入口。
  if (entryUrl) clearRemotePluginCache(entryUrl)
  loadError.value = ''
  reloadToken.value += 1
  // 组件重建后插件会重新调 setSubtitle，先把旧的清掉。
  emit('subtitle', '')
}

watch(
  () => [props.entryUrl, props.version, compatibility.value.ok],
  () => {
    loadError.value = ''
    emit('subtitle', '')
    // 没有入口就没有要等的东西，直接告诉宿主别再盖着了。
    if (!props.entryUrl?.trim()) {
      emit('status', '未配置远程插件入口')
      emit('ready')
      // 没有入口插件代码不会跑：也得告诉宿主「这个插件不会就绪了」，
      // 否则预挂载列表里会永远挂着它、等一个永远不来的 onPluginReady。
      emit('plugin-ready')
      return
    }
    // 不兼容时不会有模块去发 ready（上面根本没加载），遮罩得由这里撤掉——
    // 否则旧版本用户看到的是一片盖着屏幕的过场，连提示页都点不到。
    if (!compatibility.value.ok) {
      emit('status', compatibility.value.reason)
      emit('ready')
      // 同上：不兼容的插件代码没跑起来，预挂载方不该再等它。
      emit('plugin-ready')
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="remote-plugin-host">
    <div v-if="!preload && !entryUrl" class="remote-plugin-host-empty" aria-hidden="true"></div>
    <!--
      版本闸占位页：老客户端打开「要求更高宿主能力」的插件时看到的就是它。
      用可解释的文案 + 一个更新入口替代白屏，用户知道发生了什么、下一步该做什么。
    -->
    <div v-else-if="!preload && !compatibility.ok" class="remote-plugin-host-incompatible">
      <p class="remote-plugin-host-incompatible-title">
        需要更新客户端才能使用{{ pluginName ? `「${pluginName}」` : '此插件' }}
      </p>
      <p class="remote-plugin-host-incompatible-reason">{{ compatibility.reason }}</p>
      <p class="remote-plugin-host-incompatible-hint">
        更新 ToolZen 后即可使用；插件本身无需重新安装。
      </p>
      <button type="button" class="remote-plugin-host-update" @click="openClientUpdate">前往更新</button>
    </div>
    <template v-else>
      <!--
        预挂载：把插件组件挂起来让插件代码跑起来，但界面一律不显示。

        关键点——这里必须**照常渲染** <component>（外层用 display:none 藏掉），
        不能因为「反正不显示」就整个不渲染：defineAsyncComponent 的 loader
        只有组件真正被渲染时才会执行，不渲染插件代码就永远不会加载，
        onMainPush / onPluginReady 也就永远注册不上，预挂载等于白挂。

        不放 Suspense 的 #fallback、不放降级 / 错误提示：预挂载本来就什么都不显示，
        宿主也不该在这里看到「正在加载…」这类给用户看的东西。
      -->
      <div v-if="preload" class="remote-plugin-host-preload" aria-hidden="true">
        <Suspense>
          <component
            :is="AsyncRemotePlugin"
            v-if="AsyncRemotePlugin"
            :key="entryUrl + '@' + (version || '') + '#' + reloadToken"
            :config="config || {}"
            :initial-text="initialText || ''"
            :enter-action="resolvedEnterAction"
            :api="apiContext?.api || null"
          />
        </Suspense>
      </div>
      <!--
        降级提示：插件声明了 optional 而本机没有时，插件照常加载，
        但用户该知道「有些功能在这儿用不了」——否则他只会以为插件坏了。

        位置必须在 Suspense **之外**：Suspense 在异步组件解析完成前只渲染 #fallback，
        放进去的话这条提示要等插件加载完才出现，而插件加载失败时它永远不出现——
        恰恰是最需要解释「为什么用不了」的时候看不到。
      -->
      <p v-if="missingOptionalHint" class="remote-plugin-host-degraded">{{ missingOptionalHint }}</p>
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
