/**
 * 插件能力协商（apiLevel / requires / optional）的烟测。
 *
 * 这套机制要防的事只有一个：**停留在旧版本客户端的用户，不要因为插件用了新能力而看到白屏或
 * 一句跟真正原因无关的 TypeError。** 所以这里重点是那几条判定边界——
 *
 * - 老插件（没声明任何兼容字段）在今天的客户端上必须照样通过：加了闸门不能把存量插件拦死；
 * - 缺 optional 放行、缺 requires 拦下；
 * - minApiLevel 与 requires 隐含级别取严的那个；
 * - 不认识的未来能力（当前客户端没有）按缺失处理，而不是当成"有"。
 *
 * 判定是纯函数，不启 Electron、不建 API 上下文，直接按参数跑。
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

/**
 * 模拟一个「停在旧版本」的客户端：级别是 1，且能力名单里没有屏幕采集。
 *
 * 必须两者一起给——真实的旧客户端上 apiLevel 与能力名单是同一次构建产出的，天然一致。
 * 只把级别调低、却让能力名单还是新的，会造出现实中不存在的状态，测出来的也不是真行为。
 */
const OLD_CLIENT_LEVEL = 1
const OLD_CLIENT_CAPS = ['clipboard:read', 'clipboard:write', 'network:fetch', 'file:dialog', 'file:read', 'file:write']
const oldClientSupports = (name: string): boolean => OLD_CLIENT_CAPS.includes(name)

