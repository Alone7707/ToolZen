/**
 * 版本闸的对抗性边界测试：专门找「没测到」的地方，而不是复述已知通过的用例。
 *
 * 已有的 smoke:plugin-compat 覆盖的是正常路径（缺 requires 拦下、缺 optional 放行…）。
 * 这一份换一个问法：**哪些输入会让闸门给出错误答案？** 逐条攻击边界。
 */

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const checks = []
const failures = []

/** 记一条通过 / 失败，不中断——把所有边界跑完再一起报，免得修一个才发现下一个。 */
function check(label, fn) {
  try {
    fn()
    checks.push(label)
  } catch (error) {
    failures.push(`${label} → ${error instanceof Error ? error.message : String(error)}`)
  }
}

// 模拟一个 1 级旧客户端（级别与能力名单必须一致，否则测的是现实中不存在的状态）。
const OLD_LEVEL = 1
const OLD_CAPS = ['clipboard:read', 'clipboard:write', 'network:fetch', 'file:dialog', 'file:read', 'file:write']
const oldSupports = (name) => OLD_CAPS.includes(name)

async function run() {
const client = await import('../desktop-client/src/shared/pluginCapabilities.ts')
const { evaluatePluginCompatibility, normalizeMinApiLevel, normalizeCapabilityList, HOST_API_LEVEL } = client

console.log('=== 攻击 1：manifest 字段类型错乱（插件作者手写 JSON，什么都可能填） ===')

check('minApiLevel 为对象 → 当没声明，不拦', () => {
  const r = evaluatePluginCompatibility({ minApiLevel: {} }, OLD_LEVEL, oldSupports)
  assert(r.ok, `不该拦：${r.reason}`)
  assert(r.requiredApiLevel === 0, `要求级别应为 0，实际 ${r.requiredApiLevel}`)
})

check('requires 为字符串（不是数组）→ 当空，不拦', () => {
  const r = evaluatePluginCompatibility({ requires: 'screen:capture' }, OLD_LEVEL, oldSupports)
  assert(r.ok, `字符串不该被当成能力清单：${r.reason}`)
})

check('requires 含 null / undefined / 数字 → 只认字符串，其余丢弃', () => {
  const r = evaluatePluginCompatibility({ requires: [null, undefined, 123, 'screen:capture'] }, OLD_LEVEL, oldSupports)
  assert(!r.ok, '有效的那一项应当仍被识别为缺失')
  assert(r.missingRequired.length === 1, `缺失清单应只有 1 项，实际 ${JSON.stringify(r.missingRequired)}`)
  assert(r.missingRequired[0] === 'screen:capture', `应当是 screen:capture，实际 ${JSON.stringify(r.missingRequired)}`)
})

check('requires 里全是非字符串 → 当空，不拦（不把数字/布尔强转成能力名）', () => {
  // 强转的后果很实际：`requires: [2]`（作者本想写 minApiLevel）会变成能力名 "2"，
  // 客户端永远不可能有这项能力，插件被永久拦下，提示还是「需要「2」能力」这种无从理解的文案。
  const r = evaluatePluginCompatibility({ requires: [null, '', '   ', 0, false, 123] }, OLD_LEVEL, oldSupports)
  assert(r.ok, `没有有效字符串能力项时不该拦：${r.reason}`)
  assert(r.missingRequired.length === 0, `不该把非字符串收成能力名：${JSON.stringify(r.missingRequired)}`)
})

check('requires 重复项 → 去重，不重复计数', () => {
  const r = evaluatePluginCompatibility({ requires: ['screen:capture', 'screen:capture', 'screen:capture'] }, OLD_LEVEL, oldSupports)
  assert(r.missingRequired.length === 1, `应当去重成 1 项，实际 ${JSON.stringify(r.missingRequired)}`)
})

console.log('=== 攻击 2：apiLevel 数值边界 ===')

check('minApiLevel 为 Infinity / NaN → 当没声明', () => {
  for (const bad of [Infinity, -Infinity, NaN]) {
    const r = evaluatePluginCompatibility({ minApiLevel: bad }, OLD_LEVEL, oldSupports)
    assert(r.ok, `${bad} 不该拦：${r.reason}`)
  }
})

check('minApiLevel 极大值（999999）→ 仍按声明处理，不溢出', () => {
  const r = evaluatePluginCompatibility({ minApiLevel: 999999 }, OLD_LEVEL, oldSupports)
  assert(!r.ok, '远高于本机的声明应当拦下')
  assert(r.requiredApiLevel === 999999, `要求级别应保留，实际 ${r.requiredApiLevel}`)
})

check('minApiLevel 带前导零 / 前后空格 → 正确解析', () => {
  assert(normalizeMinApiLevel(' 02 ') === 2, `' 02 ' 应解析为 2，实际 ${normalizeMinApiLevel(' 02 ')}`)
  assert(normalizeMinApiLevel('2.0') === 0, `'2.0' 非纯整数应被忽略，实际 ${normalizeMinApiLevel('2.0')}`)
})

check('客户端 apiLevel 为 0 / 负数 → 不误判为兼容', () => {
  const r = evaluatePluginCompatibility({ requires: ['screen:capture'] }, 0, () => false)
  assert(!r.ok, '0 级客户端遇到硬依赖应当拦下')
})

console.log('=== 攻击 3：能力名的大小写与空白 ===')

check('能力名带空白 → 被 trim 后正确匹配', () => {
  const r = evaluatePluginCompatibility({ requires: ['  screen:capture  '] }, 2, (n) => n === 'screen:capture')
  assert(r.ok, `trim 后应命中：${JSON.stringify(r.missingRequired)}`)
})

check('能力名大小写不同 → 视为不同能力（不做模糊匹配）', () => {
  // 这一条是刻意的行为声明：能力名是精确标识符，不该被当成不区分大小写。
  const r = evaluatePluginCompatibility({ requires: ['Screen:Capture'] }, 2, (n) => n === 'screen:capture')
  assert(!r.ok, '大小写不同应当视为未知能力（按缺失处理），而不是静默匹配')
})

console.log('=== 攻击 4：requires 与 optional 的关系 ===')

check('同一能力同时在 requires 与 optional → 以 requires 为准（更严）', () => {
  const r = evaluatePluginCompatibility({ requires: ['screen:capture'], optional: ['screen:capture'] }, OLD_LEVEL, oldSupports)
  assert(!r.ok, '同时出现时应当按硬依赖拦下')
  assert(r.missingRequired.includes('screen:capture'), '应当出现在缺失硬依赖里')
  assert(!r.missingOptional.includes('screen:capture'), '不该同时出现在可选缺失里（会造成重复提示）')
})

check('optional 全部缺失 → 放行且逐项记录', () => {
  const r = evaluatePluginCompatibility({ optional: ['screen:capture', 'window:overlay'] }, OLD_LEVEL, oldSupports)
  assert(r.ok, `可选缺失不该拦：${r.reason}`)
  assert(r.missingOptional.length === 2, `应当记录 2 项，实际 ${JSON.stringify(r.missingOptional)}`)
})

console.log('=== 攻击 5：判定结果的内部一致性 ===')

check('ok=false 时 reason 必须非空；ok=true 时必须为空', () => {
  const cases = [
    {},
    { minApiLevel: 1 },
    { requires: ['screen:capture'] },
    { optional: ['screen:capture'] },
    { minApiLevel: 99 },
    { requires: ['future:x'], optional: ['future:y'] }
  ]
  for (const req of cases) {
    const r = evaluatePluginCompatibility(req, OLD_LEVEL, oldSupports)
    if (r.ok) assert(r.reason === '', `ok=true 时 reason 应为空串，实际 "${r.reason}"`)
    else assert(r.reason.length > 0, `ok=false 时 reason 不该为空：${JSON.stringify(req)}`)
  }
})

check('requiredApiLevel 永不小于 minApiLevel 与任何 requires 的级别', () => {
  const r = evaluatePluginCompatibility({ minApiLevel: 3, requires: ['screen:capture'] }, 1, oldSupports)
  assert(r.requiredApiLevel >= 3, `应当取较大者 3，实际 ${r.requiredApiLevel}`)
})

check('apiLevel 回显的就是传进来的值（不被内部改写）', () => {
  for (const lvl of [0, 1, 2, 99]) {
    const r = evaluatePluginCompatibility({}, lvl, oldSupports)
    assert(r.apiLevel === lvl, `应回显 ${lvl}，实际 ${r.apiLevel}`)
  }
})

console.log('=== 攻击 6：normalizeCapabilityList 的独立行为 ===')

check('非数组输入一律回空数组', () => {
  for (const bad of [null, undefined, 'x', 1, {}, true]) {
    const list = normalizeCapabilityList(bad)
    assert(Array.isArray(list) && list.length === 0, `${JSON.stringify(bad)} 应回空数组，实际 ${JSON.stringify(list)}`)
  }
})

check('嵌套数组 / 对象元素一律丢弃（不再变成 [object Object] 这种能力名）', () => {
  const list = normalizeCapabilityList([['a'], { b: 1 }, 'ok'])
  assert(JSON.stringify(list) === JSON.stringify(['ok']), `应只留字符串项，实际 ${JSON.stringify(list)}`)
})

console.log('')
for (const c of checks) console.log(`  ✅ ${c}`)
if (failures.length) {
  console.log('')
  for (const f of failures) console.log(`  ❌ ${f}`)
  console.log(`\n共 ${checks.length} 通过 / ${failures.length} 失败`)
  process.exitCode = 1
} else {
  console.log(`\nversion gate adversarial: ${checks.length} 项边界全部通过`)
}
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
