<script setup lang="ts">
import { cachedViews, viewKey } from '../stores/tagsView'

/**
 * 内容区：路由出口 + keep-alive。
 *
 * include 走 cachedViews（由「打开的页签 ∩ meta.keepAlive」派生），所以：
 * - 关掉页签就顺手丢掉它的缓存，不需要额外的清理时机；
 * - include 按组件名匹配，各视图必须 defineOptions({ name }) 且与路由 name 一致，
 *   否则缓存静默失效——页面照样能用，只是每次都重新拉数据，很难被发现。
 *
 * :key 用 viewKey 而不是 fullPath：页签的「刷新页面」靠序号自增改掉 key 来强制重挂，
 * 单摘 include 只会清掉缓存条目，已经挂着的那个实例不会重建。
 */
</script>

<template>
  <main class="app-main">
    <router-view v-slot="{ Component, route }">
      <keep-alive :include="cachedViews">
        <component :is="Component" :key="viewKey(route.fullPath)" />
      </keep-alive>
    </router-view>
  </main>
</template>

<style scoped>
.app-main {
  flex: 1;
  overflow-y: auto;
  /*
   * 预留出滚动条的位置：从一个长页面切到短页面时，滚动条会出现或消失，
   * 不预留的话右边会突然被吃掉 10px，标题、列宽、按钮跟着跳一下。
   *
   * 只加在这类主滚动区上，不写成全局——antd 的下拉、选择器、表格内部到处都是
   * overflow: auto 的容器，全局预留会让它们统统多出一条空白，比原来的跳动更碍眼。
   */
  scrollbar-gutter: stable;
  padding: 20px 24px 28px;
  background: var(--bg);
  transition: background-color 0.2s;
}

@media (max-width: 767.98px) {
  .app-main {
    padding: 12px 12px 16px;
  }
}
</style>
