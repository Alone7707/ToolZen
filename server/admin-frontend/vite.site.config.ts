import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * 开发服务器上把页面请求指向 site.html。
 *
 * vite dev 的默认行为是拿 <root>/index.html 应付 '/' 和 SPA 回退，而这个包根下的 index.html
 * 是**后台**的入口——不改的话 localhost:5175 打开的是后台管理页。官网又是 history 模式，
 * /download、/404 这些地址同样需要落到 site.html 上。
 *
 * 只认 Accept 里带 text/html 的请求：/src/*.ts、/@vite/client、/api/* 这些要的是 JS 或 JSON，
 * 误改它们的 url 会让整个开发服务器起不来。
 */
function siteDevEntry(): Plugin {
  return {
    name: 'site-dev-entry',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        const path = (request.url || '/').split('?')[0]
        // 去掉查询串的请求路径。
        const wantsHtml = String(request.headers.accept || '').includes('text/html')
        // 是否在要一个页面。
        if (wantsHtml && !path.startsWith('/@') && !path.startsWith('/api/')) request.url = '/site.html'
        next()
      })
    }
  }
}

/**
 * 官网构建配置。
 *
 * 为什么官网和后台是**同一个包、两份配置、两次构建**，而不是一次多入口构建：
 * 一次 vite build 只有一个 base 和一个 outDir，而后台要 '/admin/' + public/admin，
 * 官网要 '/' + public/site。合成一次构建就必须改后台的 base 和产物位置，连带 Express 的
 * 静态挂载、Dockerfile、.gitignore 全要动——那就不是「不影响当前」了。
 *
 * 共用一个包换来的是：一套 node_modules、一份 vue/vue-router 版本、一份 tsconfig，
 * 而且 Docker 里那个已经装好依赖的 admin-builder 阶段可以顺手把官网也构建出来。
 *
 * 这份配置刻意**不引 unplugin-vue-components 和 ant-design-vue**：官网一个组件库组件都不用，
 * 引了只是让每个访客多下几十 KB。
 */
export default defineConfig(({ isSsrBuild }) => ({
  base: '/',
  plugins: [vue(), siteDevEntry()],
  /**
   * 官网自己的静态目录。
   *
   * 不用默认的 public/：那是后台的，里面的东西会被拷进官网产物。这里只放官网要的产品截图，
   * 它们需要稳定的 URL——服务端要把 /product-light.png 写进 Open Graph 的图片地址，
   * 带内容哈希的文件名没法在服务端拼出来。
   *
   * SSR 那次构建不需要拷静态文件，产物只是个给 Node 用的渲染函数。
   */
  publicDir: isSsrBuild ? false : fileURLToPath(new URL('./site-public', import.meta.url)),
  build: {
    /**
     * 客户端产物落到 server 的官网静态目录；SSR 产物落到包内的临时目录。
     *
     * 两个 outDir 必须分开：SSR 那次构建带 emptyOutDir，指同一个目录会把刚构建好的
     * 客户端资源全清掉。.site-ssr 是纯中间产物，构建完只被 prerender 脚本读一次。
     */
    outDir: fileURLToPath(new URL(isSsrBuild ? './.site-ssr' : '../public/site', import.meta.url)),
    emptyOutDir: true,
    // SSR 构建的入口。客户端构建时留空，走下面 rollupOptions 里的 HTML 入口。
    ssr: isSsrBuild ? fileURLToPath(new URL('./src/site/entry-server.ts', import.meta.url)) : undefined,
    rollupOptions: isSsrBuild
      ? undefined
      : {
          // 入口是 site.html 而不是 index.html——index.html 是后台的入口，两者同在包根下。
          input: fileURLToPath(new URL('./site.html', import.meta.url))
        }
  },
  server: {
    // 5174 是后台开发服务器的端口，官网另开一个，两边可以同时跑。
    port: 5175,
    // 开发时把接口代理到本地 server，避免跨域；生产是同源，不走这段。
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4392',
        changeOrigin: true
      }
    }
  }
}))
