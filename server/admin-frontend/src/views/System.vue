<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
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
import SettingFields from '../components/SettingFields.vue'
import {
  ApiError,
  createAppRelease,
  createBackup,
  deleteAppRelease,
  deleteBackup,
  downloadBackup,
  fetchBackups,
  fetchAppReleases,
  fetchDbHealth,
  fetchGithubReleaseAssets,
  fetchSystemInfo,
  importGithubRelease,
  pruneAppReleases,
  saveBlobAsFile,
  saveSystemSettings,
  sendTestEmail,
  setLatestAppRelease,
  uploadAppReleasePackage
} from '../api'
import { formatBytes, formatDuration, formatTime } from '../format'
import { hasAdminPermission, session } from '../session'
import { isSettingDirty } from '../settings'
import { isMobile } from '../stores/responsive'
import type {
  AppRelease,
  BackupFile,
  BackupsInfo,
  GithubReleaseAsset,
  GithubReleaseSummary,
  SaveSettingsResult,
  SettingGroup,
  SettingItem,
  SystemInfo
} from '../types'

/**
 * 系统设置：服务端当前生效的配置与运行状态。
 *
 * 配置优先级是「这里配的 → 环境变量 → 兜底默认值」，每一项旁边都标出它当前从哪一层来。
 * 这样两种用法都成立：容器里用环境变量铺一套基线，个别项在后台临时改；或者干脆全在后台配。
 * 改完立刻生效，不需要重启——服务端在调用点实时读，不把配置固化成启动常量。
 *
 * 分成四个页签：「配置」是能改的，「数据备份」与「应用版本」是能做的动作，「运行与安全」是只读的事实。
 * 混在一页里最大的问题是分不清哪些能动——只读那几项要么在进程启动时就绑定了，
 * 要么是刻意留在环境变量里的信任根，摆在输入框旁边只会让人反复去试。
 * 密钥类只显示是否已配置，原值不出服务端进程。
 *
 * 数据备份的权限是两档的：能进后台的管理员都能建备份、列列表、删文件；
 * 但下载整库副本多一道闸，只对创始人开放——
 * 整库副本里有全部用户的密码哈希和库内配好的 SMTP 口令 / 图床令牌，
 * 那是「能管用户」和「能把账号库整个拷走」的分界。不可下载时页面上只留一句话说明，
 * 其余关于「同盘不算异地副本」与恢复步骤的长篇说明都在部署文档 §9，不占这一页的版面。
 */

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'System' })

/**
 * 可编辑分组的顺序与说明。顺序即页面上的呈现顺序。
 *
 * maintenance 刻意不在这份清单里：它渲染在「数据备份」页签下自动备份那一节，
 * 定时周期与保留份数摆在备份列表旁边才看得出「改了它，上面这批文件会怎么变」。
 */
const GROUPS: { key: SettingGroup; title: string; description: string }[] = [
  { key: 'email', title: '邮件发信', description: '注册验证码走这套 SMTP；主机、账号、密码缺任意一项，验证码都发不出去' },
  { key: 'imageBed', title: '图床', description: '用户头像上传到这里，地址与令牌要配成一对' },
  { key: 'rateLimit', title: '接口限流', description: '按来访 IP 的固定窗口计数，超出即返回 429' },
  { key: 'network', title: '网络与代理', description: '跨域白名单与前置反向代理层数' },
  { key: 'donation', title: '打赏', description: '客户端个人中心的打赏页：开关加两张收款码，图片存到上面那个图床' },
  { key: 'release', title: '应用发布', description: '配好仓库与令牌后，「应用版本」页签就能直接从私有仓库的 Release 导入安装包' }
]

const info = ref<SystemInfo | null>(null)
// 系统信息。
const loading = ref(false)
// 加载中标记。
const error = ref('')
// 错误提示。
const forbidden = ref(false)
// 是否因权限不足而加载失败。
const savingGroup = ref('')
// 正在保存的分组键，用于只给那一组的按钮转圈。
const revertingKey = ref('')
// 正在恢复的配置键。
const activeTab = ref('settings')
// 当前页签。刻意不持久化：这一页 keepAlive: false，每次进来都该从「配置」开始。

