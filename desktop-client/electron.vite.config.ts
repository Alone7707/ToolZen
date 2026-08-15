import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

const rootPath = __dirname
// 项目根目录路径。
const rendererDevPort = 4390
// 避开 Windows 系统保留范围的渲染进程开发端口。
// 该保留范围每次重启后可能漂移，可用 netsh interface ipv4 show excludedportrange protocol=tcp 复查。

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: resolve(rootPath, 'src/main/index.ts')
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
