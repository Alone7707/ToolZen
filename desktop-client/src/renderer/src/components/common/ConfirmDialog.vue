<script setup lang="ts">
import { CircleAlert } from 'lucide-vue-next'

defineProps<{
  open: boolean
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
}>()

const emit = defineEmits<{
  confirm: []
  cancel: []
}>()
</script>

<template>
  <div v-if="open" class="confirm-dialog-overlay" role="presentation" @click.self="emit('cancel')">
    <div class="confirm-dialog" role="alertdialog" aria-modal="true" :aria-label="title">
      <span class="confirm-dialog-icon" aria-hidden="true">
        <CircleAlert :size="20" />
      </span>
      <div class="confirm-dialog-body">
        <strong>{{ title }}</strong>
        <p v-if="description">{{ description }}</p>
      </div>
      <footer class="confirm-dialog-actions">
        <button type="button" class="confirm-dialog-cancel" @click="emit('cancel')">
          {{ cancelLabel || '取消' }}
        </button>
        <button type="button" class="confirm-dialog-confirm" @click="emit('confirm')">
          {{ confirmLabel || '确定' }}
        </button>
      </footer>
    </div>
  </div>
</template>
