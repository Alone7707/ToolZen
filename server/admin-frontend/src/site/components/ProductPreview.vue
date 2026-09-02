<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { BUILTIN_HERO_IMAGE_DARK, BUILTIN_HERO_IMAGE_LIGHT, siteSettings } from '../settings'
import { isDark } from '../theme'

/**
 * 首屏产品截图。
 *
 * 回退链：专用的深/浅图 → 通用图 SITE_HERO_IMAGE → 项目内置图。这条链在
 * server/src/site-render.ts 里有一份镜像——预渲染阶段拿到的是占位符，真值由 Express
 * 在响应时替换，那时候必须已经算完回退，否则前后台会给出不同的图。改这里要同步改那边。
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
 *   1. **预渲染与 hydrate 的 HTML 必须逐字节一致**。构建期在 Node 里跑，读不到用户的主题，
 *      所以首帧只能出一份与主题无关的结构 —— 就是下面的 <picture>。
 *   2. **首帧要正确**。<source media> 让浏览器按系统深浅色自己挑，不需要 JS 参与，
 *      而且被预加载扫描器直接看见，LCP 不受影响（换成 CSS 背景图就晚一个往返）。
 *   3. **切换主题要跟着变**。挂载后换成单个 <img>，src 由手动主题决定。
 *      这一步不能只改 img.src —— <picture> 里 <source> 命中之后优先级高于 img，
 *      改了不生效，必须把 <source> 整个撤掉。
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
