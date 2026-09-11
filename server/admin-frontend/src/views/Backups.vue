<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import PageHeader from '../components/PageHeader.vue'
import SectionBlock from '../components/SectionBlock.vue'
import SettingGroupBlock from '../components/SettingGroupBlock.vue'
import SettingsNotices from '../components/SettingsNotices.vue'
import {
  cancelBackupRestore,
  createBackup,
  deleteBackup,
  downloadBackup,
  fetchBackups,
  saveBlobAsFile,
  stageBackupRestore,
  uploadBackupRestore
} from '../api'
import { useSettingEditor } from '../composables/useSettingEditor'
import { formatBytes, formatTime } from '../format'
import { hasAdminPermission } from '../session'
import { isMobile } from '../stores/responsive'
import type { BackupFile, BackupsInfo } from '../types'

/**
 * 数据备份：把整个库存成一份独立的库文件，以及决定这批文件怎么长出来的那几项策略。
 *
 * 从「系统设置」的第二个页签提升成独立页面。
 *
 * 定时周期与保留份数属于配置项，却没跟着别的配置项走：它们改动的正是下面那批文件，
 * 摆在列表旁边才看得出因果——改了保留份数，上面这批文件会怎么变是看得见的。
 * 日志保留期同理，由同一个调度器执行。所以这一页既有配置块也有文件列表，不拆开。
 *
 * 权限是两档的：能进后台的管理员都能建备份、列列表、删文件；但下载整库副本多一道闸，
 * 只对创始人开放——整库副本里有全部用户的密码哈希和库内配好的 SMTP 口令 / 图床令牌，
 * 那是「能管用户」和「能把账号库整个拷走」的分界。不可下载时页面上只留一句话说明，
 * 其余关于「同盘不算异地副本」与恢复步骤的长篇说明都在部署文档 §9，不占这一页的版面。
 */

defineOptions({ name: 'Backups' })

const editor = useSettingEditor()

/** 维护分组的四项（自动备份间隔、保留份数、两类日志保留天数）。 */
const maintenanceItems = computed(() => editor.groupItems('maintenance'))

const canManageSettings = computed(() => hasAdminPermission('system.settings'))
// 是否可以修改保留策略并发送测试邮件。
const canManageBackups = computed(() => hasAdminPermission('system.backups'))
// 是否可以创建、下载或删除数据库备份。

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

const restoreTarget = ref<BackupFile | null>(null)
// 待还原的备份，非空时弹确认框。
const restoreConfirmText = ref('')
// 确认框里手打的文件名。要求逐字打对才放行，见下面 confirmRestore 的注释。
const restoring = ref(false)
// 正在提交暂存。
const cancelingRestore = ref(false)
// 正在取消已暂存的还原。
const uploadingRestore = ref(false)
// 正在上传还原包。
const restoreError = ref('')
// 还原相关的错误提示。与备份区的 backupError 分开：还原出错不该把列表那块的提示顶掉。

/** 备份行上按钮的尺寸。手机端不用 small：24px 高的按钮在触屏上按不准。 */
const actionSize = computed<'small' | 'middle'>(() => (isMobile.value ? 'middle' : 'small'))

/** 手打的文件名是否与待还原的那份对得上。对不上就不让点确认。 */
const restoreConfirmMatches = computed(() =>
  Boolean(restoreTarget.value) && restoreConfirmText.value.trim() === restoreTarget.value?.name
)

/** 打开还原确认框。每次重开都把上一轮输过的字清掉。 */
function openRestore(file: BackupFile): void {
  restoreTarget.value = file
  restoreConfirmText.value = ''
  restoreError.value = ''
}

/** 提交暂存。 */
async function confirmRestore(): Promise<void> {
  const target = restoreTarget.value
  // 待还原的备份。
  if (!target || !restoreConfirmMatches.value) return

  restoring.value = true
  restoreError.value = ''
  try {
    backups.value = await stageBackupRestore(target.name)
    restoreTarget.value = null
    message.success(`已暂存 ${target.name}，重启服务后生效`)
  } catch (caught) {
    restoreError.value = caught instanceof Error ? caught.message : '暂存还原失败'
  } finally {
    restoring.value = false
  }
}

/** 取消已暂存、尚未生效的还原。 */
async function cancelPendingRestore(): Promise<void> {
  cancelingRestore.value = true
  restoreError.value = ''
  try {
    backups.value = await cancelBackupRestore()
    message.success('已取消待生效的还原')
  } catch (caught) {
    restoreError.value = caught instanceof Error ? caught.message : '取消还原失败'
  } finally {
    cancelingRestore.value = false
  }
}

