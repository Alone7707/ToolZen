<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import {
  CheckCircleOutlined,
  CloudDownloadOutlined,
  CopyOutlined,
  DeleteOutlined,
  GithubOutlined,
  InboxOutlined,
  ReloadOutlined
} from '@ant-design/icons-vue'
import PageHeader from '../components/PageHeader.vue'
import SettingGroupBlock from '../components/SettingGroupBlock.vue'
import {
  createAppRelease,
  deleteAppRelease,
  fetchAppReleases,
  fetchGithubReleaseAssets,
  importGithubRelease,
  pruneAppReleases,
  setLatestAppRelease,
  uploadAppReleasePackage
} from '../api'
import { useSettingEditor } from '../composables/useSettingEditor'
import { formatBytes, formatTime } from '../format'
import { hasAdminPermission } from '../session'
import { isMobile } from '../stores/responsive'
import type {
  AppRelease,
  GithubReleaseAsset,
  GithubReleaseSummary
} from '../types'

/** 应用版本管理页面：负责导入、上传、发布和清理桌面端安装包。 */
defineOptions({ name: 'ApplicationReleases' })

/*
 * 发布仓库那三项（仓库、访问令牌、GitHub API 地址）直接配在这一页。
 *
 * 它们原先在「系统设置 → 配置 → 应用发布」里，而这一页原本有一句「到『配置 → 应用发布』
 * 里填好再来拉取」的跨页指引——配一次仓库要跳到另一页、配完再跳回来。
 * 现在两者共用同一份系统信息，拉取资产的下方就是配置入口。
 */
const editor = useSettingEditor()

/** 发布分组的三项配置。 */
const releaseItems = computed(() => editor.groupItems('release'))
// GitHub 发布仓库、访问令牌与 API 地址。

const canManageRelease = computed(() => hasAdminPermission('releases.manage'))
// 本页的修改权限，与访问本页的权限同一个：进得来就配得动。

const loading = ref(false)
// 页面整体刷新中。系统信息与版本列表各有自己的加载态，这一个管的是「刷新」按钮与首屏转圈。
const appReleases = ref<AppRelease[]>([])
// 最近的应用版本发布记录。
const appReleasesLoading = ref(false)
// 应用版本记录加载中。
const appReleaseDeleteTarget = ref<AppRelease | null>(null)
// 待删除的应用版本记录，非空时显示确认框。
const appReleaseDeletingId = ref(0)
// 正在删除的应用版本记录 ID。
const appReleaseSettingLatestId = ref(0)
// 正在设置为最新版本的发布记录 ID。
const appReleasePruneConfirming = ref(false)
// 是否正在确认清除非最新版本安装包。
const appReleasePruning = ref(false)
// 是否正在清除非最新版本安装包。
const appReleaseError = ref('')
// 应用版本页签错误提示。
const appReleasePublishing = ref(false)
// 正在按队列创建版本并上传安装包。
type AppReleaseMetadata = {
  version: string
  platform: AppRelease['platform']
  arch: AppRelease['arch']
}

type AppReleasePackageStatus = 'ready' | 'uploading' | 'success' | 'error'

type AppReleasePackageItem = {
  id: string
  file: File
  metadata: AppReleaseMetadata | null
  status: AppReleasePackageStatus
  progress: number
  error: string
}

/** 导入队列里的一个 GitHub 资产：服务端给的判定 + 本地的勾选与导入状态。 */
type GithubAssetItem = {
  asset: GithubReleaseAsset
  selected: boolean
  status: 'idle' | 'importing' | 'success' | 'error'
  error: string
  /** 服务器算出的哈希有没有跟 GitHub 记录的摘要核对过。只在 status 为 success 时有意义。 */
  digestMatched: boolean
}

type AppReleaseArchitectureGroup = {
  arch: AppRelease['arch']
  label: string
  releases: AppRelease[]
}

type AppReleasePlatformGroup = {
  platform: AppRelease['platform']
  label: string
  releaseCount: number
  architectures: AppReleaseArchitectureGroup[]
}

const appReleasePackages = ref<AppReleasePackageItem[]>([])
// 待批量发布的安装包队列及每个文件的识别、上传状态。
const githubTag = ref('')
// 要拉取的 Release 标签，留空取仓库最新的正式 Release。
const githubRelease = ref<GithubReleaseSummary | null>(null)
// 已拉取到的 Release 概要。
const githubAssets = ref<GithubAssetItem[]>([])
// 该 Release 上的资产及其勾选与导入状态。
const githubLoadingAssets = ref(false)
// 正在拉取资产列表。
const githubImporting = ref(false)
// 正在按勾选顺序逐个导入。
const githubError = ref('')
// GitHub 导入区块的错误提示。与 appReleaseError 分开：拉取失败不该把发布记录那边的提示顶掉。
const githubOverwriteConfirming = ref(false)
// 是否正在显示「会覆盖服务器上现有安装包」的确认框。
const githubPrunedNotice = ref('')
// 本次导入顺带清掉的历史安装包说明。回收几百兆磁盘不能悄悄发生，得摆在页面上。
const APP_RELEASE_PLATFORM_ORDER: AppRelease['platform'][] = ['win32', 'darwin', 'linux']
// 发布记录中的系统展示顺序。
const APP_RELEASE_ARCHITECTURE_ORDER: AppRelease['arch'][] = ['x64', 'arm64']
// 每个系统内的处理器架构展示顺序。
const APP_RELEASE_ACCEPT = '.exe,.dmg,.pkg,.AppImage,.deb'
// 后台允许选择的桌面应用安装包扩展名。
const APP_RELEASE_PLATFORM_BY_EXTENSION: Record<string, AppRelease['platform']> = {
  '.exe': 'win32',
  '.dmg': 'darwin',
  '.pkg': 'darwin',
  '.appimage': 'linux',
  '.deb': 'linux'
}
// 安装包扩展名对应的运行平台。
const APP_RELEASE_ARCHITECTURE_ALIASES: Record<string, AppRelease['arch']> = {
  x64: 'x64',
  x86_64: 'x64',
  amd64: 'x64',
  arm64: 'arm64',
  aarch64: 'arm64'
}
// 安装包文件名中的常见架构名称到客户端标准架构编码的映射。
const APP_RELEASE_FILE_PATTERN = /(?:^|[-_\s])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)[-_\s](x64|x86_64|amd64|arm64|aarch64)$/i
// 从不含扩展名的安装包文件名末尾提取语义版本号与处理器架构别名。

