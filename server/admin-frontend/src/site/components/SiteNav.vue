<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import appIcon from '../../assets/app-icon.png'
import { siteSettings } from '../settings'
import ThemeToggle from './ThemeToggle.vue'

/**
 * 站点导航。首页和下载页共用一份。
 *
 * 文档站地址是写死的，没做成后台配置项——改造前也是写死的，这次不扩配置面。
 *
 * 品牌图标复用后台那份 256×256 的 src/assets/app-icon.png，而不是改造前官网自带的
 * public/site/app-icon.png——后者是 1024×1024 的 710KB 原图，为了一个 36px 的圆形标记
 * 让每个访客下 710KB，首屏白等一大截。import 进来还能拿到带内容哈希的文件名，长期可缓存。
 */

/** 滚过这个距离就切成粘性形态。取 8px 而不是 0，免得贴顶时的一两像素抖动来回触发。 */
const STICKY_AT = 8

const stuck = ref(false)

/**
 * 滚动一次会触发很多次 scroll，每次都写一遍 ref 就等于每帧叫醒一次 Vue 的调度器；
 * 这里先比一下，只有真正跨过阈值才写。绝大多数帧在这一行就返回了。
 *
 * 监听器本身注册成 passive，浏览器就不必等它跑完再决定要不要滚，滚动始终交给合成器线程。
 */
function sync() {
  const next = window.scrollY > STICKY_AT
  if (next !== stuck.value) stuck.value = next
}

/**
 * 初值必须是 false。预渲染在构建期的 Node 里跑，读不到滚动位置，只能按「没滚动」出 HTML；
 * 浏览器首帧也得给 false，class 才和服务端那份逐字对得上（见 docs/site.md §2）。真实滚动
 * 位置在 hydrate 之后才补——浏览器恢复滚动位置时首帧本来就不在顶部，那一下靠这里的 sync()。
 */
onMounted(() => {
  sync()
  window.addEventListener('scroll', sync, { passive: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', sync)
})
</script>

<template>
  <nav class="nav" :class="{ 'nav-stuck': stuck }">
    <RouterLink class="brand" to="/">
      <span class="brand-mark"><img :src="appIcon" alt="" /></span>
      <span>{{ siteSettings.SITE_NAME }}</span>
    </RouterLink>
    <div class="nav-links">
      <RouterLink to="/">首页</RouterLink>
      <RouterLink to="/plugins">插件</RouterLink>
      <RouterLink to="/download">下载</RouterLink>
      <a href="https://docs.toolzen.top" rel="noopener">插件开发</a>
    </div>
    <ThemeToggle />
    <RouterLink class="nav-button" to="/download">开始使用</RouterLink>
  </nav>
</template>
