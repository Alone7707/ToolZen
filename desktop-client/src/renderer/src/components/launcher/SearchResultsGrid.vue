<script setup lang="ts">
import type { SearchResult } from '../../types/ui'
import LauncherTileButton from './LauncherTileButton.vue'

defineProps<{
  results: SearchResult[]
  selectedIndex: number
}>()

const emit = defineEmits<{
  run: [result: SearchResult]
  contextmenu: [event: MouseEvent, result: SearchResult]
}>()
</script>

<template>
  <div class="search-results-panel icon-result-grid">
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
    <div v-if="results.length === 0" class="empty-state">没有匹配结果</div>
  </div>
</template>
