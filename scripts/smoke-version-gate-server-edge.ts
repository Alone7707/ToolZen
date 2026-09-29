/**
 * 版本闸的服务端侧边界测试 + 两端口径一致性。
 *
 * 上一份（smoke-version-gate-adversarial）打的是客户端判定函数。
 * 这一份换到服务端：上传校验对同样这些畸形输入是什么态度？
 * 以及最要紧的——**同一份畸形 manifest，两边会不会给出相反的结论**。
 *
 * 后者是这类双实现机制最危险的失效方式：商店说能用、打开却拦住（或反过来），
 * 而两边各自的测试都是绿的。
 */

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const checks = []
const failures = []

function check(label, fn) {
  try {
    fn()
    checks.push(label)
  } catch (error) {
    failures.push(`${label} → ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 一份最小可用的合法 manifest。 */
function base(extra = {}) {
  return {
    code: 'gate_edge',
    name: '边界样本',
    version: '1.0.0',
    description: '版本闸边界测试',
    author: 'smoke',
    entry: 'index.js',
    category: '开发工具',
    ...extra
  }
}

async function run() {
  const client = await import('../desktop-client/src/shared/pluginCapabilities.ts')
  const server = await import('../server/src/store.ts')
  const validate = server.validateStoreManifest

  /** 跑服务端校验，返回问题清单（通过则空数组）。 */
  function issuesOf(manifest) {
    try {
      validate(manifest)
      return []
    } catch (error) {
      const issues = error?.issues
      return Array.isArray(issues) ? issues.map(String) : [String(error?.message || error)]
    }
  }

  console.log('=== 服务端 1：畸形 requires 的处理 ===')

  check('requires 含数字 → 服务端打回（客户端会静默丢弃）', () => {
    const issues = issuesOf(base({ requires: [2] }))
    assert(issues.length > 0, '服务端应当拒绝非字符串能力项，而不是收下')
  })

  check('requires 为字符串 → 服务端打回', () => {
    const issues = issuesOf(base({ requires: 'screen:capture' }))
    assert(issues.length > 0, '服务端应当拒绝非数组')
  })

  check('requires 含空白字符串 → 服务端打回或忽略，不产生空能力名', () => {
    const issues = issuesOf(base({ requires: ['   '] }))
    // 服务端 readStringList 会 trim 后 filter(Boolean) 丢掉空项，所以可能通过。
    // 要紧的是它不会把空串当成一个能力名收下。
    if (issues.length === 0) {
      const result = validate(base({ requires: ['   '] }))
      assert(
        Array.isArray(result.requires) && !result.requires.includes(''),
        `不该收下空能力名：${JSON.stringify(result.requires)}`
      )
    }
  })

  console.log('=== 服务端 2：畸形 minApiLevel 的处理 ===')

  check('minApiLevel 为 true → 服务端打回', () => {
    const issues = issuesOf(base({ minApiLevel: true }))
    assert(issues.length > 0, '布尔应当被拒绝（Number(true)===1 的陷阱）')
  })

  check('minApiLevel 为数组 → 服务端打回', () => {
    const issues = issuesOf(base({ minApiLevel: [] }))
    assert(issues.length > 0, '数组应当被拒绝')
  })

  check('minApiLevel 为 "2"（字符串）→ 服务端接受', () => {
    const issues = issuesOf(base({ minApiLevel: '2' }))
    assert(issues.length === 0, `数字字符串是手写 manifest 的常见写法，应当接受：${JSON.stringify(issues)}`)
  })

  console.log('=== 两端一致性：同一份 manifest，结论必须相同 ===')

  check('两端对「合法声明」的判定一致', () => {
    const cases = [
      { label: '无声明', manifest: {} },
      { label: 'minApiLevel=1', manifest: { minApiLevel: 1 } },
      { label: 'requires 屏幕采集', manifest: { requires: ['screen:capture'], minApiLevel: 2 } },
      { label: 'optional 屏幕采集', manifest: { optional: ['screen:capture'] } },
      { label: '空数组', manifest: { requires: [], optional: [] } }
    ]
    for (const item of cases) {
      const issues = issuesOf(base(item.manifest))
      assert(issues.length === 0, `服务端应当接受「${item.label}」：${JSON.stringify(issues)}`)
      // 客户端对同一份声明也必须能算出一个结论（不抛异常）。
      const r = client.evaluatePluginCompatibility(item.manifest, 1, () => false)
      assert(typeof r.ok === 'boolean', `客户端应当给出结论：${item.label}`)
    }
  })

  check('服务端接受的声明，客户端不会把它算成「缺一堆能力」', () => {
    // 服务端收下的合法 manifest，其 requires/optional 里只应有已登记的能力名。
    const manifest = base({ requires: ['screen:capture'], optional: ['clipboard:read'], minApiLevel: 2 })
    const issues = issuesOf(manifest)
    assert(issues.length === 0, `应当合法：${JSON.stringify(issues)}`)
    const result = validate(manifest)
    // 服务端收下的每一项都必须在客户端能力表里登记过——否则客户端会判它缺失。
    for (const name of result.requires || []) {
      assert(client.hostSupportsCapability(name), `服务端收下了客户端不认识的能力：${name}`)
    }
    for (const name of result.optional || []) {
      assert(client.hostSupportsCapability(name), `服务端收下了客户端不认识的能力：${name}`)
    }
  })

  check('两端对「未知能力」都拒绝/视为缺失（方向一致）', () => {
    // 服务端：上传即打回。
    const issues = issuesOf(base({ requires: ['future:telepathy'] }))
    assert(issues.length > 0, '服务端应当拒绝未登记能力')
    // 客户端：万一漏进来了，按缺失处理而不是放行。
    const r = client.evaluatePluginCompatibility({ requires: ['future:telepathy'] }, 99, client.hostSupportsCapability)
    assert(!r.ok, '客户端应当把未登记能力判为缺失，即使客户端级别很高')
  })

  check('两端对「minApiLevel 低于 requires 隐含级别」都视为非法/更严', () => {
    // 服务端：上传打回。
    const issues = issuesOf(base({ minApiLevel: 1, requires: ['screen:capture'] }))
    assert(issues.length > 0, '服务端应当打回这种自相矛盾')
    // 客户端：万一漏进来，按更严的那个执行（不会因为 minApiLevel 写小了就放行）。
    const r = client.evaluatePluginCompatibility({ minApiLevel: 1, requires: ['screen:capture'] }, 1, () => false)
    assert(!r.ok, '客户端应当按 requires 隐含级别拦住')
    assert(r.requiredApiLevel >= 2, `要求级别应当被顶到 2，实际 ${r.requiredApiLevel}`)
  })

  console.log('')
  for (const c of checks) console.log(`  ✅ ${c}`)
  if (failures.length) {
    console.log('')
    for (const f of failures) console.log(`  ❌ ${f}`)
    console.log(`\n共 ${checks.length} 通过 / ${failures.length} 失败`)
    process.exitCode = 1
  } else {
    console.log(`\nversion gate server edge: ${checks.length} 项通过`)
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
