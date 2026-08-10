<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  BulbFilled,
  BulbOutlined,
  DownOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  UserOutlined
} from '@ant-design/icons-vue'
import UserAvatar from '../components/UserAvatar.vue'
import { isAdmin, isFounder, logout, session } from '../session'
import { isMobile } from '../stores/responsive'
import { isDark, toggleTheme } from '../stores/theme'

/**
 * 顶栏：折叠按钮 + 面包屑 + 主题开关 + 账号菜单。
 *
 * 账号区从原来的侧边栏底部搬到这里：侧边栏折叠后只剩 64px，放不下昵称与角色标签。
 *
 * 手机端没有侧边栏可折叠，面包屑（「后台 / 用户管理」）在窄屏上也只是重复信息，
 * 都换成当前页标题一行。
 *
 * 「我的信息」的入口在这个下拉里，不在侧边栏也不在底部标签栏：
 * 它是账号自身的设置，不是一个业务模块；底部标签栏也已经有 5 项，等分到第 6 项就点不准了。
 */

defineProps<{ collapsed: boolean }>()
const emit = defineEmits<{ (event: 'toggle-collapse'): void }>()

const route = useRoute()
// 当前路由。
const router = useRouter()
// 路由实例。

/** 面包屑：从 matched 里取有标题的层级，外壳父路由没标题会被自动跳过。 */
const breadcrumbs = computed(() =>
  route.matched.filter((item) => item.meta?.title).map((item) => String(item.meta.title))
)

/** 手机端顶栏显示的当前页标题。取面包屑最末级，与页签标题同源。 */
const currentTitle = computed(() => breadcrumbs.value[breadcrumbs.value.length - 1] || '后台')

/** 当前账号实际生效的身份标签。 */
const roleTag = computed(() => {
  if (isFounder.value) return { color: 'gold', label: '创始人' }
  // 环境变量指定的管理员 role 仍是 user，光看 role 会显示错，这里用 isAdmin。
  if (isAdmin.value) return { color: 'red', label: '管理员' }
  if (session.user?.isDeveloper) return { color: 'blue', label: '开发者' }
  return { color: 'default', label: '普通用户' }
})

/** 头像上的首字由 UserAvatar 自己算，这里只把名字传过去。 */
const displayName = computed(() => session.user?.nickname || session.user?.username || '—')

/** 打开我的信息。 */
function openProfile(): void {
  router.push({ name: 'Profile' })
}

/** 退出并回登录页。 */
function handleLogout(): void {
  logout()
  router.replace({ name: 'Login' })
}
</script>
<template>
  <header class="navbar">
    <a-button v-if="!isMobile" type="text" class="collapse" @click="emit('toggle-collapse')">
      <MenuUnfoldOutlined v-if="collapsed" />
      <MenuFoldOutlined v-else />
    </a-button>

    <a-breadcrumb v-if="!isMobile" class="crumbs">
      <a-breadcrumb-item>后台</a-breadcrumb-item>
      <a-breadcrumb-item v-for="title in breadcrumbs" :key="title">{{ title }}</a-breadcrumb-item>
    </a-breadcrumb>
    <h1 v-else class="crumbs page-title">{{ currentTitle }}</h1>

    <div class="right">
      <a-tooltip :title="isDark ? '切换到浅色主题' : '切换到深色主题'">
        <a-button type="text" class="theme-toggle" @click="toggleTheme">
          <BulbFilled v-if="isDark" />
          <BulbOutlined v-else />
        </a-button>
      </a-tooltip>

      <a-dropdown placement="bottomRight">
        <div class="account">
          <UserAvatar :src="session.user?.avatar" :name="displayName" :size="26" />
          <span class="name">{{ displayName }}</span>
          <DownOutlined class="caret" />
        </div>

        <template #overlay>
          <a-menu>
            <a-menu-item key="identity">
              <div class="identity">
                <div class="identity-name">{{ session.user?.username || '—' }}</div>
                <a-tag :color="roleTag.color" class="identity-tag">{{ roleTag.label }}</a-tag>
              </div>
            </a-menu-item>
            <a-menu-divider />
            <a-menu-item key="profile" @click="openProfile">
              <UserOutlined />
              我的信息
            </a-menu-item>
            <a-menu-item key="logout" @click="handleLogout">
              <LogoutOutlined />
              退出登录
            </a-menu-item>
          </a-menu>
        </template>
      </a-dropdown>
    </div>
  </header>
</template>

<style scoped>
.navbar {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 56px;
  padding: 0 16px 0 8px;
  background: var(--header-bg);
  border-bottom: 1px solid var(--border);
  transition: background-color 0.2s, border-color 0.2s;
}

.collapse {
  font-size: 16px;
}

.crumbs {
  flex: 1;
  min-width: 0;
}

/* 手机端顶栏用当前页标题顶替面包屑，占同一个位置。 */
.page-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.theme-toggle {
  font-size: 16px;
}

.account {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background 0.15s;
}

.account:hover {
  background: var(--accent-soft);
}

.name {
  font-size: 13px;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.caret {
  font-size: 10px;
  color: var(--text-faint);
}

/* 下拉顶部的身份块：只做展示，点它不触发任何动作。 */
.identity {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: default;
}

.identity-name {
  font-size: 13px;
  color: var(--text);
}

.identity-tag {
  margin-inline-end: 0;
}

@media (max-width: 767.98px) {
  .navbar {
    padding: 0 8px 0 14px;
  }

  /* 手机端只留头像 + 箭头。昵称在 390px 上挤掉标题的位置，
     真要看用户名，下拉里的身份块写得更全。 */
  .name {
    display: none;
  }
}
</style>