const backups = ref<BackupsInfo | null>(null)
// 备份列表与权限。
const backupsLoading = ref(false)
// 备份列表加载中。
const backupError = ref('')
// 备份区块的错误提示。与页面级的 error 分开：备份失败不该把配置区的提示顶掉。
const creatingBackup = ref(false)
// 正在生成备份。
const downloadingName = ref('')
// 正在下载的备份文件名。
const deleteTarget = ref<BackupFile | null>(null)
// 待删除的备份，非空时弹确认框。
const deletingName = ref('')
// 正在删除的备份文件名。
const sendingTestEmail = ref(false)
// 正在发送测试邮件。
const health = ref<{ connected: boolean; driver: string | null; database: string | null; message: string } | null>(null)
// 数据库探活结果。与 info.database 分开：这一项是「此刻连不连得上」，点一次探一次。
const healthLoading = ref(false)
// 正在探活。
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

const canManageSettings = computed(() => hasAdminPermission('system.settings'))
// 是否可以修改系统配置并发送测试邮件。
const canManageBackups = computed(() => hasAdminPermission('system.backups'))
// 是否可以创建、下载或删除数据库备份。
const canManageReleases = computed(() => hasAdminPermission('releases.manage'))
// 是否可以上传并发布桌面应用版本。

/**
 * 编辑中的值，按键存字符串。
 *
 * 全部按字符串存而不是各自的原生类型：服务端也是按字符串存的，两边同一套表示，
 * 省掉「数字输入框给了 null 该存什么」这类只在类型转换处才出现的边界。
 */
const draft = reactive<Record<string, string>>({})

/** 描述列表的列数。手机端必须单列，两列在 390px 下每格只剩 90px 左右。 */
const columnCount = computed(() => (isMobile.value ? 1 : 2))

/** 备份行上按钮的尺寸。手机端不用 small：24px 高的按钮在触屏上按不准。 */
const actionSize = computed<'small' | 'middle'>(() => (isMobile.value ? 'middle' : 'small'))
// 备份与发布记录操作按钮的响应式尺寸。
const appReleaseReadyCount = computed(() => appReleasePackages.value.filter((item) => item.status === 'ready').length)
// 当前队列中可以开始或重新开始上传的安装包数量。
const appReleaseGroups = computed<AppReleasePlatformGroup[]>(() => groupAppReleases(appReleases.value))
// 按系统和处理器架构整理后的发布记录。

/**
 * 「应用发布」那组配置里的仓库项，用于判断能不能开始导入。
 *
 * 刻意只看仓库不看令牌：令牌是 founderOnly 的，服务端对非创始人**整项不返回**，
 * 拿不到不等于没配。令牌缺失由导入接口回一句可读的中文错误来兜。
 */
const githubRepoSetting = computed(() => info.value?.settings.items.find((item) => item.key === 'GITHUB_RELEASE_REPO') || null)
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

/** 按分组归拢配置项。 */
const itemsByGroup = computed(() => {
  const map = new Map<SettingGroup, SettingItem[]>()
  // 分组到配置项的映射。
  for (const item of info.value?.settings.items || []) {
    const list = map.get(item.group) || []
    // 该组已收集的项。
    list.push(item)
    map.set(item.group, list)
  }
  return map
})

/** 取某一组的配置项。 */
function groupItems(group: SettingGroup): SettingItem[] {
  return itemsByGroup.value.get(group) || []
}

/**
 * 「配置」页签里真正要渲染的分组。
 *
 * 按实际拿到的配置项过滤，而不是照 GROUPS 全渲染：服务端对非创始人**整项不返回**
 * 打赏那三项，照单全渲染的话他们会看到一个只有标题和「保存」按钮的空「打赏」区块——
 * 那比不显示更糟，人会以为是页面坏了。maintenance 那组在「数据备份」下已经这么判了。
 */
const visibleGroups = computed(() => GROUPS.filter((group) => groupItems(group.key).length))

/** 某一组是不是仅创始人可见可改——整组都是才算，用于在标题旁标一个提示。 */
function isFounderOnlyGroup(group: SettingGroup): boolean {
  const items = groupItems(group)
  // 该组的配置项。
  return items.length > 0 && items.every((item) => item.founderOnly)
}