const appReleaseReadyCount = computed(() => appReleasePackages.value.filter((item) => item.status === 'ready').length)
// 当前队列中可以开始或重新开始上传的安装包数量。
const appReleaseGroups = computed<AppReleasePlatformGroup[]>(() => groupAppReleases(appReleases.value))
// 按系统和处理器架构整理后的发布记录。

/**
 * 本页「发布仓库」配置块里的仓库项，用于判断能不能开始导入。
 *
 * 刻意只看仓库不看令牌：令牌是 founderOnly 的，服务端对非创始人**整项不返回**，
 * 拿不到不等于没配。令牌缺失由导入接口回一句可读的中文错误来兜。
 */
const githubRepoSetting = computed(() => editor.info?.settings.items.find((item) => item.key === 'GITHUB_RELEASE_REPO') || null)
// GitHub 发布仓库配置项。
const githubRepoConfigured = computed(() => Boolean(githubRepoSetting.value?.configured))
// 是否已配好发布仓库。
const githubSelectedItems = computed(() => githubAssets.value.filter((item) => item.selected && item.asset.importable && item.status !== 'success'))
// 本次要导入的资产：勾上了、能解析出版本平台架构、且还没导入成功的。
const githubImportableCount = computed(() => githubAssets.value.filter((item) => item.asset.importable).length)
// 可导入的资产总数。
const githubAllSelected = computed(() => githubImportableCount.value > 0 && githubAssets.value.every((item) => !item.asset.importable || item.selected))
// 可导入的资产是否已全部勾上。
const githubSomeSelected = computed(() => githubAssets.value.some((item) => item.asset.importable && item.selected))
// 是否至少勾了一个。用于表头那个复选框的半选态。

/**
 * 本次导入会覆盖掉的本地上传记录。
 *
 * 只在已加载的发布记录里找，是尽力而为的提醒——真正的覆盖判定在服务端。
 * 但这一句提醒必须有：覆盖会把服务器上那个手动上传的安装包换成从 GitHub 下载的那一份，
 * 而手动上传的包一旦被换掉，仓库 Release 上不一定还有对应的资产可以再传回来。
 *
 * 刻意只看 source === 'local'：覆盖一条早先从 GitHub 导入的记录只是把同一个资产重下一遍，
 * 幂等且没有任何损失，为它弹确认框只会让人养成闭眼点「继续」的习惯。
 */
const githubOverwriteTargets = computed(() => {
  const targets: AppRelease[] = []
  // 会被 GitHub 下载版本换掉的本地上传记录。
  for (const item of githubSelectedItems.value) {
    const existing = appReleases.value.find((release) => (
      release.source === 'local'
      && release.version === item.asset.version
      && release.platform === item.asset.platform
      && release.arch === item.asset.arch
    ))
    // 同版本、同平台、同架构的本地记录。
    if (existing) targets.push(existing)
  }
  return targets
})

const actionSize = computed<'small' | 'middle'>(() => (isMobile.value ? 'middle' : 'small'))
// 发布记录操作按钮的响应式尺寸。

/** 拉取最近的应用版本发布记录。 */
async function loadAppReleases(): Promise<void> {
  appReleasesLoading.value = true
  appReleaseError.value = ''
  try {
    appReleases.value = await fetchAppReleases()
  } catch (caught) {
    appReleaseError.value = caught instanceof Error ? caught.message : '加载应用版本失败'
  } finally {
    appReleasesLoading.value = false
  }
}

/** 拉取一个 Release 的资产列表；标签留空取仓库最新的正式 Release。 */
async function loadGithubAssets(): Promise<void> {
  githubLoadingAssets.value = true
  githubError.value = ''
  try {
    const summary = await fetchGithubReleaseAssets(githubTag.value)
    // Release 概要与资产列表。
    githubRelease.value = summary
    githubAssets.value = summary.assets.map((asset) => ({
      asset,
      // 默认把能导入的都勾上：一次构建就是 6 个包，逐个去点没有意义。
      selected: asset.importable,
      status: 'idle',
      error: '',
      digestMatched: false
    }))
    // 回填实际取到的标签：留空取最新时，得让人看清导的到底是哪一版。
    githubTag.value = summary.tag
    if (!summary.assets.length) githubError.value = `Release ${summary.tag} 上没有挂任何资产`
  } catch (caught) {
    githubRelease.value = null
    githubAssets.value = []
    githubError.value = caught instanceof Error ? caught.message : '拉取 GitHub 资产失败'
  } finally {
    githubLoadingAssets.value = false
  }
}

/** 全选或全不选可导入的资产。 */
function toggleAllGithubAssets(selected: boolean): void {
  for (const item of githubAssets.value) {
    if (item.asset.importable && item.status !== 'success') item.selected = selected
  }
}

/** 点「导入选中」：会覆盖本地记录时先确认，否则直接开始。 */
function startGithubImport(): void {
  if (!githubSelectedItems.value.length) {
    githubError.value = '请先勾选至少一个可导入的资产'
    return
  }
  if (githubOverwriteTargets.value.length) {
    githubOverwriteConfirming.value = true
    return
  }
  void runGithubImport()
}

/**
 * 按勾选顺序逐个调导入接口。
 *
 * 一个请求一个资产，与本地上传那条队列同一个节奏：能逐项显示状态，失败一个不牵连其余。
 * 每个请求都会一直挂到服务器把那个包整个下载完（一个包几十秒），所以刻意串行——
 * 并发只会让服务器的出网带宽被几个下载互相抢，总时长不会变短。
 */
