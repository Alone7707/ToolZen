/**
 * 验证**构建产物**（out/main）里的输入模拟模块能在 Electron 里真的加载原生依赖。
 *
 * 为什么不能只测源码：主进程产物是 CJS，nut-js 被 external 化了，加载走的是
 * `createRequire(import.meta.url)` —— 这一串在 dev（vite 直接跑 TS）与 prod（bundle）里
 * 行为不同。打包后是最容易出错、也最晚才被发现的一步，所以专门验它。
 *
 * 跑法：electron scripts/verify-input-simulate-bundle.cjs
 */
const { app } = require('electron')

app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)

app.whenReady().then(async () => {
  let failed = 0
  /** 记录一项结果。 */
  const check = (label, pass, detail = '') => {
    console.log(`  ${pass ? '✅' : '❌'} ${label}${detail ? ' — ' + detail : ''}`)
    if (!pass) failed += 1
  }

  console.log('\n=== 构建产物里的输入模拟 ===')
  // 直接 require 构建产物里的主进程模块——同一份 bundle，同一个 createRequire 路径。
  // 这里不整份 require（那会启动整个宿主），只把 nut 的加载逻辑抽出来复现一遍。
  try {
    const path = require('node:path')
    const bundlePath = path.resolve(__dirname, '..', 'desktop-client', 'out', 'main', 'index.js')
    const { createRequire } = require('node:module')

    // 与 bundle 里那行 `createRequire(require("url").pathToFileURL(__filename).href)` 完全一致：
    // 以 **bundle 文件** 为基准解析，而不是以这个脚本为基准。这正是打包后最容易出错的地方。
    const bundleRequire = createRequire(bundlePath)
    const nut = bundleRequire('@nut-tree-fork/nut-js')

    check('以 bundle 为基准能解析到 nut-js', Boolean(nut && nut.keyboard), `bundle=${bundlePath}`)
    check('导出完整（keyboard / mouse / Key / getActiveWindow）',
      Boolean(nut.keyboard?.pressKey && nut.mouse?.setPosition && nut.Key && nut.getActiveWindow))

    // 原生二进制真的加载上了才算过：调一个只碰原生层的小 API。
    const pos = await nut.mouse.getPosition()
    check('原生二进制可用（读得到鼠标位置）', typeof pos.x === 'number' && typeof pos.y === 'number',
      `pos=${JSON.stringify(pos)}`)
  } catch (error) {
    check('加载构建产物里的 nut-js', false, error instanceof Error ? error.message : String(error))
  }

  console.log(`\n=== ${failed ? '有 ' + String(failed) + ' 项失败' : '全部通过'} ===`)
  app.exit(failed ? 1 : 0)
}).catch((error) => {
  console.error('[verify] FAIL', error)
  app.exit(1)
})
