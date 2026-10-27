/**
 * 验证**打包产物**（release/win-unpacked）里的输入模拟原生依赖能真的加载。
 *
 * ## 为什么要单独验这一步
 *
 * 开发态和 out/ 产物都正常，不代表装到用户机器上也正常。打包后主进程代码在
 * `resources/app.asar/out/main/index.js`，而 native 依赖在 `resources/node_modules`——
 * **模块解析要从 asar 内部往上找到 resources 那一层**。这一步算错，用户看到的就是
 * 「输入模拟不可用」，而开发态一切正常。
 *
 * ## 为什么用 Node 而不是起打包的 exe
 *
 * 打包后的 `ToolZen.exe` 的 main 固定指向 asar 内的入口，不接受外部脚本参数。
 * 而这一步要验的是**模块解析**（纯路径计算），不必真的把整个宿主拉起来——
 * 用 Node 复刻同一套解析规则就够，而且跑得快、不弹窗口。
 *
 * 跑法：node scripts/verify-input-simulate-packaged.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const unpackedDir = resolve(process.cwd(), 'desktop-client', 'release', 'win-unpacked')
// 打包产物目录（electron-builder --dir 的落点）。
const resourcesDir = join(unpackedDir, 'resources')
// resources 目录：asar 与 node_modules 都在这里。

const results = []
// 每一项：{ label, pass, detail }

/** 记录一项结果。 */
function check(label, pass, detail = '') {
  results.push({ label, pass, detail })
  console.log(`  ${pass ? '✅' : '❌'} ${label}${detail ? ' — ' + detail : ''}`)
}

async function run() {
  console.log('\n=== 打包产物里的输入模拟原生依赖 ===')
  console.log(`  产物目录: ${unpackedDir}`)

  if (!existsSync(resourcesDir)) {
    check('打包产物存在', false, `找不到 ${resourcesDir}，先跑一次 electron-builder --dir`)
    return
  }

  const asarPath = join(resourcesDir, 'app.asar')
  const nodeModulesDir = join(resourcesDir, 'node_modules')
  check('app.asar 存在', existsSync(asarPath), asarPath)
  check('resources/node_modules 存在', existsSync(nodeModulesDir), nodeModulesDir)

  const nativeBinary = join(nodeModulesDir, '@nut-tree-fork', 'libnut-win32', 'build', 'Release', 'libnut.node')
  check('原生二进制 libnut.node 已随包带上', existsSync(nativeBinary), nativeBinary)

  /*
   * 复刻产品代码的解析方式。
   *
   * 产品代码在 `app.asar/out/main/index.js` 里调 `createRequire(import.meta.url)`，
   * asar 是虚拟路径，Node 的解析器会把它当成普通目录逐级向上找 node_modules ——
   * 于是找到 `resources/node_modules`。这里以同样深度的假路径为基准，验证那条向上查找能成功。
   */
  const virtualMain = join(resourcesDir, 'app.asar', 'out', 'main', 'index.js')
  const requireFromBundle = createRequire(virtualMain)

  try {
    const resolvedPath = requireFromBundle.resolve('@nut-tree-fork/nut-js')
    check('从 asar 内的 main 能解析到 nut-js', resolvedPath.includes('resources'), resolvedPath)
  } catch (error) {
    check('从 asar 内的 main 能解析到 nut-js', false, error instanceof Error ? error.message : String(error))
  }

  // 真正加载并调用原生 API：这一步才证明 .node 二进制被正确加载（而不只是 JS 文件在）。
  try {
    const nut = requireFromBundle('@nut-tree-fork/nut-js')
    check('导出完整（keyboard / mouse / Key / getActiveWindow）',
      Boolean(nut.keyboard?.pressKey && nut.mouse?.setPosition && nut.Key && nut.getActiveWindow))

    const pos = await nut.mouse.getPosition()
    check('原生二进制可执行（读到鼠标位置）',
      typeof pos.x === 'number' && typeof pos.y === 'number', `pos=${JSON.stringify(pos)}`)
  } catch (error) {
    check('加载并调用打包产物里的 nut-js', false, error instanceof Error ? error.message : String(error))
  }

  // asar 里确实打进了我们改过的输入模拟代码（防止「改了源码但忘了重新构建」）。
  if (existsSync(asarPath)) {
    const raw = readFileSync(asarPath, 'latin1')
    check('asar 内含输入模拟的 IPC handler', raw.includes('input:simulate-key') && raw.includes('input:paste-text'))
    check('asar 内的 nut-js 是 external（不是被内联进 bundle）', raw.includes('@nut-tree-fork/nut-js'))
  }
}

run().then(() => {
  const failed = results.filter((item) => !item.pass)
  console.log(`\n=== ${failed.length ? String(failed.length) + ' 项失败' : '全部通过'} ===`)
  process.exitCode = failed.length ? 1 : 0
}).catch((error) => {
  console.error('[verify] FAIL', error)
  process.exitCode = 1
})
