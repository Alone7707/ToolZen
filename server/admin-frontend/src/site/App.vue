<script setup lang="ts">
import SiteFooter from './components/SiteFooter.vue'
import SiteNav from './components/SiteNav.vue'

/**
 * 官网外壳。导航与页脚全站共用，中间由路由决定。
 *
 * .site 的 overflow: hidden 原本只写在首页上，下载页没有；这里统一带上——首屏那些负字距的
 * 大标题在窄屏下可能溢出一两像素，两个页面都需要这层裁剪。
 */
</script>

<template>
  <main class="site">
    <div class="shell">
      <SiteNav />
      <RouterView />
      <SiteFooter />
    </div>
  </main>
</template>
