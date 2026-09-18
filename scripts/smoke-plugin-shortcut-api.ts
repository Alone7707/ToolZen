/**
 * 插件全局快捷键的渲染层烟测：不启动 Electron，只把 pluginApi 直接跑起来。
 *
 * 主进程那条链（冲突、回收、窗口销毁）由桌面烟测的 runPluginShortcutSmoke 负责；这一份管的是
 * 插件真正摸到的那层：组合键交给宿主、宿主推来的触发打进回调、注册失败如实返回 false、
 * 以及插件退出时宿主被要求注销它占着的快捷键。
 */

type TriggerListener = (payload: { accelerator: string }) => void
type ReleasedListener = (payload: { accelerator: string; reason: string }) => void

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。
const registerCalls: string[] = []
// 交给宿主的注册请求。
const unregisterCalls: string[] = []
// 交给宿主的注销请求。
let registerResult: { ok: boolean; reason?: string } = { ok: true }
// 宿主对下一次注册的回答。
const triggerListeners = new Set<TriggerListener>()
// 宿主推来的触发回调。
const releasedListeners = new Set<ReleasedListener>()
// 宿主推来的失效通知回调。

const bridge = {
  registerPluginShortcut: async (accelerator: string) => {
    registerCalls.push(accelerator)
    return registerResult
  },
  unregisterPluginShortcut: async (accelerator?: string) => {
    unregisterCalls.push(String(accelerator ?? ''))
    return true
  },
  onPluginShortcutTriggered: (callback: TriggerListener) => {
    triggerListeners.add(callback)
    return () => triggerListeners.delete(callback)
  },
  onPluginShortcutReleased: (callback: ReleasedListener) => {
    releasedListeners.add(callback)
    return () => releasedListeners.delete(callback)
  }
}
// 被替换成 bridge 的那部分 window.toolzen。

const windowStub = {
  toolzen: bridge,
  matchMedia: () => ({ matches: false }),
  dispatchEvent: () => true
}
// 插件 API 在宿主里会看到的 window。

const storage = new Map<string, string>()
// localStorage 替身。
;(globalThis as unknown as { window: unknown }).window = windowStub
;(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, String(value)),
  removeItem: (key: string) => storage.delete(key)
}

/** 触发一次宿主推来的热键事件。 */
function emitTrigger(accelerator: string): void {
  for (const listener of triggerListeners) listener({ accelerator })
}

async function run(): Promise<void> {
  const { createPluginApiContext } = await import('../desktop-client/src/renderer/src/utils/pluginApi.ts')
  const context = createPluginApiContext({
    pluginCode: 'shortcut_smoke',
    pluginName: '快捷键烟测',
    permissions: [],
    getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
  })

  // ---- 1. 注册走上宿主，回调由宿主推来的事件触发 ----
  let hits = 0
  // 注册过的回调被触发了几次。
  const registered = await context.api.registerShortcut('CommandOrControl+Shift+K', () => { hits += 1 })
  assert(registered === true, `注册成功时应当返回 true：${JSON.stringify(registered)}`)
  assert(registerCalls.join(',') === 'CommandOrControl+Shift+K', `宿主收到的注册请求不对：${JSON.stringify(registerCalls)}`)
  assert(triggerListeners.size === 1, `宿主触发监听没有挂上：${triggerListeners.size}`)
  emitTrigger('CommandOrControl+Shift+K')
  emitTrigger('CommandOrControl+Shift+J')
  assert(hits === 1, `只有注册过的组合键该打到回调上：hits=${hits}`)
  checks.push('registerShortcut 把组合键交给宿主，触发事件按组合键命中回调')

  // ---- 2. 宿主拒绝时如实返回 false，并且不留下一个不会再响的回调 ----
  registerResult = { ok: false, reason: 'taken' }
  const rejected = await context.api.registerShortcut('CommandOrControl+Shift+L', () => { hits += 100 })
  assert(rejected === false, `宿主拒绝时应当返回 false：${JSON.stringify(rejected)}`)
  emitTrigger('CommandOrControl+Shift+L')
  assert(hits === 1, `注册失败的组合键不该触发回调：hits=${hits}`)
  registerResult = { ok: true }
  checks.push('注册被宿主拒绝（被占用）时返回 false，且不会留下幽灵回调')

  // ---- 3. 注销交给宿主，本地回调也随之摘掉 ----
  const unregistered = await context.api.unregisterShortcut('CommandOrControl+Shift+K')
  assert(unregistered === true, `注销应当返回 true：${JSON.stringify(unregistered)}`)
  assert(unregisterCalls.join(',') === 'CommandOrControl+Shift+K', `宿主收到的注销请求不对：${JSON.stringify(unregisterCalls)}`)
  emitTrigger('CommandOrControl+Shift+K')
  assert(hits === 1, `注销之后不该再触发回调：hits=${hits}`)
  checks.push('unregisterShortcut 同时清掉宿主侧登记与本地回调')

  // ---- 4. 同一个实例重复注册同一个组合键：换掉回调，不重复登记 ----
  let secondHits = 0
  // 第二次注册挂上去的回调被触发了几次。
  await context.api.registerShortcut('CommandOrControl+Shift+K', () => { secondHits += 1 })
  emitTrigger('CommandOrControl+Shift+K')
  assert(secondHits === 1 && hits === 1, `重复注册应当换掉回调而不是叠加：secondHits=${secondHits} hits=${hits}`)
  checks.push('同一组合键重复注册是替换（最后一次注册的回调生效）')

  // ---- 5. 插件退出：宿主被要求注销这个窗口名下的全部快捷键 ----
  unregisterCalls.length = 0
  context.emitOut()
  assert(unregisterCalls.length === 1 && unregisterCalls[0] === '', `插件退出应当让宿主注销全部快捷键：${JSON.stringify(unregisterCalls)}`)
  emitTrigger('CommandOrControl+Shift+K')
  assert(secondHits === 1, `插件退出之后回调不该再被触发：secondHits=${secondHits}`)
  assert(triggerListeners.size === 0, `插件退出应当摘掉宿主的触发监听：${triggerListeners.size}`)
  checks.push('emitOut 之后宿主收到「注销全部」，本地监听与回调一并清空')

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin shortcut api: 渲染层验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