async function runGithubImport(): Promise<void> {
  const release = githubRelease.value
  // 当前 Release 概要。
  const targets = githubSelectedItems.value
  // 本次要导入的资产。
  if (!release || !targets.length) return

  githubOverwriteConfirming.value = false
  githubImporting.value = true
  githubError.value = ''
  githubPrunedNotice.value = ''
  let successCount = 0
  // 本次导入成功的资产数量。
  let failureCount = 0
  // 本次导入失败的资产数量。
  const pruned: string[] = []
  // 本次顺带清掉安装包的历史版本描述。

  for (const item of targets) {
    item.status = 'importing'
    item.error = ''
    item.digestMatched = false
    try {
      const imported = await importGithubRelease({ tag: release.tag, assetId: item.asset.id })
      // 服务端已下载到本机的发布记录。
      item.status = 'success'
      item.digestMatched = imported.digestMatched
      for (const stale of imported.prunedReleases) {
        // 被清理的必然与刚导入的这条同平台同架构，标签直接借用导入结果的。
        pruned.push(`v${stale.version}（${formatAppReleasePlatform(imported.platform)} / ${imported.arch}）`)
      }
      successCount += 1
    } catch (caught) {
      item.status = 'error'
      item.error = caught instanceof Error ? caught.message : '导入失败'
      failureCount += 1
    }
  }

  githubImporting.value = false
  if (pruned.length) {
    githubPrunedNotice.value = `已顺带清理这些历史版本的安装包（记录仍在，只是不能再下载）：${pruned.join('、')}`
  }
  if (successCount) await loadAppReleases()
  if (!failureCount) {
    message.success(`已把 ${release.tag} 的 ${successCount} 个安装包下载到服务器`)
    return
  }
  githubError.value = `${failureCount} 个资产导入失败，请查看下面每一项的错误信息`
  if (successCount) message.warning(`已下载 ${successCount} 个安装包，${failureCount} 个失败`)
}

/** 从安装包文件名识别版本号、运行平台与处理器架构。 */
function detectAppReleaseMetadata(fileName: string): AppReleaseMetadata {
  const normalizedFileName = String(fileName || '').trim()
  // 去除首尾空白后的安装包文件名。
  const dotIndex = normalizedFileName.lastIndexOf('.')
  // 安装包最后一个扩展名分隔符位置。
  const extension = dotIndex >= 0 ? normalizedFileName.slice(dotIndex).toLowerCase() : ''
  // 用于识别运行平台的小写扩展名。
  const platform = APP_RELEASE_PLATFORM_BY_EXTENSION[extension]
  // 根据扩展名识别出的运行平台。
  if (!platform) throw new Error('无法识别安装包平台，仅支持 EXE、DMG、PKG、AppImage 和 DEB')

  const baseName = normalizedFileName.slice(0, dotIndex)
  // 去掉扩展名后的安装包文件名。
  const metadataMatch = baseName.match(APP_RELEASE_FILE_PATTERN)
  // 文件名末尾的语义版本号与处理器架构匹配结果。
  if (!metadataMatch) throw new Error('无法识别版本号或架构，请使用包含版本号及 x64/x86_64/arm64/aarch64 的安装包文件名')

  const architectureName = metadataMatch[2].toLowerCase()
  // 文件名中提取出的原始架构名称。
  const architecture = APP_RELEASE_ARCHITECTURE_ALIASES[architectureName]
  // 供客户端检测更新使用的标准架构编码。
  if (!architecture) throw new Error('无法识别安装包架构')

  return {
    version: metadataMatch[1],
    platform,
    arch: architecture
  }
}

/**
 * 返回后台展示的应用发布平台名称。
 *
 * 收 string 而不是 AppRelease['platform']：GitHub 资产的平台是服务端按文件名解析出来的，
 * 类型上就是个字符串，解析不出时原样显示比硬归到 Linux 好。
 */
function formatAppReleasePlatform(platform: string): string {
  if (platform === 'win32') return 'Windows'
  if (platform === 'darwin') return 'macOS'
  if (platform === 'linux') return 'Linux'
  return platform || '未知平台'
}

/** 返回后台展示的应用发布架构名称。 */
function formatAppReleaseArchitecture(arch: AppRelease['arch']): string {
  return arch === 'x64' ? 'x64' : 'ARM64'
}

/** 按固定的系统与处理器架构顺序整理应用版本记录。 */
function groupAppReleases(releases: AppRelease[]): AppReleasePlatformGroup[] {
  const groups: AppReleasePlatformGroup[] = []
  // 最终供发布记录区域渲染的系统分组。
  for (const platform of APP_RELEASE_PLATFORM_ORDER) {
    const platformReleases = releases.filter((release) => release.platform === platform)
    // 当前系统下的全部发布记录。
    if (!platformReleases.length) continue

    const architectures: AppReleaseArchitectureGroup[] = []
    // 当前系统下有发布记录的架构分组。
    for (const arch of APP_RELEASE_ARCHITECTURE_ORDER) {
      const architectureReleases = platformReleases.filter((release) => release.arch === arch)
      // 当前系统和架构下的发布记录。
      if (!architectureReleases.length) continue
      architectures.push({
        arch,
        label: formatAppReleaseArchitecture(arch),
        releases: architectureReleases
      })
    }

    groups.push({
      platform,
      label: formatAppReleasePlatform(platform),
      releaseCount: platformReleases.length,
      architectures
    })
  }
  return groups
}

/** 返回安装包在当前选择队列中的稳定标识。 */
function createAppReleasePackageId(file: File): string {
  return `${file.name}\u0000${file.size}\u0000${file.lastModified}`
}

/** 判断队列中是否已经存在相同版本、平台与架构的其他安装包。 */
function hasDuplicateAppReleaseTarget(metadata: AppReleaseMetadata, fileId: string): boolean {
  return appReleasePackages.value.some((item) => (
    item.id !== fileId
    && item.metadata?.version === metadata.version
    && item.metadata.platform === metadata.platform
    && item.metadata.arch === metadata.arch
    && item.status !== 'success'
  ))
}

