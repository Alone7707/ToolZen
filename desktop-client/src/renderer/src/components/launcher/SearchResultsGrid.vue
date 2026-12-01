<script setup lang="ts">
import type { LauncherLayout, SearchResult } from '../../types/ui'
import LauncherTileButton from './LauncherTileButton.vue'

defineProps<{
  layout: LauncherLayout
  results: SearchResult[]
  selectedId: string
  title: string
}>()

const emit = defineEmits<{
  run: [result: SearchResult]
  contextmenu: [event: MouseEvent, result: SearchResult]
}>()
// 搜索结果执行与右键事件。
</script>

<template>
  <div class="search-results-panel">
    <div v-if="results.length" class="launcher-toolbar">
      <div class="launcher-section-heading">
        <strong>{{ title }}</strong>
        <span class="launcher-section-count">{{ results.length }} 项</span>
      </div>
    </div>
    <div v-if="results.length > 0" class="icon-result-grid" :class="layout === 'list' ? 'tile-grid-list' : null">
      <LauncherTileButton
        v-for="(result, index) in results"
        :key="result.id"
        :result="result"
        :index="index"
        :selected="result.id === selectedId"
        variant="result"
        :layout="layout"
        @click="emit('run', result)"
        @contextmenu="emit('contextmenu', $event, result)"
      />
    </div>
    <div v-else role="status" class="empty-state">没有匹配结果</div>
  </div>
</template>