async function run(): Promise<void> {
  const {
    HOST_API_LEVEL,
    HOST_CAPABILITY_LEVELS,
    evaluatePluginCompatibility,
    hostSupportsCapability,
    capabilityApiLevel,
    listHostCapabilities,
    describeCapability
  } = await import('../desktop-client/src/renderer/src/utils/pluginApi.ts')

  // ---- 1. 老插件（一个字都没声明）必须放行：闸门不能把存量插件拦死 ----
  {
    const empty = evaluatePluginCompatibility({})
    assert(empty.ok, `没声明兼容字段的插件必须放行：${empty.reason}`)
    assert(empty.requiredApiLevel === 0, `没声明时要求级别应当是 0（不挑宿主）：${empty.requiredApiLevel}`)

    const missing = evaluatePluginCompatibility(undefined)
    assert(missing.ok, `requirement 整个缺失时也必须放行：${missing.reason}`)

    const nullish = evaluatePluginCompatibility(null)
    assert(nullish.ok, `requirement 为 null 时也必须放行：${nullish.reason}`)
    checks.push('没声明任何兼容字段的老插件照样放行（加闸门不会拦死存量插件）')
  }

  // ---- 2. 旧客户端缺 requires：拦下，且原因说清缺的是哪一项 ----
  {
    const result = evaluatePluginCompatibility({ requires: ['screen:capture'], optional: [] }, OLD_CLIENT_LEVEL, oldClientSupports)
    assert(!result.ok, '旧客户端跑硬依赖屏幕采集的插件时应当拦下')
    assert(result.missingRequired.length === 1 && result.missingRequired[0] === 'screen:capture', `缺失清单应当是屏幕采集：${JSON.stringify(result.missingRequired)}`)
    assert(result.reason.includes('屏幕采集'), `原因里应当用人话点明缺哪项能力：${result.reason}`)
    checks.push('旧客户端缺 requires 时拦下，并在原因里点名缺的是哪项能力（不是干巴巴的报错码）')
  }

  // ---- 3. 缺 optional：放行，但把缺的记下来供宿主提示 ----
  {
    const result = evaluatePluginCompatibility({ requires: [], optional: ['screen:capture'] }, OLD_CLIENT_LEVEL, oldClientSupports)
    assert(result.ok, `缺的只是 optional 时应当放行：${result.reason}`)
    assert(result.missingOptional.length === 1, `缺失的可选能力应当被记下：${JSON.stringify(result.missingOptional)}`)
    assert(result.missingRequired.length === 0, '可选能力缺失不该进 required 清单')
    checks.push('缺 optional 时放行，只把缺失项记下来（插件自己降级，不影响加载）')
  }

  // ---- 4. requires 隐含级别：客户端级别不够时也拦，不只看能力名单 ----
  {
    // 插件只声明了 minApiLevel、没列 requires——这是「我至少需要 x 级宿主」的粗粒度写法，
    // 旧客户端（1 级）必须被拦下。
    const result = evaluatePluginCompatibility({ minApiLevel: 2 }, OLD_CLIENT_LEVEL, oldClientSupports)
    assert(!result.ok, '声明了 minApiLevel=2 而客户端是 1 级时应当拦下')
    assert(result.requiredApiLevel === 2, `要求级别应当是 2：${result.requiredApiLevel}`)
    assert(result.reason.includes('2'), `原因里应当带上具体级别：${result.reason}`)
    checks.push('minApiLevel 高于客户端级别时拦下（粗粒度声明与精确能力清单两者取严）')
  }

  // ---- 5. 未来能力（本客户端没登记）：按缺失处理，不能当"有" ----
  {
    const result = evaluatePluginCompatibility({ requires: ['future:telepathy'] }, HOST_API_LEVEL)
    assert(!result.ok, '本客户端没登记的能力必须按缺失处理，不能放行')
    assert(result.missingRequired[0] === 'future:telepathy', `缺失清单应当带上未登记能力名：${JSON.stringify(result.missingRequired)}`)
    // 未登记能力没有中文名，提示里要退回原始能力名，不能变成 "undefined"。
    assert(result.reason.includes('future:telepathy') && !result.reason.includes('undefined'), `未登记能力的提示应当退回原名：${result.reason}`)
    checks.push('未登记 / 未来新增的能力按缺失处理，提示退回原始能力名（不会出现 undefined）')
  }

  // ---- 6. 当前客户端的能力自述与实际登记一致 ----
  {
    assert(capabilityApiLevel('screen:capture') === 2, '屏幕采集应当登记在第 2 级')
    assert(capabilityApiLevel('clipboard:read') === 1, '剪贴板读取应当登记在第 1 级')
    assert(capabilityApiLevel('file:read-content') === 3, '读取文件内容应当登记在第 3 级')
    assert(capabilityApiLevel('lan:discover') === 3, '局域网发现应当登记在第 3 级')
    assert(capabilityApiLevel('lan:scan') === 4, '网段扫描应当登记在第 4 级')
    assert(capabilityApiLevel('system:shell') === 5, '系统外壳应当登记在第 5 级')
    assert(capabilityApiLevel('clipboard:write-files') === 5, '写剪贴板文件应当登记在第 5 级')
    assert(capabilityApiLevel('schedule:request') === 6, '定时任务应当登记在第 6 级')
    assert(capabilityApiLevel('feature:dynamic') === 7, '动态功能应当登记在第 7 级')
    assert(capabilityApiLevel('feature:mainpush') === 7, '搜索推送应当登记在第 7 级')
    assert(capabilityApiLevel('plugin:ready') === 7, '插件就绪应当登记在第 7 级')
    assert(capabilityApiLevel('ai:chat') === 8, 'AI 对话应当登记在第 8 级')
    assert(capabilityApiLevel('ai:tools') === 8, 'AI 工具应当登记在第 8 级')
    assert(capabilityApiLevel('ports:read') === 9, '端口枚举应当登记在第 9 级')
    assert(capabilityApiLevel('ports:kill') === 9, '结束进程应当登记在第 9 级')
    assert(capabilityApiLevel('input:simulate') === 10, '模拟键盘鼠标应当登记在第 10 级')
    assert(capabilityApiLevel('input:paste') === 10, '粘贴到其它程序应当登记在第 10 级')
    assert(capabilityApiLevel('db:documents') === 11, '文档型数据库应当登记在第 11 级')
    assert(capabilityApiLevel('db:attachments') === 11, '附件应当登记在第 11 级')
    assert(capabilityApiLevel('不存在的能力') === 0, '未登记能力级别应当是 0')
    assert(hostSupportsCapability('screen:capture'), '本客户端应当支持屏幕采集')
    assert(hostSupportsCapability('lan:discover'), '本客户端应当支持局域网发现')
    assert(hostSupportsCapability('lan:scan'), '本客户端应当支持网段扫描')
    assert(hostSupportsCapability('system:shell'), '本客户端应当支持系统外壳操作')
    assert(hostSupportsCapability('schedule:request'), '本客户端应当支持定时任务')
    assert(hostSupportsCapability('input:simulate'), '本客户端应当支持输入模拟')
    assert(hostSupportsCapability('input:paste'), '本客户端应当支持粘贴到其它程序')
    assert(hostSupportsCapability('db:documents'), '本客户端应当支持文档型数据库')
    assert(hostSupportsCapability('db:attachments'), '本客户端应当支持附件')
    assert(!hostSupportsCapability(''), '空能力名必须判为不支持')

    const all = listHostCapabilities()
    // 项数不写死：每加一项能力都要来这里改数字的话，改漏了就会红得莫名其妙，
    // 而真正要守的是「与登记表一致」这件事本身。
    assert(all.length === Object.keys(HOST_CAPABILITY_LEVELS).length, `能力清单项数应当与登记表一致：清单 ${all.length}、登记表 ${Object.keys(HOST_CAPABILITY_LEVELS).length}`)
    // 稳定顺序：按首次出现的级别升序，插件文档与商店展示都依赖它。
    // 首项固定是 1 级第一项；末项用「级别最高」的那批之一校验，不写死具体名字。
    const highestLevel = Math.max(...all.map((name) => capabilityApiLevel(name)))
    assert(all[0] === 'clipboard:read', `能力清单首项应当是 clipboard:read：${all[0]}`)
    assert(capabilityApiLevel(all[all.length - 1]) === highestLevel, `能力清单末项应当是最高级别的那一项：${all[all.length - 1]}`)
    // 同级内部的顺序也必须稳定：同一个进程里两次调用不能给出不同顺序。
    assert(JSON.stringify(listHostCapabilities()) === JSON.stringify(all), `能力清单顺序必须稳定：${JSON.stringify(listHostCapabilities())}`)

    assert(describeCapability('screen:capture') === '屏幕采集', '已登记能力应当有中文名')
    assert(describeCapability('lan:discover') === '局域网发现', '新增能力应当有中文名')
    // 两项 lan 能力是分开的两件事：名字分开、级别分开，一个有中文名不等于另一个也有。
    assert(describeCapability('lan:scan') === '网段设备扫描', '网段扫描应当有中文名')
    assert(describeCapability('input:simulate') === '模拟键盘鼠标', '输入模拟应当有中文名')
    assert(describeCapability('input:paste') === '粘贴内容到其它程序', '粘贴能力应当有中文名')
    assert(describeCapability('db:documents') === '文档型数据库（按 _id 读写）', '文档型数据库应当有中文名')
    assert(describeCapability('db:attachments') === '存储二进制附件', '附件能力应当有中文名')
    assert(describeCapability('future:telepathy') === 'future:telepathy', '未登记能力的中文名应当退回原名')
    checks.push('能力清单登记完整、顺序稳定，中文名对未登记能力安全退回')
  }

  // ---- 7. 当前客户端：屏幕采集、局域网发现、网段扫描插件都直接放行 ----
  {
    const result = evaluatePluginCompatibility({ minApiLevel: 2, requires: ['screen:capture'] }, HOST_API_LEVEL)
    assert(result.ok, `当前客户端跑屏幕采集插件应当放行：${result.reason}`)
    assert(result.apiLevel === HOST_API_LEVEL, `结果里应当带上客户端自身级别：${result.apiLevel}`)

    const lan = evaluatePluginCompatibility({ minApiLevel: 3, requires: ['lan:discover'] }, HOST_API_LEVEL)
    assert(lan.ok, `当前客户端跑局域网发现插件应当放行：${lan.reason}`)

    const scan = evaluatePluginCompatibility({ minApiLevel: 4, requires: ['lan:scan'] }, HOST_API_LEVEL)
    assert(scan.ok, `当前客户端跑网段扫描插件应当放行：${scan.reason}`)
    checks.push('能力齐备时放行，并把客户端级别一并回报（商店可据此展示）')
  }

  // ---- 7.1 2/3 级客户端遇到更高级能力：必须被拦下，而不是放进去炸 ----
  {
    // 这正是加这一档能力要防的场景：老客户端能力表里没有 file:read-content / lan:scan，
    // 插件一旦进去就会拿到一个不存在的 api.file.read、api.lan.scan，报出与真正原因无关的 TypeError。
    for (const capability of ['file:read-content', 'lan:discover', 'qrcode:render']) {
      const result = evaluatePluginCompatibility({ requires: [capability] }, 2, (name) => capabilityApiLevel(name) === 1 || capabilityApiLevel(name) === 2)
      assert(!result.ok, `2 级客户端遇到 ${capability} 时必须拦下`)
      assert(result.missingRequired.includes(capability), `缺失清单里应当点名 ${capability}：${JSON.stringify(result.missingRequired)}`)
    }
    // 3 级客户端（有 lan:discover、没有 lan:scan）遇到扫描插件：同样要拦。
    // 这一条是两项 lan 能力分开的直接收益：老客户端不会因为「也有个叫 lan 的能力」就被放进去。
    const scanOnLevel3 = evaluatePluginCompatibility({ requires: ['lan:scan'] }, 3, (name) => capabilityApiLevel(name) <= 3)
    assert(!scanOnLevel3.ok, '3 级客户端遇到 lan:scan 时必须拦下，不能靠同名的 lan:discover 混过去')
    assert(scanOnLevel3.missingRequired.includes('lan:scan'), `缺失清单里应当点名 lan:scan：${JSON.stringify(scanOnLevel3.missingRequired)}`)
    checks.push('2 级客户端遇到 3 级能力、3 级客户端遇到 lan:scan 时一律拦下并点名')
  }

  // ---- 8. 宿主当前级别必须是已登记的最高级别：加能力时忘了改，这条会响 ----
  {
    const highest = Math.max(...listHostCapabilities().map((name) => capabilityApiLevel(name)))
    assert(highest === HOST_API_LEVEL, `HOST_API_LEVEL(${HOST_API_LEVEL}) 必须等于已登记的最高级别(${highest})——新增能力时两处要一起改`)
    checks.push('HOST_API_LEVEL 与能力登记表自洽（新增能力时漏改一处会被这条拦下）')
  }

  // ---- 9. 非法 minApiLevel 不能被静默当成合法级别 ----
  {
    // Number(true) === 1、Number([]) === 0：直接 Number() 会把写错的 manifest
    // 变成「要求 1 级」而不是「没声明」，在 1 级客户端上表现完全相反。
    for (const bad of [true, false, [], {}, 'abc', -1, 0]) {
      const result = evaluatePluginCompatibility({ minApiLevel: bad as unknown as number }, OLD_CLIENT_LEVEL, oldClientSupports)
      assert(result.requiredApiLevel === 0, `非法 minApiLevel(${JSON.stringify(bad)}) 应当被当成「没声明」：${result.requiredApiLevel}`)
      assert(result.ok, `非法 minApiLevel(${JSON.stringify(bad)}) 不该拦下插件：${result.reason}`)
    }
    // 数字字符串是合法写法（manifest.json 手写时很容易写成字符串）。
    const numeric = evaluatePluginCompatibility({ minApiLevel: '2' as unknown as number }, OLD_CLIENT_LEVEL, oldClientSupports)
    assert(numeric.requiredApiLevel === 2 && !numeric.ok, `数字字符串 "2" 应当按 2 处理：${numeric.requiredApiLevel}`)
    checks.push('非法 minApiLevel 一律当「没声明」，数字字符串照常识别（不会把 true 当成 1 级）')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin compat: 渲染层验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
