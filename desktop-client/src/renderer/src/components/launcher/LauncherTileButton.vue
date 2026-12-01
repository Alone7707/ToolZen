<script setup lang="ts">
import { computed } from 'vue'
import { AppWindow, CornerDownLeft, Globe, History, Puzzle } from 'lucide-vue-next'
import type { LauncherLayout, LauncherTile, SearchResult } from '../../types/ui'
import { getLauncherTone } from '../../utils/launcher'
import { handlePluginIconError } from '../../utils/pluginIcon'

const props = defineProps<{
  tile?: LauncherTile
  result?: SearchResult
  index?: number
  selected?: boolean
  /** 折叠后被裁掉的卡片仍参与布局，但不接受焦点或点击。 */
  inert?: boolean
  variant?: 'launcher' | 'result'
  layout?: LauncherLayout
  /** 是否参与拖拽排序；只有已固定网格会传，最近使用与搜索结果不传。 */
  sortable?: boolean
  /** 这张卡片正在被拖拽：本体留在原地并虚化，落点由插入条标出。 */
  dragging?: boolean
  /** 落点在这张卡片的哪一侧；null 表示当前没有落点。 */
  dropEdge?: 'before' | 'after' | null
}>()

const emit = defineEmits<{
  click: []
  contextmenu: [event: MouseEvent]
  'drag-start': [event: DragEvent]
  'drag-end': []
}>()

const title = computed(() => props.tile?.title || props.result?.title || '')
const iconUrl = computed(() => props.tile?.iconUrl || props.result?.icon)
const itemKey = computed(() => props.tile?.itemKey || props.result?.itemKey || '')
const tone = computed(() => props.tile?.tone || getLauncherTone(props.index || 0))
const itemType = computed(() => props.tile?.itemType || props.result?.itemType)
// 启动项来源，决定未提供原图时展示哪种图标。
// 图标加载失败时要拿它去商店补真 logo，所以这里得知道归属哪个插件。
// 先读显式字段，再退回 itemKey（'plugin:<code>' / 'plugin:<code>#<feature>'）——
// 搜索结果那条路构造时只写了 itemKey，没有 pluginCode。
const pluginCode = computed(() => {
  const direct = props.tile?.pluginCode || props.result?.pluginCode
  if (direct) return String(direct).trim()
  const key = itemKey.value
  return key.startsWith('plugin:') ? key.slice('plugin:'.length).split('#')[0] : ''
})
const listDetail = computed(() => {
  if (props.layout !== 'list') return ''
  const detail = (props.tile?.applicationPath || props.result?.applicationPath || props.tile?.description || props.result?.description || '').trim()
  // 右侧要显示的文本。
  return detail === title.value.trim() ? '' : detail
})
// 列表排布右侧的补充信息，只在列表排布下取值（网格排布的瓦片一个字都不多渲染）。
// 本机应用取可执行文件路径：buildApplicationContextBase 与 addRecentLauncher 存的
// description 本来就是同一个 item.path，这里先读 applicationPath 是为了老记录——
// 描述字段被别的东西占了时，路径仍然是路径。插件/历史/网址没有路径，退回各自的描述，
// 免得右半边整片空着（列表排布下一行只有左侧一个标题，右边空得最扎眼）。
// 与标题一模一样时干脆不显示：插件的 description 偶尔就是它自己的名字（这类记录
// 一行里会出现两个「编码助手」），左右各写一遍比空着更难看。
const tooltip = computed(() => {
  const base = listDetail.value ? title.value + '\n' + listDetail.value : title.value
  // 原生 tooltip：右侧那行被容器宽度裁掉时，完整路径还能靠悬停看到。
  // 可拖拽的卡片补一句提示——排序这条能力没有任何别的入口，不写就没人知道。
  return props.sortable ? base + '\n拖动可调整顺序' : base
})
</script>

<template>
  <button
    :class="[
      variant === 'result' ? 'icon-result-tile' : 'launcher-tile',
      layout === 'list' ? 'tile-list-item' : null,
      {
        selected,
        'tile-sortable': sortable,
        'tile-dragging': dragging,
        'tile-drop-before': dropEdge === 'before',
        'tile-drop-after': dropEdge === 'after'
      }
    ]"
    type="button"
    :inert="inert"
    :aria-current="selected ? 'true' : undefined"
    :draggable="sortable ? 'true' : undefined"
    :title="tooltip"
    @click="emit('click')"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
    @dragstart="emit('drag-start', $event)"
    @dragend="emit('drag-end')"
  >
    <!-- 加载失败要先顶一张占位图，再去商店取插件真正的 logo：
         本地存的是「安装那一刻的版本路径」，服务端清理旧版本后那张图会 404。
         只退到字符图标是不够的——用户想看的是插件 logo，而它在商店里一直好好的。 -->
    <img v-if="iconUrl" class="tile-image" :src="iconUrl" alt="" draggable="false" decoding="async"
      @error="handlePluginIconError($event, pluginCode, title, tone)" />
    <span v-else class="tile-icon" aria-hidden="true">
      <AppWindow v-if="itemType === 'app'" :size="18" :stroke-width="1.75" />
      <Puzzle v-else-if="itemType === 'plugin'" :size="18" :stroke-width="1.75" />
      <Globe v-else-if="itemType === 'web'" :size="18" :stroke-width="1.75" />
      <History v-else :size="18" :stroke-width="1.75" />
    </span>
    <strong>{{ title }}</strong>
    <span v-if="listDetail" class="tile-list-detail">{{ listDetail }}</span>
    <kbd v-if="selected" class="launcher-enter-hint" aria-label="回车打开">
      <CornerDownLeft :size="12" :stroke-width="1.75" aria-hidden="true" />
    </kbd>
  </button>
</template>
