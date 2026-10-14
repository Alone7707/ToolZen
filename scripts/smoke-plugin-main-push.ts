/**
 * 搜索推送注册表（7 级能力 `feature:mainpush`）的验证。
 *
 * 验的是 `renderer/src/utils/mainPushRegistry.ts` 这个纯逻辑模块：注册 / 注销、
 * 结果的逐条收窄、条数上限、异常隔离，以及最要紧的一条——**注销的归属校验**。
 *
 * 为什么这几条值得钉住：注册表是搜索框的**按键热路径**（用户每敲一个字都会查一次），
 * 而写进它的是三方插件的回调。两种失效方式都不会报错，只会让搜索框悄悄变坏：
 * - 收窄不严：插件返回一条没有 id 的结果，用户选中后宿主回传一个空 id，插件自己对不上；
 * - 注销不带归属校验：插件重挂时新实例的登记被旧实例的注销抹掉，搜索从此拿不到它的结果。
 *
 * 不需要 Electron：这个模块刻意只依赖 JS 内置（不 import vue、不碰 window），就是为了能这样直接跑。
 * 用法：npx tsx scripts/smoke-plugin-main-push.ts
 */

import {
  collectMainPushItems,
  hasMainPushProvider,
  notifyMainPushSelect,
  registerMainPushProvider,
  unregisterMainPushProvider
} from '../desktop-client/src/renderer/src/utils/mainPushRegistry'

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