/** 该项是否被改动过。判定在 settings.ts，与 SettingFields 共用一份。 */
function isDirty(item: SettingItem): boolean {
  return isSettingDirty(item, draft)
}

/** 某一组里改动过的项。 */
function dirtyItems(group: SettingGroup): SettingItem[] {
  return groupItems(group).filter(isDirty)
}

/**
 * 未保存的项数，不含 maintenance。
 *
 * 「配置」页签上那个计数只该数这个页签里的东西——维护那组渲染在「数据备份」下，
 * 把它算进来会出现「配置页签标着 1，翻遍四个分组找不到改在哪」。
 */
const totalDirty = computed(() =>
  (info.value?.settings.items || []).filter((item) => item.group !== 'maintenance' && isDirty(item)).length
)

/** 把服务端返回的配置项灌进编辑态，丢弃未保存的改动。 */
function syncDraft(items: SettingItem[]): void {
  for (const key of Object.keys(draft)) delete draft[key]
  for (const item of items) {
    // 密钥项一律从空开始：留空即不修改。
    draft[item.key] = item.secret ? '' : item.value
  }
}

/** 用保存结果刷新本地状态。返回体自带全量最新项，不必再拉一次 GET。 */
function applyResult(result: SaveSettingsResult): void {
  if (!info.value) return
  info.value = {
    ...info.value,
    settings: { overrideDisabled: result.overrideDisabled, items: result.items }
  }
  syncDraft(result.items)
}

/** 撤销某一组的改动。 */
function resetGroup(group: SettingGroup): void {
  for (const item of groupItems(group)) {
    draft[item.key] = item.secret ? '' : item.value
  }
}

/** 提交一批改动。 */
async function submit(patch: Record<string, string | null>): Promise<boolean> {
  error.value = ''
  try {
    applyResult(await saveSystemSettings(patch))
    return true
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '保存配置失败'
    return false
  }
}

/** 保存某一组里改动过的项。 */
async function saveGroup(group: SettingGroup): Promise<void> {
  const targets = dirtyItems(group)
  // 该组改动过的项。
  if (!targets.length) {
    message.info('没有需要保存的修改')
    return
  }

  const patch: Record<string, string | null> = {}
  // 待提交的补丁。
  for (const item of targets) patch[item.key] = draft[item.key] ?? ''

  savingGroup.value = group
  try {
    if (await submit(patch)) message.success(`已保存 ${targets.length} 项配置`)
  } finally {
    savingGroup.value = ''
  }
}

/** 删除某一项的后台覆盖，让它回落到环境变量（环境变量没配则回落到默认值）。 */
async function revert(item: SettingItem): Promise<void> {
  revertingKey.value = item.key
  try {
    if (await submit({ [item.key]: null })) {
      message.success(item.envConfigured ? `${item.label} 已恢复为环境变量的值` : `${item.label} 的后台配置已清除`)
    }
  } finally {
    revertingKey.value = ''
  }
}

/** 拉取系统信息。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  forbidden.value = false
  try {
    const loaded = await fetchSystemInfo()
    // 最新系统信息。
    info.value = loaded
    syncDraft(loaded.settings.items)
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 403) {
      forbidden.value = true
    } else {
      error.value = caught instanceof Error ? caught.message : '加载系统信息失败'
    }
  } finally {
    loading.value = false
  }
}

/**
 * 拉取备份列表。
 *
 * 单独一个接口而不是并进 GET /api/admin/system：备份要读目录、逐个 stat 文件，
 * 权限口径也不同（下载那一档比「进后台」更严），塞进系统信息里两件事就绑死了。
 */
async function loadBackups(): Promise<void> {
  backupsLoading.value = true
  backupError.value = ''
  try {
    backups.value = await fetchBackups()
  } catch (caught) {
    // 403 在这里不必单独处理：整页的权限判定已经由 load() 兜住了。
    backupError.value = caught instanceof Error ? caught.message : '加载备份列表失败'
  } finally {
    backupsLoading.value = false
  }
}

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

