<script setup lang="ts">
/**
 * 主窗体给所有插件提供的标题栏。
 *
 * 主窗体一进插件页就把搜索页那条 .titlebar 整条撤掉，窗口上原本什么都不剩：官方插件各自在
 * 模板里手搓一条浮岛工具栏（4 份重复），三方插件连一处能拖窗口的地方都没有。这条顶栏就是
 * 那个缺口的统一答案——图标 / 插件名 / 当前功能副标题 / 返回启动器 / 拖动 / 双击分离全归宿主，
 * 插件只管画自己那块内容，最多用 api.setSubtitle 与 api.setDetachPayload 往这里塞两样东西。
 *
 * 拖动为什么不写 -webkit-app-region: drag：拖动区在 Windows 上被系统当成原生标题栏，按下之后
 * 鼠标消息不再进 DOM，同一片区域上的双击分离会安静地失灵。所以这里改用自绘拖动面
 * （composables/useWindowDragSurface.ts）自己接 pointer 事件，两个手势才能共用整条带子；
 * 类名上显式声明 no-drag，免得将来谁在祖先上加一句 drag 把它又交回给系统。
 *
 * 独立窗口里不出现这条顶栏：那边已经有一条外壳标题栏（PluginWindowApp.vue），功能名由窗口标题带着。
 */
import { ArrowLeft } from 'lucide-vue-next'
import { useWindowDragSurface } from '../../composables/useWindowDragSurface'

const props = withDefaults(defineProps<{
  /** 插件图标地址（由宿主按安装记录解析）。 */
  icon?: string
  /** 插件名。 */
  title: string
  /** 当前安装的插件版本；未提供时不显示。 */
  version?: string
  /** 当前功能名，跟在插件名后面用「·」隔开；空串就不显示。 */
  subtitle?: string
  /** 当前插件支不支持分离；不支持时双击不做事，提示语也不提分离。 */
  canDetach?: boolean
}>(), {
  icon: '',
  version: '',
  subtitle: '',
  canDetach: false
})
// 标题栏显示信息与分离能力参数。

const emit = defineEmits<{
  (event: 'back'): void
  (event: 'detach'): void
}>()

const { handlers: windowDrag, dragging: windowDragging } = useWindowDragSurface()
// 顶栏自绘拖动面：按住空白处拖动主窗体。

/** 双击顶栏分离成独立窗口；不支持分离的插件按住仍能拖，只是双击不做事。 */
function handleDoubleClick(): void {
  if (!props.canDetach) return
  emit('detach')
}
</script>

<template>
  <header
    class="plugin-frame-bar plugin-tool-drag-surface"
    :class="{ 'is-window-dragging': windowDragging }"
    :title="canDetach ? '按住可拖动窗口，双击分离为独立窗口' : '按住可拖动窗口'"
    v-on="windowDrag"
    @dblclick="handleDoubleClick"
  >
    <div class="plugin-frame-identity">
      <img v-if="icon" class="plugin-frame-icon" :src="icon" alt="" draggable="false" decoding="async" />
      <strong class="plugin-frame-title">{{ title }}</strong>
      <span v-if="version" class="plugin-frame-version" :title="'插件版本 ' + version">v{{ version }}</span>
      <template v-if="subtitle">
        <span class="plugin-frame-dot" aria-hidden="true">·</span>
        <span class="plugin-frame-subtitle">{{ subtitle }}</span>
      </template>
    </div>
    <div class="plugin-frame-actions">
      <!-- 只留箭头：文字在这么窄的一条顶栏里占位明显，图标本身已经足够表意。
           无障碍标签补上，读屏与悬停都还能知道这是「返回」。 -->
      <button type="button" class="plugin-tool-return" title="返回启动器" aria-label="返回启动器" @click="emit('back')">
        <ArrowLeft :size="15" :stroke-width="2.2" />
      </button>
    </div>
  </header>
</template>
