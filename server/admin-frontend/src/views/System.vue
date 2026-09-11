<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { message } from 'ant-design-vue'
import PageHeader from '../components/PageHeader.vue'
import SettingFields from '../components/SettingFields.vue'
import {
  ApiError,
  createBackup,
  deleteBackup,
  downloadBackup,
  fetchBackups,
  fetchDbHealth,
  fetchSystemInfo,
  saveBlobAsFile,
  saveSystemSettings,
  sendTestEmail,
} from '../api'
import { formatBytes, formatDuration, formatTime } from '../format'
import { hasAdminPermission, session } from '../session'
import { isSettingDirty } from '../settings'
import { isMobile } from '../stores/responsive'
import type {
  BackupFile,
  BackupsInfo,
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
 * 分成三个页签：「配置」是能改的，「数据备份」是能做的动作，「运行与安全」是只读的事实。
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
  { key: 'site', title: '官网', description: '品牌、首屏文案、按钮链接与主视觉，保存后刷新官网即可生效' },
  { key: 'email', title: '邮件发信', description: '注册验证码走这套 SMTP；主机、账号、密码缺任意一项，验证码都发不出去' },
  { key: 'imageBed', title: '图床', description: '用户头像上传到这里，地址与令牌要配成一对' },
  { key: 'rateLimit', title: '接口限流', description: '按来访 IP 的固定窗口计数，超出即返回 429' },
  { key: 'security', title: '登录安全', description: '后台登录页的滑块拼图验证码：关掉之后登录接口不再校验通行票' },
  { key: 'network', title: '网络与代理', description: '跨域白名单与前置反向代理层数' },
  { key: 'donation', title: '打赏', description: '客户端个人中心的打赏页：开关加两张收款码，图片存到上面那个图床' },
  { key: 'release', title: '应用发布', description: '配好仓库与令牌后，「应用版本」页就能直接从私有仓库的 Release 导入安装包' },
  { key: 'store', title: '插件商店', description: '插件分类清单：客户端与官网的筛选、插件包上传校验都按这里生效，改完不用发版' }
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
const canManageSettings = computed(() => hasAdminPermission('system.settings'))
// 是否可以修改系统配置并发送测试邮件。
const canManageBackups = computed(() => hasAdminPermission('system.backups'))
// 是否可以创建、下载或删除数据库备份。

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