/**
 * 上传还原包并暂存。
 *
 * before-upload 返回 false 是 antd 里「我自己传，你别动」的写法——与图片上传那处同一个套路。
 */
async function handleRestoreUpload(file: File): Promise<boolean> {
  uploadingRestore.value = true
  restoreError.value = ''
  try {
    backups.value = await uploadBackupRestore(file)
    message.success(`已暂存 ${file.name}，重启服务后生效`)
  } catch (caught) {
    restoreError.value = caught instanceof Error ? caught.message : '还原包上传失败'
  } finally {
    uploadingRestore.value = false
  }
  return false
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

/** 页头那个「刷新」刷的是整页：配置与文件列表都要跟着更新。 */
function refreshAll(): void {
  void editor.load()
  void loadBackups()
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

onMounted(refreshAll)
</script>

<template>
  <PageHeader title="数据备份" subtitle="整库副本的生成、留存与下载">
    <template #actions>
      <!-- 上传入口放在页头：它是「服务器已经重建、本机没有任何备份」时唯一的还原路子，
           那种情况下列表里本来就没东西可点。 -->
      <a-upload
        v-if="backups?.canRestore"
        :show-upload-list="false"
        :before-upload="handleRestoreUpload"
        accept=".zip,.db,application/zip,application/octet-stream"
      >
        <a-button :loading="uploadingRestore">上传还原包</a-button>
      </a-upload>
      <a-button :loading="editor.loading || backupsLoading" @click="refreshAll">刷新</a-button>
    </template>
  </PageHeader>

  <a-result v-if="editor.forbidden" status="403" title="缺少系统查看权限">
    <template #subTitle>
      <p class="muted">当前账号没有查看系统信息的权限，也就看不到备份列表。</p>
    </template>
  </a-result>

  <template v-else>
    <SettingsNotices :info="editor.info" />
    <a-alert v-if="editor.error" type="error" :message="editor.error" show-icon closable class="alert" @close="editor.error = ''" />

    <a-spin :spinning="editor.loading">
      <template v-if="editor.info">
        <p class="pane-desc">
          每次备份产出的是一个压缩包：整个数据库（用户、插件、配置、日志）加上全部插件包。
          两者必须一起走——库里的插件只有元数据，包体在数据目录下，只备库的话还原出来是一堆
          「商店里看得见、点进去取不到」的插件。备份过程不用停服，自动保留最近
          {{ backups?.retention ?? 10 }} 份，超出的从最旧的删起。
        </p>

        <a-alert v-if="backupError" type="error" :message="backupError" show-icon closable class="alert" @close="backupError = ''" />
        <a-alert v-if="restoreError" type="error" :message="restoreError" show-icon closable class="alert" @close="restoreError = ''" />

        <!--
          待生效的还原必须一眼看得见：它是个「下次重启就会发生」的定时事件，
          而重启这个动作通常由别人（或 Docker）在别的时间点做。藏进列表里等于埋雷。
        -->
        <a-alert
          v-if="backups?.pendingRestore"
          type="warning"
          show-icon
          class="alert"
          message="已暂存一份还原，重启服务后生效"
        >
          <template #description>
            <p class="pending-line">
              待还原：<span class="mono break">{{ backups.pendingRestore.sourceName }}</span>
              （{{ backups.pendingRestore.kind === 'full' ? '数据库与插件包' : '仅数据库' }} ·
              {{ formatBytes(backups.pendingRestore.sizeBytes) }}）
            </p>
            <p class="pending-line">
              由 {{ backups.pendingRestore.requestedBy.username }} 于
              {{ formatTime(backups.pendingRestore.requestedAt) }} 提交。
              重启之后，这个库连同「谁是管理员」都会回到那一刻的状态——
              若那次之后有过编辑、部署或发布，它们会被一并覆盖掉。
            </p>
            <a-button
              v-if="backups.canRestore"
              danger
              size="small"
              class="pending-cancel"
              :loading="cancelingRestore"
              @click="cancelPendingRestore"
            >
              取消这份还原
            </a-button>
          </template>
        </a-alert>

        <SettingGroupBlock
          v-if="maintenanceItems.length"
          :editor="editor"
          block-key="maintenance"
          title="自动备份与日志保留"
          description="由服务端一个 60 秒的定时器执行，改完即生效，不必重启"
          :items="maintenanceItems"
          :can-manage="canManageSettings"
        />

        <SectionBlock title="备份文件">
          <!--
            这两句是页面上唯一保留的说明，因为它们各自会改变操作者的下一步动作：
            路径决定他去哪台机器上取文件，不可下载决定他别再找下载按钮。
          -->
          <template #description>
            存在服务器的 <span class="mono break">{{ backups?.dir || '数据目录' }}</span> 下
          </template>
          <template #description-extra>
            <p v-if="backups && !canManageBackups" class="block-desc">
              当前账号仅可查看备份列表
            </p>
            <p v-else-if="backups && !backups.canDownload" class="block-desc">
              整库副本等同于账号库，下载只对创始人开放；生成和删除不受影响
            </p>
          </template>
          <template #actions>
            <a-button v-if="canManageBackups" type="primary" :loading="creatingBackup" @click="runBackup">立即备份</a-button>
          </template>

          <a-spin :spinning="backupsLoading">
            <div v-if="backups?.items.length" class="fields">
              <div v-for="file in backups.items" :key="file.name" class="field backup">
                <div class="backup-info">
                  <span class="mono break">{{ file.name }}</span>
                  <span class="backup-meta">
                    {{ formatTime(file.createdAt) }} · {{ formatBytes(file.sizeBytes) }} ·
                    {{ file.kind === 'full' ? '数据库 + 插件包' : '仅数据库（旧版备份）' }}
                  </span>
                </div>
                <div class="backup-actions">
                  <a-button
                    v-if="backups.canRestore"
                    :size="actionSize"
                    :disabled="restoring || uploadingRestore"
                    @click="openRestore(file)"
                  >
                    还原…
                  </a-button>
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
        </SectionBlock>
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

    <!--
      还原的确认框刻意比删除那一个重：删除删掉的是一份备份（还有别份），
      还原换掉的是**整套正在用的数据**，而且换完之后这个库里的账号、权限、配置
      全部回到那一刻——包括点下这个按钮的人自己是不是还有权限登进来。
      所以要求手打文件名：让手指做一件不能靠回车带过的事。
    -->
    <a-modal
      :open="Boolean(restoreTarget)"
      title="还原这份备份"
      ok-text="暂存这次还原"
      cancel-text="取消"
      :ok-button-props="{ danger: true, disabled: !restoreConfirmMatches }"
      :confirm-loading="restoring"
      :width="520"
      @ok="confirmRestore"
      @cancel="restoreTarget = null"
    >
      <a-alert
        type="warning"
        show-icon
        class="alert"
        message="这一步不换数据，只是把包暂存起来"
        description="确认之后还需要重启服务才会生效。刻意分成两步：换库等于把正在操作的管理员自己的账号也一并换掉，中途失败会留下一半新一半旧的状态，而后台本身就跑在这个库上。"
      />

      <p class="confirm">
        将还原 <span class="mono break">{{ restoreTarget?.name }}</span>
        （{{ restoreTarget?.kind === 'full' ? '数据库 + 插件包' : '仅数据库' }}，
        {{ restoreTarget ? formatBytes(restoreTarget.sizeBytes) : '' }}）。
      </p>
      <p class="muted">
        重启后，用户、插件、配置、日志全部回到备份那一刻。
        {{ restoreTarget?.kind === 'full'
          ? '插件包也会一并换掉：备份之后新上架的插件会消失，改动过的包会退回旧版本。'
          : '这是旧版备份，只换数据库，当前的插件包保持不动。' }}
        现有数据会先存一份到 <span class="mono">backups/pre-restore-*</span> 下。
      </p>

      <p class="confirm-label">
        输入文件名以确认：<span class="mono break">{{ restoreTarget?.name }}</span>
      </p>
      <a-input v-model:value="restoreConfirmText" :placeholder="restoreTarget?.name" allow-clear />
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

/* 库路径是不含空格的长串，不断词会把标题行撑出横向滚动条。 */
.break {
  word-break: break-all;
}

/* 备份行：文件名占左，按钮靠右。 */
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

.confirm-label {
  margin: 14px 0 6px;
  font-size: 13px;
}

/* 待还原横幅里的两段说明各自成行：挤在一行会在窄屏上糊成一团。 */
.pending-line {
  margin: 0 0 6px;
  line-height: 1.6;
}

.pending-cancel {
  margin-top: 2px;
}

.placeholder {
  height: 200px;
}

@media (max-width: 767.98px) {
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
}
</style>