/** 探一次数据库。失败本身就是答案，所以不往 error 里塞，结果直接显示在卡片上。 */
async function runHealthCheck(): Promise<void> {
  healthLoading.value = true
  try {
    health.value = await fetchDbHealth()
  } catch (caught) {
    // 只有 401 之类会走到这里，探活失败（503）在 fetchDbHealth 里已经收成了正常返回值。
    health.value = {
      connected: false,
      driver: null,
      database: null,
      message: caught instanceof Error ? caught.message : '探活失败'
    }
  } finally {
    healthLoading.value = false
  }
}

/**
 * 发一封测试邮件给自己。
 *
 * 收件人由服务端固定为当前登录者的邮箱，这里没有地址可填——能指定收件人的话，
 * 这个接口就是一台开放中继。没绑邮箱时服务端回 400，把文案原样展示。
 */
async function runEmailTest(): Promise<void> {
  sendingTestEmail.value = true
  error.value = ''
  try {
    const result = await sendTestEmail()
    // 实际收件地址。
    message.success(`测试邮件已发往 ${result.to}，收不到请查垃圾箱`)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '测试邮件发送失败'
  } finally {
    sendingTestEmail.value = false
  }
}

/** 页头那个「刷新」刷的是整页，三个页签的数据都要跟着更新。 */
function refreshAll(): void {
  load()
  loadBackups()
  if (canManageReleases.value) loadAppReleases()
  runHealthCheck()
}

/** 立即做一次全量备份。 */
async function runBackup(): Promise<void> {
  creatingBackup.value = true
  backupError.value = ''
  try {
    const result = await createBackup()
    // 备份结果，自带最新列表。
    backups.value = result
    const prunedNote = result.pruned.length ? `，已清理 ${result.pruned.length} 份最旧的备份` : ''
    // 清理说明。
    message.success(`已生成 ${result.created.name}（${formatBytes(result.created.sizeBytes)}）${prunedNote}`)
  } catch (caught) {
    backupError.value = caught instanceof Error ? caught.message : '备份失败'
  } finally {
    creatingBackup.value = false
  }
}

/** 下载一个备份文件。 */
async function download(file: BackupFile): Promise<void> {
  downloadingName.value = file.name
  backupError.value = ''
  try {
    saveBlobAsFile(await downloadBackup(file.name), file.name)
  } catch (caught) {
    backupError.value = caught instanceof Error ? caught.message : '下载失败'
  } finally {
    downloadingName.value = ''
  }
}

/** 删除待删除的那个备份。 */
async function removeBackup(): Promise<void> {
  const target = deleteTarget.value
  // 待删除的备份。
  if (!target) return

  deletingName.value = target.name
  backupError.value = ''
  try {
    backups.value = await deleteBackup(target.name)
    deleteTarget.value = null
    message.success(`已删除 ${target.name}`)
  } catch (caught) {
    backupError.value = caught instanceof Error ? caught.message : '删除失败'
  } finally {
    deletingName.value = ''
  }
}

// 不做自动轮询：后台不是监控面板，uptime 与内存想看新的手动点刷新即可。
onMounted(refreshAll)
</script>

