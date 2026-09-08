<script setup lang="ts">
import SiteLink from '../components/SiteLink.vue'

/**
 * 404 页。
 *
 * 官网路由未匹配时展示 404 内容，帮助用户回到首页或下载页。
 */
</script>

<template>
  <section class="missing">
    <div>
      <div class="missing-code">404</div>
      <h1>这个页面不在这里</h1>
      <p>地址可能已经变了，或者从来没有存在过。回首页看看，或者直接去下载桌面端。</p>
      <div class="actions">
        <SiteLink class="button button-primary" to="/">回到首页　→</SiteLink>
        <SiteLink class="button button-secondary" to="/download">下载桌面端</SiteLink>
      </div>
    </div>
  </section>
</template>
