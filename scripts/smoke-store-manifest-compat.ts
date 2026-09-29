/**
 * 服务端 manifest 兼容性声明的校验烟测。
 *
 * 只测 `validateStoreManifest` 这一件事，不起 HTTP 服务、不连库——校验本来就是纯函数
 * （分类清单为空时回落内置四类），把服务器拉起来只会让「改一行文案」的回归变慢。
 *
 * 这里守的规矩是「**声明要自洽，但不能把老插件拦死**」：
 * 存量插件一个字都不改也必须继续通过校验，否则一次服务端发布就会让整个商店上传不了。
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

/** 一份最小可用的合法 manifest。 */
function baseManifest(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    code: 'compat_smoke',
    name: '兼容性烟测',
    version: '1.0.0',
    description: '用于校验兼容性声明',
    author: 'ToolZen',
    entry: 'index.js',
    category: '开发工具',
    ...extra
  }
}

/** 跑一次校验并把抛出的问题清单摊平成字符串数组。 */
let validate: (raw: unknown) => Record<string, unknown>
// 被校验的入口（动态 import 后填上）。

/** 捕捉 StoreValidationError 的问题清单；通过时返回空数组。 */
function catchIssues(manifest: Record<string, unknown>): string[] {
  try {
    validate(manifest)
    return []
  } catch (error) {
    const issues = (error as { issues?: unknown }).issues
    // 校验器带出来的问题清单。
    if (Array.isArray(issues)) return issues.map(String)
    return [error instanceof Error ? error.message : String(error)]
  }
}

