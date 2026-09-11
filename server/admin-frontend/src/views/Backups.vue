<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import PageHeader from '../components/PageHeader.vue'
import SectionBlock from '../components/SectionBlock.vue'
import SettingGroupBlock from '../components/SettingGroupBlock.vue'
import SettingsNotices from '../components/SettingsNotices.vue'
import {
  createBackup,
  deleteBackup,
  downloadBackup,
  fetchBackups,
  saveBlobAsFile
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

/** 备份行上按钮的尺寸。手机端不用 small：24px 高的按钮在触屏上按不准。 */
const actionSize = computed<'small' | 'middle'>(() => (isMobile.value ? 'middle' : 'small'))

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
          把整个数据库存成一份独立的库文件，用户、插件、配置、日志都在里面，不用停服。
          自动保留最近 {{ backups?.retention ?? 10 }} 份，超出的从最旧的删起。
        </p>

        <a-alert v-if="backupError" type="error" :message="backupError" show-icon closable class="alert" @close="backupError = ''" />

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
