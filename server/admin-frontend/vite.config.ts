import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import Components from 'unplugin-vue-components/vite'
import { AntDesignVueResolver } from 'unplugin-vue-components/resolvers'

/**
 * 后台管理前端构建配置。
 *
 * base 必须是 '/admin/'：产物由 server 托管在 /admin 子路径下，
 * 默认的 '/' 会让 index.html 里的资源引用指向站点根目录而 404。
 */
export default defineConfig(({ command }) => ({
  base: '/admin/',
  plugins: [
    vue(),
    Components({
      dts: command === 'serve' ? 'components.d.ts' : false,
      resolvers: [
        AntDesignVueResolver({
          importStyle: false // 使用 CSS，不用 less
        })
      ]
    })
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  build: {
    // 产物直接落到 server 的静态目录，Dockerfile 与裸机部署都从这里取。
    outDir: fileURLToPath(new URL('../public/admin', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        /**
         * 把 echarts 单拆一个 chunk。
         *
         * 不拆的话它会被并进概览页的 chunk——概览是登录后的落地页，等于每次改概览的代码
         * 都让用户重下一份 300KB 的图表库。拆开后 echarts 的文件名不变，浏览器缓存能一直命中。
         */
        manualChunks: (id) => (id.includes('node_modules/echarts') || id.includes('node_modules/zrender')
          ? 'echarts'
          : undefined)
      }
    }
  },
  server: {
    port: 5174,
    // 开发时把接口代理到本地 server，避免跨域；生产是同源，不走这段。
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true
      }
    }
  }
}))
