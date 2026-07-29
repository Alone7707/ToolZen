<script setup lang="ts">
import { Check, Loader2 } from 'lucide-vue-next'

defineProps<{
  open: boolean
  imageUrl: string
  imageStyle: Record<string, string | undefined>
  zoom: number
  uploading: boolean
  themeClass: string
}>()

const emit = defineEmits<{
  'update:zoom': [value: number]
  close: []
  confirm: []
  'drag-start': [event: MouseEvent]
  'drag-move': [event: MouseEvent]
  'drag-end': []
  'zoom-change': []
}>()
</script>

<template>
  <div
    v-if="open"
    class="avatar-crop-overlay"
    :class="themeClass"
    @mousemove="emit('drag-move', $event)"
    @mouseup="emit('drag-end')"
    @mouseleave="emit('drag-end')"
  >
    <div class="avatar-crop-dialog" role="dialog" aria-modal="true" aria-label="裁剪头像" @click.stop>
      <header>
        <strong>裁剪头像</strong>
        <span>拖动图片调整位置，用滑杆缩放；按 Esc 取消</span>
      </header>
      <div class="avatar-crop-stage">
        <div class="avatar-crop-frame" @mousedown="emit('drag-start', $event)">
          <img v-if="imageUrl" :src="imageUrl" alt="" :style="imageStyle" draggable="false" />
        </div>
      </div>
      <label class="avatar-crop-zoom">缩放
        <input
          :value="zoom"
          type="range"
          min="1"
          max="3"
          step="0.01"
          @input="emit('update:zoom', Number(($event.target as HTMLInputElement).value)); emit('zoom-change')"
        />
      </label>
      <footer class="avatar-crop-actions">
        <button type="button" class="avatar-crop-cancel" :disabled="uploading" @click="emit('close')">取消</button>
        <button type="button" class="avatar-crop-confirm" :disabled="uploading" @click="emit('confirm')">
          <Loader2 v-if="uploading" :size="15" class="avatar-crop-spinner" />
          <Check v-else :size="15" />
          <span>{{ uploading ? '上传中' : '上传' }}</span>
        </button>
      </footer>
    </div>
  </div>
</template>
