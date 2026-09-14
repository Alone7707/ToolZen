<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { isDeveloper } from '../session'
import { isDark } from '../stores/theme'
import { visibleNavigationGroups, NAV_ICONS } from './navigation'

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

/** 展开着的二级菜单。 */
const openKeys = ref<string[]>([])

/** 当前页面所在的那一组，用来把它默认展开。 */
const activeGroupKey = computed(() => {
  const group = visibleNavigationGroups.value.find((item) => item.items.some((child) => child.name === route.name))
  // 命中当前路由的分组。
  return group && group.items.length > 1 ? group.key : ''
})

// 切页面时把当前那一组展开；用户手动收起过的组，下一次切到别处再回来会重新展开。
watch([activeGroupKey, () => props.collapsed], () => {
  openKeys.value = activeGroupKey.value ? [activeGroupKey.value] : []
}, { immediate: true })

/** 点菜单跳转。 */
function handleSelect(info: { key: string | number }): void {
  router.push({ name: String(info.key) })
}
</script>

<template>
  <div class="sidebar">
    <div class="brand" :class="{ collapsed: props.collapsed }">
      <img class="logo" src="../assets/app-icon.png" alt="ToolZen" draggable="false" />
      <span v-if="!props.collapsed" class="name">
        {{ isDeveloper ? 'ToolZen 插件开发者后台' : 'ToolZen 管理后台' }}
      </span>
    </div>

    <a-menu
      mode="inline"
      :theme="isDark ? 'dark' : 'light'"
      :selected-keys="selectedKeys"
      :open-keys="props.collapsed ? [] : openKeys"
      :inline-collapsed="props.collapsed"
      class="menu"
      @click="handleSelect"
      @open-change="(keys: (string | number)[]) => { openKeys = keys.map(String) }"
    >
      <template v-for="group in visibleNavigationGroups" :key="group.key">
        <!-- 只有一个页面的分组摊平成一级菜单：为「概览」多套一层展开没有意义。 -->
        <a-menu-item v-if="group.items.length === 1" :key="group.items[0].name">
          <template #icon>
            <component :is="NAV_ICONS[group.items[0].icon]" />
          </template>
          {{ group.items[0].title }}
        </a-menu-item>
        <a-sub-menu v-else :key="group.key">
          <template #icon>
            <component :is="NAV_ICONS[group.icon]" />
          </template>
          <template #title>{{ group.title }}</template>
          <a-menu-item v-for="item in group.items" :key="item.name">
            <template #icon>
              <component :is="NAV_ICONS[item.icon]" />
            </template>
            {{ item.title }}
          </a-menu-item>
        </a-sub-menu>
      </template>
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
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 8px;
  object-fit: contain;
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
  /* 与 .app-main 同理：菜单项增减时不让滚动条把菜单文字挤动。 */
  scrollbar-gutter: stable;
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
