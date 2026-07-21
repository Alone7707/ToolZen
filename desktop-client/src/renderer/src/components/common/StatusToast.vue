<script setup lang="ts">
defineProps<{
  message: string
}>()
</script>

<template>
  <div v-if="message" class="global-status-toast" role="status" aria-live="polite" data-testid="global-status-toast">
    {{ message }}
  </div>
</template>