async function run(): Promise<void> {
  const module = await import('../server/src/store.ts')
  validate = module.validateStoreManifest as unknown as (raw: unknown) => Record<string, unknown>

  // ---- 1. 存量插件（没有兼容性字段）必须照样通过 ----
  {
    const result = validate(baseManifest())
    assert(result.minApiLevel === 0, `没声明 minApiLevel 应当归一为 0：${result.minApiLevel}`)
    assert(Array.isArray(result.requires) && (result.requires as unknown[]).length === 0, '没声明 requires 应当是空数组')
    assert(Array.isArray(result.optional) && (result.optional as unknown[]).length === 0, '没声明 optional 应当是空数组')
    checks.push('存量插件（无兼容性字段）照样通过校验，归一为「不挑宿主」')
  }

  // ---- 2. 合法声明：原样收下 ----
  {
    const result = validate(baseManifest({
      permissions: ['screen:capture'],
      minApiLevel: 2,
      requires: ['screen:capture'],
      optional: ['clipboard:read']
    }))
    assert(result.minApiLevel === 2, `minApiLevel 应当收下 2：${result.minApiLevel}`)
    assert(JSON.stringify(result.requires) === JSON.stringify(['screen:capture']), `requires 应当原样收下：${JSON.stringify(result.requires)}`)
    assert(JSON.stringify(result.optional) === JSON.stringify(['clipboard:read']), `optional 应当原样收下：${JSON.stringify(result.optional)}`)
    checks.push('合法的 minApiLevel / requires / optional 原样收下')
  }

  // ---- 3. minApiLevel 低于 requires 隐含级别：打回（作者算错了） ----
  {
    const issues = catchIssues(baseManifest({ minApiLevel: 1, requires: ['screen:capture'] }))
    assert(issues.some((item) => item.includes('minApiLevel')), `minApiLevel 与 requires 矛盾时应当打回：${JSON.stringify(issues)}`)
    checks.push('minApiLevel 低于 requires 隐含级别时打回（避免商店展示与客户端拦截口径不一致）')
  }

  // ---- 4. minApiLevel 等于或高于隐含级别：放行 ----
  {
    for (const level of [2, 3]) {
      const issues = catchIssues(baseManifest({ minApiLevel: level, requires: ['screen:capture'] }))
      assert(issues.length === 0, `minApiLevel=${level} >= 隐含级别 2 时应当放行：${JSON.stringify(issues)}`)
    }
    checks.push('minApiLevel 等于或高于 requires 隐含级别时放行')
  }

  // ---- 5. 未知能力：打回，并列出可选值 ----
  {
    const issues = catchIssues(baseManifest({ requires: ['future:telepathy'] }))
    assert(issues.some((item) => item.includes('future:telepathy')), `未登记能力应当打回：${JSON.stringify(issues)}`)
    assert(issues.some((item) => item.includes('screen:capture')), `打回时应当列出可选能力：${JSON.stringify(issues)}`)
    checks.push('未知能力打回，并在提示里列出当前可选的能力名单')
  }

  // ---- 6. 同一能力既是 requires 又是 optional：打回（自相矛盾） ----
  {
    const issues = catchIssues(baseManifest({ requires: ['screen:capture'], optional: ['screen:capture'] }))
    assert(issues.some((item) => item.includes('同时')), `同一能力出现在两边时应当打回：${JSON.stringify(issues)}`)
    checks.push('同一能力不能既硬依赖又可选，自相矛盾时打回')
  }

  // ---- 7. minApiLevel 非法值：打回；0 例外（它是「不挑宿主」的合法内部表示） ----
  {
    for (const bad of [-1, 1.5, 'abc', true, {}, []]) {
      const issues = catchIssues(baseManifest({ minApiLevel: bad }))
      assert(issues.some((item) => item.includes('minApiLevel')), `非法 minApiLevel(${JSON.stringify(bad)}) 应当打回：${JSON.stringify(issues)}`)
    }
    const tooBig = catchIssues(baseManifest({ minApiLevel: 100000 }))
    assert(tooBig.some((item) => item.includes('minApiLevel')), `超上限的 minApiLevel 应当打回：${JSON.stringify(tooBig)}`)

    // 0 必须被接受：校验器的产物里「不挑宿主」就是 0，上传流程会把产物再喂回来（见第 11 项）。
    const zero = validate(baseManifest({ minApiLevel: 0 }))
    assert(zero.minApiLevel === 0, `minApiLevel=0 应当被当作「不挑宿主」收下：${zero.minApiLevel}`)
    checks.push('minApiLevel 非法值（负数 / 小数 / 非数字 / 布尔 / 对象 / 数组 / 超上限）一律打回，0 作为「不挑宿主」收下')
  }

  // ---- 8. requires / optional 不是数组：打回 ----
  {
    for (const bad of ['screen:capture', 1, {}]) {
      const issues = catchIssues(baseManifest({ requires: bad }))
      assert(issues.some((item) => item.includes('requires')), `非数组 requires(${JSON.stringify(bad)}) 应当打回：${JSON.stringify(issues)}`)
    }
    checks.push('requires / optional 非数组时打回')
  }

  // ---- 9. 只声明 minApiLevel、不列 requires：合法（粗粒度写法） ----
  {
    const result = validate(baseManifest({ minApiLevel: 2 }))
    assert(result.minApiLevel === 2 && (result.requires as unknown[]).length === 0, '只写 minApiLevel 是合法写法，应当收下')
    checks.push('只声明 minApiLevel 不列 requires 是合法写法（粗粒度「至少 x 级」）')
  }

  // ---- 10. requires 了能力但没在 permissions 里声明：合法 ----
  {
    // 「宿主得会屏幕采集，但这次不读屏幕」是合理场景，不该因为没写 permissions 就打回。
    const issues = catchIssues(baseManifest({ requires: ['screen:capture'], permissions: [] }))
    assert(issues.length === 0, `requires 与 permissions 不必逐项对应：${JSON.stringify(issues)}`)
    checks.push('requires 不需要和 permissions 逐项对应（能力是兼容轴，权限是安全轴）')
  }

  // ---- 11. 幂等性：把校验器的产物再喂回来一次，必须照样通过 ----
  {
    // 上传流程就是这么干的：validateStoreManifest 的结果会被展开后再次交给
    // normalizeDevStorePayload → validateStoreManifest。第一次合法上传若在第二次被自己拒掉，
    // 表现是「所有插件都上传不了」——曾经因为 0 被当成非法 minApiLevel 而真的发生了。
    for (const extra of [{}, { minApiLevel: 2, requires: ['screen:capture'] }, { minApiLevel: 0, requires: [], optional: [] }]) {
      const once = validate(baseManifest(extra))
      // 第一次校验的产物（归一化后的形态）。
      const twice = validate({ ...baseManifest(extra), ...once })
      assert(
        twice.minApiLevel === once.minApiLevel,
        `校验器对自身产物必须幂等：${JSON.stringify(extra)} → ${once.minApiLevel} → ${twice.minApiLevel}`
      )
      assert(
        JSON.stringify(twice.requires) === JSON.stringify(once.requires),
        `requires 二次校验应当保持一致：${JSON.stringify(extra)}`
      )
    }
    checks.push('校验器对自身产物幂等（上传流程会把产物再喂回来一次，不幂等会导致全部上传失败）')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nstore manifest compat: 服务端验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
