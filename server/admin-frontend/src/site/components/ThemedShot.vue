<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { isDark } from '../theme'

/**
 * 跟随主题切换的应用截图。
 *
 * 截图地址由前端站点提供，组件只处理深浅两套图片和主题切换。
 *
 * 挂载前后渲染两套结构：首帧使用 `<picture>`，挂载后使用单个 `<img>`，保证手动主题切换生效。
 *
 * width / height 两个分支都必须给，且必须是图片的真实像素尺寸：浏览器按它预留纵向空间，
 * 缺了整页会在图片加载完的那一刻往下跳一大截（CLS）。
 */
const props = defineProps<{
  /** 浅色主题下的图片地址。 */
  light: string
  /** 深色主题下的图片地址。 */
  dark: string
  /** 替代文本。截图是内容而不是装饰，必须给。 */
  alt: string
  /** 图片真实像素宽。 */
  width: number
  /** 图片真实像素高。 */
  height: number
  /** 图注。留空则不出 <figcaption>。 */
  caption?: string
  /**
   * 立即加载。默认 lazy——这些截图基本都在首屏之外，
   * 只有排在页面很靠上、可能被算作 LCP 的那一张需要显式关掉懒加载。
   */
  eager?: boolean
}>()

/** 是否已挂载。挂载前出 <picture>，挂载后出 <img>。 */
const mounted = ref(false)
onMounted(() => {
  mounted.value = true
})
</script>

<template>
  <figure class="shot">
    <picture v-if="!mounted">
      <source media="(prefers-color-scheme: dark)" :srcset="dark" />
      <img
        :src="light"
        :alt="alt"
        :width="width"
        :height="height"
        :loading="eager ? 'eager' : 'lazy'"
        decoding="async"
      />
    </picture>
    <img
      v-else
      :src="isDark ? dark : light"
      :alt="alt"
      :width="width"
      :height="height"
      :loading="eager ? 'eager' : 'lazy'"
      decoding="async"
    />
    <figcaption v-if="props.caption">{{ props.caption }}</figcaption>
  </figure>
</template>
