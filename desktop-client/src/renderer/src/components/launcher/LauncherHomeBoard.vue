<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'
import { computed, nextTick, ref } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import type { LauncherLayout, LauncherTile } from '../../types/ui'
import LauncherTileButton from './LauncherTileButton.vue'

const props = defineProps<{
  layout: LauncherLayout
  recentTiles: LauncherTile[]
  pinnedTiles: LauncherTile[]
  showPinned: boolean
  hasRecentOverflow: boolean
  isRecentExpanded: boolean
  hasPinnedOverflow: boolean
  isPinnedExpanded: boolean
  recentNavigableCount: number
  pinnedNavigableCount: number
  selectedId: string
}>()

const emit = defineEmits<{
  'toggle-recent': []
  'toggle-pinned': []
  'run-tile': [tile: LauncherTile]
  'context-menu': [event: MouseEvent, tile: LauncherTile]
  'set-recent-grid': [element: HTMLElement | null]
  'set-pinned-grid': [element: HTMLElement | null]
  'reorder-pinned': [payload: { fromIndex: number; toIndex: number }]
}>()
// 主界面启动项交互事件。

/** 拖拽中的固定项卡片。 */
const draggingTileId = ref('')
/** 拖拽中卡片在 pinnedTiles 里的下标。 */
const draggingTileIndex = ref(-1)
/** 当前落点：锚在哪张卡片的哪一侧；null 表示这一刻没有落点。 */
const pinnedDropTarget = ref<{ index: number; after: boolean } | null>(null)

/**
 * 已固定项是否可以拖拽排序：不到两张就没有可排的顺序。
 */
const isPinnedSortable = computed(() => props.pinnedTiles.length > 1)

/**
 * 向父级同步最近使用网格的稳定 DOM 引用。
 */
function setRecentGridElement(element: Element | ComponentPublicInstance | null): void {
  emit('set-recent-grid', element instanceof HTMLElement ? element : null)
}

/**
 * 向父级同步已固定网格的稳定 DOM 引用。
 */
function setPinnedGridElement(element: Element | ComponentPublicInstance | null): void {
  emit('set-pinned-grid', element instanceof HTMLElement ? element : null)
}

/**
 * 某张固定项卡片当前要不要亮插入条、亮在哪一侧。
 */
function getPinnedDropEdge(index: number): 'before' | 'after' | null {
  const target = pinnedDropTarget.value
  // 当前落点。
  if (!target || target.index !== index) return null
  return target.after ? 'after' : 'before'
}

/**
 * 开始拖拽一张固定项卡片。
 */
function handlePinnedDragStart(event: DragEvent, tile: LauncherTile, index: number): void {
  if (!isPinnedSortable.value) {
    event.preventDefault()
    return
  }
  draggingTileId.value = tile.id
  draggingTileIndex.value = index
  pinnedDropTarget.value = null
  const dataTransfer = event.dataTransfer
  // 本次拖动的数据载荷。
  // 拖动数据不能为空：Firefox 没它不肯真正开始拖，Chromium 里没有它松手会按「拖了一段文本」
  // 走默认行为。effectAllowed 限成 move，悬停时光标才不会冒出 copy 那个加号。
  if (dataTransfer) {
    dataTransfer.setData('text/plain', tile.itemKey)
    dataTransfer.effectAllowed = 'move'
  }
}

/**
 * 拖拽经过已固定网格：算出落点并亮出插入条。
 */
function handlePinnedDragOver(event: DragEvent): void {
  if (!draggingTileId.value) return
  // 不 preventDefault 浏览器就不认这里是可放置区，drop 根本不会来。
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const grid = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  // 拖拽经过的网格元素。
  if (!grid) return
  const target = resolvePinnedDropTarget(grid, event.clientX, event.clientY)
  // 本帧算出的落点。
  if (!target) return
  pinnedDropTarget.value = resolvePinnedMove(target, draggingTileIndex.value) === draggingTileIndex.value ? null : target
}

/**
 * 拖拽离开已固定网格：收起插入条。
 */
function handlePinnedDragLeave(event: DragEvent): void {
  if (!draggingTileId.value) return
  const grid = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  // 拖拽离开的网格元素。
  const entering = event.relatedTarget instanceof Node ? event.relatedTarget : null
  // 指针即将进入的节点。
  // 卡片之间挪动时每离开一张都会冒一次 dragleave，只有指针真的出了网格才收指示条。
  if (grid && entering && grid.contains(entering)) return
  pinnedDropTarget.value = null
}

