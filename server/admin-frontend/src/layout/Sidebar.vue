<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { isDeveloper } from '../session'
import { isDark } from '../stores/theme'
import { visibleNavigationRoutes, NAV_ICONS } from './navigation'

/**
 * 侧边栏导航。
 *
 * 菜单项的 key 用路由 name（不是 path）：页签栏、面包屑、keep-alive 的 include
 * 全都以 name 为准，统一成一个标识符才不会出现「选中项与页签不同步」。
 */

const props = defineProps<{ collapsed: boolean }>()

const route = useRoute()
// 当前路由。
const router = useRouter()
// 路由实例。

/** 当前选中的菜单项。用数组是 a-menu 的要求。 */
const selectedKeys = computed(() => [String(route.name || '')])

/** 点菜单跳转。 */
function handleSelect(info: { key: string | number }): void {
  router.push({ name: String(info.key) })
}
</script>

<template>
  <div class="sidebar">
    <div class="brand" :class="{ collapsed: props.collapsed }">
      <span class="logo">A</span>
      <span v-if="!props.collapsed" class="name">
        {{ isDeveloper ? 'AToolBox 插件开发者后台' : 'AToolBox 管理后台' }}
      </span>
    </div>

    <a-menu
      mode="inline"
      :theme="isDark ? 'dark' : 'light'"
      :selected-keys="selectedKeys"
      :inline-collapsed="props.collapsed"
      class="menu"
      @click="handleSelect"
    >
      <a-menu-item v-for="item in visibleNavigationRoutes" :key="item.name">
        <template #icon>
          <component :is="NAV_ICONS[item.icon]" />
        </template>
        {{ item.title }}
      </a-menu-item>
    </a-menu>
  </div>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--sidebar-bg);
  border-right: 1px solid var(--border);
  overflow: hidden;
  transition: background-color 0.2s, border-color 0.2s;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 56px;
  padding: 0 18px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-soft);
}

/* 折叠后只剩 logo，居中才不会贴着左边。 */
.brand.collapsed {
  justify-content: center;
  padding: 0;
}

.logo {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-weight: 700;
}

.name {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
}

.menu {
  flex: 1;
  padding-top: 8px;
  overflow-y: auto;
  border-inline-end: none !important;
  background: transparent;
}

/*
 * 选中项固定为天蓝高亮。
 *
 * 不用 a-menu 自带配色：theme="dark" 时它走一套独立的深蓝色板（darkItemSelectedBg），
 * 与这里的 --sidebar-bg 对不上。只能用 :deep 覆盖——antd 4.x 是 CSS-in-JS，
 * CSS 变量传不进组件内部。
 */
.menu :deep(.ant-menu-item-selected) {
  background: var(--sidebar-selected-bg);
  color: var(--accent);
}
</style>
