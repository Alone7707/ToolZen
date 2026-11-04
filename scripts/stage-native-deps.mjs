/**
 * 把 nut-js 的原生依赖树**按原样**复制到打包目录，供 electron-builder 一起带上。
 *
 * ## 为什么需要这一步
 *
 * nut-js 在 `electron.vite.config.ts` 里被设成 **external**：它不能打进 bundle。
 * 原因见那边注释——它靠 `bindings("libnut")` 按**相对 require 的模块目录**一层层找
 * `.node` / `.dll`，打进 bundle 之后那些文件根本不在产物里，找的目录也全错。
 *
 * 但主进程的打包配置里 `files` 写着 `!node_modules/**`（项目其它依赖都已经内联进 bundle，
 * 不需要 node_modules）。于是 external 的 nut-js 在打包产物里**没有对应文件**——
 * 装到用户机器上就是 `MODULE_NOT_FOUND`，而且只有真去点「模拟按键」时才会发现。
 *
 * 所以：构建后把 nut-js 及其完整依赖树复制到 `build/native-deps/node_modules/`，
 * 再由 package.json 的 `extraResources` 把整个目录放进 resources/node_modules。
 * Electron 主进程的模块解析会从 `resources/app.asar/out/main/index.js` 往上找，
 * 找到 `resources/node_modules`，路径关系与开发态一致。
 *
 * ## 为什么是「完整依赖树」而不是只挑几个包
 *
 * nut-js 依赖 jimp（图像处理，用于屏幕找图），jimp 又拉了一大串。手挑必然漏，
 * 漏了的表现是「某些功能在开发态好、打包后炸」。这里用 Node 自己的解析规则走一遍，
 * 拿到的一定是运行期真正会 require 到的那批。
 *
 * 跑法：node scripts/stage-native-deps.mjs；electron-builder 通过客户端目录内的入口调用。
 */

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const rootDir = resolve(decodeURIComponent(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
// 仓库根目录。
const sourceRoot = join(rootDir, 'desktop-client', 'node_modules', '@nut-tree-fork', 'nut-js')
// nut-js 在 desktop-client 的 node_modules 下。
const stageDir = join(process.cwd(), 'build', 'native-deps', 'node_modules')
// 落点：electron-builder 跑 beforePack 时的 cwd 就是 desktop-client。

/**
 * 从 `fromDir` 开始按 Node 的解析规则找一个包的真实目录。
 *
 * 与 Node 的算法一致：先看自己的 node_modules，再逐级往上——pnpm 的符号链接布局靠这个走通。
 */
function resolvePackageDir(fromDir, name) {
  let current = fromDir
  while (true) {
    const candidate = join(current, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/** 深度优先收集依赖树（包名 → 真实目录）。 */
function collectDependencies(entryDir) {
  const packages = new Map()
  /** 递归。 */
  const walk = (pkgDir) => {
    // pnpm 用实路径去重：同一个包被多个依赖引用时只复制一次。
    if (packages.has(pkgDir)) return
    const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
    packages.set(pkgDir, manifest.name)
    // optionalDependencies 也要走：libnut 的三个平台包就挂在 optional 里，
    // 少走这一支，Windows 的 .node 文件就不会被带上。
    const deps = { ...manifest.dependencies, ...manifest.optionalDependencies }
    for (const name of Object.keys(deps)) {
      const depDir = resolvePackageDir(dirname(pkgDir), name)
      if (depDir) walk(depDir)
    }
  }
  walk(entryDir)
  return packages
}

/** 主流程。 */
function main() {
  if (!existsSync(sourceRoot)) {
    console.error(`[stage-native-deps] 找不到 nut-js：${sourceRoot}`)
    console.error('  先跑 pnpm install 装依赖。')
    process.exitCode = 1
    return
  }

  // 每次重来：残留的旧文件会让「到底带了哪个版本」变得无法判断。
  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })

  const packages = collectDependencies(realpathSync(sourceRoot))
  let total = 0

  for (const [pkgDir, name] of packages) {
    // 保持包的相对层级：`@scope/name` 要复制成 `node_modules/@scope/name`。
    const target = join(stageDir, name)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(pkgDir, target, { recursive: true, dereference: true })
    total += 1
  }

  console.log(`[stage-native-deps] 已复制 ${String(total)} 个包到 ${stageDir}`)
  // 关键文件单独确认一下：原生二进制没带上，等于整个功能不可用。
  const nativeBinary = join(stageDir, '@nut-tree-fork', 'libnut-win32', 'build', 'Release', 'libnut.node')
  if (process.platform === 'win32') {
    if (existsSync(nativeBinary)) {
      console.log('[stage-native-deps] ✅ 原生二进制已就位：libnut-win32/build/Release/libnut.node')
    } else {
      console.error('[stage-native-deps] ❌ 原生二进制缺失，打包后输入模拟会不可用')
      process.exitCode = 1
    }
  }
}

/*
 * 两种用法都要支持：
 * - `node scripts/stage-native-deps.mjs`：直接跑，手动确认依赖带全了没有；
 * - 经 desktop-client/build/stage-native-deps.mjs 挂到 `beforePack`：那边要求导出**一个函数**。
 *
 * 直接 `main()` 会让 beforePack 拿到 undefined，报一句完全无关的
 * `handler is not a function`——排查起来得绕一圈才找到这里。
 */
export default main

// 被直接执行（而不是被 import）时立即跑一遍。
if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  main()
}
