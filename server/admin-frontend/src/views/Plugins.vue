<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import DataCard from '../components/DataCard.vue'
import PageHeader from '../components/PageHeader.vue'
import {
  deletePlugin,
  fetchPlugins,
  publishPlugin,
  rejectPlugin,
  unpublishPlugin,
  updatePluginCuration
} from '../api'
import { STATUS_LABELS, formatTime } from '../format'
import { isMobile } from '../stores/responsive'
import type { DevPlugin, PluginStatus } from '../types'

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'Plugins' })

const plugins = ref<DevPlugin[]>([])
// 插件列表。
const loading = ref(false)
// 加载中标记。
const error = ref('')
// 错误提示。
const statusFilter = ref<'all' | PluginStatus>('submitted')
// 状态筛选。默认停在待审核：这是后台最常用到的视图。
const busyCode = ref('')
// 正在处理的插件 code：只锁那一行的按钮。

const rejectTarget = ref<DevPlugin | null>(null)
// 待驳回的插件。
const rejectReason = ref('')
// 驳回原因。
const deleteTarget = ref<DevPlugin | null>(null)
// 待删除的插件。
const unpublishTarget = ref<DevPlugin | null>(null)
// 待下架的插件。
const unpublishReason = ref('')
// 下架原因。
const curationTarget = ref<DevPlugin | null>(null)
// 正在编辑运营属性的插件。
const curationForm = ref({ category: '', featured: false, official: false })
// 运营属性表单。
const detailTarget = ref<DevPlugin | null>(null)
// 详情抽屉里展示的插件。

const STATUSES: PluginStatus[] = ['submitted', 'published', 'rejected', 'draft']

/**
 * 商店类目。与服务端 STORE_CATEGORIES 保持一致（server/src/store.ts:123）。
 *
 * curation 接口只收这份清单里的值：客户端侧栏是按同一份固定清单渲染的，
 * 写进一个清单外的分类，插件会落到用户点不到的格子里。
 */
const STORE_CATEGORIES = ['开发工具', '效率办公', '媒体处理', '系统工具']

/** 状态标签配色，与 a-tag 的预设色对齐。 */
const STATUS_TAG_COLORS: Record<PluginStatus, string> = {
  published: 'green',
  submitted: 'gold',
  rejected: 'red',
  draft: 'default'
}

const DESKTOP_COLUMNS = [
  { title: '插件', key: 'plugin', dataIndex: 'name' },
  { title: '版本', key: 'version', dataIndex: 'version', width: 120 },
  { title: '作者', key: 'author', dataIndex: 'author', width: 130 },
  { title: '分类', key: 'category', dataIndex: 'category', width: 100 },
  { title: '状态', key: 'status', dataIndex: 'status', width: 180 },
  { title: '更新时间', key: 'updatedAt', dataIndex: 'updatedAt', width: 150 },
  { title: '操作', key: 'actions', width: 320 }
]

/**
 * 手机端只留一列，单元格里渲染一整张卡片。
 *
 * 用同一个 a-table 而不是另起一条渲染路径：loading / emptyText / rowKey 全部沿用，
 * 不必为手机端再实现一遍空态。
 */
const MOBILE_COLUMNS = [{ title: '', key: 'card' }]

const columns = computed(() => (isMobile.value ? MOBILE_COLUMNS : DESKTOP_COLUMNS))

/** 按状态过滤后的列表。 */
const visiblePlugins = computed(() => {
  if (statusFilter.value === 'all') return plugins.value
  return plugins.value.filter((item) => item.status === statusFilter.value)
})

/** 各状态数量，用于筛选器计数。 */
const statusCounts = computed(() => {
  const counts: Record<PluginStatus, number> = { draft: 0, submitted: 0, published: 0, rejected: 0 }
  // 分状态计数。
  for (const item of plugins.value) counts[item.status] += 1
  return counts
})

/** 拉取插件列表。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    plugins.value = await fetchPlugins()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '加载插件列表失败'
  } finally {
    loading.value = false
  }
}

/** 把单条记录合并回列表，避免整表重拉。 */
function mergeRecord(record: DevPlugin): void {
  plugins.value = plugins.value.map((item) => (item.code === record.code ? record : item))
}

