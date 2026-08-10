import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import { getToken } from './api'

/**
 * 后台路由配置。
 *
 * 用 hash 模式：生产部署时 server 托管在 /admin，history 模式需要让 Express
 * 把 /admin/* 所有子路径都回退到 index.html，配起来多一步且容易漏；hash 模式
 * 自带回退，server 只管托管 /admin 目录即可。
 *
 * 结构是「外壳父路由 + 业务子路由」：侧边栏、页签、顶栏都挂在 layout/index.vue 上，
 * 切页时只重渲染子路由，外壳自身不重建，页签状态才能跨页存活。登录页留在顶层，
 * 它是整屏布局，不该套外壳。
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
    path: '/login',
    name: 'Login',
    component: () => import('./views/Login.vue')
  },
  {
    path: '/',
    component: () => import('./layout/index.vue'),
    redirect: '/dashboard',
    children: [
      {
        path: 'dashboard',
        name: 'Dashboard',
        component: () => import('./views/Dashboard.vue'),
        // 概览是「当前有多少待审、多少用户」的实时快照，缓存住反而会看到过期数字。
        meta: { requiresAuth: true, title: '概览', icon: 'dashboard', keepAlive: false, affix: true }
      },
      {
        path: 'users',
        name: 'Users',
        component: () => import('./views/Users.vue'),
        meta: { requiresAuth: true, title: '用户管理', icon: 'users', keepAlive: true }
      },
      {
        path: 'plugins',
        name: 'Plugins',
        component: () => import('./views/Plugins.vue'),
        meta: { requiresAuth: true, title: '插件审核', icon: 'plugins', keepAlive: true }
      },
      {
        path: 'logs',
        name: 'Logs',
        component: () => import('./views/Logs.vue'),
        meta: { requiresAuth: true, title: '审计日志', icon: 'logs', keepAlive: true }
      },
      {
        path: 'system',
        name: 'System',
        component: () => import('./views/System.vue'),
        // 与概览同理：运行时长、内存、数据库连接状态都是实时快照，缓存住会看到过期值。
        meta: { requiresAuth: true, title: '系统设置', icon: 'system', keepAlive: false }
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
  history: createWebHashHistory(import.meta.env.BASE_URL),
  routes
})

/** 路由守卫：未登录跳到登录页。 */
router.beforeEach((to, _from, next) => {
  if (to.meta.requiresAuth && !getToken()) {
    next({ name: 'Login', query: { redirect: to.fullPath } })
    return
  }
  if (to.name === 'Login' && getToken()) {
    next({ name: 'Dashboard' })
    return
  }
  next()
})

export default router
