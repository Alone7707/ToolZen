<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { restore } from '../session'
import { isMobile } from '../stores/responsive'
import { addTag } from '../stores/tagsView'
import AppMain from './AppMain.vue'
import Navbar from './Navbar.vue'
import Sidebar from './Sidebar.vue'
import TabBar from './TabBar.vue'
import TagsView from './TagsView.vue'
import { visibleNavigationRoutes } from './navigation'

/**
 * 后台外壳。
 *
 * 桌面：侧边栏 + 顶栏 + 页签栏 + 内容区。
 * 手机：顶栏 + 内容区 + 底部标签栏（没有侧边栏，页签栏也不出现——40px 竖向空间在手机上太贵，
 * 页签管理本身也是桌面习惯）。
 *
 * 挂在路由树的父级，切页时只重渲染内容区，外壳自身不重建——页签状态、
 * 侧边栏折叠状态才能跨页存活。
 */

const COLLAPSE_KEY = 'toolzen_admin_sidebar_collapsed'
// 折叠状态存储键。窄屏用户每次进来都要重折一次太烦，存住。
const LEGACY_COLLAPSE_KEY = 'atoolbox_admin_sidebar_collapsed'
// AToolBox 旧版折叠状态存储键。

const collapsed = ref((localStorage.getItem(COLLAPSE_KEY) || localStorage.getItem(LEGACY_COLLAPSE_KEY)) === '1')
// 侧边栏是否折叠。只在桌面端有意义，手机端没有侧边栏可折。

const route = useRoute()
// 当前路由。

/** 折叠/展开并持久化。 */
function toggleCollapse(): void {
  collapsed.value = !collapsed.value
  localStorage.setItem(COLLAPSE_KEY, collapsed.value ? '1' : '0')
}

/*
 * 页签收集放在外壳里，而不是页签栏组件里。
 *
 * keep-alive 的 include 是从 tags 派生的（见 stores/tagsView 的 cachedViews），
 * 收集逻辑跟着 TagsView 走的话，手机端把页签栏 v-if 掉，缓存就整体失效了——
 * 页面照样能用，只是每次切回来都重新拉数据，很难被发现。
 * 搬到这里后 TagsView 变成纯展示组件，分层本身也更干净。
 */

// 固定页签（affix）预置。要排在收录当前路由之前：直接访问 /users 时，
// 概览的页签也该在最左边，而不是被挤到第二个。
for (const item of visibleNavigationRoutes.value) {
  if (item.affix) addTag({ name: item.name, fullPath: item.path, meta: item })
}

/** 收录当前路由为页签。immediate：直接刷新进来的那一页也要有页签。 */
watch(() => route.fullPath, () => addTag(route), { immediate: true })

/**
 * 刷新页面后补一次身份。
 *
 * localStorage 里只有令牌，没有用户资料——不补的话顶栏昵称与角色标签会是空的，
 * 依赖 session.user 的权限判断（如「不能改自己的角色」）也会失准。
 * restore() 自带「已有身份就直接返回」和失败静默，这里不需要再判一次。
 */
onMounted(restore)
</script>

<template>
  <div class="shell">
    <aside v-if="!isMobile" class="side" :class="{ collapsed }">
      <Sidebar :collapsed="collapsed" />
    </aside>

    <div class="body">
      <Navbar :collapsed="collapsed" @toggle-collapse="toggleCollapse" />
      <TagsView v-if="!isMobile" />
      <AppMain />
      <!-- 底部栏是 .body 的 flex 兄弟节点，不是 fixed：内容区自带 flex:1 + overflow-y，
           滚动范围天然止于底部栏之上，不需要给内容补 padding-bottom。 -->
      <TabBar v-if="isMobile" />
    </div>
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  height: 100%;
  overflow: hidden;
}

.side {
  width: 208px;
  flex-shrink: 0;
  transition: width 0.2s;
}

/* 折叠后只留图标宽度。与 a-menu 的 inline-collapsed 宽度对齐。 */
.side.collapsed {
  width: 80px;
}

.body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
</style>