/** 统一包裹一次动作：错误提示、行级 busy 状态。 */
async function runAction(code: string, action: () => Promise<void>): Promise<void> {
  busyCode.value = code
  error.value = ''
  try {
    await action()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '操作失败'
  } finally {
    busyCode.value = ''
  }
}

/** 发布：把当前版本推进公开目录。 */
async function handlePublish(plugin: DevPlugin): Promise<void> {
  await runAction(plugin.code, async () => {
    mergeRecord(await publishPlugin(plugin.code))
    message.success(`已发布 ${plugin.code}@${plugin.version}`)
  })
}

/** 驳回：必须带原因，开发者要靠它知道改什么。 */
async function handleReject(): Promise<void> {
  const target = rejectTarget.value
  // 待驳回插件。
  if (!target) return
  const reason = rejectReason.value.trim()
  // 驳回原因。
  if (!reason) {
    message.warning('请填写驳回原因')
    return
  }

  await runAction(target.code, async () => {
    mergeRecord(await rejectPlugin(target.code, reason))
    message.success(`已驳回 ${target.code}`)
    rejectTarget.value = null
    rejectReason.value = ''
  })
}

/** 删除：连包文件一起删，不可撤销。 */
async function handleDelete(): Promise<void> {
  const target = deleteTarget.value
  // 待删除插件。
  if (!target) return

  await runAction(target.code, async () => {
    await deletePlugin(target.code)
    plugins.value = plugins.value.filter((item) => item.code !== target.code)
    message.success(`已删除 ${target.code} 及其包文件`)
    deleteTarget.value = null
  })
}

/** 打开驳回弹窗。 */
function openReject(plugin: DevPlugin): void {
  rejectTarget.value = plugin
  // 预填上次的驳回原因，重复驳回同一问题时少打一遍。
  rejectReason.value = plugin.reviewNote || ''
  error.value = ''
}

/** 打开下架弹窗。 */
function openUnpublish(plugin: DevPlugin): void {
  unpublishTarget.value = plugin
  unpublishReason.value = ''
  error.value = ''
}

/**
 * 下架：插件立刻从商店目录消失，作者状态回 draft。
 *
 * 原因可以不填——下架多半是运营决定（重复、过时、临时撤下），未必是插件有问题，
 * 强制填一句反而会逼出「无」这种没信息量的记录。填了的话进 reviewNote，作者能看到。
 */
async function handleUnpublish(): Promise<void> {
  const target = unpublishTarget.value
  // 待下架插件。
  if (!target) return

  await runAction(target.code, async () => {
    mergeRecord(await unpublishPlugin(target.code, unpublishReason.value.trim()))
    message.success(`已下架 ${target.code}`)
    unpublishTarget.value = null
    unpublishReason.value = ''
  })
}

/** 打开运营属性弹窗，用当前值预填。 */
function openCuration(plugin: DevPlugin): void {
  curationTarget.value = plugin
  curationForm.value = {
    // 库里的分类可能是清单外的历史值，落回第一项而不是把空值提交上去。
    category: STORE_CATEGORIES.includes(plugin.category) ? plugin.category : STORE_CATEGORIES[0],
    featured: Boolean(plugin.featured),
    official: Boolean(plugin.official)
  }
  error.value = ''
}

/** 保存运营属性：分类 / 推荐位 / 官方标记。这三项只能由后台改，作者提交时会被忽略。 */
async function handleCuration(): Promise<void> {
  const target = curationTarget.value
  // 目标插件。
  if (!target) return

  await runAction(target.code, async () => {
    mergeRecord(await updatePluginCuration(target.code, { ...curationForm.value }))
    message.success(`已更新 ${target.code} 的运营属性`)
    curationTarget.value = null
  })
}

/** 版本是否有待审核的更新（已发布版本落后于当前版本）。 */
function hasPendingUpdate(plugin: DevPlugin): boolean {
  return Boolean(plugin.publishedVersion && plugin.publishedVersion !== plugin.version)
}

