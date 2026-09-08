import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import Components from 'unplugin-vue-components/vite'
import { AntDesignVueResolver } from 'unplugin-vue-components/resolvers'

/**
 * 官网与后台共用的前端构建配置。
 *
 * 产物由统一前端站点部署，使用根路径资源；后台路由本身通过 /admin 前缀区分。
 */
export default defineConfig(({ command }) => ({
  base: '/',
  publicDir: fileURLToPath(new URL('./site-public', import.meta.url)),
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
    // 前端产物留在本项目 dist，部署时由前端站点托管，API 镜像不包含它。
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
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
        target: 'http://127.0.0.1:4392',
        changeOrigin: true
      }
    }
  }
}))
