import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  listWatchedDevPlugins,
  setDevPluginChangeHandler,
  stopDevPluginWatcher,
  stopDevPluginWatchers,
  syncDevPluginWatchers
} from '../desktop-client/src/main/devPluginWatcher'

/**
 * 调试插件目录监听的冒烟。
 *
 * 自动重载最容易坏在两处：一次构建写几十个文件，没防抖就会反复重新登记；
 * 以及不该响应的东西（sourcemap、临时文件、node_modules）也把插件刷一遍。
 * 这两条都在这里钉死，剩下的只是登记表增删后监听有没有跟着走。
 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

function settle(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

const workspace = mkdtempSync(join(tmpdir(), 'toolzen-dev-plugin-watch-'))
// 冒烟工作目录。
const firstDir = join(workspace, 'first')
// 第一个被监听的插件目录。
const secondDir = join(workspace, 'second')
// 换目录之后的目标。
const changes: string[] = []
// 收到的自动重载回调。

async function run(): Promise<void> {
  mkdirSync(join(firstDir, 'assets'), { recursive: true })
  mkdirSync(join(secondDir, 'assets'), { recursive: true })
  writeFileSync(join(firstDir, 'index.js'), 'export default {}\n', 'utf8')
  writeFileSync(join(secondDir, 'index.js'), 'export default {}\n', 'utf8')

  setDevPluginChangeHandler((code) => changes.push(code))
  syncDevPluginWatchers([['watch_plugin', firstDir]])
  assert(listWatchedDevPlugins().join(',') === 'watch_plugin', '登记后应当开始监听，实际 ' + JSON.stringify(listWatchedDevPlugins()))
  // 给监听器一点时间就位（Windows 上 watcher 建立是异步的）。
  await settle(200)

  // ---- 1. 一次构建的连续写入必须合并成一次回调 ----
  for (let index = 0; index < 6; index += 1) {
    writeFileSync(join(firstDir, 'chunk-' + index + '.js'), 'export default ' + index + '\n', 'utf8')
    await settle(30)
  }
  await settle(1200)
  assert(changes.length === 1, '连续写入应当合并成一次重载，实际触发 ' + changes.length + ' 次')
  assert(changes[0] === 'watch_plugin', '回调应当带上插件编码，实际 ' + JSON.stringify(changes))

  // ---- 2. 噪音文件不该触发 ----
  writeFileSync(join(firstDir, 'index.js.map'), '{}\n', 'utf8')
  writeFileSync(join(firstDir, 'index.js.tmp'), 'x\n', 'utf8')
  writeFileSync(join(firstDir, '.DS_Store'), 'x\n', 'utf8')
  mkdirSync(join(firstDir, 'node_modules', 'dep'), { recursive: true })
  writeFileSync(join(firstDir, 'node_modules', 'dep', 'index.js'), 'export default {}\n', 'utf8')
  await settle(1200)
  assert(changes.length === 1, 'sourcemap / 临时文件 / node_modules 不该触发重载，实际 ' + changes.length + ' 次')

  // ---- 3. 真正的产物变化要触发 ----
  writeFileSync(join(firstDir, 'index.js'), 'export default { changed: true }\n', 'utf8')
  await settle(1200)
  assert(changes.length === 2, '产物变化后应当再触发一次，实际 ' + changes.length + ' 次')

  // ---- 4. 重复 sync 同一条登记不该叠加监听，也不该多触发 ----
  syncDevPluginWatchers([['watch_plugin', firstDir]])
  writeFileSync(join(firstDir, 'index.js'), 'export default { changed: 2 }\n', 'utf8')
  await settle(1200)
  assert(changes.length === 3, '幂等 sync 后应当仍然只触发一次，实际增加到 ' + changes.length + ' 次')

  // ---- 5. 目录变了就换监听 ----
  syncDevPluginWatchers([['watch_plugin', secondDir]])
  writeFileSync(join(firstDir, 'index.js'), 'export default { old: true }\n', 'utf8')
  await settle(1100)
  assert(changes.length === 3, '目录换走之后旧目录的改动不该再触发，实际 ' + changes.length + ' 次')
  writeFileSync(join(secondDir, 'index.js'), 'export default { new: true }\n', 'utf8')
  await settle(1200)
  assert(changes.length === 4, '新目录的改动应当触发，实际 ' + changes.length + ' 次')

  // ---- 6. 撤销登记后彻底安静 ----
  stopDevPluginWatcher('watch_plugin')
  assert(listWatchedDevPlugins().length === 0, '撤销后监听表应当为空，实际 ' + JSON.stringify(listWatchedDevPlugins()))
  writeFileSync(join(secondDir, 'index.js'), 'export default { gone: true }\n', 'utf8')
  await settle(1100)
  assert(changes.length === 4, '撤销之后不该再触发，实际 ' + changes.length + ' 次')

  // ---- 7. 登记换目录后 sync 要跟着换监听 ----
  const movedDir = join(workspace, 'moved')
  renameSync(secondDir, movedDir)
  const thirdDir = join(workspace, 'third')
  mkdirSync(thirdDir, { recursive: true })
  writeFileSync(join(thirdDir, 'index.js'), 'export default { rebuilt: true }\n', 'utf8')
  syncDevPluginWatchers([['watch_plugin', thirdDir]])
  await settle(200)
  writeFileSync(join(thirdDir, 'index.js'), 'export default { rebuilt: 2 }\n', 'utf8')
  await settle(1200)
  assert(changes.length === 5, '换目录后 sync 应当挂上新监听，实际 ' + changes.length + ' 次')

  // ---- 8. 目录被整个删掉再重建（构建器 clean 再 build）：监听要自己接回来 ----
  rmSync(thirdDir, { recursive: true, force: true })
  await settle(300)
  mkdirSync(thirdDir, { recursive: true })
  writeFileSync(join(thirdDir, 'index.js'), 'export default { back: true }\n', 'utf8')
  // 重挂是 1.5 秒后的事，等够再改一次文件。
  await settle(2200)
  writeFileSync(join(thirdDir, 'index.js'), 'export default { back: 2 }\n', 'utf8')
  await settle(1400)
  assert(changes.length === 6, '目录重建后监听应当自己接回来，实际 ' + changes.length + ' 次')

  console.log('smoke-dev-plugin-watch: ok')
}

run()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    setDevPluginChangeHandler(null)
    stopDevPluginWatchers()
    try {
      rmSync(workspace, { recursive: true, force: true })
    } catch {
      /* Windows 上监听未完全释放时会占用目录，清理失败不影响结论 */
    }
    // 监听器留在进程里会吊住事件循环，烟测跑完不退，攒几次就把机器的内存吃光。
    process.exit(process.exitCode || 0)
  })