/** 将选择或拖入的安装包识别后追加到批量发布队列。 */
function selectAppReleasePackage(file: File): boolean {
  appReleaseError.value = ''
  const fileId = createAppReleasePackageId(file)
  // 当前安装包在队列中的稳定标识。
  if (appReleasePackages.value.some((item) => item.id === fileId)) {
    message.info(`${file.name} 已在上传队列中`)
    return false
  }

  let metadata: AppReleaseMetadata | null = null
  // 从当前安装包文件名识别出的发布元数据。
  let recognitionError = ''
  // 当前安装包无法加入可上传队列时的原因。
  try {
    metadata = detectAppReleaseMetadata(file.name)
    if (hasDuplicateAppReleaseTarget(metadata, fileId)) {
      recognitionError = '队列中已有相同版本、平台和架构的安装包'
    }
  } catch (caught) {
    recognitionError = caught instanceof Error ? caught.message : '安装包信息识别失败'
  }
  appReleasePackages.value.push({
    id: fileId,
    file,
    metadata,
    status: recognitionError ? 'error' : 'ready',
    progress: 0,
    error: recognitionError
  })
  return false
}

/** 从批量发布队列移除一个尚未完成的安装包。 */
function removeAppReleasePackage(fileId: string): void {
  if (appReleasePublishing.value) return
  appReleasePackages.value = appReleasePackages.value.filter((item) => item.id !== fileId)
}

/** 清空当前批量发布队列。 */
function clearAppReleasePackages(): void {
  if (appReleasePublishing.value) return
  appReleasePackages.value = []
  appReleaseError.value = ''
}

/** 将上传失败且元数据有效的安装包恢复为待上传状态。 */
function retryAppReleasePackage(item: AppReleasePackageItem): void {
  if (appReleasePublishing.value || !item.metadata) return
  if (hasDuplicateAppReleaseTarget(item.metadata, item.id)) {
    item.error = '队列中已有相同版本、平台和架构的安装包'
    return
  }
  item.status = 'ready'
  item.progress = 0
  item.error = ''
}

/** 按队列逐个创建版本草稿、流式上传安装包并完成发布。 */
async function publishAppReleases(): Promise<void> {
  const targets = appReleasePackages.value.filter((item) => item.status === 'ready' && item.metadata)
  // 本次批量操作中可以实际上传的安装包。
  if (!targets.length) {
    appReleaseError.value = '请先选择能够识别版本号、平台和架构的安装包'
    return
  }

  appReleasePublishing.value = true
  appReleaseError.value = ''
  let successCount = 0
  // 本次批量发布成功的安装包数量。
  let failureCount = 0
  // 本次批量发布失败的安装包数量。

  for (const item of targets) {
    item.status = 'uploading'
    item.progress = 0
    item.error = ''
    try {
      const draft = await createAppRelease({ fileName: item.file.name })
      // 服务端为当前安装包创建的版本草稿与上传地址。
      await uploadAppReleasePackage(draft.uploadUrl, item.file, (percent) => {
        item.progress = percent
      })
      item.status = 'success'
      item.progress = 100
      successCount += 1
    } catch (caught) {
      item.status = 'error'
      item.error = caught instanceof Error ? caught.message : '应用版本发布失败'
      failureCount += 1
    }
  }

  appReleasePublishing.value = false
  if (successCount) await loadAppReleases()
  if (!failureCount) {
    message.success(`已发布 ${successCount} 个安装包`)
    return
  }
  appReleaseError.value = `${failureCount} 个安装包发布失败，请查看队列中的错误信息`
  if (successCount) message.warning(`已发布 ${successCount} 个安装包，${failureCount} 个失败`)
}

/** 删除选中的应用版本记录及其关联安装包。 */
async function removeAppRelease(): Promise<void> {
  const target = appReleaseDeleteTarget.value
  // 待删除的应用版本记录。
  if (!target) return

  appReleaseDeletingId.value = target.id
  appReleaseError.value = ''
  try {
    await deleteAppRelease(target.id)
    appReleaseDeleteTarget.value = null
    await loadAppReleases()
    message.success(`应用版本 ${target.version} 及安装包已删除`)
  } catch (caught) {
    appReleaseError.value = caught instanceof Error ? caught.message : '删除应用版本失败'
  } finally {
    appReleaseDeletingId.value = 0
  }
}

/** 将选中的发布记录设为对应平台与架构的最新版本。 */
async function markAppReleaseLatest(target: AppRelease): Promise<void> {
  appReleaseSettingLatestId.value = target.id
  appReleaseError.value = ''
  try {
    const latest = await setLatestAppRelease(target.id)
    // 服务端确认后的最新版本记录。
    appReleases.value = appReleases.value.map((release) => (
      release.platform === latest.platform && release.arch === latest.arch
        ? { ...release, isLatest: release.id === latest.id }
        : release
    ))
    message.success(`应用版本 ${latest.version} 已设为最新版本`)
  } catch (caught) {
    appReleaseError.value = caught instanceof Error ? caught.message : '设置最新版本失败'
  } finally {
    appReleaseSettingLatestId.value = 0
  }
}

/** 删除所有平台与架构下非最新版本的发布记录及服务器安装包。 */
async function pruneAppReleasePackages(): Promise<void> {
  appReleasePruning.value = true
  appReleaseError.value = ''
  try {
    const result = await pruneAppReleases()
    appReleasePruneConfirming.value = false
    await loadAppReleases()
    message.success(result.count ? `已清除 ${result.count} 个非最新版本` : '没有需要清除的非最新版本')
  } catch (caught) {
    appReleaseError.value = caught instanceof Error ? caught.message : '清除非最新版本失败'
  } finally {
    appReleasePruning.value = false
  }
}

