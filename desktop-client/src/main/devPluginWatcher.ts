import { existsSync, watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'

/**
 * 本地调试插件的 dist 目录监听。
 *
 * 调试期的节奏是「改源码 → 构建 → 看效果」，中间那一步点「重新加载」对同一个目录要重复几十次。
 * 这里把 dist 的变化接成一条自动触发的信号，主进程收到后走一遍和手动重载完全相同的登记流程。
 *
 * 不依赖 Electron：烟测（scripts/smoke-dev-plugin-watch.ts）直接拉起它验证防抖与过滤，
 * 那些才是这段代码真正容易写错的地方。
 *
 * 为什么还要盯父目录：构建器 clean 时会整个删掉 dist 再重建，而 Windows 上的递归监听
 * 在目录被删后既不报错也不再送事件——只看 dist 自己的话，重建之后一条事件都收不到，
 * 「实时更新」就在最需要它的时候悄悄失效了。父目录的非递归监听能稳定拿到 dist 这个
 * 条目的新建/删除，据此把递归监听接回去。
 */

/** 单个插件目录的监听状态。 */
type WatchedRoot = { directory: string; watcher: FSWatcher; timer: NodeJS.Timeout | null }

const watchedRoots = new Map<string, WatchedRoot>()
// 已挂上监听的插件目录：编码 → 监听状态。

const parentWatchers = new Map<string, FSWatcher>()
// 父目录监听：父目录路径 → 监听器。多个插件落在同一个目录时共用一条。

const registeredDirectories = new Map<string, string>()
// 最近一次 sync 给的登记表：编码 → 目录。父目录事件靠它判断该重建哪个插件。

let changeHandler: ((code: string) => void) | null = null
// 目录变化后的回调，由主进程注入。

/**
 * 防抖窗口。
 *
 * 一次构建会连着写几十个文件，事件是成串来的。不合并的话每次写都会重新登记一遍，
 * revision 会飙到几百，插件窗口也会被反复 reload。600ms 大致是「构建器停手」到
 * 「下一个文件落盘」之间的间隔。
 */
const debounceMs = 600

/** 注册目录变化回调；传 null 取消。 */
export function setDevPluginChangeHandler(handler: ((code: string) => void) | null): void {
  changeHandler = handler
}

/**
 * 这个文件的变化是否值得触发一次重载。
 *
 * dist 是构建产物，绝大多数变化都该响应；真正要挡掉的是构建过程中的噪音：
 * 编辑器/构建器的临时文件、sourcemap，以及被一起拷进来的依赖目录。
 */
function isRelevantChange(filename: string): boolean {
  const normalized = filename.replace(/\\/g, '/')
  // 部分平台（以及递归监听的某些实现）给不出文件名。这时只能保守触发：
  // 多刷一次没有副作用，漏掉一次就等于用户看着旧界面。
  if (!normalized) return true
  if (normalized.split('/').includes('node_modules')) return false
  const name = normalized.slice(normalized.lastIndexOf('/') + 1)
  if (!name) return false
  // 点开头的是 vite 临时文件、.DS_Store 之类。
  if (name.startsWith('.')) return false
  if (name.endsWith('~') || name.endsWith('.swp') || name.endsWith('.tmp')) return false
  // sourcemap 变了不影响插件行为，重载只是白 reload 一次。
  if (/\.map$/i.test(name)) return false
  return true
}

/** 把该插件的一串文件事件合并成一次回调。 */
function schedule(code: string): void {
  const entry = watchedRoots.get(code)
  // 监听可能在事件到达前就被撤掉了。
  if (!entry) return
  if (entry.timer) clearTimeout(entry.timer)
  entry.timer = setTimeout(() => {
    entry.timer = null
    changeHandler?.(code)
  }, debounceMs)
  // 定时器不该拖着进程不退出：应用关掉时这些监听一并作废。
  entry.timer.unref?.()
}

/** 给一个插件目录挂监听。目录不存在或平台不支持递归监听时静默跳过。 */
function startRoot(code: string, directory: string): void {
  let watcher: FSWatcher
  try {
    watcher = watch(directory, { recursive: true, persistent: false }, (_event, filename) => {
      if (!isRelevantChange(String(filename || ''))) return
      schedule(code)
    })
  } catch {
    // 目录被移走、无读权限、平台不支持 recursive：这一轮先不监听。
    // 父目录监听会在它重新出现时把这条接回来。
    return
  }
  watcher.on('error', () => {
    // 监听本身出错了就别留着：下次父目录事件或 sync 会重建。
    stopRoot(code)
  })
  watchedRoots.set(code, { directory, watcher, timer: null })
}

/** 撤掉一个插件目录的监听（不动登记表）。 */
function stopRoot(code: string): void {
  const entry = watchedRoots.get(code)
  if (!entry) return
  if (entry.timer) clearTimeout(entry.timer)
  try {
    entry.watcher.close()
  } catch {
    /* 已经关掉了 */
  }
  watchedRoots.delete(code)
}

/**
 * 按登记表核对某个插件的监听是否还该存在、还活着。
 *
 * 目录被删时先把监听撤掉（留着也收不到东西），重建后由同一条路再挂上。
 */
function refreshRoot(code: string): void {
  const directory = registeredDirectories.get(code)
  // 该插件当前的登记目录；没有登记就什么都不做。
  if (!directory) {
    stopRoot(code)
    return
  }
  const entry = watchedRoots.get(code)
  if (entry && entry.directory !== directory) stopRoot(code)
  if (!existsSync(directory)) {
    stopRoot(code)
    return
  }
  if (!watchedRoots.has(code)) startRoot(code, directory)
}

/** 父目录里有条目变化：重建那些落在该父目录下的插件监听。 */
function handleParentChange(parent: string, filename: string): void {
  const name = String(filename || '')
  for (const [code, directory] of registeredDirectories) {
    if (dirname(directory) !== parent) continue
    // 拿不到文件名时只能全部核对一遍；拿得到就只处理对应的那一个。
    if (name && basename(directory) !== name) continue
    refreshRoot(code)
  }
}

/** 确保这些父目录都挂上了监听。 */
function syncParentWatchers(parents: Set<string>): void {
  for (const [parent, watcher] of parentWatchers) {
    if (parents.has(parent)) continue
    try {
      watcher.close()
    } catch {
      /* 已经关掉了 */
    }
    parentWatchers.delete(parent)
  }
  for (const parent of parents) {
    if (parentWatchers.has(parent) || !existsSync(parent)) continue
    try {
      const watcher = watch(parent, { persistent: false }, (_event, filename) => handleParentChange(parent, String(filename || '')))
      watcher.on('error', () => {
        try {
          watcher.close()
        } catch {
          /* 已经关掉了 */
        }
        parentWatchers.delete(parent)
      })
      parentWatchers.set(parent, watcher)
    } catch {
      // 父目录不可读：和 dist 一样，等下一次 sync 再试。
    }
  }
}

/**
 * 让监听集合与当前登记表保持一致。
 *
 * 会被 readData 这条路频繁调到（每次 IPC 都读一遍数据），所以必须是幂等的：
 * 编码与目录都没变就什么都不做，只增删真正变了的那几条。
 */
export function syncDevPluginWatchers(roots: Iterable<[string, string]>): void {
  registeredDirectories.clear()
  const parents = new Set<string>()
  // 需要盯父目录的路径。
  for (const [code, directory] of roots) {
    if (!code || !directory) continue
    registeredDirectories.set(code, directory)
    parents.add(dirname(directory))
  }
  for (const [code, entry] of watchedRoots) {
    if (registeredDirectories.get(code) === entry.directory) continue
    stopRoot(code)
  }
  for (const code of registeredDirectories.keys()) {
    const directory = registeredDirectories.get(code) as string
    // 目录已经不在时别去 watch：fs.watch 会抛 ENOENT。父目录监听会在它回来时补上。
    if (!watchedRoots.has(code) && existsSync(directory)) startRoot(code, directory)
  }
  syncParentWatchers(parents)
}

/** 撤掉单个插件目录的监听（登记被移除时调用）。父目录监听跟着回收。 */
export function stopDevPluginWatcher(code: string): void {
  stopRoot(code)
  registeredDirectories.delete(code)
  const parents = new Set<string>()
  // 登记表里剩下的目录各自需要的父目录。
  for (const item of registeredDirectories.values()) parents.add(dirname(item))
  syncParentWatchers(parents)
}

/** 撤掉全部监听。 */
export function stopDevPluginWatchers(): void {
  for (const code of Array.from(watchedRoots.keys())) stopRoot(code)
  syncParentWatchers(new Set())
  registeredDirectories.clear()
}

/** 当前正在监听的插件编码，供冒烟脚本核对。 */
export function listWatchedDevPlugins(): string[] {
  return Array.from(watchedRoots.keys()).sort()
}
