<script setup lang="ts">
import { Download, Loader2 } from 'lucide-vue-next'

defineProps<{
  open: boolean
  /** 正在下载的目标版本号。 */
  version: string
  /** 整数百分比进度；校验通过前主进程最多给到 99。 */
  progress: number
  /** 已下载体积文案，如「12.3 MB」。 */
  downloadedText: string
  /** 安装包总体积文案；未知大小时为空串。 */
  totalText: string
  /** 主进程当前阶段文案。 */
  message: string
  /** 可交给系统浏览器下载的安装包地址。 */
  browserDownloadUrl: string
  /** 是否还处在可中断的下载阶段；进到校验与拉起安装器就不能取消了。 */
  cancellable: boolean
  themeClass: string
}>()

const emit = defineEmits<{
  cancel: []
  openBrowser: []
}>()
</script>

<template>
  <div v-if="open" class="app-update-progress-overlay" :class="themeClass" role="presentation">
    <div class="app-update-progress-dialog" role="dialog" aria-modal="true" aria-label="下载新版本">
      <header class="app-update-progress-header">
        <span class="app-update-progress-icon" aria-hidden="true">
          <Loader2 v-if="cancellable" :size="18" class="app-update-progress-spinner" />
          <Download v-else :size="18" />
        </span>
        <div class="app-update-progress-heading">
          <strong>下载新版本 {{ version || '' }}</strong>
          <span>{{ message }}</span>
        </div>
        <span class="app-update-progress-percent">{{ progress }}%</span>
      </header>
      <div
        class="app-update-progress-track"
        role="progressbar"
        aria-label="安装包下载进度"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="progress"
      >
        <i class="app-update-progress-bar" :style="{ width: `${Math.min(100, Math.max(0, progress))}%` }"></i>
      </div>
      <p class="app-update-progress-size">
        {{ downloadedText }}<template v-if="totalText"> / {{ totalText }}</template>
      </p>
      <footer class="app-update-progress-actions">
        <a
          v-if="browserDownloadUrl && cancellable"
          class="app-update-progress-browser-link"
          :href="browserDownloadUrl"
          target="_blank"
          rel="noopener noreferrer"
          @click.prevent="emit('openBrowser')"
        >更新太慢？去浏览器下载</a>
        <button
          type="button"
          class="app-update-progress-cancel"
          :disabled="!cancellable"
          @click="emit('cancel')"
        >
          取消下载
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.app-update-progress-actions {
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.app-update-progress-browser-link {
  color: var(--ps-primary);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  text-decoration: none;
}

.app-update-progress-browser-link:hover {
  text-decoration: underline;
}
</style>
