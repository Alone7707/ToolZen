<script setup lang="ts">
import { Search } from 'lucide-vue-next'
import type { LauncherLayout, SearchResult } from '../../types/ui'
import LauncherTileButton from './LauncherTileButton.vue'

defineProps<{
  layout: LauncherLayout
  results: SearchResult[]
  selectedIndex: number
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
    <div class="launcher-toolbar">
      <div class="launcher-section-heading">
        <span class="launcher-section-icon"><Search :size="15" /></span>
        <strong>{{ title }}</strong>
        <span v-if="results.length > 0" class="launcher-section-count">{{ results.length }}</span>
      </div>
    </div>
    <div v-if="results.length > 0" class="icon-result-grid" :class="layout === 'list' ? 'tile-grid-list' : null">
      <LauncherTileButton
        v-for="(result, index) in results"
        :key="result.id"
        :result="result"
        :index="index"
        :selected="index === selectedIndex"
        variant="result"
        :layout="layout"
        @click="emit('run', result)"
        @contextmenu="emit('contextmenu', $event, result)"
      />
    </div>
    <div v-else class="empty-state">没有匹配结果</div>
  </div>
</template>
