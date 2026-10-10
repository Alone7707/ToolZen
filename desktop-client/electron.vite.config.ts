import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

const rootPath = __dirname
// 项目根目录路径。
const rendererDevPort = 15471
// 渲染进程开发端口，刻意选在动态端口范围之外。
// 原来的 4390 当年也标着「避开系统保留范围」，后来仍被 Hyper-V/winnat 的动态预留吞掉
// （本机实测落进 4314-4413，与隔壁 4392 同一块），启动时报 EACCES: permission denied —— 
// 那不是端口被占用，是系统拒绝绑定。根因是本机 MaxUserPort=15000 把动态端口范围压成了
// 1024-15000，而预留只发生在这段区间里，所以这段里的号无论挑得多空都只是拖时间。
// 15471 在 15000 以上，不会被预留。哪天又起不来，用下面这条复查当前区间：
//   netsh interface ipv4 show excludedportrange protocol=tcp

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: resolve(rootPath, 'src/main/index.ts'),
        /*
         * 把 dbus-next 里那句用不到的 `require('x11')` 换成本地替身。
         *
         * dbus-next 的 lib/address-x11.js 有个从不被调用的函数里写着 require('x11')，
         * rollup 会把它提升到 chunk 顶层——于是模块一加载就 MODULE_NOT_FOUND，
         * 而 portal 注册整体在 try/catch 里，快捷键会**静默地修不好**。
         * 详见 src/main/x11Unavailable.ts。
         */
        external: [],
        plugins: [
          {
            name: 'toolzen-replace-dbus-x11',
            resolveId(source: string) {
              return source === 'x11' ? resolve(rootPath, 'src/main/x11Unavailable.ts') : null
            }
          }
        ]
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        input: resolve(rootPath, 'src/preload/index.ts')
      }
    }
  },
  renderer: {
    root: resolve(rootPath, 'src/renderer'),
    plugins: [vue()],
    server: {
      host: '127.0.0.1',
      port: rendererDevPort,
      strictPort: false
    }
  }
})
