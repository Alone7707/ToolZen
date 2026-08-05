<script setup lang="ts">
import type { LauncherTile } from '../../types/ui'
import LauncherTileButton from './LauncherTileButton.vue'

defineProps<{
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
</script>

<template>
  <div class="launcher-board">
    <div class="launcher-toolbar">
      <strong>最近使用</strong>
      <button v-if="hasRecentOverflow" type="button" @click="emit('toggle-recent')">
        {{ isRecentExpanded ? '收起' : '展开（' + recentCount + '）' }}
      </button>
    </div>
    <section class="launcher-section recent-section">
      <div
        class="tile-grid recent-grid"
        :class="{ expanded: isRecentExpanded }"
        :ref="(el) => emit('set-recent-grid', el as HTMLElement | null)"
      >
        <LauncherTileButton
          v-for="(tile, index) in recentTiles"
          :key="tile.id"
          :tile="tile"
          :selected="index === selectedIndex"
          variant="launcher"
          @click="emit('run-tile', tile)"
          @contextmenu="emit('context-menu', $event, tile)"
        />
      </div>
      <div v-if="recentTiles.length === 0" class="empty-state recent-empty">暂无最近使用</div>
    </section>
    <section v-if="showPinned" class="launcher-section pinned-section">
      <div class="section-title">
        <strong>已固定</strong>
        <button
          v-if="hasPinnedOverflow"
          type="button"
          @click="emit('toggle-pinned')"
        >
          {{ isPinnedExpanded ? '收起' : '展开（' + pinnedCount + '）' }}
        </button>
      </div>
      <div
        class="tile-grid compact pinned-grid"
        :class="{ expanded: isPinnedExpanded }"
        :ref="(el) => emit('set-pinned-grid', el as HTMLElement | null)"
      >
        <LauncherTileButton
          v-for="(tile, index) in pinnedTiles"
          :key="tile.id"
          :tile="tile"
          :selected="(recentTiles.length + index) === selectedIndex"
          variant="launcher"
          @click="emit('run-tile', tile)"
          @contextmenu="emit('context-menu', $event, tile)"
        />
      </div>
    </section>
  </div>
</template>
