<script setup lang="ts">
import type { SearchResult } from '../../types/ui'
import LauncherTileButton from './LauncherTileButton.vue'

defineProps<{
  results: SearchResult[]
  selectedIndex: number
  title: string
}>()

const emit = defineEmits<{
  run: [result: SearchResult]
  contextmenu: [event: MouseEvent, result: SearchResult]
}>()
</script>

<template>
  <div class="search-results-panel">
    <!-- 与「最近使用」同一套标题栏样式，让搜索态和主页保持一致的分区感 -->
    <div class="launcher-toolbar">
      <strong>{{ title }}</strong>
      <span v-if="results.length > 0">{{ results.length }} 项</span>
    </div>
    <div v-if="results.length > 0" class="icon-result-grid">
      <LauncherTileButton
        v-for="(result, index) in results"
        :key="result.id"
        :result="result"
        :index="index"
        :selected="index === selectedIndex"
        variant="result"
        @click="emit('run', result)"
        @contextmenu="emit('contextmenu', $event, result)"
      />
    </div>
    <div v-else class="empty-state">没有匹配结果</div>
  </div>
</template>