/** 将文本写入系统剪贴板，并兼容非安全 HTTP 地址下不可用的 Clipboard API。 */
async function writeClipboardText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      // 局域网 HTTP 地址可能拒绝 Clipboard API，继续使用兼容方式。
    }
  }

  const textarea = document.createElement('textarea')
  // 用于兼容复制的临时文本输入框。
  textarea.value = value
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  try {
    textarea.select()
    const copied = document.execCommand('copy')
    // 浏览器兼容复制命令的执行结果。
    if (!copied) throw new Error('浏览器拒绝访问剪贴板')
  } finally {
    textarea.remove()
  }
}

/** 复制指定应用版本的完整安装包下载地址。 */
async function copyAppReleaseDownloadUrl(release: AppRelease): Promise<void> {
  const relativeUrl = String(release.downloadUrl || '').trim()
  // 服务端返回的安装包下载路径。
  if (!relativeUrl) {
    message.warning('该版本暂无可用的下载地址')
    return
  }

  const downloadUrl = new URL(relativeUrl, window.location.origin).toString()
  // 可直接在浏览器中访问的完整下载地址。
  try {
    await writeClipboardText(downloadUrl)
    message.success(`v${release.version} 下载地址已复制`)
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '复制下载地址失败')
  }
}

/** 刷新应用版本页面数据。系统信息与版本列表互不依赖，并行拉。 */
async function refreshAll(): Promise<void> {
  loading.value = true
  await Promise.all([editor.load(), loadAppReleases()])
  loading.value = false
}

onMounted(() => {
  void refreshAll()
})
</script>

