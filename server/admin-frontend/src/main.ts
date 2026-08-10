import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { setUnauthorizedHandler } from './api'
import { logout } from './session'
import { applyTheme } from './stores/theme'
// antd 的 reset 必须排在 style.css 之前：后者要能覆盖组件库的基础样式。
import 'ant-design-vue/dist/reset.css'
import './style.css'

// 令牌失效时统一回登录页。注册在这里而不是 api.ts 里，避免 api ↔ router 循环依赖。
setUnauthorizedHandler(() => {
  logout()
  if (router.currentRoute.value.name !== 'Login') {
    router.replace({ name: 'Login', query: { redirect: router.currentRoute.value.fullPath } })
  }
})

// 兜底同步一次 data-theme。防闪白的真正保障在 index.html 的内联脚本里——
// 这里是 module，等同 defer，赶不上首次绘制。
applyTheme()

createApp(App).use(router).mount('#app')
