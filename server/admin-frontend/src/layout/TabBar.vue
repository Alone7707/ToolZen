<script setup lang="ts">
import { MoreOutlined } from '@ant-design/icons-vue'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { visibleNavigationRoutes, NAV_ICONS } from './navigation'

/**
 * 手机端底部标签栏。
 *
 * 复用侧边栏那份 navigationRoutes + NAV_ICONS：加页面时只改 router.ts，
 * 底部栏与侧边栏一起跟上，不会出现两处菜单对不上的错位。
 *
 * 当前 5 个业务页，等宽平铺在 360px 上每项 72px，容得下四字标题（12px 字号约 48px）。
 * 再加页面就到头了——超过 5 个要改成「4 个 + 更多」，而不是继续等分：
 * 每项窄于 64px 既点不准，标题也要开始截断。
 */

const route = useRoute()
// 当前路由。
const router = useRouter()
// 路由实例。

const primaryRoutes = computed(() => visibleNavigationRoutes.value.length <= 5
  ? visibleNavigationRoutes.value
  : visibleNavigationRoutes.value.slice(0, 4))
// 直接显示在底栏的页面，超过五项时固定保留前四项。
const overflowRoutes = computed(() => visibleNavigationRoutes.value.length <= 5
  ? []
  : visibleNavigationRoutes.value.slice(4))
// 收进“更多”菜单的页面。
const overflowActive = computed(() => overflowRoutes.value.some((item) => item.name === route.name))
// 当前页面是否位于“更多”菜单中。

/** 点标签跳转。已经在这一页就不动，免得 push 相同路径报警告。 */
function handleSelect(name: string): void {
  // 用 push 而不是 replace：这是浏览器里的 Web 应用，用户仍期望返回键能退回上一页。
  if (route.name !== name) router.push({ name })
}

/** 从“更多”菜单进入指定页面。 */
function handleOverflowSelect(info: { key: string | number }): void {
  handleSelect(String(info.key))
}
</script>

<template>
  <nav class="tab-bar">
    <button
      v-for="item in primaryRoutes"
      :key="item.name"
      type="button"
      class="tab"
      :class="{ active: route.name === item.name }"
      @click="handleSelect(item.name)"
    >
      <component :is="NAV_ICONS[item.icon]" class="icon" />
      <span class="label">{{ item.title }}</span>
    </button>
    <a-dropdown v-if="overflowRoutes.length" placement="topRight" :trigger="['click']">
      <button type="button" class="tab" :class="{ active: overflowActive }">
        <MoreOutlined class="icon" />
        <span class="label">更多</span>
      </button>
      <template #overlay>
        <a-menu @click="handleOverflowSelect">
          <a-menu-item v-for="item in overflowRoutes" :key="item.name">
            <component :is="NAV_ICONS[item.icon]" />
            {{ item.title }}
          </a-menu-item>
        </a-menu>
      </template>
    </a-dropdown>
  </nav>
</template>

<style scoped>
.tab-bar {
  display: flex;
  flex-shrink: 0;
  background: var(--header-bg);
  border-top: 1px solid var(--border);
  /* iPhone 底部横条区域：加内边距把可点区域顶上去，背景仍铺到屏幕底边。 */
  padding-bottom: env(safe-area-inset-bottom, 0px);
  transition: background-color 0.2s, border-color 0.2s;
}

.tab {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 52px;
  min-width: 0;
  border: none;
  background: none;
  color: var(--text-faint);
  cursor: pointer;
  /* 触屏点击时的灰块在这种自绘控件上很难看，自己用 :active 表达按下态。 */
  -webkit-tap-highlight-color: transparent;
  transition: color 0.15s;
}

.tab:active {
  background: var(--accent-soft);
}

.tab.active {
  color: var(--accent);
}

.icon {
  font-size: 19px;
}

.label {
  font-size: 12px;
  line-height: 1.2;
  white-space: nowrap;
}
</style>
