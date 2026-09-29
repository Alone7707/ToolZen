/**
 * 插件版本比较与「打开前自动更新」的判定。
 *
 * 为什么单独抽一个模块：这段逻辑要在三处用，口径必须一致——
 *   1. 打开插件前决定「要不要先更新」
 *   2. 入口加载失败（旧版本被服务端清理掉）时决定「能不能回退到新版」
 *   3. 商店页显示「有新版本」提示
 * 三处各写一遍比较函数，迟早出现「商店说有新版、打开时又不更新」这种自相矛盾。
 */

/** 解析成数字段；非 semver 的部分忽略。 */
function parseVersionParts(version: string): number[] {
  return String(version || '')
    .trim()
    .replace(/^v/i, '')
    // 预发布 / 构建元数据不参与比较：插件版本是内部发布号，不需要 semver 的预发布语义。
    .split(/[-+]/)[0]
    .split('.')
    .map((part) => {
      const value = Number.parseInt(part, 10)
      return Number.isFinite(value) ? value : 0
    })
}

/**
 * 比较两个版本号：左侧较新返回正数，相同返回 0，较旧返回负数。
 *
 * 只比数字段（1.2.10 > 1.2.9），段数不同时缺的位按 0 处理（1.2 == 1.2.0）。
 */
export function comparePluginVersions(left: string, right: string): number {
  const a = parseVersionParts(left)
  const b = parseVersionParts(right)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0)
    if (difference) return difference
  }
  return 0
}

/** 候选版本是否比当前版本新。 */
export function isNewerPluginVersion(candidate: string | undefined, current: string | undefined): boolean {
  const next = String(candidate || '').trim()
  const now = String(current || '').trim()
  // 本地没有版本号（历史记录）时不去判断：宁可少更新一次，也不要因为缺字段就无脑重装。
  if (!next || !now) return false
  return comparePluginVersions(next, now) > 0
}

/** 商店目录项里与「更新」相关的那几个字段。 */
export type PluginUpdateCandidate = {
  code: string
  version?: string
  entryUrl?: string
}

/**
 * 判断某个已装插件是否该更新。
 *
 * 三道闸，缺一不可：
 *   - 商店里有这个 code，且带得出 entryUrl（没有入口就无从更新）
 *   - 商店版本比本地版本新
 *   - 入口地址确实变了（同版本但入口换过的情况也存在，比如服务端迁移存储）
 */
export function resolvePluginUpdate(
  installed: { code: string; version?: string; entry?: string },
  catalogItem: PluginUpdateCandidate | undefined
): { needed: boolean; version?: string; entryUrl?: string } {
  if (!catalogItem || catalogItem.code !== installed.code) return { needed: false }
  const nextVersion = String(catalogItem.version || '').trim()
  const nextEntry = String(catalogItem.entryUrl || '').trim()
  if (!nextEntry) return { needed: false }
  // 本地入口为空（历史记录）时也算需要更新：这正是「旧记录没法加载」的场景。
  const currentEntry = String(installed.entry || '').trim()
  if (!currentEntry) return { needed: true, version: nextVersion, entryUrl: nextEntry }
  if (isNewerPluginVersion(nextVersion, installed.version)) {
    return { needed: true, version: nextVersion, entryUrl: nextEntry }
  }
  return { needed: false }
}
