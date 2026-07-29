<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Loader2, Upload } from 'lucide-vue-next'

const props = withDefaults(defineProps<{
  avatarUrl?: string | null
  title?: string
  disabled?: boolean
  size?: 'sm' | 'md' | 'lg'
  uploading?: boolean
  showHoverMask?: boolean
}>(), {
  avatarUrl: '',
  title: '点击上传头像',
  disabled: false,
  size: 'md',
  uploading: false,
  showHoverMask: true
})

const emit = defineEmits<{
  click: []
}>()

const displayUrl = ref('')
// 当前实际渲染的头像地址（优先本地缓存）。
const imageFailed = ref(false)
// 图片加载是否失败。
let removeCacheReadyListener: (() => void) | null = null
// 头像缓存就绪监听清理方法。

/**
 * 去掉 URL 缓存破坏参数，得到稳定比较键。
 */
function normalizeSourceUrl(url: string): string {
  const trimmed = url.trim()
  // 原始地址。
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('file:')) return trimmed
  try {
    const parsed = new URL(trimmed)
    // 绝对地址。
    parsed.searchParams.delete('t')
    return parsed.toString()
  } catch {
    return trimmed
  }
}

/**
 * 解析并展示头像：本地 data URL 直接显示，远程地址尽量走 resolveAvatar 缓存。
 */
async function resolveDisplayUrl(url?: string | null): Promise<void> {
  imageFailed.value = false
  const source = (url || '').trim()
  // 输入地址。
  if (!source) {
    displayUrl.value = ''
    return
  }
  if (source.startsWith('data:') || source.startsWith('blob:') || source.startsWith('file:')) {
    displayUrl.value = source
    return
  }
  displayUrl.value = source
  try {
    const resolved = await window.atoolbox.resolveAvatar(source)
    // 本地缓存或原地址。
    if (resolved) displayUrl.value = resolved
  } catch {
    // 解析失败时继续使用远程地址。
  }
}

watch(() => props.avatarUrl, (value) => {
  void resolveDisplayUrl(value)
}, { immediate: true })

onMounted(() => {
  removeCacheReadyListener = window.atoolbox.onAvatarCacheReady((payload) => {
    const current = normalizeSourceUrl(props.avatarUrl || '')
    // 当前组件绑定的远程源。
    if (current && current === normalizeSourceUrl(payload.sourceUrl)) {
      displayUrl.value = payload.dataUrl
      imageFailed.value = false
    }
  })
})

onUnmounted(() => {
  removeCacheReadyListener?.()
  removeCacheReadyListener = null
})

const showImage = computed(() => Boolean(displayUrl.value) && !imageFailed.value)
// 是否展示图片。
</script>

<template>
  <button
    type="button"
    class="avatar-circle-button"
    :class="{
      'account-hero-avatar': size === 'lg',
      'search-profile-button': size === 'sm',
      'is-placeholder': !showImage,
      'is-uploading': uploading
    }"
    :title="title"
    :disabled="disabled || uploading"
    @click="emit('click')"
  >
    <img
      v-if="showImage"
      :src="displayUrl"
      alt=""
      referrerpolicy="no-referrer"
      @error="imageFailed = true"
    />
    <span v-else class="avatar-person-placeholder" aria-hidden="true">
      <!-- 头像占位：头/肩比例按圆形裁切优化，避免过扁或过大 -->
      <svg viewBox="0 0 64 64" width="100%" height="100%" focusable="false">
        <circle cx="32" cy="32" r="32" class="avatar-person-bg" />
        <circle cx="32" cy="26" r="10" class="avatar-person-head" />
        <ellipse cx="32" cy="54" rx="16" ry="12" class="avatar-person-body" />
      </svg>
    </span>
    <!-- 小头像：轻量悬停遮罩，仅提示可点击 -->
    <span v-if="size === 'sm'" class="avatar-hover-mask avatar-hover-mask-compact" aria-hidden="true"></span>
    <!-- 中大头像：悬停显示上传提示；上传中常显 loading -->
    <span v-else-if="showHoverMask || uploading" class="avatar-hover-mask">
      <Loader2 v-if="uploading" :size="size === 'lg' ? 20 : 18" class="action-spinner" />
      <Upload v-else :size="size === 'lg' ? 20 : 18" />
      <em>{{ uploading ? '上传中' : '上传' }}</em>
    </span>
  </button>
</template>