<template>
  <PageHeader title="系统设置" subtitle="后台配的优先生效，没配的按环境变量">
    <template #actions>
      <a-button :loading="loading || backupsLoading" @click="refreshAll">刷新</a-button>
    </template>
  </PageHeader>

  <a-result v-if="forbidden" status="403" title="缺少系统查看权限">
    <template #subTitle>
      <p class="muted">
        当前账号（<span class="mono">{{ session.user?.username }}</span>）没有查看系统信息的权限。
      </p>
    </template>
  </a-result>

  <template v-else>
    <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />

    <a-spin :spinning="loading">
      <template v-if="info">
        <a-alert
          v-if="info.settings.overrideDisabled"
          type="warning"
          show-icon
          class="alert"
          message="后台配置已被停用"
        >
          <template #description>
            服务端设了 <span class="mono">SYSTEM_SETTINGS_DISABLED=true</span>，这一页保存的配置全部被忽略，
            一切按环境变量生效。这是配错限流或跨域后用来恢复的开关，排查完请去掉它。
          </template>
        </a-alert>

        <a-alert
          v-if="info.security.jwtSecretWeak"
          type="error"
          show-icon
          class="alert"
          message="JWT 密钥仍是默认值"
        >
          <template #description>
            任何人都能用公开的默认密钥伪造出管理员令牌，等于后台没有登录。请设置足够随机的
            <span class="mono">JWT_SECRET</span> 并重启服务；重启后所有人需要重新登录。
            这一项不做成后台可改——密钥进了库就等于进了数据库备份。
          </template>
        </a-alert>

        <a-alert
          v-if="!info.database.connected"
          type="warning"
          show-icon
          class="alert"
          message="数据库未连接"
          :description="info.database.pingError || '服务正在用内存快照运行，重启后新数据会丢失。'"
        />

        <!--
          三条告警刻意放在页签之外：它们是整页级别的事实，
          藏进某一个页签就等于「切过去才看得见的警告」，而这三条恰恰是必须一眼看到的。
        -->
        <a-tabs v-model:active-key="activeTab" class="tabs">
          <a-tab-pane key="settings">
            <template #tab>
              配置
              <span v-if="totalDirty" class="dirty-count">{{ totalDirty }}</span>
            </template>

            <section v-for="group in visibleGroups" :key="group.key" class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>
                    {{ group.title }}
                    <!-- 标出来是给创始人自己看的：这几项别人根本看不见，改动前得知道这一点。 -->
                    <a-tag v-if="isFounderOnlyGroup(group.key)" color="gold">仅创始人</a-tag>
                  </h2>
                  <p class="block-desc">{{ group.description }}</p>
                </div>
                <div class="block-actions">
                  <!-- 测试邮件跟着邮件分组走：改完 SMTP 顺手验一发，不必切页签找入口。 -->
                  <a-tooltip
                    v-if="canManageSettings && group.key === 'email'"
                    :title="info.email.configured ? '发一封到你自己的邮箱，收件人不可指定' : 'SMTP 三项未配齐，发不出去'"
                  >
                    <a-button
                      :loading="sendingTestEmail"
                      :disabled="!info.email.configured || Boolean(dirtyItems('email').length)"
                      @click="runEmailTest"
                    >
                      发测试邮件
                    </a-button>
                  </a-tooltip>
                  <a-button
                    v-if="canManageSettings && dirtyItems(group.key).length"
                    :disabled="savingGroup === group.key"
                    @click="resetGroup(group.key)"
                  >
                    撤销
                  </a-button>
                  <a-button
                    v-if="canManageSettings"
                    type="primary"
                    :loading="savingGroup === group.key"
                    :disabled="!dirtyItems(group.key).length"
                    @click="saveGroup(group.key)"
                  >
                    保存{{ dirtyItems(group.key).length ? ` (${dirtyItems(group.key).length})` : '' }}
                  </a-button>
                </div>
              </div>

              <SettingFields
                :items="groupItems(group.key)"
                :draft="draft"
                :reverting-key="revertingKey"
                :disabled="!canManageSettings"
                @revert="revert"
              />
            </section>
          </a-tab-pane>

          <a-tab-pane key="backup" tab="数据备份">
            <p class="pane-desc">
              把整个数据库存成一份独立的库文件，用户、插件、配置、日志都在里面，不用停服。
              自动保留最近 {{ backups?.retention ?? 10 }} 份，超出的从最旧的删起。
            </p>

            <a-alert v-if="backupError" type="error" :message="backupError" show-icon closable class="alert" @close="backupError = ''" />

            <section v-if="groupItems('maintenance').length" class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>自动备份与日志保留</h2>
                  <!--
                    这一组是配置项，却放在「数据备份」页签下：定时周期和保留份数改动的正是
                    下面那批文件，摆在一起才看得出因果。日志保留期同理，它由同一个调度器执行。
                  -->
                  <p class="block-desc">
                    由服务端一个 60 秒的定时器执行，改完即生效，不必重启
                  </p>
                </div>
                <div class="block-actions">
                  <a-button
                    v-if="canManageSettings && dirtyItems('maintenance').length"
                    :disabled="savingGroup === 'maintenance'"
                    @click="resetGroup('maintenance')"
                  >
                    撤销
                  </a-button>
                  <a-button
                    v-if="canManageSettings"
                    type="primary"
                    :loading="savingGroup === 'maintenance'"
                    :disabled="!dirtyItems('maintenance').length"
                    @click="saveGroup('maintenance')"
                  >
                    保存{{ dirtyItems('maintenance').length ? ` (${dirtyItems('maintenance').length})` : '' }}
                  </a-button>
                </div>
              </div>

              <SettingFields
                :items="groupItems('maintenance')"
                :draft="draft"
                :reverting-key="revertingKey"
                :disabled="!canManageSettings"
                @revert="revert"
              />
            </section>

            <section class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>备份文件</h2>
                  <!--
                    这两句是页面上唯一保留的说明，因为它们各自会改变操作者的下一步动作：
                    路径决定他去哪台机器上取文件，不可下载决定他别再找下载按钮。
                    其余关于「同盘不算异地副本」「怎么恢复」的长篇说明都挪到部署文档 §9 了。
                  -->
                  <p class="block-desc">
                    存在服务器的 <span class="mono break">{{ backups?.dir || '数据目录' }}</span> 下
                  </p>
                  <p v-if="backups && !canManageBackups" class="block-desc">
                    当前账号仅可查看备份列表
                  </p>
                  <p v-else-if="backups && !backups.canDownload" class="block-desc">
                    整库副本等同于账号库，下载只对创始人开放；生成和删除不受影响
                  </p>
                </div>
                <div class="block-actions">
                  <a-button v-if="canManageBackups" type="primary" :loading="creatingBackup" @click="runBackup">立即备份</a-button>
                </div>
              </div>

              <a-spin :spinning="backupsLoading">
                <div v-if="backups?.items.length" class="fields">
                  <div v-for="file in backups.items" :key="file.name" class="field backup">
                    <div class="backup-info">
                      <span class="mono break">{{ file.name }}</span>
                      <span class="backup-meta">{{ formatTime(file.createdAt) }} · {{ formatBytes(file.sizeBytes) }}</span>
                    </div>
                    <div class="backup-actions">
                      <a-button
                        v-if="canManageBackups && backups.canDownload"
                        :size="actionSize"
                        :loading="downloadingName === file.name"
                        @click="download(file)"
                      >
                        下载
                      </a-button>
                      <a-button
                        v-if="canManageBackups"
                        danger
                        :size="actionSize"
                        :disabled="deletingName === file.name"
                        @click="deleteTarget = file"
                      >
                        删除
                      </a-button>
                    </div>
                  </div>
                </div>
                <!-- 首次进来在转圈时也要占住高度，否则列表出现的瞬间下面的内容会往下跳一格。 -->
                <a-empty
                  v-else-if="!backupsLoading"
                  :description="canManageBackups ? '还没有备份，点上面的「立即备份」生成第一份' : '还没有备份'"
                />
                <div v-else class="placeholder"></div>
              </a-spin>
            </section>
          </a-tab-pane>

          <a-tab-pane v-if="canManageReleases" key="release" tab="应用版本">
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
                description="到「配置 → 应用发布」里填好 GitHub 发布仓库与访问令牌，再回来拉取资产。"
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
          </a-tab-pane>

          <a-tab-pane key="runtime" tab="运行与安全">
            <p class="pane-desc">
              以下都是只读的：要么在进程启动时就绑定了，要么是刻意留在环境变量里的信任根（见「安全」一节）。
            </p>

            <section class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>运行时</h2>
                  <p class="block-desc">进程启动时就绑定的事实，要改得动 .env 并重启</p>
                </div>
              </div>
              <a-descriptions bordered size="small" :column="columnCount">
                <a-descriptions-item label="运行环境">
                  <a-tag :color="info.runtime.nodeEnv === 'production' ? 'blue' : 'orange'">
                    {{ info.runtime.nodeEnv }}
                  </a-tag>
                  <span class="env">NODE_ENV</span>
                </a-descriptions-item>
                <a-descriptions-item label="监听端口">
                  <span class="mono">{{ info.runtime.port }}</span>
                  <span class="env">PORT</span>
                </a-descriptions-item>
                <a-descriptions-item label="Node 版本">
                  <span class="mono">{{ info.runtime.nodeVersion }}</span>
                </a-descriptions-item>
                <a-descriptions-item label="系统平台">
                  <span class="mono">{{ info.runtime.platform }}</span>
                </a-descriptions-item>
                <a-descriptions-item label="已运行">{{ formatDuration(info.runtime.uptimeSeconds) }}</a-descriptions-item>
                <a-descriptions-item label="启动于">{{ formatTime(info.runtime.startedAt) }}</a-descriptions-item>
                <a-descriptions-item label="常驻内存">{{ info.runtime.memoryMb }} MB</a-descriptions-item>
                <a-descriptions-item label="发信状态">
                  <a-tag :color="info.email.configured ? 'green' : 'default'">
                    {{ info.email.configured ? '可发信' : '不可发信' }}
                  </a-tag>
                  <!-- 这一项是「配置」页签里那三项 SMTP 的结果，不是另一处开关。 -->
                  <span class="hint">SMTP 主机 / 账号 / 密码三项齐全才算可发信，在「配置 → 邮件发信」里改</span>
                </a-descriptions-item>
              </a-descriptions>
            </section>

            <section class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>数据库</h2>
                  <p class="block-desc">下面的连接状态来自页面加载时的那一次快照；「探活」是此刻现探的</p>
                </div>
                <div class="block-actions">
                  <a-button :size="actionSize" :loading="healthLoading" @click="runHealthCheck">探活</a-button>
                </div>
              </div>
              <a-descriptions bordered size="small" :column="columnCount">
                <a-descriptions-item label="连接状态">
                  <a-tag :color="info.database.connected ? 'green' : 'red'">
                    {{ info.database.connected ? '已连接' : '未连接' }}
                  </a-tag>
                </a-descriptions-item>
                <a-descriptions-item label="实时探活">
                  <template v-if="health">
                    <a-tag :color="health.connected ? 'green' : 'red'">
                      {{ health.connected ? '通' : '不通' }}
                    </a-tag>
                    <span v-if="health.driver" class="mono">{{ health.driver }}</span>
                    <span v-if="health.message" class="hint">{{ health.message }}</span>
                  </template>
                  <span v-else class="muted">—</span>
                </a-descriptions-item>
                <a-descriptions-item label="存储位置">
                  <span class="mono break">{{ info.database.target }}</span>
                  <span class="env">DATA_DIR / DB_SQLITE_FILE</span>
                </a-descriptions-item>
                <a-descriptions-item label="用户数">{{ info.database.counts.users }}</a-descriptions-item>
                <a-descriptions-item label="插件数">{{ info.database.counts.plugins }}</a-descriptions-item>
                <a-descriptions-item label="日志条数" :span="columnCount">
                  {{ info.database.counts.logsInSnapshot }}
                  <!-- 这个数字来自内存快照，服务端只装最近 500 条。不写清楚会被当成全站总量，
                       看到「日志一直是 500」时反而以为是日志没在写。 -->
                  <span class="hint">仅内存快照内的条数（最多 500），不是全库总量；完整日志见「审计日志」页</span>
                </a-descriptions-item>
              </a-descriptions>
            </section>

            <section class="block">
              <div class="block-head">
                <div class="block-title">
                  <h2>安全</h2>
                  <p class="block-desc">刻意只认环境变量的几项，后台不提供修改入口</p>
                </div>
              </div>
              <a-descriptions bordered size="small" :column="columnCount">
                <a-descriptions-item label="JWT 密钥">
                  <a-tag :color="info.security.jwtSecretWeak ? 'red' : 'green'">
                    {{ info.security.jwtSecretWeak ? '默认值，需更换' : '已自定义' }}
                  </a-tag>
                  <span class="env">JWT_SECRET</span>
                  <span class="hint">令牌签名密钥。存进库等于一并进了数据库备份，所以只从环境变量读</span>
                </a-descriptions-item>
                <a-descriptions-item label="创始账号播种">
                  <a-tag :color="info.security.founderSeedEnabled ? 'blue' : 'default'">
                    {{ info.security.founderSeedEnabled ? '开启' : '关闭' }}
                  </a-tag>
                  <span class="env">ADMIN_SEED_ENABLED</span>
                  <span class="hint">开启时每次启动都会确保创始账号存在</span>
                </a-descriptions-item>
                <a-descriptions-item label="仅环境变量" :span="columnCount">
                  <a-tag v-for="key in info.security.envOnlyKeys" :key="key" class="mono">{{ key }}</a-tag>
                  <span class="hint">
                    这些项要么是信任根（存进库等于一并进了数据库备份），要么在进程启动时就绑定了，
                    做成后台可改只会造成「改了就生效」的错觉
                  </span>
                </a-descriptions-item>
              </a-descriptions>
            </section>
          </a-tab-pane>
        </a-tabs>
      </template>

      <!-- 首次加载还没拿到数据时给 a-spin 一点高度，否则转圈会贴在页头上。 -->
      <div v-else class="placeholder"></div>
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

    <a-modal
      :open="Boolean(deleteTarget)"
      title="删除备份"
      ok-text="确认删除"
      cancel-text="取消"
      :ok-button-props="{ danger: true }"
      :confirm-loading="Boolean(deleteTarget && deletingName === deleteTarget.name)"
      @ok="removeBackup"
      @cancel="deleteTarget = null"
    >
      <p class="confirm">
        将从服务器上删除 <span class="mono break">{{ deleteTarget?.name }}</span>。
      </p>
      <p class="muted">此操作不可撤销。如果这是唯一一份备份，删掉后就没有回滚点了。</p>
    </a-modal>
  </template>
