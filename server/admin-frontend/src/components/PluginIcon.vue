<script setup lang="ts">
/**
 * 插件图标。
 *
 * manifest 里的 icon 有三种写法：字符图标（`◆`、`🎨`）、外链图片、包内图片的相对路径。
 * 后两种在后台拿到的是一串地址，直接 `{{ icon }}` 会甩出一条 `/store-packages/xxx/1.0.0/icon.png`
 * 把表格撑歪，所以地址画成小图、字符照旧当字用。
 */
import { computed } from 'vue'

const props = withDefaults(defineProps<{ icon?: string; size?: number }>(), { icon: '', size: 16 })

/** 是不是地址（站内路径 / 外链 / data:），而不是要渲染成字的字符图标。 */
const isImage = computed(() => /^(https?:\/\/|\/|data:)/i.test((props.icon || '').trim()))

/** 图片图标的悬停说明：完整地址在列表里放不下。 */
const title = computed(() => (isImage.value ? props.icon : ''))
</script>

<template>
  <img
    v-if="isImage"
    class="plugin-icon-image"
    :src="icon"
    :title="title"
    alt=""
    :style="{ width: `${size}px`, height: `${size}px` }"
  />
  <template v-else>{{ icon }}</template>
</template>

<style scoped>
.plugin-icon-image {
  display: inline-block;
  vertical-align: -0.15em;
  margin-right: 6px;
  border-radius: 4px;
  object-fit: cover;
  background: var(--bg-soft);
}
</style>
