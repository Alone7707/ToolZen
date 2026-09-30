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

  console.log('=== 3. 服务端：旧版本清理与稳定图标 ===')

  const store = await import('../server/src/store.ts')
  const { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  // 数据目录指到临时目录，直接跑**真实实现**（getStorePackagesDir 是按 DATA_DIR 惰性求值的）。
  // 不在测试里复刻一份筛选逻辑：复刻品和实现各改各的，两边都对不上还都显示通过。
  const dataDir = mkdtempSync(join(tmpdir(), 'store-pkgs-'))
  const originalDataDir = process.env.DATA_DIR
  process.env.DATA_DIR = dataDir
  const packagesRoot = join(dataDir, 'store-packages')

  /** 造一个插件包目录：<code>/<version>/<文件...>。 */
  function seed(code, version, files = {}) {
    const dir = join(packagesRoot, code, version)
    mkdirSync(dir, { recursive: true })
    for (const [name, content] of Object.entries(files)) {
      const target = join(dir, name)
      mkdirSync(join(target, '..'), { recursive: true })
      writeFileSync(target, content)
    }
    return dir
  }

  /** 造一个包内图标文件的二进制内容（内容不重要，只验存在性与搬运）。 */
  const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  check('清理只删版本目录，保留窗口 = 当前版 + 上一版', () => {
    const code = 'prune_basic'
    for (const v of ['2.0.2', '2.0.3', '2.0.4', '2.0.5']) seed(code, v, { 'index.js': 'x' })
    const pruned = store.prunePluginPackageVersions(code, ['2.0.5'])
    const left = readdirSync(join(packagesRoot, code)).sort()
    assert(JSON.stringify(left) === JSON.stringify(['2.0.4', '2.0.5']), `应只剩 2.0.4 与 2.0.5，实际 ${JSON.stringify(left)}`)
    assert(pruned.length === 2, `应清理 2 个版本，实际 ${pruned.length}`)
  })

  check('按版本号数值排序，不是按目录时间', () => {
    // 重传一个旧版本会把它的目录 mtime 刷成最新；若按时间排，1.9.0 会被当成「新版」，
    // 于是把真正的 1.10.0 挤掉。这里把 1.8.0 放在最后创建（mtime 最新）来复现这个陷阱。
    const code = 'prune_numeric'
    seed(code, '1.10.0', { 'index.js': 'x' })
    seed(code, '1.9.0', { 'index.js': 'x' })
    seed(code, '1.8.0', { 'index.js': 'x' })
    store.prunePluginPackageVersions(code, ['1.10.0'])
    const left = readdirSync(join(packagesRoot, code)).sort()
    assert(left.includes('1.10.0'), '1.10.0 是当前版，必须保留')
    assert(left.includes('1.9.0'), '1.9.0 应是「上一版」而被保留')
    assert(!left.includes('1.8.0'), '1.8.0 应被清理')
  })

  check('当前发布版不在盘上时，保留盘上最新的两个（曾经的写错点）', () => {
    // 曾经的实现拿 keep.size 计数：库里有而盘上没有的 3.0.0 会白占一个名额，
    // 于是盘上只剩 2.0.5 与 2.0.4 时会删掉 2.0.4——正好把用户打挂。
    const code = 'prune_missing_published'
    seed(code, '2.0.5', { 'index.js': 'x' })
    seed(code, '2.0.4', { 'index.js': 'x' })
    store.prunePluginPackageVersions(code, ['3.0.0'])
    const left = readdirSync(join(packagesRoot, code)).sort()
    assert(JSON.stringify(left) === JSON.stringify(['2.0.4', '2.0.5']), `盘上两个都该留着，实际 ${JSON.stringify(left)}`)
  })

  check('稳定图标：复制到版本目录外，返回稳定地址', () => {
    const code = 'icon_basic'
    seed(code, '2.0.5', { 'icon.png': FAKE_PNG })
    const stable = store.publishStablePluginIcon(code, '2.0.5', `/store-packages/${code}/2.0.5/icon.png`)
    assert(stable === `/store-packages/${code}/icon.png`, `应返回稳定地址，实际 ${stable}`)
    assert(existsSync(join(packagesRoot, code, 'icon.png')), '稳定图标文件应已落盘')
  })

  check('★ 清理旧版本之后，稳定图标仍然可服务（这就是裂图的根因）', () => {
    // 完整走一遍真实时序：用户装的是 2.0.3（图标按版本路径存进客户端）→ 发布 2.0.5 →
    // 清理把 2.0.3 目录删掉（保留窗口是 2：2.0.5 与 2.0.4 留下）→
    // 客户端本地存的 2.0.3 图标地址失效；稳定地址必须还在。
    const code = 'icon_survives_prune'
    seed(code, '2.0.3', { 'icon.png': FAKE_PNG, 'index.js': 'x' })
    seed(code, '2.0.4', { 'icon.png': FAKE_PNG, 'index.js': 'x' })
    seed(code, '2.0.5', { 'icon.png': FAKE_PNG, 'index.js': 'x', 'manifest.json': '{}' })
    const stable = store.publishStablePluginIcon(code, '2.0.5', `/store-packages/${code}/2.0.5/icon.png`)
    assert(stable, '应产出稳定地址')
    store.prunePluginPackageVersions(code, ['2.0.5'])
    // 2.0.3 已超出保留窗口，被清理——老客户端存的正是它的图标地址。
    assert(!existsSync(join(packagesRoot, code, '2.0.3')), '2.0.3 版本目录应已被清理')
    // 但稳定图标必须还在：它放在版本目录之外，清理碰不到。
    assert(existsSync(join(packagesRoot, code, 'icon.png')), '稳定图标不该被清理掉')
    assert(readFileSync(join(packagesRoot, code, 'icon.png')).equals(FAKE_PNG), '稳定图标内容应与源图一致')
  })

  check('非包内图标（外链 / 站内路径 / 字符图标）不复制', () => {
    const code = 'icon_passthrough'
    seed(code, '1.0.0', { 'index.js': 'x' })
    for (const value of [
      'https://cdn.example.com/logo.png',
      '/store-packages/other/1.0.0/logo.png',
      '🎨',
      ''
    ]) {
      const stable = store.publishStablePluginIcon(code, '1.0.0', value)
      assert(stable === '', `「${value}」不该被复制，实际返回 ${stable}`)
    }
    assert(!existsSync(join(packagesRoot, code, 'icon.png')), '不该凭空造出稳定图标')
  })

  check('包内图标不存在时不复制（避免指向一个空文件）', () => {
    const code = 'icon_missing'
    seed(code, '1.0.0', { 'index.js': 'x' })
    const stable = store.publishStablePluginIcon(code, '1.0.0', `/store-packages/${code}/1.0.0/nope.png`)
    assert(stable === '', '源文件不存在时不该产出稳定地址')
  })

  check('拒绝借 .. 跳出版本目录', () => {
    const code = 'icon_traversal'
    seed(code, '1.0.0', { 'index.js': 'x' })
    const stable = store.publishStablePluginIcon(code, '1.0.0', `/store-packages/${code}/1.0.0/../../../secret.png`)
    assert(stable === '', '含 .. 的路径必须拒绝')
  })

  check('清理对不存在的插件编码不炸', () => {
    const pruned = store.prunePluginPackageVersions('never_uploaded', ['1.0.0'])
    assert(Array.isArray(pruned) && pruned.length === 0, '应回空数组')
  })

  // 还原环境变量，避免影响后续（同一进程内其它用例）。
  if (originalDataDir === undefined) delete process.env.DATA_DIR
  else process.env.DATA_DIR = originalDataDir
  rmSync(dataDir, { recursive: true, force: true })

  check('store 模块仍可加载（重构没把发布流程整段摘掉）', () => {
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
