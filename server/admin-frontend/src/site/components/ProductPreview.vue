<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { BUILTIN_HERO_IMAGE_DARK, BUILTIN_HERO_IMAGE_LIGHT, siteSettings } from '../settings'
import { isDark } from '../theme'

/**
 * 首屏产品截图。
 *
 * 回退链：专用的深/浅图 → 通用图 SITE_HERO_IMAGE → 项目内置图。这条链在
 * 官网配置在浏览器启动后从 `/api/app/site` 获取，组件只负责按配置选择图片回退链。
 */
const light = computed(
  () => siteSettings.SITE_HERO_IMAGE_LIGHT || siteSettings.SITE_HERO_IMAGE || BUILTIN_HERO_IMAGE_LIGHT
)
// 浅色截图地址。
const dark = computed(
  () => siteSettings.SITE_HERO_IMAGE_DARK || siteSettings.SITE_HERO_IMAGE || BUILTIN_HERO_IMAGE_DARK
)
// 深色截图地址。
const alt = computed(() => `${siteSettings.SITE_NAME} 桌面工作台`)

/**
 * 是否已经挂载。挂载前后渲染两套结构，为的是同时满足三件互相冲突的事：
 *
 *   1. 首帧用 `<picture>` 让浏览器按系统偏好选择图片。
 *   2. 挂载后换成单个 `<img>`，使手动主题切换立即生效。
 *
 * 手动主题与系统偏好相反的用户会因此多下一张图，这与改造前的行为一致（原页面在 JS 里
 * 直接重建了整个 picture）。
 */
const mounted = ref(false)
// 是否已挂载。
onMounted(() => {
  mounted.value = true
})
</script>

<template>
  <div class="preview">
    <picture v-if="!mounted">
      <source media="(prefers-color-scheme: dark)" :srcset="dark" />
      <img class="product-shot" :src="light" :alt="alt"
      width="1289"
      height="338" />
    </picture>
    <img
      v-else
      class="product-shot"
      :src="isDark ? dark : light"
      :alt="alt"
      width="1289"
      height="338"
    />
  </div>
</template>
