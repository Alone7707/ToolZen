import { createMemoryHistory, createRouter, createWebHistory, type RouteRecordRaw, type Router } from 'vue-router'

/**
 * 官网路由。
 *
 * **history 模式**，与后台的 hash 模式刻意不同。后台选 hash 的理由（见 src/router.ts）是
 * 「托管在 /admin 子路径，history 要让 Express 把 /admin/* 全回退到 index.html」；官网这边
 * 三个条件都反过来：托管在站点根、# 后面的路径搜索引擎不识别、而且每条路由都在构建期
 * 预渲染成了一个真实的 HTML 文件，Express 直接命中文件，根本不需要通配回退。
 *
 * 导出的是**工厂函数而不是单例**：预渲染要在同一个 Node 进程里渲染多条路由，共用一个 router
 * 实例会串状态；而且 createWebHistory 会读 window，在 Node 里直接抛，SSR 必须换成
 * createMemoryHistory。
 */
const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'Home',
    component: () => import('./views/Home.vue')
  },
  {
    path: '/plugins',
    name: 'Plugins',
    component: () => import('./views/Plugins.vue')
  },
  {
    path: '/download',
    name: 'Download',
    component: () => import('./views/Download.vue')
  },
  {
    /**
     * 显式的 /404 只为预渲染服务：构建期需要一个确定的路径把 NotFound 渲染成 404.html，
     * 交给 Express 在路径没匹配上时带 404 状态码吐出去。用户不会主动访问这个地址。
     */
    path: '/404',
    name: 'NotFound',
    component: () => import('./views/NotFound.vue')
  },
  {
    // 客户端路由跳到不存在的地址时（比如手工改地址栏）也落到同一个视图。
    path: '/:pathMatch(.*)*',
    name: 'NotFoundCatchAll',
    component: () => import('./views/NotFound.vue')
  }
]

/**
 * 构建期要预渲染的路由，以及各自产出的模板文件名。
 *
 * **新增路由必须同步加进这份清单**，否则构建期不会为它生成 HTML，线上直接 404。
 * 这是这套方案唯一需要手工同步的地方。
 *
 * 文件写到 server/public/site-templates/ 而不是 public/site/：后者是 Express 的静态资源根，
 * 放进去就等于把「还没替换占位符」的半成品 HTML 直接暴露到公网，爬虫会抓到一堆 __SITE_NAME__。
 * 模板放在静态目录之外，绕过 Express 就一个字都拿不到。
 */
export const PRERENDER_ROUTES = [
  { path: '/', file: 'index.html' },
  { path: '/plugins', file: 'plugins.html' },
  { path: '/download', file: 'download.html' },
  { path: '/404', file: '404.html' }
]

/**
 * 建一个路由实例。浏览器里用 history，预渲染时用内存路由。
 *
 * 滚动行为：带锚点就平滑滚到锚点，前进后退恢复原位置，其余回到顶部。首屏那个副按钮的地址
 * 是后台配的（SITE_SECONDARY_URL），填成 #features 这类站内锚点时不处理就点了没有任何反应。
 */
export function createSiteRouter(): Router {
  return createRouter({
    history: import.meta.env.SSR ? createMemoryHistory() : createWebHistory(),
    routes,
    scrollBehavior: (to, _from, savedPosition) => {
      if (to.hash) return { el: to.hash, behavior: 'smooth' }
      if (savedPosition) return savedPosition
      return { top: 0 }
    }
  })
}
