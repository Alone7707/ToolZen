<script setup lang="ts">
import SiteLink from '../components/SiteLink.vue'

/**
 * 404 页。
 *
 * 构建期会按 /404 这条路由预渲染成 404.html，由 Express 在路径没匹配上时带 404 状态码吐出去。
 * 状态码必须是 404 而不是 200——软 404 会让搜索引擎把这些页面当正常内容收录。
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
