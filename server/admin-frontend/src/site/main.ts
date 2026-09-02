import { createApp, createSSRApp } from 'vue'
import App from './App.vue'
import { fetchSiteSettings } from './api'
import { createSiteRouter } from './router'
import { applySiteSettings } from './settings'
import { syncFromDocument } from './theme'
import './style.css'

/**
 * 官网客户端入口。
 *
 * createSSRApp 还是 createApp，取决于页面上的 HTML 是不是预渲染出来的：
 *   - 生产：Express 吐的是构建期渲染好的 HTML，这里必须 createSSRApp 走 hydrate。用 createApp
 *     会把已有 DOM 整个丢掉重画，白丢一次首屏。
 *   - dev：vite 吐的是空壳 site.html，没有任何服务端渲染结果，hydrate 无从对齐，必须 createApp。
 */
const app = import.meta.env.DEV ? createApp(App) : createSSRApp(App)
// 应用实例。
const router = createSiteRouter()
// 路由实例。

app.use(router)

// 把主题状态校准到内联脚本已经写好的 data-theme 上，详见 theme.ts。
syncFromDocument()

/**
 * 等路由就绪再挂载。
 *
 * 路由组件是异步的，不等它解析完就 hydrate，Vue 会拿一个还没加载完的组件去对齐已有 DOM，
 * 对不上就整棵子树重画。
 */
router.isReady().then(() => {
  app.mount('#app')
})

/**
 * 只有拿不到注入配置时才去请求一次。
 *
 * 生产环境 Express 已经把同一份配置写进了 window.__SITE__，再 fetch 就是白多一个往返；
 * dev 下没有 Express 的注入，需要自己去取，否则页面上全是兜底文案。
 */
if (!window.__SITE__) {
  fetchSiteSettings()
    .then(applySiteSettings)
    .catch(() => {
      // 接口不可用就继续用兜底文案，官网是纯展示页，没有必须联网才能看的内容。
    })
}