</template>

<style scoped>
.alert {
  margin-bottom: 14px;
}

/* 页签条自带的下外边距偏大，收一点让内容离标签近些。 */
.tabs :deep(.ant-tabs-nav) {
  margin-bottom: 16px;
}

/**
 * 「配置」页签上的未保存计数。
 *
 * 用自绘的小圆点而不是 a-badge：a-badge 默认是告警红，而未保存不是错误，
 * 只是「还有事没做完」，配色跟着主题色走更准确。
 */
.dirty-count {
  display: inline-block;
  min-width: 18px;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--accent);
  color: #fff;
  font-size: 12px;
  line-height: 18px;
  text-align: center;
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

/* 页签内最后一块不留尾巴，否则内容底下会多出一段空白。 */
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

/* 分组标题里的「仅创始人」标签：跟标题同一行居中。默认的基线对齐会让它比标题坠下去半格。 */
.block-title h2 {
  display: flex;
  align-items: center;
  gap: 8px;
}

.block-title h2 :deep(.ant-tag) {
  /* 标签自带 8px 右外边距，跟上面的 gap 叠起来就是 16px，看着像跟标题不是一伙的。 */
  margin: 0;
  font-weight: 400;
}

.block-desc {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-dim);
}

/* 备份行复用这个分隔线容器；配置项的那一份已经搬进 SettingFields。 */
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

