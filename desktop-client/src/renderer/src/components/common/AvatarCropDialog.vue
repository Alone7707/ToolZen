<script setup lang="ts">
defineProps<{
  open: boolean
  imageUrl: string
  imageStyle: Record<string, string | undefined>
  zoom: number
  uploading: boolean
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
    @mousemove="emit('drag-move', $event)"
    @mouseup="emit('drag-end')"
    @mouseleave="emit('drag-end')"
  >
    <div class="avatar-crop-dialog" @click.stop>
      <header>
        <strong>裁剪头像</strong>
        <span>拖动图片调整位置，滚轮区域用滑杆缩放</span>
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
      <footer>
        <button type="button" class="secondary-action" :disabled="uploading" @click="emit('close')">取消</button>
        <button type="button" :disabled="uploading" @click="emit('confirm')">
          {{ uploading ? '上传中...' : '上传到图床' }}
        </button>
      </footer>
    </div>
  </div>
</template>