<template>
  <PageHeader title="应用版本" subtitle="管理桌面端安装包与发布记录">
    <template #actions>
      <a-button :loading="loading || editor.loading || appReleasesLoading" @click="refreshAll">刷新</a-button>
    </template>
  </PageHeader>

  <a-result v-if="editor.forbidden" status="403" title="缺少应用版本管理权限">
    <template #subTitle>
      <p class="muted">当前账号没有查看应用版本的权限。</p>
    </template>
  </a-result>

  <template v-else>
    <a-alert v-if="editor.error" type="error" :message="editor.error" show-icon closable class="alert" @close="editor.error = ''" />
    <a-spin :spinning="loading">

            <p class="pane-desc">
              发布桌面端安装包；客户端按运行平台和架构读取最高版本，并在下载后校验 SHA-256。
              两条路都能用：从私有仓库的 Release 一键导入，或直接把安装包上传到服务器。安装包最终都存在本服务器上，客户端不会去连 GitHub。
            </p>

            <a-alert
              v-if="appReleaseError"
              type="error"
              :message="appReleaseError"
              show-icon
              closable
              class="alert"
              @close="appReleaseError = ''"
            />

            <section class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>从 GitHub 导入</h2>
                  <p class="block-desc">
                    服务器用令牌把私有仓库 Release 上的安装包下载到本机，客户端之后从本服务器取字节；
                    每个平台和架构只保留最近 2 个版本的安装包，更早的在导入成功后自动清理
                  </p>
                </div>
              </div>

              <!-- 只判仓库不判令牌：令牌仅创始人可读，普通管理员这边压根拿不到那一项。 -->
              <a-alert
                v-if="!githubRepoConfigured"
                type="info"
                show-icon
                class="alert"
                message="还没有配置发布仓库"
                description="在下面的「发布仓库」里填好 GitHub 发布仓库与访问令牌，再回来拉取资产。"
              />

              <a-alert
                v-if="githubError"
                type="error"
                :message="githubError"
                show-icon
                closable
                class="alert"
                @close="githubError = ''"
              />

              <a-alert
                v-if="githubPrunedNotice"
                type="warning"
                :message="githubPrunedNotice"
                show-icon
                closable
                class="alert"
                @close="githubPrunedNotice = ''"
              />

              <div class="github-toolbar">
                <a-input
                  v-model:value="githubTag"
                  placeholder="Release 标签，如 v0.0.2；留空取最新的正式版"
                  allow-clear
                  :disabled="githubLoadingAssets || githubImporting"
                  class="github-tag-input"
                  @press-enter="loadGithubAssets"
                />
                <a-button
                  :loading="githubLoadingAssets"
                  :disabled="githubImporting"
                  @click="loadGithubAssets"
                >
                  <GithubOutlined />
                  拉取资产
                </a-button>
              </div>

              <template v-if="githubRelease">
                <div class="github-release-head">
                  <div class="github-release-title">
                    <strong class="mono">{{ githubRelease.tag }}</strong>
                    <span v-if="githubRelease.name" class="break">{{ githubRelease.name }}</span>
                    <a-tag v-if="githubRelease.prerelease" color="orange">预发布</a-tag>
                    <a-tag v-if="githubRelease.draft" color="red">草稿</a-tag>
                  </div>
                  <span class="github-release-meta">
                    <span class="mono">{{ githubRelease.repo }}</span>
                    <span>{{ githubRelease.publishedAt ? formatTime(githubRelease.publishedAt) : '尚未发布' }}</span>
                    <span>{{ githubRelease.assets.length }} 个资产，{{ githubImportableCount }} 个可导入</span>
                  </span>
                </div>

                <a-alert
                  v-if="githubRelease.prerelease"
                  type="warning"
                  show-icon
                  class="alert"
                  message="这是一个预发布版本"
                  description="CI 的自测构建也挂在 Release 上。导入后它会立刻成为对应平台的最新版本，客户端下一次检查更新就会取到它。"
                />
              </template>

              <div v-if="githubAssets.length" class="github-import-panel">
                <div class="release-package-list">
                  <div class="github-asset-toolbar">
                    <a-checkbox
                      :checked="githubAllSelected"
                      :indeterminate="githubSomeSelected && !githubAllSelected"
                      :disabled="githubImporting || !githubImportableCount"
                      @change="toggleAllGithubAssets(!githubAllSelected)"
                    >
                      全选可导入的资产
                    </a-checkbox>
                    <span class="github-release-meta">更新日志取自 Release 正文，导入后直接出现在客户端的更新弹窗里</span>
                  </div>

                  <div
                    v-for="item in githubAssets"
                    :key="item.asset.id"
                    class="release-package-item"
                    :class="{ 'github-asset-muted': !item.asset.importable }"
                  >
                    <div class="release-package-head">
                      <div class="release-package-info">
                        <div class="release-package-title">
                          <a-checkbox
                            v-model:checked="item.selected"
                            :disabled="!item.asset.importable || githubImporting || item.status === 'success'"
                          />
                          <strong class="mono break">{{ item.asset.name }}</strong>
                          <a-tag
                            v-if="item.status !== 'idle'"
                            :color="item.status === 'success' ? 'green' : item.status === 'error' ? 'red' : 'blue'"
                          >
                            {{ item.status === 'success' ? '已导入' : item.status === 'error' ? '导入失败' : '正在导入' }}
                          </a-tag>
                          <a-tag v-else-if="!item.asset.importable">不可导入</a-tag>
                        </div>
                        <span class="release-package-size">{{ formatBytes(item.asset.sizeBytes) }}</span>
                      </div>
                    </div>

                    <div v-if="item.asset.importable" class="release-package-meta">
                      <span>版本 v{{ item.asset.version }}</span>
                      <span>{{ formatAppReleasePlatform(item.asset.platform) }}</span>
                      <span>{{ item.asset.arch }}</span>
                      <!-- 哈希是服务器下载时现算的，GitHub 给了摘要就再核对一遍，得能看出来核没核。 -->
                      <span v-if="item.status === 'success'">
                        {{ item.digestMatched ? '已下载并校验' : '已下载（GitHub 未提供摘要）' }}
                      </span>
                    </div>
                    <div v-else-if="item.asset.reason" class="release-package-meta">
                      <span>{{ item.asset.reason }}</span>
                    </div>

                    <p v-if="item.error" class="release-package-error">{{ item.error }}</p>
                  </div>
                </div>

                <div class="release-submit-row">
                  <span class="release-submit-hint">
                    {{ githubImporting ? '服务器正在下载，单个包约 200MB，请勿关闭页面' : '导入时由服务器去 GitHub 取字节，一个包通常要几十秒' }}
                  </span>
                  <a-button
                    type="primary"
                    :loading="githubImporting"
                    :disabled="!githubSelectedItems.length"
                    @click="startGithubImport"
                  >
                    <CloudDownloadOutlined />
                    导入选中（{{ githubSelectedItems.length }}）
                  </a-button>
                </div>
              </div>
            </section>

            <!-- 发布仓库紧跟在「从 GitHub 导入」之后：上面那个区块没有它就跑不起来，
                 而没配时的提示语正好指向下面，看一眼就是配置入口。 -->
            <SettingGroupBlock
              v-if="releaseItems.length"
              :editor="editor"
              block-key="release"
              title="发布仓库"
              description="配好仓库与令牌，上面就能直接从私有仓库的 Release 导入安装包"
              :items="releaseItems"
              :can-manage="canManageRelease"
            />

            <section class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>上传安装包</h2>
                  <p class="block-desc">安装包上传完成并计算校验值后立即对对应平台生效；GitHub 不通时走这条路</p>
                </div>
              </div>

              <a-form layout="vertical" class="release-form" @submit.prevent="publishAppReleases">
                <a-form-item label="安装包" required>
                  <a-upload-dragger
                    multiple
                    :show-upload-list="false"
                    :accept="APP_RELEASE_ACCEPT"
                    :before-upload="selectAppReleasePackage"
                    :disabled="appReleasePublishing"
                    class="release-dropzone"
                  >
                    <p class="ant-upload-drag-icon"><InboxOutlined /></p>
                    <p class="ant-upload-text">点击选择或拖拽多个安装包</p>
                    <p class="ant-upload-hint">支持 {{ APP_RELEASE_ACCEPT }}，自动识别版本号、平台和架构</p>
                  </a-upload-dragger>
                </a-form-item>

                <div v-if="appReleasePackages.length" class="release-package-list">
                  <div v-for="item in appReleasePackages" :key="item.id" class="release-package-item">
                    <div class="release-package-head">
                      <div class="release-package-info">
                        <div class="release-package-title">
                          <strong class="mono break">{{ item.file.name }}</strong>
                          <a-tag
                            :color="item.status === 'success' ? 'green' : item.status === 'error' ? 'red' : item.status === 'uploading' ? 'blue' : 'default'"
                          >
                            {{ item.status === 'success' ? '发布成功' : item.status === 'error' ? (item.metadata ? '发布失败' : '识别失败') : item.status === 'uploading' ? '正在上传' : '等待上传' }}
                          </a-tag>
                        </div>
                        <span class="release-package-size">{{ formatBytes(item.file.size) }}</span>
                      </div>
                      <div class="release-package-actions">
                        <a-button
                          v-if="item.status === 'error' && item.metadata"
                          size="small"
                          :disabled="appReleasePublishing"
                          @click="retryAppReleasePackage(item)"
                        >
                          <ReloadOutlined />
                          重试
                        </a-button>
                        <a-button
                          v-if="item.status === 'ready' || item.status === 'error'"
                          size="small"
                          danger
                          :disabled="appReleasePublishing"
                          @click="removeAppReleasePackage(item.id)"
                        >
                          <DeleteOutlined />
                          移除
                        </a-button>
                      </div>
                    </div>

                    <div v-if="item.metadata" class="release-package-meta">
                      <span>版本 v{{ item.metadata.version }}</span>
                      <span>{{ formatAppReleasePlatform(item.metadata.platform) }}</span>
                      <span>{{ item.metadata.arch }}</span>
                    </div>

                    <a-progress
                      v-if="item.status === 'uploading' || item.status === 'success'"
                      :percent="item.progress"
                      :status="item.status === 'success' ? 'success' : 'active'"
                      size="small"
                      class="release-package-progress"
                    />

                    <p v-if="item.error" class="release-package-error">{{ item.error }}</p>
                  </div>
                </div>

                <div class="release-submit-row">
                  <a-button
                    v-if="appReleasePackages.length"
                    :disabled="appReleasePublishing"
                    @click="clearAppReleasePackages"
                  >
                    清空队列
                  </a-button>
                  <a-button
                    type="primary"
                    html-type="submit"
                    :loading="appReleasePublishing"
                    :disabled="!appReleaseReadyCount"
                  >
                    上传并发布（{{ appReleaseReadyCount }}）
                  </a-button>
                </div>
              </a-form>
            </section>

            <section class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>发布记录</h2>
                  <p class="block-desc">每个平台与架构分别维护一个最新版本，客户端检测更新时只读取该记录</p>
                </div>
                <div class="block-actions">
                  <a-button :size="actionSize" :loading="appReleasesLoading" @click="loadAppReleases">刷新</a-button>
                  <a-button
                    :size="actionSize"
                    danger
                    :disabled="Boolean(appReleaseDeletingId || appReleaseSettingLatestId || appReleasePruning)"
                    @click="appReleasePruneConfirming = true"
                  >
                    清除非最新版本
                  </a-button>
                </div>
              </div>

              <a-spin :spinning="appReleasesLoading">
                <a-tabs v-if="appReleaseGroups.length" type="card" size="small" class="release-platform-tabs">
                  <a-tab-pane v-for="platformGroup in appReleaseGroups" :key="platformGroup.platform">
                    <template #tab>
                      <span class="release-tab-label">
                        <span>{{ platformGroup.label }}</span>
                        <span class="release-tab-count">{{ platformGroup.releaseCount }}</span>
                      </span>
                    </template>

                    <a-tabs size="small" class="release-architecture-tabs">
                      <a-tab-pane
                        v-for="architectureGroup in platformGroup.architectures"
                        :key="architectureGroup.arch"
                      >
                        <template #tab>
                          <span class="release-tab-label">
                            <span>{{ architectureGroup.label }}</span>
                            <span class="release-tab-count">{{ architectureGroup.releases.length }}</span>
                          </span>
                        </template>

                        <div class="fields release-list">
                          <div v-for="release in architectureGroup.releases" :key="release.id" class="field release-record">
                            <div class="release-record-main">
                              <div class="release-record-title">
                                <strong class="mono">v{{ release.version }}</strong>
                                <a-tag :color="release.status === 'published' ? 'green' : 'orange'">
                                  {{ release.status === 'published' ? '已发布' : '草稿' }}
                                </a-tag>
                                <a-tag v-if="release.isLatest" color="blue">最新版本</a-tag>
                                <a-tag v-if="release.source === 'github'" color="purple">来自 GitHub</a-tag>
                                <!-- 已发布却没有下载地址：安装包被保留策略清理掉了，或是早先只登记过直链的老记录。 -->
                                <a-tag v-if="release.status === 'published' && !release.downloadUrl">安装包已清理</a-tag>
                              </div>
                              <span class="release-file mono break">{{ release.fileName }}</span>
                            </div>
                            <div class="release-record-meta">
                              <span>{{ release.sizeBytes ? formatBytes(release.sizeBytes) : '尚未上传' }}</span>
                              <span>{{ release.publishedAt ? formatTime(release.publishedAt) : formatTime(release.createdAt) }}</span>
                              <span v-if="release.sha256" class="mono break">SHA-256 {{ release.sha256 }}</span>
                              <div class="release-record-actions">
                                <a-button
                                  v-if="release.status === 'published' && release.downloadUrl"
                                  size="small"
                                  @click="copyAppReleaseDownloadUrl(release)"
                                >
                                  <CopyOutlined />
                                  复制下载地址
                                </a-button>
                                <a-button
                                  v-if="release.status === 'published' && !release.isLatest"
                                  size="small"
                                  :disabled="Boolean(appReleaseDeletingId || appReleaseSettingLatestId)"
                                  :loading="appReleaseSettingLatestId === release.id"
                                  @click="markAppReleaseLatest(release)"
                                >
                                  <CheckCircleOutlined />
                                  设为最新
                                </a-button>
                                <a-button
                                  size="small"
                                  danger
                                  :disabled="Boolean(appReleaseDeletingId || appReleaseSettingLatestId)"
                                  :loading="appReleaseDeletingId === release.id"
                                  @click="appReleaseDeleteTarget = release"
                                >
                                  <DeleteOutlined />
                                  删除
                                </a-button>
                              </div>
                            </div>
                          </div>
                        </div>
                      </a-tab-pane>
                    </a-tabs>
                  </a-tab-pane>
                </a-tabs>
                <a-empty v-else-if="!appReleasesLoading" description="还没有发布应用版本" />
                <div v-else class="placeholder"></div>
              </a-spin>
            </section>
    </a-spin>

    <a-modal
      :open="Boolean(appReleaseDeleteTarget)"
      title="删除应用版本"
      ok-text="确认删除"
      cancel-text="取消"
      :ok-button-props="{ danger: true }"
      :confirm-loading="Boolean(appReleaseDeleteTarget && appReleaseDeletingId === appReleaseDeleteTarget.id)"
      @ok="removeAppRelease"
      @cancel="appReleaseDeleteTarget = null"
    >
      <p class="confirm">
        将删除版本 <strong>v{{ appReleaseDeleteTarget?.version }}</strong>
        （{{ appReleaseDeleteTarget?.platform }} / {{ appReleaseDeleteTarget?.arch }}）的发布记录与安装包。
      </p>
      <p v-if="appReleaseDeleteTarget?.source === 'github'" class="muted">
        服务器上这份安装包是从仓库 Release 下载来的，删掉不影响 GitHub 上的资产，随时可以再导入一次。
      </p>
      <p v-else class="muted">此操作不可撤销。</p>
    </a-modal>

    <a-modal
      :open="appReleasePruneConfirming"
      title="清除非最新版本"
      ok-text="确认清除"
      cancel-text="取消"
      :ok-button-props="{ danger: true }"
      :confirm-loading="appReleasePruning"
      @ok="pruneAppReleasePackages"
      @cancel="appReleasePruneConfirming = false"
    >
      <p class="confirm">将删除所有非最新版本的发布记录及服务器安装包，只保留各平台与架构当前标记的最新版本。</p>
      <p class="muted">此操作不可撤销；GitHub 仓库中的原始资产不受影响，需要时可重新导入。</p>
    </a-modal>

    <a-modal
      :open="githubOverwriteConfirming"
      title="会覆盖手动上传的安装包"
      ok-text="继续导入"
      cancel-text="取消"
      :ok-button-props="{ danger: true }"
      @ok="runGithubImport"
      @cancel="githubOverwriteConfirming = false"
    >
      <p class="confirm">以下记录会重新从 GitHub 下载并覆盖服务器上现有的安装包：</p>
      <ul class="confirm-list">
        <li v-for="target in githubOverwriteTargets" :key="target.id">
          <strong class="mono">v{{ target.version }}</strong>
          （{{ formatAppReleasePlatform(target.platform) }} / {{ target.arch }}）
          <span class="mono break">{{ target.fileName }}</span>
        </li>
      </ul>
      <p class="muted">
        这几份是后台手动上传的，覆盖后原文件不再保留；GitHub 上的资产未必与它们逐字节相同。
        版本号、平台与架构都相同的记录只保留一条，所以重复导入同一版是安全的。
      </p>
    </a-modal>
  </template>
