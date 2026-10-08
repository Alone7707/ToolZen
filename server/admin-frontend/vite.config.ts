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
    // 5174 与 vite 默认的 5173 都落在 Windows 的保留端口范围里（本机实测被圈进 5107-5206），
    // 表现是启动时报 EACCES: permission denied —— 那不是端口被占用，是系统拒绝绑定，换端口才行；
    // 而且这份范围每次重启还会漂移：3300 原本在安全区，后来被 Hyper-V/winnat 的
    // 3214-3313 动态预留吞掉，于是同一条报错又出现了一次（3300 上没有任何进程监听，报的却是
    // 「拒绝访问」而不是「已被占用」，就是被预留而不是被占用的证据）。4700 后来同样被吞
    //（落进 4655-4754），说明在动态范围里「挑一段最宽的空隙」只是拖时间，不是解法。
    //
    // 所以现在直接选到动态端口范围之外：本机 MaxUserPort=15000，动态范围是 1024-15000，
    // Hyper-V/winnat 的预留只在这段里发生，15470 落在外面，不会再被预留，也不会随重启漂移。
    // 真要钉在动态范围里，可以用管理员身份把端口从动态预留中摘出来，一次即可长期有效：
    //   netsh int ipv4 add excludedportrange protocol=tcp startport=4700 numberofports=1 store=persistent
    // 哪天又起不来，先复查当前预留区间（报错只在 netsh 输出里能看到原因），或用
    // TOOLZEN_SITE_DEV_PORT 临时换一个，不必改代码：
    //   netsh interface ipv4 show excludedportrange protocol=tcp
    port: Number(process.env.TOOLZEN_SITE_DEV_PORT) || 15470,
    // 开发时把接口代理到本地 server，避免跨域；生产是同源，不走这段。
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:15192',
        changeOrigin: true
      },
      // 插件包静态目录也一起代理：图标可以是包内的图片，列表里要按 /store-packages/...
      // 直接显示出来；不代理的话开发时全是裂图，生产同源没这个问题。
      '/store-packages': {
        target: 'http://127.0.0.1:15192',
        changeOrigin: true
      }
    }
  }
}))
