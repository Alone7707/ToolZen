<script setup lang="ts">
import { MoreOutlined } from '@ant-design/icons-vue'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { visibleNavigationGroups, NAV_ICONS } from './navigation'

/**
 * 手机端底部标签栏。
 *
 * 与侧边栏共用同一份分组：一级菜单直接铺在底栏，「概览」这种单页分组就是个直连按钮，
 * 「插件」「系统」这类多页分组点开是一个下拉。加页面时只改 router.ts 的分组表，
 * 两边一起跟上，不会出现两处菜单对不上的错位。
 *
 * 等宽平铺在 360px 上每项 72px，容得下四字标题（12px 字号约 48px）。超过 5 个就到头了——
 * 多出来的收进「更多」，而不是继续等分：每项窄于 64px 既点不准，标题也要开始截断。
 */

const route = useRoute()
// 当前路由。
const router = useRouter()
// 路由实例。

const primaryGroups = computed(() => visibleNavigationGroups.value.length <= 5
  ? visibleNavigationGroups.value
  : visibleNavigationGroups.value.slice(0, 4))
// 直接显示在底栏的一级菜单，超过五项时固定保留前四项。
const overflowGroups = computed(() => visibleNavigationGroups.value.length <= 5
  ? []
  : visibleNavigationGroups.value.slice(4))
// 收进“更多”菜单的页面（把它们的子页面摊平）。
const overflowRoutes = computed(() => overflowGroups.value.flatMap((group) => group.items))
// 当前页面是否位于“更多”菜单中。
const overflowActive = computed(() => overflowRoutes.value.some((item) => item.name === route.name))
// 某一组里是不是正开着当前页面。
const isGroupActive = (group: { items: { name: string }[] }): boolean => group.items.some((item) => item.name === route.name)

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
    <template v-for="group in primaryGroups" :key="group.key">
      <!-- 只有一个页面的分组直接跳，多页分组点开是下拉。 -->
      <button
        v-if="group.items.length === 1"
        type="button"
        class="tab"
        :class="{ active: isGroupActive(group) }"
        @click="handleSelect(group.items[0].name)"
      >
        <component :is="NAV_ICONS[group.items[0].icon]" class="icon" />
        <span class="label">{{ group.items[0].title }}</span>
      </button>
      <a-dropdown v-else placement="topRight" :trigger="['click']">
        <button type="button" class="tab" :class="{ active: isGroupActive(group) }">
          <component :is="NAV_ICONS[group.icon]" class="icon" />
          <span class="label">{{ group.title }}</span>
        </button>
        <template #overlay>
          <a-menu @click="handleOverflowSelect">
            <a-menu-item v-for="item in group.items" :key="item.name">
              <component :is="NAV_ICONS[item.icon]" />
              {{ item.title }}
            </a-menu-item>
          </a-menu>
        </template>
      </a-dropdown>
    </template>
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