</template>

<style scoped>
.alert {
  margin-bottom: 14px;
}

.pane-desc {
  margin: -4px 0 14px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-dim);
}

.block {
  margin-bottom: 22px;
}

.block:last-child {
  margin-bottom: 0;
}

.block-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.block-actions {
  display: flex;
  gap: 8px;
  flex: none;
}

h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 500;
}

.block-desc {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-dim);
}

.fields {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

.field {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}

.field:last-child {
  border-bottom: none;
}

.break {
  word-break: break-all;
}

.confirm {
  margin: 0 0 8px;
}

.placeholder {
  height: 200px;
}

.release-form {
  max-width: 820px;
}

.github-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 820px;
  margin-bottom: 14px;
}

.github-import-panel {
  max-width: 820px;
}

.github-tag-input {
  max-width: 420px;
}

.github-release-head {
  max-width: 820px;
  margin-bottom: 14px;
}

.github-release-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.github-release-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
  color: var(--text-dim);
  font-size: 12px;
}

.github-release-meta span + span::before {
  margin-right: 8px;
  color: var(--text-faint);
  content: "·";
}

.github-asset-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--bg-soft);
}

.github-asset-toolbar .github-release-meta {
  margin-top: 0;
}

/* 解析不出版本平台架构的资产（辅助脚本之类）只置灰，不从列表里抹掉——看得见才知道没漏东西。 */
.github-asset-muted {
  opacity: 0.6;
}

