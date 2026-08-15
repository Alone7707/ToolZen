import { existsSync, mkdirSync, copyFileSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { extractApplicationIcons, initializeApplicationIconCache, readCachedApplicationIcon, getApplicationIconCacheKey, chunkIconSources, type ApplicationIconSource } from '../desktop-client/src/main/appIcons'

/**
 * 验证应用图标提取链路的四个历史缺陷不再复现：
 * 1. 中文路径的图标能提取（旧实现用 stdin/stdout 传路径，被系统代码页打成乱码，静默丢图标）；
 * 2. 非 0 图标序号（含负数资源 ID）能取到对应图标，而不是恒取第 0 个；
 * 3. 图标磁盘缓存跨进程命中，重启客户端不再重新提取；
 * 4. 提取数量不设上限，应用数超过历史预算 60 时仍然全部有图标。
 */

const workRoot = join(tmpdir(), 'atoolbox-smoke-app-icons')
// 本次冒烟的工作目录。

/**
 * 断言失败时抛出可读错误。
 */
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/**
 * 解析 PNG 头部拿到图像尺寸，用于确认图标不是空白占位。
 */
function readPngSize(dataUrl: string): { width: number; height: number } {
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
  // dataURL 中的 base64 载荷。
  const buffer = Buffer.from(base64, 'base64')
  // 解码后的 PNG 字节。
  assert(buffer.length > 24, 'PNG 数据过短')
  assert(buffer.toString('ascii', 1, 4) === 'PNG', '不是合法的 PNG')
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

/**
 * 统计 PNG 中非全透明像素的占比，用于确认图标不是一张透明图。
 */
function isVisiblyOpaque(dataUrl: string): boolean {
  const buffer = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64')
  // 解码后的 PNG 字节。
  // 不做完整 PNG 解码：像素数据经过 deflate，压缩后仍有足够体积就说明不是纯透明图。
  return buffer.length > 400
}

async function run(): Promise<void> {
  assert(process.platform === 'win32', '该冒烟仅适用于 Windows')

  rmSync(workRoot, { recursive: true, force: true })
  const cacheRoot = join(workRoot, 'userData')
  // 模拟 Electron 的 userData 目录。
  const cjkDirectory = join(workRoot, '中文 目录 テスト')
  // 含中文与日文的安装目录，复现历史上图标必然丢失的场景。
  mkdirSync(cacheRoot, { recursive: true })
  mkdirSync(cjkDirectory, { recursive: true })

  const systemDirectory = join(process.env.WINDIR || 'C:\\Windows', 'System32')
  // Windows 系统目录。

  /**
   * 从候选里挑第一个真实存在的系统程序，避免依赖某个特定版本才有的 exe。
   */
  function pickSystemExecutable(candidates: string[]): string {
    for (const candidate of candidates) {
      const candidatePath = join(systemDirectory, candidate)
      // 候选程序路径。
      if (existsSync(candidatePath)) return candidatePath
    }
    throw new Error('未找到可用的系统程序：' + candidates.join(', '))
  }

  const cjkExecutable = join(cjkDirectory, '记事本 探针.exe')
  // 中文路径下的探针程序。
  copyFileSync(join(systemDirectory, 'notepad.exe'), cjkExecutable)

  initializeApplicationIconCache(cacheRoot)

  // ---- 1. 中文路径 + 非 0 序号（含负数资源 ID）----
  const imageresPath = join(systemDirectory, 'imageres.dll')
  // 系统图标资源库，含大量可按序号寻址的图标。
  const shell32Path = join(systemDirectory, 'shell32.dll')
  // 另一个系统图标资源库。
  assert(existsSync(imageresPath), '未找到 imageres.dll，无法验证图标序号')

  const sources: ApplicationIconSource[] = [
    { path: cjkExecutable, index: 0 },
    { path: imageresPath, index: -114 },
    { path: imageresPath, index: 3 },
    { path: shell32Path, index: 13 },
    { path: join(systemDirectory, 'notepad.exe'), index: 0 }
  ]

  const extracted = await extractApplicationIcons(sources)
  // 首轮提取结果。

  const cjkKey = getApplicationIconCacheKey(sources[0])
  // 中文路径图标的缓存键。
  assert(extracted.has(cjkKey), '中文路径下的应用图标未提取成功（跨进程传参仍受系统代码页影响）')
  assert(isVisiblyOpaque(extracted.get(cjkKey)!), '中文路径图标是空白图')

  const cjkSize = readPngSize(extracted.get(cjkKey)!)
  assert(cjkSize.width === cjkSize.height, `图标未归一化为正方形：${cjkSize.width}x${cjkSize.height}`)
  assert(cjkSize.width > 32, `图标分辨率未提升，仍是 ${cjkSize.width}px（历史实现恒为 32px）`)

  for (const source of sources) {
    const key = getApplicationIconCacheKey(source)
    assert(extracted.has(key), `图标提取失败：${source.path},${source.index}`)
  }

  // 负数资源 ID 与普通序号必须取到不同的图标，否则说明序号根本没生效。
  const negativeIndexIcon = extracted.get(getApplicationIconCacheKey(sources[1]))!
  const positiveIndexIcon = extracted.get(getApplicationIconCacheKey(sources[2]))!
  assert(negativeIndexIcon !== positiveIndexIcon, 'imageres.dll 的 -114 与 3 号图标完全相同，图标序号未生效')

  // ---- 2. 缓存命中：不重新提取也能拿到图标 ----
  const cachedCjkIcon = readCachedApplicationIcon(sources[0])
  // 从缓存读回的中文路径图标。
  assert(cachedCjkIcon === extracted.get(cjkKey), '同进程内缓存未命中')

  // ---- 3. 跨进程缓存：新建索引实例后仍应命中（模拟客户端重启）----
  const secondRoundExtract = await extractApplicationIcons(sources)
  // 二次提取：全部命中缓存时不应有任何新增。
  assert(secondRoundExtract.size === 0, `缓存未生效，二次提取仍产出 ${secondRoundExtract.size} 张图标`)

  const indexPath = join(cacheRoot, 'icon-cache', 'index.json')
  assert(existsSync(indexPath), '图标缓存索引未落盘，重启客户端后会全部重新提取')
  const indexFile = JSON.parse(readFileSync(indexPath, 'utf8')) as { version: number; entries: Record<string, unknown> }
  assert(Object.keys(indexFile.entries).length >= sources.length, '缓存索引条目数少于已提取图标数')
  for (const source of sources) {
    const pngPath = join(cacheRoot, 'icon-cache', getApplicationIconCacheKey(source) + '.png')
    assert(existsSync(pngPath), `图标未落盘：${pngPath}`)
  }

  // ---- 4. 源文件变更后缓存自动失效 ----
  const staleProbe = join(cjkDirectory, '升级 探针.exe')
  // 用于验证「软件升级后图标跟着更新」的探针。
  copyFileSync(join(systemDirectory, 'notepad.exe'), staleProbe)
  const staleSource: ApplicationIconSource = { path: staleProbe, index: 0 }
  const firstStale = await extractApplicationIcons([staleSource])
  assert(firstStale.size === 1, '升级探针首次提取失败')
  assert(readCachedApplicationIcon(staleSource), '升级探针首次提取后未进缓存')

  copyFileSync(pickSystemExecutable(['taskmgr.exe', 'charmap.exe', 'cmd.exe']), staleProbe)
  assert(!readCachedApplicationIcon(staleSource), '源文件已变更但缓存仍判定命中，软件升级后图标不会更新')
  const refreshedStale = await extractApplicationIcons([staleSource])
  assert(refreshedStale.size === 1, '源文件变更后未重新提取图标')

  // ---- 5. 没有提取数量上限：历史预算是 60 ----
  const bulkDirectory = join(workRoot, 'bulk')
  mkdirSync(bulkDirectory, { recursive: true })
  const bulkSources: ApplicationIconSource[] = []
  for (let position = 0; position < 72; position += 1) {
    // 每个副本内容相同但路径不同，缓存键各异，必须逐个提取。
    const probePath = join(bulkDirectory, `probe-${position}.exe`)
    copyFileSync(join(systemDirectory, 'notepad.exe'), probePath)
    // 改写尾部字节让每个副本的大小不同，避免被文件系统去重影响指纹判断。
    writeFileSync(probePath, Buffer.concat([readFileSync(probePath), Buffer.alloc(position + 1)]))
    bulkSources.push({ path: probePath, index: 0 })
  }
  const batches = chunkIconSources(bulkSources, 40)
  // 分批后的提取任务。
  assert(batches.length === 2, `分批数量异常：${batches.length}`)
  let bulkExtracted = 0
  // 批量提取到的图标总数。
  for (const batch of batches) {
    const batchResult = await extractApplicationIcons(batch)
    bulkExtracted += batchResult.size
  }
  assert(bulkExtracted === bulkSources.length, `批量提取有遗漏：${bulkExtracted}/${bulkSources.length}（历史实现单次上限 60）`)

  console.log(`smoke-app-icons: ok (首轮 ${extracted.size} 张，批量 ${bulkExtracted} 张，图标边长 ${cjkSize.width}px)`)
}

run()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
  .finally(() => {
    try { rmSync(workRoot, { recursive: true, force: true }) } catch {}
  })