/**
 * 环境变量名与补充说明都独占一行：这两类是「怎么改」和「为什么要在意」的注解，
 * 跟在值后面同行会把描述格撑宽。手机端已经是单列，更不能横着排。
 */
.env,
.hint {
  display: block;
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
}

.env {
  color: var(--text-faint);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.hint {
  color: var(--text-dim);
}

/* 库路径与图床地址是不含空格的长串，不断词会把描述表撑出横向滚动条。 */
.break {
  word-break: break-all;
}

/* 备份行复用 .field 的分隔线容器，只是内容改成横排：文件名占左，按钮靠右。 */
.backup {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.backup-info {
  min-width: 0;
  font-size: 13px;
}

.backup-meta {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-dim);
}

.backup-actions {
  display: flex;
  flex: none;
  gap: 8px;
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

  /* 标题与按钮竖排：并排时「保存 (3)」会把标题挤到只剩两个字。 */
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

  /* 文件名是不断词的长串，和按钮并排会被压到每行两三个字符；竖排后按钮各占一半宽。 */
  .backup {
    flex-direction: column;
    align-items: stretch;
  }

  .backup-actions :deep(.ant-btn) {
    flex: 1;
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

  /* 单列下 antd 默认给标签格的宽度会被长标签顶开，值区反而不够用；固定一个窄标签列。 */
  .block :deep(.ant-descriptions-item-label) {
    width: 96px;
    padding: 8px 10px;
  }

  .block :deep(.ant-descriptions-item-content) {
    padding: 8px 10px;
  }
}
</style>