.confirm-list {
  margin: 0 0 8px;
  padding-left: 20px;
  line-height: 1.9;
}

.release-dropzone {
  min-height: 170px;
  border-color: var(--border);
  background: var(--bg-soft);
}

.release-dropzone :deep(.ant-upload-drag-icon) {
  margin-bottom: 10px;
}

.release-dropzone :deep(.ant-upload-drag-icon .anticon) {
  color: #1677ff;
  font-size: 36px;
}

.release-package-list {
  overflow: hidden;
  margin-bottom: 16px;
  border: 1px solid var(--border);
  border-radius: 6px;
}

.release-package-item {
  padding: 14px 16px;
  background: var(--bg-soft);
}

.release-package-item + .release-package-item {
  border-top: 1px solid var(--border-soft);
}

.release-package-head,
.release-record-title,
.release-submit-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.release-package-head {
  justify-content: space-between;
}

.release-package-info {
  min-width: 0;
}

.release-package-title,
.release-package-actions,
.release-package-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.release-package-title {
  min-width: 0;
}

.release-package-title strong {
  min-width: 0;
}

.release-package-size,
.release-package-meta {
  margin-top: 4px;
  color: var(--text-dim);
  font-size: 12px;
}

.release-package-meta span + span::before {
  margin-right: 8px;
  color: var(--text-faint);
  content: "·";
}

.release-package-actions {
  flex: none;
}

.release-package-progress {
  margin-top: 10px;
}

.release-package-error {
  margin: 8px 0 0;
  color: #ff4d4f;
  font-size: 12px;
  line-height: 1.5;
}

.release-package-progress + .release-package-error {
  margin-top: 2px;
}

.release-package-meta {
  min-width: 0;
}

.release-submit-row {
  justify-content: flex-end;
}

.release-submit-hint {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-dim);
}

.release-platform-tabs,
.release-architecture-tabs {
  min-width: 0;
}

.release-platform-tabs :deep(.ant-tabs-nav) {
  margin-bottom: 12px;
}

.release-architecture-tabs :deep(.ant-tabs-nav) {
  margin-bottom: 10px;
}

.release-tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.release-tab-count {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--border-soft);
  color: var(--text-dim);
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}

.release-record {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(220px, 0.7fr);
  gap: 18px;
}

.release-record-main {
  min-width: 0;
}

.release-record-title {
  flex-wrap: wrap;
}

.release-file,
.release-record-meta {
  color: var(--text-dim);
  font-size: 12px;
}

.release-record-meta {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  gap: 5px;
  text-align: right;
}

.release-record-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 767.98px) {
  .block {
    margin-bottom: 16px;
  }

  .block-head {
    flex-direction: column;
    align-items: stretch;
  }

  .block-actions :deep(.ant-btn) {
    flex: 1;
  }

  .field {
    padding: 12px;
  }

  .release-record {
    grid-template-columns: 1fr;
  }

  .release-package-head {
    align-items: flex-start;
    flex-direction: column;
  }

  .release-package-actions,
  .release-submit-row :deep(.ant-btn) {
    flex: 1;
  }

  .release-package-actions,
  .release-package-actions :deep(.ant-btn),
  .release-submit-row :deep(.ant-btn) {
    width: 100%;
  }

  .release-submit-row {
    align-items: stretch;
    flex-direction: column-reverse;
  }

  .release-record-meta {
    align-items: flex-start;
    text-align: left;
  }
}
</style>
