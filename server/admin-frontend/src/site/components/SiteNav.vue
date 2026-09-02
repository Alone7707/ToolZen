<script setup lang="ts">
import appIcon from '../../assets/app-icon.png'
import { siteSettings } from '../settings'
import ThemeToggle from './ThemeToggle.vue'

/**
 * 站点导航。首页和下载页共用一份。
 *
 * 「能力」指向 /#features 而不是 #features：下载页上写裸锚点会拼成 /download#features，
 * 页面里没有这个锚点，点了没反应。带上 / 之后 vue-router 会先跳首页再滚到锚点，两页行为一致。
 *
 * 文档站地址是写死的，没做成后台配置项——改造前也是写死的，这次不扩配置面。
 *
 * 品牌图标复用后台那份 256×256 的 src/assets/app-icon.png，而不是改造前官网自带的
 * public/site/app-icon.png——后者是 1024×1024 的 710KB 原图，为了一个 36px 的圆形标记
 * 让每个访客下 710KB，首屏白等一大截。import 进来还能拿到带内容哈希的文件名，长期可缓存。
 */
</script>

<template>
  <nav class="nav">
    <RouterLink class="brand" to="/">
      <span class="brand-mark"><img :src="appIcon" alt="" /></span>
      <span>{{ siteSettings.SITE_NAME }}</span>
    </RouterLink>
    <div class="nav-links">
      <RouterLink to="/#features">能力</RouterLink>
      <RouterLink to="/download">下载</RouterLink>
      <a href="https://docs.toolzen.top" rel="noopener">插件开发</a>
    </div>
    <ThemeToggle />
    <RouterLink class="nav-button" to="/download">开始使用</RouterLink>
  </nav>
</template>
