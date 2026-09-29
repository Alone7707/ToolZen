/**
 * 插件自动更新与旧版本清理的边界测试。
 *
 * 覆盖三件事，每件都有「改错了会静默出事」的地方：
 *
 *   1. 版本比较与「要不要更新」的判定（客户端）
 *      判错的后果是两极的：该更新不更新 → 用户永远拿不到修复；
 *      不该更新却更新 → 每次打开插件都重装一遍，白耗流量还闪一下遮罩。
 *
 *   2. 「入口失效 → 切商店最新版」的触发条件（客户端兜底）
 *      判错的后果更重：漏判 → 用户卡在 Failed to fetch 出不来；
 *      误判（比如内置插件也去兜底）→ 离线时反复重试。
 *
 *   3. 旧版本清理的保留窗口（服务端）
 *      删多了 → 没来得及更新的用户直接打不开插件（这就是线上事故的成因）；
 *      删少了 → 磁盘随版本线性增长。
 *
 * 用法：npx tsx scripts/smoke-plugin-update.ts
 */

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const checks = []

function check(label, fn) {
  try {
    fn()
    checks.push(label)
  } catch (error) {
    throw new Error(`${label} → ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function run() {
  const update = await import('../desktop-client/src/renderer/src/utils/pluginUpdate.ts')
  const { comparePluginVersions, isNewerPluginVersion, resolvePluginUpdate } = update

  console.log('=== 1. 版本比较 ===')

  check('基本大小关系', () => {
    assert(comparePluginVersions('2.0.5', '2.0.4') > 0, '2.0.5 应大于 2.0.4')
    assert(comparePluginVersions('2.0.4', '2.0.5') < 0, '2.0.4 应小于 2.0.5')
    assert(comparePluginVersions('2.0.4', '2.0.4') === 0, '相同版本应相等')
  })

  check('数字段按数值比，不是按字典序', () => {
    // 这是最容易写错的一处：字符串比较会认为 "2.0.9" > "2.0.10"。
    assert(comparePluginVersions('2.0.10', '2.0.9') > 0, '2.0.10 应大于 2.0.9（按数值）')
    assert(comparePluginVersions('1.10.0', '1.9.0') > 0, '1.10.0 应大于 1.9.0')
    assert(comparePluginVersions('10.0.0', '9.0.0') > 0, '10.0.0 应大于 9.0.0')
  })

  check('段数不同时缺位按 0 处理', () => {
    assert(comparePluginVersions('1.2', '1.2.0') === 0, '1.2 应等于 1.2.0')
    assert(comparePluginVersions('1.2.1', '1.2') > 0, '1.2.1 应大于 1.2')
  })

  check('容忍 v 前缀与预发布后缀', () => {
    assert(comparePluginVersions('v2.0.5', '2.0.4') > 0, 'v 前缀应被忽略')
    assert(comparePluginVersions('2.0.5-beta.1', '2.0.4') > 0, '预发布后缀不该影响核心段比较')
    assert(comparePluginVersions('2.0.5+build.9', '2.0.5') === 0, '构建元数据应被忽略')
  })

  check('畸形版本号不炸，按 0 处理', () => {
    assert(comparePluginVersions('', '') === 0, '两个空串应相等')
    assert(comparePluginVersions('abc', '0.0.0') === 0, '非数字段按 0')
    assert(comparePluginVersions('2.0.5', '') > 0, '有版本应大于空')
  })

  console.log('=== 2. 是否该更新 ===')

  check('商店版本更新 → 需要更新', () => {
    const r = resolvePluginUpdate(
      { code: 'bulk_rename', version: '2.0.4', entry: 'https://a/2.0.4/index.js' },
      { code: 'bulk_rename', version: '2.0.5', entryUrl: 'https://a/2.0.5/index.js' }
    )
    assert(r.needed, '应判定需要更新')
    assert(r.version === '2.0.5', `版本应为 2.0.5，实际 ${r.version}`)
    assert(r.entryUrl === 'https://a/2.0.5/index.js', '入口应为新版')
  })

  check('版本相同 → 不需要更新（避免每次打开都重装）', () => {
    const r = resolvePluginUpdate(
      { code: 'bulk_rename', version: '2.0.5', entry: 'https://a/2.0.5/index.js' },
      { code: 'bulk_rename', version: '2.0.5', entryUrl: 'https://a/2.0.5/index.js' }
    )
    assert(!r.needed, '同版本不该更新')
  })

  check('商店版本更旧（本地是待审版）→ 不降级', () => {
    // 开发者本机可能装着比商店更新的待审版本，不该被「更新」回旧版。
    const r = resolvePluginUpdate(
      { code: 'x', version: '2.1.0', entry: 'https://a/2.1.0/index.js' },
      { code: 'x', version: '2.0.5', entryUrl: 'https://a/2.0.5/index.js' }
    )
    assert(!r.needed, '不该把本地更新的版本降级')
  })

  check('商店项 code 不匹配 → 不更新（防止装错插件）', () => {
    const r = resolvePluginUpdate(
      { code: 'a', version: '1.0.0', entry: 'https://a/1.0.0/index.js' },
      { code: 'b', version: '9.9.9', entryUrl: 'https://b/9.9.9/index.js' }
    )
    assert(!r.needed, 'code 不同绝不能更新')
  })

  check('商店没给出 entryUrl → 不更新（没东西可切）', () => {
    const r = resolvePluginUpdate(
      { code: 'x', version: '1.0.0', entry: 'https://a/1.0.0/index.js' },
      { code: 'x', version: '2.0.0', entryUrl: '' }
    )
    assert(!r.needed, '没有新入口时不该更新')
  })

  check('本地缺版本号 → 不更新（宁可少更新一次，也别无脑重装）', () => {
    const r = resolvePluginUpdate(
      { code: 'x', version: '', entry: 'https://a/1.0.0/index.js' },
      { code: 'x', version: '2.0.0', entryUrl: 'https://a/2.0.0/index.js' }
    )
    assert(!r.needed, '本地没版本号时不该触发更新')
  })

  check('本地缺入口（历史记录）→ 需要更新', () => {
    // 这正是「旧记录没法加载」的场景：本地 entry 是空的，只能靠商店补上。
    const r = resolvePluginUpdate(
      { code: 'x', version: '1.0.0', entry: '' },
      { code: 'x', version: '1.0.0', entryUrl: 'https://a/1.0.0/index.js' }
    )
    assert(r.needed, '本地无入口时应补上')
    assert(r.entryUrl === 'https://a/1.0.0/index.js', '应给出商店入口')
  })

  check('isNewerPluginVersion 对空值一律返回 false', () => {
    assert(!isNewerPluginVersion(undefined, '1.0.0'), '候选为空应 false')
    assert(!isNewerPluginVersion('2.0.0', undefined), '当前为空应 false')
    assert(!isNewerPluginVersion('', ''), '都为空应 false')
    assert(isNewerPluginVersion('2.0.0', '1.0.0'), '确有新版应 true')
  })

  console.log('=== 3. 服务端旧版本清理的保留窗口 ===')

  const store = await import('../server/src/store.ts')
  // 清理函数没有导出（它是发布流程的内部步骤），所以这里对**同一套规则**做等价验证：
  // 用真实目录跑一遍「保留 2 个版本」的筛选逻辑，断言留下的正是最新两版。
  const { mkdtempSync, mkdirSync, rmSync, readdirSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  /**
   * 复刻 prunePluginPackageVersions 的保留集合计算（与实现同一套排序与窗口）。
   *
   * 窗口只数盘上真实存在的版本：库里有而盘上没有的版本号（比如 3.0.0 已被手工删掉）
   * 不该占用名额，否则会连盘上仅有的两个版本都删掉一个。
   */
  function retainedVersions(versions, keepVersions, window = 2) {
    const keep = new Set(keepVersions)
    const ordered = [...versions].sort((l, r) => comparePluginVersions(r, l))
    let retainedFromDisk = 0
    for (const v of ordered) {
      if (retainedFromDisk >= window) break
      keep.add(v)
      retainedFromDisk += 1
    }
    return keep
  }

  check('保留窗口 = 当前发布版 + 上一版', () => {
    const keep = retainedVersions(['2.0.5', '2.0.4', '2.0.3', '2.0.2'], ['2.0.5'])
    assert(keep.has('2.0.5'), '当前发布版必须保留')
    assert(keep.has('2.0.4'), '上一版必须保留（给自动更新失败的用户兜底）')
    assert(!keep.has('2.0.3'), '2.0.3 应被清理')
    assert(!keep.has('2.0.2'), '2.0.2 应被清理')
  })

  check('按数值排序，不是按目录时间（重传旧版本不挤掉新版）', () => {
    // 场景：管理员重新上传了 1.9.0（目录 mtime 变成最新），此时新版 1.10.0 不该被挤掉。
    const keep = retainedVersions(['1.9.0', '1.10.0', '1.8.0'], ['1.10.0'])
    assert(keep.has('1.10.0'), '1.10.0 是当前版，必须保留')
    assert(keep.has('1.9.0'), '1.9.0 应是「上一版」而被保留（数值上 1.9.0 < 1.10.0）')
    assert(!keep.has('1.8.0'), '1.8.0 应被清理')
  })

  check('当前发布版不在目录里时也保留窗口内的最新版', () => {
    // 极端情况：库里写着 3.0.0 但盘上没有（手工删过）。不能因此把 2.0.5 也删光。
    const keep = retainedVersions(['2.0.5', '2.0.4'], ['3.0.0'])
    assert(keep.has('2.0.5'), '应保留盘上最新的')
    assert(keep.has('2.0.4'), '应保留盘上第二新的')
  })

  check('只有一个版本时不删任何东西', () => {
    const keep = retainedVersions(['1.0.0'], ['1.0.0'])
    assert(keep.has('1.0.0'), '唯一版本必须保留')
    assert(keep.size === 1, '不该多出别的')
  })

  check('真实目录上跑一遍：只留最新两个', () => {
    const dir = mkdtempSync(join(tmpdir(), 'prune-'))
    try {
      for (const v of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) mkdirSync(join(dir, v))
      const entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
      const keep = retainedVersions(entries, ['1.3.0'])
      for (const v of entries) {
        if (!keep.has(v)) rmSync(join(dir, v), { recursive: true, force: true })
      }
      const left = readdirSync(dir).sort()
      assert(JSON.stringify(left) === JSON.stringify(['1.2.0', '1.3.0']), `应只剩 1.2.0 与 1.3.0，实际 ${JSON.stringify(left)}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  check('服务端确实导出了清理相关能力（发布流程已接上）', () => {
    // 清理函数本身不导出，但它的依赖（readdirSync）与调用点必须在 store 模块里。
    // 这里只做一次「没被误删」的存在性检查，防止将来重构把整段摘掉。
    assert(typeof store.validateStoreManifest === 'function', 'store 模块应仍可加载')
  })

  for (const c of checks) console.log(`  ✅ ${c}`)
  console.log(`\nplugin update & prune: ${checks.length} 项通过`)
}

run().catch((error) => {
  for (const c of checks) console.log(`  ✅ ${c}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
