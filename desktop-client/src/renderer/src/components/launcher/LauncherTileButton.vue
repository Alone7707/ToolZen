<script setup lang="ts">
import { computed } from 'vue'
import { CodeXml } from 'lucide-vue-next'
import type { LauncherTile, SearchResult } from '../../types/ui'
import { getLauncherIcon, getLauncherTone, isEncodingLauncherItem } from '../../utils/launcher'

const props = defineProps<{
  tile?: LauncherTile
  result?: SearchResult
  index?: number
  selected?: boolean
  variant?: 'launcher' | 'result'
}>()

const emit = defineEmits<{
  click: []
  contextmenu: [event: MouseEvent]
}>()

const title = computed(() => props.tile?.title || props.result?.title || '')
const iconUrl = computed(() => props.tile?.iconUrl || props.result?.icon)
const itemKey = computed(() => props.tile?.itemKey || props.result?.itemKey || '')
const tone = computed(() => props.tile?.tone || getLauncherTone(props.index || 0))
const letterIcon = computed(() => getLauncherIcon(title.value))
</script>

<template>
  <button
    :class="[
      variant === 'result' ? 'icon-result-tile' : 'launcher-tile',
      { selected }
    ]"
    :title="title"
    @click="emit('click')"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
  >
    <img v-if="iconUrl" class="tile-image" :src="iconUrl" alt="" draggable="false" decoding="async" />
    <span v-else-if="isEncodingLauncherItem(itemKey)" class="tile-icon encoding-tool-icon">
      <CodeXml :size="27" />
    </span>
    <span v-else class="tile-icon" :class="tone">{{ letterIcon }}</span>
    <strong>{{ title }}</strong>
  </button>
</template>
