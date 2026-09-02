<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { isDark } from '../theme'

/**
 * 跟随主题切换的应用截图。
 *
 * 截图放在 site-public/ 下，地址是写死的（不是后台配置项），所以这里只做「深浅两套图 +
 * hydrate 安全」这一件事。ProductPreview.vue 那份没有抽出来复用：它带着
 * SITE_HERO_IMAGE_* 的三级回退链，而那条链在 server/src/site-render.ts:120 有一份必须
 * 逐字对齐的镜像，为了共用这几行去动它，风险大于收益。
 *
 * 挂载前后渲染两套结构，理由与 ProductPreview.vue 完全相同，抄在这里免得改的时候漏掉：
 *
 *   1. 预渲染与 hydrate 的 HTML 必须逐字节一致。构建期在 Node 里跑，读不到用户的主题，
 *      首帧只能出一份与主题无关的结构——就是下面的 <picture>。
 *   2. 首帧要正确。<source media> 让浏览器按系统深浅色自己挑，不需要 JS 参与。
 *   3. 切换主题要跟着变。挂载后换成单个 <img>，src 由手动主题决定。这一步**不能只改
 *      img.src**——<picture> 里 <source> 命中之后优先级高于 img，必须把 <source> 整个撤掉。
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
