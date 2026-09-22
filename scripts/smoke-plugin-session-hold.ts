/**
 * 会话重置持有的渲染层烟测：不启动 Electron，只把 pluginApi 与登记表跑起来。
 *
 * 这块最容易错的两处：
 *  - 持有登记表要真的挡住渲染层的隐藏重置（光设主进程那侧没用，卸载插件页的是渲染层定时器）；
 *  - 插件退出（emitOut）必须按令牌释放，否则主窗口 webContents 复用会让会话再也不重置。
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

const windowStub = {
  toolzen: {
    minimizeWindow: () => undefined,
    showMainWindow: async () => true,
    isWindowActive: async () => false
  },
  matchMedia: () => ({ matches: false }),
  dispatchEvent: () => true
}

async function run(): Promise<void> {
  ;(globalThis as unknown as { window: unknown }).window = windowStub

  const { createPluginApiContext } = await import('../desktop-client/src/renderer/src/utils/pluginApi.ts')
  const { isSessionHoldActive, sessionHoldCount } = await import('../desktop-client/src/renderer/src/utils/sessionHold.ts')

  /** 造一个带持有回调的 api 上下文。 */
  function makeApi(code: string) {
    const changes: boolean[] = []
    const context = createPluginApiContext({
      pluginCode: code,
      pluginName: code,
      permissions: [],
      getEnterAction: () => ({ code: 'main', type: 'none', payload: '' }),
      onSessionHoldChange: () => changes.push(isSessionHoldActive())
    })
    return { api: context.api, context, changes }
  }

  // ---- 1. 默认不持有 ----
  {
    const { api } = makeApi('hold_a')
    assert(isSessionHoldActive() === false, '默认不该有持有')
    assert(sessionHoldCount() === 0, `默认持有数应为 0：${sessionHoldCount()}`)
    assert((await api.holdSessionReset(true)) === true, 'hold(true) 应回 true')
    assert(isSessionHoldActive() === true, 'hold 之后应处于持有状态')
    // 立刻释放，别把持有留给后面的用例（否则计数断言会被它干扰）。
    await api.holdSessionReset(false)
    assert(sessionHoldCount() === 0, `释放后应归零：${sessionHoldCount()}`)
    checks.push('默认无持有；hold(true) 生效、hold(false) 释放')
  }

  // ---- 2. 持有期间挡住宿主；重复 hold 不叠加 ----
  // 两个不同插件实例各持一个；b 重复 hold 三次也只算一个。
  const a = makeApi('hold_a2')
  const b = makeApi('hold_b')
  {
    await a.api.holdSessionReset(true)
    assert(isSessionHoldActive() === true, 'hold 之后应处于持有状态')
    await b.api.holdSessionReset(true)
    await b.api.holdSessionReset(true)
    await b.api.holdSessionReset(true)
    assert(sessionHoldCount() === 2, `两个插件各持一个，重复 hold 不该叠加：${sessionHoldCount()}`)
    checks.push('多个插件各持一个；同一插件重复 hold 不叠加')
  }

  // ---- 3. 一个插件释放不影响另一个（复用同一个上下文，令牌才对得上） ----
  {
    assert((await b.api.holdSessionReset(false)) === false, 'hold(false) 应回 false')
    assert(isSessionHoldActive() === true, '另一个插件还持着，整体仍应处于持有状态')
    assert(sessionHoldCount() === 1, `释放后应只剩一个持有：${sessionHoldCount()}`)
    // 收尾：把 a 也放掉，后面的用例从干净状态开始。
    await a.api.holdSessionReset(false)
    assert(sessionHoldCount() === 0, `全部释放后应归零：${sessionHoldCount()}`)
    checks.push('按令牌释放：一个插件释放不影响同时持有的另一个')
  }

  // ---- 4. 插件退出（emitOut）自动释放——这是防「会话再也不重置」的关键 ----
  {
    const { api, context } = makeApi('hold_c')
    await api.holdSessionReset(true)
    assert(isSessionHoldActive() === true, 'hold 之后应处于持有状态')
    // 模拟插件被切走 / 卸载。
    context.emitOut()
    assert(isSessionHoldActive() === false, 'emitOut 之后持有必须被释放，否则会话再也不重置')
    assert(sessionHoldCount() === 0, `emitOut 后持有数应为 0：${sessionHoldCount()}`)
    // 再退出一次不该出问题（幂等）。
    context.emitOut()
    assert(sessionHoldCount() === 0, '重复 emitOut 不该出问题')
    checks.push('emitOut 自动释放持有（防主窗口 webContents 复用导致永不重置），且幂等')
  }

  // ---- 5. 持有变化会通知宿主（宿主据此取消/重排隐藏重置计时） ----
  {
    const { api, changes } = makeApi('hold_d')
    await api.holdSessionReset(true)
    await api.holdSessionReset(false)
    assert(changes.length === 2, `申请与释放各通知一次：${JSON.stringify(changes)}`)
    assert(changes[0] === true && changes[1] === false, `通知内容应是持有状态变化：${JSON.stringify(changes)}`)
    // 重复 hold 不该重复通知。
    const { api: api2, changes: changes2 } = makeApi('hold_e')
    await api2.holdSessionReset(true)
    await api2.holdSessionReset(true)
    assert(changes2.length === 1, `重复 hold 只通知一次：${JSON.stringify(changes2)}`)
    await api2.holdSessionReset(false)
    checks.push('持有变化通知宿主；重复 hold 不重复通知')
  }

  // ---- 6. hideMainWindowKeepAlive：一次搞定「收起窗口 + 别卸载我」 ----
  {
    let minimized = 0
    ;(windowStub.toolzen as { minimizeWindow: () => void }).minimizeWindow = () => { minimized += 1 }
    const { api, changes } = makeApi('hold_f')
    api.hideMainWindowKeepAlive()
    assert(minimized === 1, `应当收起一次窗口：${minimized}`)
    assert(isSessionHoldActive() === true, 'keepAlive 默认应取持有')
    assert(changes.length === 1, 'keepAlive 应通知一次持有变化')
    // 显式传 false：收起窗口但不持有。
    api.hideMainWindowKeepAlive(false)
    assert(minimized === 2, `应当再收起一次窗口：${minimized}`)
    assert(isSessionHoldActive() === false, 'keepAlive(false) 应释放持有')
    assert(changes.length === 2, `keepAlive(false) 应通知一次释放：${JSON.stringify(changes)}`)
    checks.push('hideMainWindowKeepAlive 一次完成取持有 + 收窗口；传 false 只收窗口不持有')
  }

  // ---- 7. 不需要权限：没有任何 permissions 也能用 ----
  {
    const { api } = makeApi('hold_g')
    // 上面所有用例用的都是 permissions: []，能跑到这里就说明没有被权限门拦住。
    const held = await api.holdSessionReset(true)
    assert(held === true, '无权限声明时 holdSessionReset 仍应生效（它不需要权限）')
    api.hideMainWindowKeepAlive()
    assert(isSessionHoldActive() === true, '无权限声明时 keepAlive 仍应生效')
    await api.holdSessionReset(false)
    checks.push('holdSessionReset / hideMainWindowKeepAlive 不需要任何权限声明')
  }
}

run().then(() => {
  console.log(checks.map((item) => '  ✅ ' + item).join('\n'))
  console.log('\nplugin session hold: 渲染层验证通过')
}).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