/**
 * 在已固定网格里松手：把卡片挪到落点，并让整排滑一次到位。
 */
function handlePinnedDrop(event: DragEvent): void {
  if (!draggingTileId.value) return
  // 没有 dragover 的 preventDefault 就没有 drop，这里照样关掉默认行为兜底。
  event.preventDefault()
  const grid = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  // 松手所在的网格元素。
  const fromIndex = draggingTileIndex.value
  // 拖拽中卡片的下标。
  const target = pinnedDropTarget.value
  // 松手时的落点。
  const captured = grid ? capturePinnedTileLayout(grid) : []
  // 松手前各卡片的摆放，回弹动画的起点。
  clearPinnedDragState()
  if (!grid || !target || fromIndex < 0) return
  // fromIndex 必须用上面暂存的局部值：resolvePinnedMove 不能现场读 draggingTileIndex，
  // 那一格已被 clearPinnedDragState 清成 -1，向上拖的落点会被算成 -1 而整次重排悄悄落空。
  const toIndex = resolvePinnedMove(target, fromIndex)
  // 拖拽卡片离场后的真实落点。
  if (toIndex < 0 || toIndex >= props.pinnedTiles.length || toIndex === fromIndex) return
  emit('reorder-pinned', { fromIndex, toIndex })
  void playPinnedReorderMotion(captured)
}

/**
 * 拖拽结束（含在网格外松手）：清干净拖拽状态。
 */
function handlePinnedDragEnd(): void {
  clearPinnedDragState()
}

/**
 * 清空拖拽相关状态。
 */
function clearPinnedDragState(): void {
  draggingTileId.value = ''
  draggingTileIndex.value = -1
  pinnedDropTarget.value = null
}

/**
 * 把落点换算成拖拽卡片离场后的下标。
 *
 * 落点按「还含着拖拽卡片」的旧顺序算：往右挪时插到第 n 张之前等于离场后的第 n-1 张。
 * fromIndex 由调用方显式传入，不在函数里读拖拽状态——drop 一路要先把状态清掉再算落点。
 */
function resolvePinnedMove(target: { index: number; after: boolean }, fromIndex: number): number {
  const insertionIndex = target.index + (target.after ? 1 : 0)
  // 插入位置。
  return insertionIndex > fromIndex ? insertionIndex - 1 : insertionIndex
}

/**
 * 依据指针位置算固定项网格里的落点。
 *
 * 只认网格可视区里的卡片：收起时第二行起全被 max-height 裁掉，展开到上限后又改成网格内滚动，
 * 那些卡片的 rect 依然存在，直接命中会把落点算到用户看不见的一行上。可视区里的卡片一定是
 * 前缀（行高钉死，被裁的整行都在外面），数出来的下标因此直接就是 pinnedTiles 的下标。
 * 返回 null 表示这一帧不值得动指示条（指针落在行间隙里），沿用上一次的落点。
 */
function resolvePinnedDropTarget(grid: HTMLElement, clientX: number, clientY: number): { index: number; after: boolean } | null {
  const gridRect = grid.getBoundingClientRect()
  // 网格的可视范围。
  const rects = Array.from(grid.querySelectorAll<HTMLElement>('.launcher-tile')).map((element) => element.getBoundingClientRect())
  // 全部卡片的摆放。
  let visibleCount = rects.length
  // 可视区内的卡片数。
  for (let index = 0; index < rects.length; index += 1) {
    if (rects[index].top >= gridRect.bottom - 1) {
      visibleCount = index
      break
    }
  }
  if (visibleCount === 0) return null
  for (let index = 0; index < visibleCount; index += 1) {
    const rect = rects[index]
    // 这张卡片的摆放。
    // 指针在这一行之上：插到这张卡片前面。
    if (clientY < rect.top) return { index, after: false }
    // 指针在这一行之下、或已越过这张卡的右缘（落在卡片间的空当里）：看下一张。
    if (clientY > rect.bottom || clientX > rect.right) continue
    // 指针压在哪半边，色条就亮这张卡的同侧边缘：亮在指针所在的卡片上，
    // 而不是穿越到下一张的左缘——用户盯着的是手里这张卡。
    return { index, after: clientX >= rect.left + rect.width / 2 }
  }
  return { index: visibleCount - 1, after: true }
}

/**
 * 记录固定项网格里每张卡片当前的摆放，作为回弹动画的起点。
 */
