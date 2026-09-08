import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { setUnauthorizedHandler } from './api'
import { logout } from './session'
import { applyTheme } from './stores/theme'
import { applySiteSettings } from './site/settings'
import { activateSiteTheme } from './site/theme'
import { fetchSiteSettings } from './site/api'
import { syncSiteSeo } from './site/seo'
// antd 的 reset 必须排在 style.css 之前：后者要能覆盖组件库的基础样式。
import 'ant-design-vue/dist/reset.css'
import './style.css'
import './site/style.css'

/** 判断当前地址是否属于后台管理界面。 */
function isAdminPath(path: string): boolean {
  return path === '/admin' || path.startsWith('/admin/')
}

/** 根据当前界面切换对应的主题状态和 HTML 主题属性。 */
function syncThemeForRoute(path: string): void {
  if (isAdminPath(path)) {
    applyTheme()
    return
  }
  activateSiteTheme()
}

// 令牌失效时统一回登录页。注册在这里而不是 api.ts 里，避免 api ↔ router 循环依赖。
setUnauthorizedHandler(() => {
  logout()
  if (router.currentRoute.value.name !== 'Login') {
    router.replace({ name: 'Login', query: { redirect: router.currentRoute.value.fullPath } })
  }
})

const app = createApp(App)
// Vue 应用实例。

syncThemeForRoute(window.location.pathname)
syncSiteSeo(window.location.pathname)
router.afterEach((to) => {
  syncThemeForRoute(to.path)
  syncSiteSeo(to.path)
})

app.use(router).mount('#app')

fetchSiteSettings()
  .then(applySiteSettings)
  .then(() => syncSiteSeo(router.currentRoute.value.path))
  .catch(() => {
    // 接口不可用时保留前端兜底配置，页面仍可展示。
  })
