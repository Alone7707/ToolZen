import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { getToken } from './api'
import { hasAdminPermission, restore, session } from './session'
import type { AdminPermission, UserRole } from './types'

/**
 * 官网与后台共用的前端路由配置。
 *
 * 官网使用根路径，后台使用 /admin 前缀；所有页面由一次 Vite 构建输出为同一份 SPA。
 * 后台外壳仍然使用父子路由，确保侧边栏、页签和顶栏在业务页面切换时保持状态。
 */

/** 路由 meta 的形状。集中声明一次，各处（侧边栏 / 面包屑 / 页签）读同一份定义。 */
declare module 'vue-router' {
  interface RouteMeta {
    /** 需要登录才能访问。 */
    requiresAuth?: boolean
    /** 页面标题：侧边栏文字、面包屑、页签标题的唯一来源。 */
    title?: string
    /** 导航图标键名，映射见 layout/navigation.ts 的 NAV_ICONS（侧边栏与底部标签栏共用）。 */
    icon?: string
    /** 是否缓存该页（keep-alive）。这是配置缓存的唯一入口。 */
    keepAlive?: boolean
    /** 固定页签：常驻页签栏且不可关闭。 */
    affix?: boolean
    /** 访问页面所需的后台权限。 */
    permission?: AdminPermission
    /** 允许访问页面的账号角色；未设置时不额外限制角色。 */
    roles?: UserRole[]
    /**
     * 不出现在侧边栏与底部标签栏，但仍有标题（面包屑、页签照常）。
     *
     * 「我的信息」用它：它是账号菜单里的一项，不是一个业务模块。
     * 底部标签栏已经有 5 项，等分到第 6 项每格就窄于 64px，点不准且标题要截断。
     */
    hidden?: boolean
  }
}

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: () => import('./site/App.vue'),
    children: [
      {
        path: '',
        name: 'SiteHome',
        component: () => import('./site/views/Home.vue')
      },
      {
        path: 'plugins',
        name: 'SitePlugins',
        component: () => import('./site/views/Plugins.vue')
      },
      {
        path: 'download',
        name: 'SiteDownload',
        component: () => import('./site/views/Download.vue')
      },
      {
        path: ':pathMatch(.*)*',
        name: 'SiteNotFound',
        component: () => import('./site/views/NotFound.vue')
      }
    ]
  },
  {
    path: '/admin/login',
    name: 'Login',
    component: () => import('./views/Login.vue')
  },
  {
    path: '/admin',
    component: () => import('./layout/index.vue'),
    redirect: '/admin/dashboard',
    children: [
      {
        path: 'dashboard',
        name: 'Dashboard',
        component: () => import('./views/Dashboard.vue'),
        // 概览是「当前有多少待审、多少用户」的实时快照，缓存住反而会看到过期数字。
        meta: { requiresAuth: true, title: '概览', icon: 'dashboard', keepAlive: false, affix: true, permission: 'dashboard.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'users',
        name: 'Users',
        component: () => import('./views/Users.vue'),
        meta: { requiresAuth: true, title: '用户管理', icon: 'users', keepAlive: true, permission: 'users.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'developer-applications',
        name: 'DeveloperApplications',
        component: () => import('./views/DeveloperApplications.vue'),
        // 与概览同理：待审队列是实时的，缓存住会看到已经处理过的申请还挂在列表里。
        meta: { requiresAuth: true, title: '开发者申请', icon: 'applications', keepAlive: false, permission: 'developer-applications.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'plugins',
        name: 'Plugins',
        component: () => import('./views/Plugins.vue'),
        meta: { requiresAuth: true, title: '插件审核', icon: 'plugins', keepAlive: true, permission: 'plugins.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'feedback',
        name: 'Feedback',
        component: () => import('./views/Feedback.vue'),
        // 与概览同理：待处理队列是实时的，缓存住会看到已经回复完的反馈还挂在待处理里。
        meta: { requiresAuth: true, title: '意见反馈', icon: 'feedback', keepAlive: false, permission: 'feedback.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'logs',
        name: 'Logs',
        component: () => import('./views/Logs.vue'),
        meta: { requiresAuth: true, title: '审计日志', icon: 'logs', keepAlive: true, permission: 'logs.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'system',
        name: 'System',
        component: () => import('./views/System.vue'),
        // 缓存：这一页只剩图床与打赏两个配置块，没有实时数据会过期，缓存住反而能让
        // 切走再回来时未保存的改动还在。（原来不缓存是因为这页还兼着运行时长那些实时快照。）
        meta: { requiresAuth: true, title: '系统设置', icon: 'system', keepAlive: true, permission: 'system.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'site-settings',
        name: 'SiteSettings',
        component: () => import('./views/SiteSettings.vue'),
        // 整页都是待编辑的表单，没有实时数据；缓存保住草稿，改一半去看别处再回来不必重填。
        meta: { requiresAuth: true, title: '官网设置', icon: 'siteSettings', keepAlive: true, permission: 'system.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'email-settings',
        name: 'EmailSettings',
        component: () => import('./views/EmailSettings.vue'),
        meta: { requiresAuth: true, title: '邮件设置', icon: 'mail', keepAlive: true, permission: 'system.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'security-settings',
        name: 'SecuritySettings',
        component: () => import('./views/SecuritySettings.vue'),
        meta: { requiresAuth: true, title: '安全设置', icon: 'security', keepAlive: true, permission: 'system.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'ai-settings',
        name: 'AiSettings',
        component: () => import('./views/AiSettings.vue'),
        // 缓存保住改一半的表单；今日用量那块在页面里手动刷新，不必靠 keepAlive 的失效重建。
        meta: { requiresAuth: true, title: 'AI 服务', icon: 'aiChat', keepAlive: true, permission: 'system.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'backups',
        name: 'Backups',
        component: () => import('./views/Backups.vue'),
        // 不缓存：备份文件列表是磁盘上的实时状态，缓存住会看到已经删掉的文件还挂在列表里。
        meta: { requiresAuth: true, title: '数据备份', icon: 'backups', keepAlive: false, permission: 'system.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'runtime',
        name: 'Runtime',
        component: () => import('./views/Runtime.vue'),
        // 与概览同理：运行时长、内存、数据库连接状态都是实时快照，缓存住会看到过期值。
        meta: { requiresAuth: true, title: '运行状态', icon: 'runtime', keepAlive: false, permission: 'system.view', roles: ['founder', 'admin'] }
      },
      {
        path: 'application-releases',
        name: 'ApplicationReleases',
        component: () => import('./views/ApplicationReleases.vue'),
        meta: { requiresAuth: true, title: '应用版本', icon: 'releases', keepAlive: false, permission: 'releases.manage', roles: ['founder', 'admin'] }
      },
      {
        path: 'permissions',
        name: 'Permissions',
        component: () => import('./views/Permissions.vue'),
        meta: { requiresAuth: true, title: '权限管理', icon: 'permissions', keepAlive: false, permission: 'permissions.manage', roles: ['founder', 'admin'] }
      },
      {
        path: 'sqlite',
        name: 'SqliteManager',
        component: () => import('./views/SqliteManager.vue'),
        meta: { requiresAuth: true, title: 'SQLite 管理', icon: 'sqlite', keepAlive: false, roles: ['founder'] }
      },
      {
        path: 'plugin-categories',
        name: 'PluginCategories',
        component: () => import('./views/PluginCategories.vue'),
        meta: { requiresAuth: true, title: '插件分类', icon: 'categories', keepAlive: true, permission: 'plugins.view' }
      },
      {
        path: 'developer-plugins',
        name: 'DeveloperPlugins',
        component: () => import('./views/DeveloperPlugins.vue'),
        meta: { requiresAuth: true, title: '上传插件', icon: 'upload', keepAlive: true, affix: true, roles: ['developer'] }
      },
      {
        path: 'developer-guide',
        name: 'DeveloperGuide',
        component: () => import('./views/DeveloperGuide.vue'),
        meta: { requiresAuth: true, title: '开发指南', icon: 'guide', keepAlive: false, roles: ['founder', 'admin', 'developer'] }
      },
      {
        path: 'profile',
        name: 'Profile',
        component: () => import('./views/Profile.vue'),
        // 不缓存：改完资料再进来要看到新值，缓存住会显示改之前的表单。
        // hidden 让它不进侧边栏与底部标签栏，入口在顶栏的账号菜单里。
        meta: { requiresAuth: true, title: '我的信息', keepAlive: false, hidden: true }
      }
    ]
  }
]

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes
})

/** 判断当前账号角色是否符合路由声明。 */
function hasAllowedRole(meta: { roles?: UserRole[] }): boolean {
  const roles = meta.roles
  // 路由允许的角色集合。
  return !roles?.length || Boolean(session.user && roles.includes(session.user.role))
}

/** 返回当前账号有权访问的首个业务页面，均无权限时回到个人资料。 */
function firstAuthorizedRouteName(): string {
  const shell = routes.find((record) => record.path === '/admin')
  // 后台外壳路由。
  const children = 'children' in (shell || {}) ? shell?.children || [] : []
  // 外壳下的业务子路由。
  const first = children.find((record) => record.name !== 'Profile'
    && hasAllowedRole(record.meta || {})
    && (!record.meta?.permission || hasAdminPermission(record.meta.permission)))
  // 第一个有权限的业务页面。
  return String(first?.name || 'Profile')
}

/** 路由守卫：恢复身份并阻止通过地址直接访问无权限页面。 */
router.beforeEach(async (to, _from, next) => {
  if (to.meta.requiresAuth && !getToken()) {
    next({ name: 'Login', query: { redirect: to.fullPath } })
    return
  }
  if (getToken() && !session.user) await restore()
  if (to.meta.requiresAuth && !getToken()) {
    next({ name: 'Login', query: { redirect: to.fullPath } })
    return
  }
  if (to.name === 'Login' && getToken()) {
    next({ name: firstAuthorizedRouteName() })
    return
  }
  if (!hasAllowedRole(to.meta)) {
    next({ name: firstAuthorizedRouteName() })
    return
  }
  if (to.meta.permission && !hasAdminPermission(to.meta.permission)) {
    next({ name: firstAuthorizedRouteName() })
    return
  }
  next()
})

export default router