function capturePinnedTileLayout(grid: HTMLElement): { element: HTMLElement; rect: DOMRect }[] {
  return Array.from(grid.querySelectorAll<HTMLElement>('.launcher-tile')).map((element) => ({ element, rect: element.getBoundingClientRect() }))
}

/**
 * 重排落地后让每张卡片从原位滑到新位。
 *
 * v-for 按 id 复用节点，同一批元素只是换了位置，松手前的 rect 仍能对上号；
 * 有位移的才动。不给自己加过渡——卡片上本就挂着 transform 过渡，交给 WAAPI 一次播完最干净。
 */
async function playPinnedReorderMotion(captured: { element: HTMLElement; rect: DOMRect }[]): Promise<void> {
  await nextTick()
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  for (const item of captured) {
    const nextRect = item.element.getBoundingClientRect()
    // 卡片在新顺序里的摆放。
    const deltaX = item.rect.left - nextRect.left
    // 水平位移。
    const deltaY = item.rect.top - nextRect.top
    // 垂直位移。
    if (!deltaX && !deltaY) continue
    item.element.animate([{ transform: `translate(${deltaX}px, ${deltaY}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' })
  }
}
</script>

<template>
  <div class="launcher-board">
    <section class="launcher-section recent-section" aria-label="最近使用">
      <div v-if="recentTiles.length" class="launcher-toolbar">
        <div class="launcher-section-heading">
          <strong>最近使用</strong>
        </div>
        <button
          v-if="hasRecentOverflow"
          type="button"
          class="launcher-expand-button"
          :class="{ expanded: isRecentExpanded }"
          :title="isRecentExpanded ? '收起最近使用' : '展开最近使用'"
          :aria-expanded="isRecentExpanded"
          :aria-label="isRecentExpanded ? '收起最近使用' : '展开最近使用'"
          @click="emit('toggle-recent')"
        >
          <span>{{ isRecentExpanded ? '收起' : '展开' }}</span>
          <ChevronDown :size="16" aria-hidden="true" />
        </button>
      </div>
      <div
        v-if="recentTiles.length"
        class="tile-grid recent-grid"
        :class="[layout === 'list' ? 'tile-grid-list' : null, { expanded: isRecentExpanded }]"
        :ref="setRecentGridElement"
      >
        <LauncherTileButton
          v-for="(tile, index) in recentTiles"
          :key="tile.id"
          :tile="tile"
          :selected="tile.id === selectedId"
          :inert="index >= recentNavigableCount"
          variant="launcher"
          :layout="layout"
          @click="emit('run-tile', tile)"
          @contextmenu="emit('context-menu', $event, tile)"
        />
      </div>
      <div v-else class="empty-state recent-empty">输入名称搜索，或直接粘贴要处理的内容</div>
    </section>
    <section v-if="showPinned" class="launcher-section pinned-section">
      <div class="section-title">
        <div class="launcher-section-heading">
          <strong>固定</strong>
        </div>
        <button
          v-if="hasPinnedOverflow"
          type="button"
          class="launcher-expand-button"
          :class="{ expanded: isPinnedExpanded }"
          :title="isPinnedExpanded ? '收起固定项' : '展开固定项'"
          :aria-expanded="isPinnedExpanded"
          :aria-label="isPinnedExpanded ? '收起固定项' : '展开固定项'"
          @click="emit('toggle-pinned')"
        >
          <span>{{ isPinnedExpanded ? '收起' : '展开' }}</span>
          <ChevronDown :size="16" aria-hidden="true" />
        </button>
      </div>
      <div
        class="tile-grid compact pinned-grid"
        :class="[layout === 'list' ? 'tile-grid-list' : null, { expanded: isPinnedExpanded }]"
        :ref="setPinnedGridElement"
        @dragover="handlePinnedDragOver"
        @dragleave="handlePinnedDragLeave"
        @drop="handlePinnedDrop"
      >
        <LauncherTileButton
          v-for="(tile, index) in pinnedTiles"
          :key="tile.id"
          :tile="tile"
          :selected="tile.id === selectedId"
          :inert="index >= pinnedNavigableCount"
          variant="launcher"
          :layout="layout"
          :sortable="isPinnedSortable"
          :dragging="tile.id === draggingTileId"
          :drop-edge="getPinnedDropEdge(index)"
          @click="emit('run-tile', tile)"
          @contextmenu="emit('context-menu', $event, tile)"
          @drag-start="handlePinnedDragStart($event, tile, index)"
          @drag-end="handlePinnedDragEnd"
        />
      </div>
    </section>
  </div>
</template>
