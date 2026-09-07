<script setup lang="ts">
import { ChevronDown, Clock3, Pin } from 'lucide-vue-next'
import type { ComponentPublicInstance } from 'vue'
import type { LauncherLayout, LauncherTile } from '../../types/ui'
import LauncherTileButton from './LauncherTileButton.vue'

defineProps<{
  layout: LauncherLayout
  recentTiles: LauncherTile[]
  pinnedTiles: LauncherTile[]
  showPinned: boolean
  hasRecentOverflow: boolean
  isRecentExpanded: boolean
  recentCount: number
  hasPinnedOverflow: boolean
  isPinnedExpanded: boolean
  pinnedCount: number
  selectedIndex: number
}>()

const emit = defineEmits<{
  'toggle-recent': []
  'toggle-pinned': []
  'run-tile': [tile: LauncherTile]
  'context-menu': [event: MouseEvent, tile: LauncherTile]
  'set-recent-grid': [element: HTMLElement | null]
  'set-pinned-grid': [element: HTMLElement | null]
}>()
// 主界面启动项交互事件。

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
</script>

<template>
  <div class="launcher-board">
    <div class="launcher-toolbar">
      <div class="launcher-section-heading">
        <span class="launcher-section-icon"><Clock3 :size="15" /></span>
        <strong>最近使用</strong>
        <span class="launcher-section-count">{{ recentCount }}</span>
      </div>
      <button
        v-if="hasRecentOverflow"
        type="button"
        class="launcher-expand-button"
        :class="{ expanded: isRecentExpanded }"
        :title="isRecentExpanded ? '收起最近使用' : '展开最近使用'"
        :aria-label="isRecentExpanded ? '收起最近使用' : '展开最近使用'"
        @click="emit('toggle-recent')"
      >
        <ChevronDown :size="15" />
      </button>
    </div>
    <section class="launcher-section recent-section">
      <div
        class="tile-grid recent-grid"
        :class="[layout === 'list' ? 'tile-grid-list' : null, { expanded: isRecentExpanded }]"
        :ref="setRecentGridElement"
      >
        <LauncherTileButton
          v-for="(tile, index) in recentTiles"
          :key="tile.id"
          :tile="tile"
          :selected="index === selectedIndex"
          variant="launcher"
          :layout="layout"
          @click="emit('run-tile', tile)"
          @contextmenu="emit('context-menu', $event, tile)"
        />
      </div>
      <div v-if="recentTiles.length === 0" class="empty-state recent-empty">暂无最近使用</div>
    </section>
    <section v-if="showPinned" class="launcher-section pinned-section">
      <div class="section-title">
        <div class="launcher-section-heading">
          <span class="launcher-section-icon"><Pin :size="15" /></span>
          <strong>已固定</strong>
          <span class="launcher-section-count">{{ pinnedCount }}</span>
        </div>
        <button
          v-if="hasPinnedOverflow"
          type="button"
          class="launcher-expand-button"
          :class="{ expanded: isPinnedExpanded }"
          :title="isPinnedExpanded ? '收起固定项' : '展开固定项'"
          :aria-label="isPinnedExpanded ? '收起固定项' : '展开固定项'"
          @click="emit('toggle-pinned')"
        >
          <ChevronDown :size="15" />
        </button>
      </div>
      <div
        class="tile-grid compact pinned-grid"
        :class="[layout === 'list' ? 'tile-grid-list' : null, { expanded: isPinnedExpanded }]"
        :ref="setPinnedGridElement"
      >
        <LauncherTileButton
          v-for="(tile, index) in pinnedTiles"
          :key="tile.id"
          :tile="tile"
          :selected="(recentTiles.length + index) === selectedIndex"
          variant="launcher"
          :layout="layout"
          @click="emit('run-tile', tile)"
          @contextmenu="emit('context-menu', $event, tile)"
        />
      </div>
    </section>
  </div>
</template>