onMounted(load)
</script>

<template>
  <PageHeader title="插件审核" subtitle="发布前的最后一道闸门：插件会被所有客户端当作远程代码加载执行">
    <template #actions>
      <a-button :loading="loading" @click="load">刷新</a-button>
    </template>
  </PageHeader>

  <!-- 手机端换下拉：5 个带计数的按钮横排轻松超过 400px，a-radio-group 内部又不换行。 -->
  <a-select v-if="isMobile" v-model:value="statusFilter" class="filters status-filter">
    <a-select-option value="all">全部 {{ plugins.length }}</a-select-option>
    <a-select-option v-for="status in STATUSES" :key="status" :value="status">
      {{ STATUS_LABELS[status] }} {{ statusCounts[status] }}
    </a-select-option>
  </a-select>
  <a-radio-group v-else v-model:value="statusFilter" button-style="solid" class="filters">
    <a-radio-button value="all">全部 {{ plugins.length }}</a-radio-button>
    <a-radio-button v-for="status in STATUSES" :key="status" :value="status">
      {{ STATUS_LABELS[status] }} {{ statusCounts[status] }}
    </a-radio-button>
  </a-radio-group>

  <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />

  <a-table
    :columns="columns"
    :data-source="visiblePlugins"
    :loading="loading"
    :pagination="false"
    row-key="code"
    size="middle"
    :show-header="!isMobile"
    :scroll="isMobile ? undefined : { x: 'max-content' }"
    :class="{ 'card-table': isMobile }"
  >
    <template #emptyText>
      <span class="empty">
        {{ statusFilter === 'submitted' ? '没有待审核的插件' : '此状态下暂无插件' }}
      </span>
    </template>

    <template #bodyCell="{ column, record }">
      <template v-if="column.key === 'card'">
        <DataCard>
          <template #title>
            <div>{{ record.icon }} {{ record.name }}</div>
            <div class="mono muted card-code">{{ record.code }}</div>
          </template>
          <template #extra>
            <a-tag :color="STATUS_TAG_COLORS[record.status as PluginStatus]" class="card-status">
              {{ STATUS_LABELS[record.status as PluginStatus] }}
            </a-tag>
          </template>

          <div class="field">
            <span class="field-key">版本</span>
            <span class="field-value">
              <span class="mono">{{ record.version }}</span>
              <template v-if="hasPendingUpdate(record)">（已发布 {{ record.publishedVersion }}）</template>
            </span>
          </div>
          <div class="field">
            <span class="field-key">作者</span>
            <span class="field-value">{{ record.author || '—' }} · uid {{ record.authorUserId || '—' }}</span>
          </div>
          <div class="field">
            <span class="field-key">分类</span>
            <span class="field-value">
              {{ record.category }}
              <a-tag v-if="record.featured" color="magenta">推荐</a-tag>
              <a-tag v-if="record.official" color="blue">官方</a-tag>
            </span>
          </div>
          <div class="field">
            <span class="field-key">更新于</span>
            <span class="field-value">{{ formatTime(record.updatedAt) }}</span>
          </div>
          <!-- 驳回原因在手机上完整换行：桌面端靠 tooltip 看全文，触屏没有 hover。 -->
          <div v-if="record.status === 'rejected' && record.reviewNote" class="field">
            <span class="field-key">驳回原因</span>
            <span class="field-value">{{ record.reviewNote }}</span>
          </div>

          <template #actions>
            <!-- 卡片里的按钮不用 size="small"：24px 高的触摸目标偏小。 -->
            <a-button v-if="record.entryUrl" :href="record.entryUrl" target="_blank" rel="noreferrer">
              看入口
            </a-button>
            <a-button
              type="primary"
              :loading="busyCode === record.code"
              :disabled="!record.entryUrl"
              @click="handlePublish(record)"
            >
              {{ record.status === 'published' ? '重新发布' : '发布' }}
            </a-button>
            <a-button
              v-if="record.publishedVersion"
              :disabled="busyCode === record.code"
              @click="openUnpublish(record)"
            >
              下架
            </a-button>
            <a-button :disabled="busyCode === record.code" @click="openReject(record)">驳回</a-button>
            <a-button :disabled="busyCode === record.code" @click="openCuration(record)">运营</a-button>
            <a-button :disabled="busyCode === record.code" @click="detailTarget = record">详情</a-button>
            <a-button danger :disabled="busyCode === record.code" @click="deleteTarget = record">删除</a-button>
            <div v-if="!record.entryUrl" class="hint">尚未上传插件包或登记 entryUrl，无法发布。</div>
          </template>
        </DataCard>
      </template>

      <template v-else-if="column.key === 'plugin'">
        <!-- 名字做成按钮而不是纯文本：这一格是详情抽屉唯一的入口，操作列已经放不下第五个按钮了。 -->
        <a-button type="link" class="name-link" @click="detailTarget = record">
          {{ record.icon }} {{ record.name }}
        </a-button>
        <div class="badges">
          <a-tag v-if="record.featured" color="magenta">推荐</a-tag>
          <a-tag v-if="record.official" color="blue">官方</a-tag>
        </div>
        <div class="mono muted">{{ record.code }}</div>
      </template>

      <template v-else-if="column.key === 'version'">
        <span class="mono">{{ record.version }}</span>
        <div v-if="hasPendingUpdate(record)" class="muted note">已发布 {{ record.publishedVersion }}</div>
      </template>

      <template v-else-if="column.key === 'author'">
        {{ record.author || '—' }}
        <div class="muted note">uid {{ record.authorUserId || '—' }}</div>
      </template>

      <template v-else-if="column.key === 'category'">
        <span class="muted">{{ record.category }}</span>
      </template>

      <template v-else-if="column.key === 'status'">
        <a-tag :color="STATUS_TAG_COLORS[record.status as PluginStatus]">
          {{ STATUS_LABELS[record.status as PluginStatus] }}
        </a-tag>
        <a-tooltip v-if="record.status === 'rejected' && record.reviewNote" :title="record.reviewNote">
          <div class="muted note">{{ record.reviewNote }}</div>
        </a-tooltip>
      </template>

      <template v-else-if="column.key === 'updatedAt'">
        <span class="muted">{{ formatTime(record.updatedAt) }}</span>
      </template>

      <template v-else-if="column.key === 'actions'">
        <a-space :size="6" wrap>
          <a-button v-if="record.entryUrl" size="small" :href="record.entryUrl" target="_blank" rel="noreferrer">
            看入口
          </a-button>
          <a-tooltip :title="record.entryUrl ? '' : '尚未上传插件包或登记 entryUrl，无法发布'">
            <a-button
              type="primary"
              size="small"
              :loading="busyCode === record.code"
              :disabled="!record.entryUrl"
              @click="handlePublish(record)"
            >
              {{ record.status === 'published' ? '重新发布' : '发布' }}
            </a-button>
          </a-tooltip>
          <!-- 下架只对确实在商店目录里的插件出现：没有 publishedVersion 的按了也只会收到 400。 -->
          <a-button
            v-if="record.publishedVersion"
            size="small"
            :disabled="busyCode === record.code"
            @click="openUnpublish(record)"
          >
            下架
          </a-button>
          <a-button size="small" :disabled="busyCode === record.code" @click="openReject(record)">驳回</a-button>
          <a-button size="small" :disabled="busyCode === record.code" @click="openCuration(record)">运营</a-button>
          <a-button size="small" danger :disabled="busyCode === record.code" @click="deleteTarget = record">
            删除
          </a-button>
        </a-space>
      </template>
    </template>
  </a-table>

  <a-modal
    :open="Boolean(rejectTarget)"
    title="驳回插件"
    ok-text="确认驳回"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="Boolean(rejectTarget && busyCode === rejectTarget.code)"
    @ok="handleReject"
    @cancel="rejectTarget = null"
  >
    <a-form layout="vertical">
      <a-form-item label="驳回原因（开发者可见，最多 300 字）">
        <a-textarea
          v-model:value="rejectReason"
          :maxlength="300"
          :rows="4"
          show-count
          placeholder="说明哪里不合规，便于开发者修改后重新送审"
        />
      </a-form-item>
    </a-form>
  </a-modal>

  <a-modal
    :open="Boolean(deleteTarget)"
    title="删除插件"
    ok-text="确认删除"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="Boolean(deleteTarget && busyCode === deleteTarget.code)"
    @ok="handleDelete"
    @cancel="deleteTarget = null"
  >
    <p class="confirm">
      将删除 <strong>{{ deleteTarget?.name }}</strong>（<span class="mono">{{ deleteTarget?.code }}</span>）的记录与已上传的包文件。
    </p>
    <p class="muted">此操作不可撤销，已安装该插件的客户端会在下次加载时失败。</p>
  </a-modal>

  <a-modal
    :open="Boolean(unpublishTarget)"
    title="下架插件"
    ok-text="确认下架"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="Boolean(unpublishTarget && busyCode === unpublishTarget.code)"
    @ok="handleUnpublish"
    @cancel="unpublishTarget = null"
  >
    <p class="confirm">
      <strong>{{ unpublishTarget?.name }}</strong> 将从商店目录中移除，用户搜不到也装不了。
    </p>
    <p class="muted">
      已经装了它的客户端不受影响（安装是本地记录）。作者状态回到草稿，改一版重新送审即可再上架。
    </p>
    <a-form layout="vertical">
      <a-form-item label="下架原因（选填，开发者可见，最多 300 字）">
        <a-textarea
          v-model:value="unpublishReason"
          :maxlength="300"
          :rows="3"
          show-count
          placeholder="例如：与内置功能重复，暂时撤下"
        />
      </a-form-item>
    </a-form>
  </a-modal>

  <a-modal
    :open="Boolean(curationTarget)"
    title="编辑运营属性"
    ok-text="保存"
    cancel-text="取消"
    :confirm-loading="Boolean(curationTarget && busyCode === curationTarget.code)"
    @ok="handleCuration"
    @cancel="curationTarget = null"
  >
    <a-form layout="vertical">
      <a-form-item label="分类">
        <a-select v-model:value="curationForm.category">
          <a-select-option v-for="item in STORE_CATEGORIES" :key="item" :value="item">{{ item }}</a-select-option>
        </a-select>
      </a-form-item>
      <a-form-item label="推荐位">
        <a-switch v-model:checked="curationForm.featured" />
        <span class="switch-hint">排序上压过官方标记，把插件顶到商店首屏。</span>
      </a-form-item>
      <a-form-item label="官方标记">
        <a-switch v-model:checked="curationForm.official" />
        <span class="switch-hint">客户端会把它当作官方插件展示，谨慎给第三方插件打这个标。</span>
      </a-form-item>
    </a-form>
  </a-modal>

  <a-drawer
    :open="Boolean(detailTarget)"
    :title="detailTarget ? `${detailTarget.icon} ${detailTarget.name}` : ''"
    :width="isMobile ? '100%' : 520"
    placement="right"
    @close="detailTarget = null"
  >
    <template v-if="detailTarget">
      <a-descriptions :column="1" size="small" bordered>
        <a-descriptions-item label="编码">
          <span class="mono">{{ detailTarget.code }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="状态">
          <a-tag :color="STATUS_TAG_COLORS[detailTarget.status]">{{ STATUS_LABELS[detailTarget.status] }}</a-tag>
          <a-tag v-if="detailTarget.featured" color="magenta">推荐</a-tag>
          <a-tag v-if="detailTarget.official" color="blue">官方</a-tag>
        </a-descriptions-item>
        <a-descriptions-item label="版本">
          <span class="mono">{{ detailTarget.version }}</span>
          <span v-if="detailTarget.publishedVersion" class="muted">
            · 商店在架 <span class="mono">{{ detailTarget.publishedVersion }}</span>
          </span>
          <span v-else class="muted"> · 未在商店中</span>
        </a-descriptions-item>
        <a-descriptions-item label="作者">
          {{ detailTarget.author || '—' }} · uid {{ detailTarget.authorUserId || '—' }}
        </a-descriptions-item>
        <a-descriptions-item label="分类">{{ detailTarget.category }}</a-descriptions-item>
        <a-descriptions-item label="下载量">{{ detailTarget.downloadCount || 0 }}</a-descriptions-item>
        <a-descriptions-item label="简介">{{ detailTarget.description || '—' }}</a-descriptions-item>
        <a-descriptions-item v-if="detailTarget.homepage" label="主页">
          <a :href="detailTarget.homepage" target="_blank" rel="noreferrer">{{ detailTarget.homepage }}</a>
        </a-descriptions-item>
        <a-descriptions-item v-if="detailTarget.entryUrl" label="入口">
          <a class="mono break" :href="detailTarget.entryUrl" target="_blank" rel="noreferrer">
            {{ detailTarget.entryUrl }}
          </a>
        </a-descriptions-item>
        <a-descriptions-item label="声明权限">
          <a-tag v-for="item in detailTarget.permissions || []" :key="item" class="mono">{{ item }}</a-tag>
          <span v-if="!detailTarget.permissions?.length" class="muted">无</span>
        </a-descriptions-item>
        <a-descriptions-item label="标签">
          <a-tag v-for="item in detailTarget.tags || []" :key="item">{{ item }}</a-tag>
          <span v-if="!detailTarget.tags?.length" class="muted">无</span>
        </a-descriptions-item>
        <a-descriptions-item v-if="detailTarget.reviewNote" label="审核备注">
          {{ detailTarget.reviewNote }}
        </a-descriptions-item>
        <a-descriptions-item label="创建 / 更新">
          {{ formatTime(detailTarget.createdAt) }} · {{ formatTime(detailTarget.updatedAt) }}
        </a-descriptions-item>
      </a-descriptions>

      <!-- 版本历史只读：changelog 由作者随包提交，后台不改它，改了作者下次提交就覆盖回去。 -->
      <h3 class="section-title">版本历史</h3>
      <a-timeline v-if="detailTarget.changelog?.length">
        <a-timeline-item v-for="entry in detailTarget.changelog" :key="entry.version">
          <div class="log-head">
            <span class="mono">{{ entry.version }}</span>
            <span v-if="entry.date" class="muted">{{ entry.date }}</span>
          </div>
          <div class="log-notes">{{ entry.notes }}</div>
        </a-timeline-item>
      </a-timeline>
      <a-empty v-else description="作者未提交版本记录" :image-style="{ height: '48px' }" />
    </template>
  </a-drawer>
</template>

<style scoped>
.filters {
  margin-bottom: 14px;
}

.note {
  font-size: 12px;
  max-width: 210px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.alert {
  margin-bottom: 12px;
}

.confirm {
  margin: 0 0 8px;
}

.confirm strong {
  font-weight: 500;
}

/* 名字这个 link 按钮要贴着单元格左边缘对齐，去掉 a-button 自带的内边距与行高。 */
.name-link {
  padding: 0;
  height: auto;
  line-height: 1.5;
  text-align: start;
  white-space: normal;
}

.badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.badges:empty {
  display: none;
}

.switch-hint {
  color: var(--text-faint);
  font-size: 12px;
  margin-inline-start: 8px;
}

.section-title {
  font-size: 14px;
  font-weight: 500;
  margin: 20px 0 12px;
}

.log-head {
  display: flex;
  gap: 8px;
  align-items: baseline;
}

.log-notes {
  color: var(--text-muted);
  font-size: 13px;
  white-space: pre-wrap;
}

/* entryUrl 是一整条 URL，不断行会把抽屉撑出横向滚动条。 */
.break {
  overflow-wrap: anywhere;
}

/* ---------- 手机端卡片 ---------- */

.card-code {
  font-weight: 400;
}

.card-status {
  margin-inline-end: 0;
}

/* 「无法发布」这类说明在手机上明写出来，触屏摸不到 tooltip。 */
.hint {
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.5;
}

@media (max-width: 767.98px) {
  .status-filter {
    width: 100%;
  }
}
</style>