function run(): void {
  // 下面第 4、5 两节会故意让 provider / 选中回调抛错。注册表把它们就地消化并打一行
  // `[plugin:xxx] onMainPush 回调异常` 到 stderr——**那是隔离逻辑在正常工作，不是失败**。
  // 真正的判定只看最后那几行 `✅` 与结尾的结论。
  console.log('（下面若出现 [plugin:...] 回调异常 的堆栈，是第 4/5 节在故意触发异常隔离，属预期输出）')

  // ---- 1. 注册、查询、调用 ----
  {
    const plugin = 'smoke_push_a'
    assert(!hasMainPushProvider(plugin), '未注册时应当回 false')
    assert(collectMainPushItems(plugin, 'x').length === 0, '未注册时应当回空数组')
    const unregister = registerMainPushProvider(plugin, (query) => [{ id: 'i1', title: 'T' + query }])
    assert(hasMainPushProvider(plugin), '注册后应当回 true')
    const items = collectMainPushItems(plugin, 'abc')
    assert(items.length === 1 && items[0].title === 'Tabc', '查询词应当原样传给 provider')
    unregister()
    assert(!hasMainPushProvider(plugin), '注销后应当回 false')
    assert(collectMainPushItems(plugin, 'x').length === 0, '注销后不再有结果')
    checks.push('注册 / 查询 / 注销的基本链路')
  }

  // ---- 2. 结果逐条收窄：坏项丢弃，好项保留 ----
  {
    const plugin = 'smoke_push_narrow'
    registerMainPushProvider(plugin, () => [
      { id: 'ok', title: '好的' },
      { id: '', title: '缺 id' },
      { id: 'noTitle', title: '' },
      { id: 123, title: 'id 是数字' },
      { title: '完全没有 id' },
      null,
      'not an object',
      { id: 'ok2', title: '另一个好的', description: 'd', icon: 'x' }
    ] as never)
    const items = collectMainPushItems(plugin, 'q')
    assert(items.length === 2, `应当只留 2 条合法结果，实际 ${items.length}`)
    assert(items[0].id === 'ok' && items[1].id === 'ok2', '保留的应当是那两条字段齐全的')
    assert(items[1].description === 'd' && items[1].icon === 'x', '可选字段应当保留')
    unregisterMainPushProvider(plugin)
    checks.push('结果逐条收窄：缺 id / 缺 title / 非对象一律丢弃，合法项保留')
  }

  // ---- 3. 条数上限 ----
  {
    const plugin = 'smoke_push_limit'
    registerMainPushProvider(plugin, () => Array.from({ length: 50 }, (_item, index) => ({ id: 'i' + index, title: 't' + index })))
    const items = collectMainPushItems(plugin, 'q')
    assert(items.length === 8, `条数上限应当是 8，实际 ${items.length}`)
    // 取的是前 8 条，不是随机 8 条。
    assert(items[0].id === 'i0' && items[7].id === 'i7', '应当按顺序取前 8 条')
    unregisterMainPushProvider(plugin)
    checks.push('单插件结果上限 8 条，按顺序取前 8')
  }

  // ---- 4. 异常隔离：provider 抛错不能把搜索框带崩 ----
  {
    const plugin = 'smoke_push_throw'
    registerMainPushProvider(plugin, () => { throw new Error('插件炸了') })
    const items = collectMainPushItems(plugin, 'q')
    assert(Array.isArray(items) && items.length === 0, 'provider 抛错应当回空数组而不是把异常冒出去')
    // 非数组返回值同样按「这一轮没有结果」处理。
    registerMainPushProvider(plugin, () => 'not an array' as never)
    assert(collectMainPushItems(plugin, 'q').length === 0, 'provider 回非数组应当回空数组')
    unregisterMainPushProvider(plugin)
    checks.push('provider 抛错 / 回非数组都回空数组（搜索框是热路径，不能被打断）')
  }

  // ---- 5. 选中回传 ----
  {
    const plugin = 'smoke_push_select'
    const seen: string[] = []
    registerMainPushProvider(plugin, () => [], (id) => seen.push(id))
    assert(notifyMainPushSelect(plugin, 'picked') === true, '有登记时应当回 true')
    assert(seen.length === 1 && seen[0] === 'picked', '选中的 id 应当原样传给插件')
    // 没登记选中处理的插件：如实回 false。
    registerMainPushProvider(plugin, () => [])
    assert(notifyMainPushSelect(plugin, 'x') === false, '没登记 onSelect 时应当回 false')
    // 选中回调抛错也要吞掉并回 false。
    registerMainPushProvider(plugin, () => [], () => { throw new Error('选中炸了') })
    assert(notifyMainPushSelect(plugin, 'x') === false, '选中回调抛错应当回 false 而不是冒出去')
    unregisterMainPushProvider(plugin)
    assert(notifyMainPushSelect(plugin, 'x') === false, '注销后应当回 false')
    checks.push('选中回传：id 原样传递，未登记 / 抛错都回 false')
  }

  // ---- 6. 注销的归属校验（本次最要紧的一条）----
  {
    const plugin = 'smoke_push_owner'
    const oldUnregister = registerMainPushProvider(plugin, () => [{ id: 'old', title: '旧实例' }])
    // 模拟插件重挂：新实例顶上来。
    registerMainPushProvider(plugin, () => [{ id: 'new', title: '新实例' }])
    // 旧实例此时才卸载，调它自己的注销函数——**不能**把新实例的登记抹掉。
    oldUnregister()
    assert(hasMainPushProvider(plugin), '旧实例注销后，新实例的登记必须还在')
    const items = collectMainPushItems(plugin, 'q')
    assert(items.length === 1 && items[0].id === 'new', `应当仍拿到新实例的结果，实际 ${JSON.stringify(items)}`)
    unregisterMainPushProvider(plugin)
    checks.push('注销带归属校验：插件重挂后旧实例注销不会误删新实例的登记')
  }

  // ---- 7. 空插件编码：不可索引，安全空转 ----
  {
    const unregister = registerMainPushProvider('', () => [{ id: 'x', title: 'y' }])
    assert(!hasMainPushProvider(''), '空编码不该被登记')
    assert(collectMainPushItems('', 'q').length === 0, '空编码查询回空数组')
    unregister()
    checks.push('空插件编码不登记、不查询（安全空转）')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin main-push: 注册表验证通过')
}

try {
  run()
} catch (error) {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
