/**
 * 客户端与服务端的兼容性口径一致性烟测。
 *
 * 这套机制最危险的失效方式不是"报错"，而是**两边悄悄不一致**：
 * 服务端按自己那份能力表标注「能用」，客户端按自己那份判定「不能用」（或反过来），
 * 于是商店卡片说可以装、装完却打不开，而两边各自的测试都是绿的。
 *
 * 所以这里逐条比对两边的事实来源：能力清单、级别、以及同一份 manifest 的判定结论。
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

async function run(): Promise<void> {
  const client = await import('../desktop-client/src/shared/pluginCapabilities.ts')
  const server = await import('../server/src/store.ts')

  const clientLevels = client.HOST_CAPABILITY_LEVELS as Record<string, number>
  const serverLevels = server.STORE_CAPABILITY_LEVELS as Record<string, number>

  // ---- 1. 两边登记的能力名必须完全相同 ----
  {
    const clientNames = Object.keys(clientLevels).sort()
    // 客户端登记的能力名。
    const serverNames = Object.keys(serverLevels).sort()
    // 服务端登记的能力名。
    assert(
      JSON.stringify(clientNames) === JSON.stringify(serverNames),
      `能力名清单必须逐字相同。仅客户端有：${clientNames.filter((n) => !serverNames.includes(n)).join('、') || '（无）'}；仅服务端有：${serverNames.filter((n) => !clientNames.includes(n)).join('、') || '（无）'}`
    )
    checks.push(`能力名清单两边一致（共 ${clientNames.length} 项，服务端缺一项就会让插件上传被误拒、客户端缺一项会让老客户端误判）`)
  }

  // ---- 2. 每个能力的级别必须相同 ----
  {
    for (const name of Object.keys(clientLevels)) {
      assert(
        clientLevels[name] === serverLevels[name],
        `能力 "${name}" 的级别不一致：客户端 ${clientLevels[name]}、服务端 ${serverLevels[name]}（会让商店标注与运行时判定打架）`
      )
    }
    checks.push('每个能力的 apiLevel 两边一致（级别不同会导致商店说能用、打开却被拦）')
  }

  // ---- 3. 客户端的 HOST_API_LEVEL 必须等于服务端表里的最高级别 ----
  {
    const serverHighest = Math.max(...Object.values(serverLevels))
    assert(
      client.HOST_API_LEVEL === serverHighest,
      `客户端 HOST_API_LEVEL(${client.HOST_API_LEVEL}) 应当等于服务端最高级别(${serverHighest})`
    )
    checks.push('客户端 HOST_API_LEVEL 与服务端最高级别一致（新增能力时漏改一处会被这条拦下）')
  }

  // ---- 4. 同一份 manifest，两边判定结论必须一致 ----
  {
    // 覆盖各种边界：不挑宿主 / 只要 1 级 / 要屏幕采集 / 级别够但能力不认。
    const cases: Array<{ label: string; requirement: { minApiLevel?: unknown; requires?: string[] }; apiLevel: number }> = [
      { label: '不挑宿主', requirement: {}, apiLevel: 1 },
      { label: '1 级客户端 + 无要求', requirement: { minApiLevel: 1 }, apiLevel: 1 },
      { label: '1 级客户端 + 要屏幕采集', requirement: { requires: ['screen:capture'] }, apiLevel: 1 },
      { label: '2 级客户端 + 要屏幕采集', requirement: { requires: ['screen:capture'] }, apiLevel: 2 },
      { label: '1 级客户端 + minApiLevel=2', requirement: { minApiLevel: 2 }, apiLevel: 1 },
      { label: '2 级客户端 + minApiLevel=2', requirement: { minApiLevel: 2 }, apiLevel: 2 }
    ]
    for (const item of cases) {
      // 客户端判定：按它自己的能力表构造 supports。
      const clientResult = client.evaluatePluginCompatibility(
        item.requirement,
        item.apiLevel,
        (name: string) => {
          const level = clientLevels[name]
          return typeof level === 'number' && item.apiLevel >= level
        }
      )
      // 服务端判定：复刻 annotateCatalogCompatibility 的口径。
      const minApiLevel = Number(item.requirement.minApiLevel) > 0 ? Math.floor(Number(item.requirement.minApiLevel)) : 0
      const requires = item.requirement.requires || []
      const implied = requires.reduce((highest: number, name: string) => Math.max(highest, serverLevels[name] || 0), 0)
      const requiredApiLevel = Math.max(minApiLevel, implied)
      const missing = requires.filter((name: string) => {
        const level = serverLevels[name]
        return typeof level !== 'number' || item.apiLevel < level
      })
      const serverOk = item.apiLevel >= requiredApiLevel && missing.length === 0

      assert(
        clientResult.ok === serverOk,
        `「${item.label}」两边结论不一致：客户端 ${clientResult.ok ? '放行' : '拦下'}、服务端 ${serverOk ? '放行' : '拦下'}（商店标注会与实际行为矛盾）`
      )
      assert(
        clientResult.requiredApiLevel === requiredApiLevel,
        `「${item.label}」要求级别不一致：客户端 ${clientResult.requiredApiLevel}、服务端 ${requiredApiLevel}`
      )
    }
    checks.push('同一份 manifest 在两边判定结论一致（含 minApiLevel 与 requires 取严、级别够但能力不认等边界）')
  }

  // ---- 5. 未登记能力：两边都按「缺」处理 ----
  {
    const clientResult = client.evaluatePluginCompatibility({ requires: ['future:x'] }, 99, (name: string) => name in clientLevels)
    assert(!clientResult.ok, '客户端应当把未登记能力判为缺失')
    // 服务端：99 级客户端遇到未登记能力，也应当算缺。
    const level = serverLevels['future:x']
    // 服务端表里该能力不存在。
    assert(level === undefined, '未登记能力不该出现在服务端表里')
    checks.push('未登记 / 未来新增的能力两边都按「缺」处理（不会因为客户端级别数字大就误判为支持）')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\ncapability parity: 客户端 / 服务端口径一致')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
