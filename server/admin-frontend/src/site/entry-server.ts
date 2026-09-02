import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import App from './App.vue'
import { createSiteRouter } from './router'

/**
 * 预渲染入口，由 scripts/prerender.mjs 在构建期调用。
 *
 * 每条路由都新建一个 app 和 router：Vue 的应用实例是有状态的，复用会把上一条路由的渲染结果
 * 串到下一条里。
 *
 * 这里渲染出来的文案全是占位符（见 settings.ts 的 PLACEHOLDER_SETTINGS），真值由 Express
 * 在响应时替换。所以构建期不需要数据库、也不需要跑起服务端。
 */
export async function render(url: string): Promise<string> {
  const app = createSSRApp(App)
  // 本次渲染的应用实例。
  const router = createSiteRouter()
  // 本次渲染的路由实例。
  app.use(router)
  await router.push(url)
  await router.isReady()
  return renderToString(app)
}

/**
 * 转出预渲染清单，供 scripts/prerender.mjs 使用。
 *
 * 那个脚本是 .mjs、直接跑在 Node 里，读不了 TS，所以清单只能顺着这个已经被打成 JS 的入口
 * 出去，不能让它自己去 import router.ts。
 */
export { PRERENDER_ROUTES } from './router'
