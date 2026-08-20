<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import {
  CheckCircleOutlined,
  DeleteOutlined,
  EyeOutlined,
  ReloadOutlined,
  SendOutlined,
  StopOutlined,
  UndoOutlined
} from '@ant-design/icons-vue'
import DataCard from '../components/DataCard.vue'
import PageHeader from '../components/PageHeader.vue'
import UserAvatar from '../components/UserAvatar.vue'
import {
  deleteFeedback,
  fetchFeedbackDetail,
  fetchFeedbackList,
  replyFeedback,
  updateFeedbackStatus
} from '../api'
import {
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_TYPE_LABELS,
  ROLE_LABELS,
  formatTime
} from '../format'
import { isMobile } from '../stores/responsive'
import type { FeedbackDetail, FeedbackItem, FeedbackReply, FeedbackStatus, FeedbackType } from '../types'

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'Feedback' })

type StatusFilter = 'all' | FeedbackStatus
type TypeFilter = 'all' | FeedbackType
/** 回复时可顺带落到的状态。pending 不在其中：回复完还挂在待处理没有意义。 */
type ReplyStatus = Extract<FeedbackStatus, 'replied' | 'resolved' | 'closed'>

const PAGE = 20
// 每页条数。

const items = ref<FeedbackItem[]>([])
// 当前页的反馈列表。
const total = ref(0)
// 当前筛选下的总条数。
const counts = ref<Record<FeedbackStatus, number>>({ pending: 0, replied: 0, resolved: 0, closed: 0 })
// 各状态的总条数，不受筛选影响，用于筛选器上的角标。
const canReply = ref(false)
// 当前账号能否回复与改状态。
const canDelete = ref(false)
// 当前账号能否删除反馈。
const loading = ref(false)
// 列表加载中。
const error = ref('')
// 页面级错误提示。

const statusFilter = ref<StatusFilter>('pending')
// 状态筛选。默认停在待处理：这是这个页面每天真正要看的那一屏。
const typeFilter = ref<TypeFilter>('all')
// 类型筛选。
const keyword = ref('')
// 搜索词，服务端在标题、正文与提交人账号里找。
const unreadOnly = ref(false)
// 只看后台未读。
const offset = ref(0)
// 分页偏移量。

const detail = ref<FeedbackDetail | null>(null)
// 抽屉里展示的反馈详情。
const detailLoading = ref(false)
// 详情加载中。
const replyContent = ref('')
// 回复输入框内容。
const replyStatus = ref<ReplyStatus>('replied')
// 回复后要落到的状态。
const replying = ref(false)
// 回复提交中。
const statusBusy = ref(false)
// 状态变更提交中。
const deleteTarget = ref<FeedbackItem | FeedbackDetail | null>(null)
// 待确认删除的反馈。
const deleting = ref(false)
// 删除提交中。

const STATUS_TAG_COLORS: Record<FeedbackStatus, string> = {
  pending: 'gold',
  replied: 'blue',
  resolved: 'green',
  closed: 'default'
}
// 状态标签颜色，与开发者申请、插件审核共用一套语义。

const TYPE_TAG_COLORS: Record<FeedbackType, string> = {
  suggestion: 'geekblue',
  bug: 'volcano',
  experience: 'purple',
  other: 'default'
}
// 类型标签颜色。问题反馈用暖色，扫一眼就能从建议里挑出来。

const STATUS_FILTERS: { key: StatusFilter; label: string }[] = [
  { key: 'pending', label: '待处理' },
  { key: 'replied', label: '已回复' },
  { key: 'resolved', label: '已解决' },
  { key: 'closed', label: '已关闭' },
  { key: 'all', label: '全部' }
]

const TYPE_OPTIONS: { value: TypeFilter; label: string }[] = [
  { value: 'all', label: '全部类型' },
  { value: 'suggestion', label: FEEDBACK_TYPE_LABELS.suggestion },
  { value: 'bug', label: FEEDBACK_TYPE_LABELS.bug },
  { value: 'experience', label: FEEDBACK_TYPE_LABELS.experience },
  { value: 'other', label: FEEDBACK_TYPE_LABELS.other }
]

const REPLY_STATUS_OPTIONS: { value: ReplyStatus; label: string }[] = [
  { value: 'replied', label: '回复后：已回复' },
  { value: 'resolved', label: '回复后：已解决' },
  { value: 'closed', label: '回复后：已关闭' }
]

const DESKTOP_COLUMNS = [
  { title: '提交人', key: 'submitter', width: 190 },
  { title: '类型', key: 'type', width: 100 },
  { title: '标题', key: 'title' },
  { title: '状态', key: 'status', width: 130 },
  { title: '环境', key: 'environment', width: 140 },
  { title: '最后更新', key: 'updatedAt', width: 150 },
  { title: '操作', key: 'actions', width: 150 }
]
// 桌面端完整列定义。

/** 手机端只留一列，单元格里渲染一整张卡片。与用户管理页同样的处理。 */
const MOBILE_COLUMNS = [{ title: '', key: 'card' }]

const columns = computed(() => (isMobile.value ? MOBILE_COLUMNS : DESKTOP_COLUMNS))
// 当前视口使用的表格列。

/**
 * a-table 的分页配置。
 *
 * 服务端按 limit/offset 分页，这里把 offset 换算成页码交给 antd 渲染，
 * 翻页事件再换回 offset 重新拉数据——列表本身始终只持有当前页。
 */
const pagination = computed(() => ({
  current: Math.floor(offset.value / PAGE) + 1,
  pageSize: PAGE,
  total: total.value,
  showSizeChanger: false,
  simple: isMobile.value,
  showTotal: (value: number) => `共 ${value} 条`
}))

/**
 * 抽屉里的对话流。
 *
 * 首条是反馈正文本身——它存在主表而不在 feedback_replies 里，但对读的人来说
 * 就是这段对话的第一句话，拼进来才不会出现「回复在回答一段看不见的话」。
 */
const conversation = computed<FeedbackReply[]>(() => {
  const item = detail.value
  // 当前详情。
  if (!item) return []
  const origin: FeedbackReply = {
    id: 0,
    feedbackId: item.id,
    authorId: item.userId,
    authorName: item.nickname,
    authorAvatar: item.avatar,
    isStaff: false,
    content: item.content,
    attachments: item.attachments,
    createdAt: item.createdAt
  }
  // 由反馈正文伪造出的首条发言。
  return [origin, ...item.replies]
})

/** 终态的反馈不再接受追问，回复框上给出提示。 */
const isClosedTicket = computed(() => detail.value?.status === 'resolved' || detail.value?.status === 'closed')

/** 正文在列表里的截断展示，完整内容在抽屉里看。 */
function contentSummary(content: string): string {
  const text = content.replace(/\s+/g, ' ').trim()
  // 压平换行后的正文。
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

/** 环境信息拼成一行：版本在前，平台与架构跟在后面。 */
function environmentText(item: FeedbackItem): string {
  const target = [item.platform, item.arch].filter(Boolean).join('/')
  // 平台与架构。
  return [item.appVersion && `v${item.appVersion}`, target].filter(Boolean).join(' ') || '—'
}

/** 列表里那一列「最后更新」：有回复取最后回复时间，没有就取提交时间。 */
function lastActivityAt(item: FeedbackItem): string {
  return item.lastReplyAt || item.createdAt
}

/** 拉取列表。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const result = await fetchFeedbackList({
      status: statusFilter.value,
      type: typeFilter.value,
      keyword: keyword.value || undefined,
      unreadOnly: unreadOnly.value,
      limit: PAGE,
      offset: offset.value
    })
    items.value = result.items
    total.value = result.total
    counts.value = result.counts
    canReply.value = result.canReply
    canDelete.value = result.canDelete
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '加载意见反馈失败'
  } finally {
    loading.value = false
  }
}

/** 改筛选条件后回到第一页再拉，否则会停在一个新条件下不存在的页码上。 */
async function reload(): Promise<void> {
  offset.value = 0
  await load()
}

/** 切换状态筛选。列表在服务端按状态过滤，切换必然要重新请求。 */
async function selectStatus(next: StatusFilter): Promise<void> {
  if (next === statusFilter.value) return
  statusFilter.value = next
  await reload()
}

/** 翻页：antd 给页码，换算回 offset。 */
function handleTableChange(page: { current?: number }): void {
  offset.value = ((page.current || 1) - 1) * PAGE
  load()
}

/**
 * 打开详情抽屉。
 *
 * 服务端在这次请求里顺手清掉了后台未读位，所以这里把列表那一行的点也就地熄掉，
 * 不为了一个布尔值再整页重拉。
 */
async function openDetail(item: FeedbackItem): Promise<void> {
  detailLoading.value = true
  replyContent.value = ''
  replyStatus.value = 'replied'
  try {
    const result = await fetchFeedbackDetail(item.id)
    detail.value = result.item
    canReply.value = result.canReply
    canDelete.value = result.canDelete
    const row = items.value.find((current) => current.id === item.id)
    // 列表里对应的那一行。
    if (row) row.adminUnread = false
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '加载反馈详情失败')
  } finally {
    detailLoading.value = false
  }
}

/**
 * 提交一条回复。
 *
 * 回完整表重拉：当前筛选是「待处理」时这条本就不该继续留在列表里，
 * 就地改状态会把它留在原位，看着像没生效。
 */
async function submitReply(): Promise<void> {
  const item = detail.value
  // 当前详情。
  if (!item) return
  const content = replyContent.value.trim()
  // 回复正文。
  if (!content) {
    message.warning('请填写回复内容')
    return
  }
  replying.value = true
  try {
    const result = await replyFeedback(item.id, content, replyStatus.value)
    detail.value = result.item
    replyContent.value = ''
    message.success(`已回复并标记为${FEEDBACK_STATUS_LABELS[result.item.status]}`)
    await load()
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '回复失败')
  } finally {
    replying.value = false
  }
}

/** 只改状态，不产生对话内容。 */
async function changeStatus(status: FeedbackStatus): Promise<void> {
  const item = detail.value
  // 当前详情。
  if (!item) return
  statusBusy.value = true
  try {
    const result = await updateFeedbackStatus(item.id, status)
    detail.value = result.item
    message.success(`已标记为${FEEDBACK_STATUS_LABELS[status]}`)
    await load()
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '状态更新失败')
  } finally {
    statusBusy.value = false
  }
}

/** 删除一条反馈及其全部回复。 */
async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value
  // 待删除的反馈。
  if (!target) return
  deleting.value = true
  try {
    await deleteFeedback(target.id)
    message.success('反馈已删除')
    if (detail.value?.id === target.id) detail.value = null
    deleteTarget.value = null
    await load()
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '删除失败')
  } finally {
    deleting.value = false
  }
}

onMounted(load)
</script>

<template>
  <PageHeader title="意见反馈" subtitle="回复后提交人会在客户端看到未读提醒，并收到一封邮件通知">
    <template #actions>
      <a-tooltip title="刷新列表">
        <a-button :loading="loading" aria-label="刷新列表" @click="load">
          <template #icon><ReloadOutlined /></template>
        </a-button>
      </a-tooltip>
    </template>
  </PageHeader>

  <a-alert v-if="error" type="error" :message="error" show-icon closable class="page-alert" @close="error = ''" />

  <a-alert
    v-if="!canReply && !loading"
    type="info"
    message="当前账号只有查看权限，无法回复反馈或变更状态"
    show-icon
    class="page-alert"
  />

  <div class="filters">
    <a-radio-group :value="statusFilter" button-style="solid" @change="selectStatus($event.target.value)">
      <a-radio-button v-for="option in STATUS_FILTERS" :key="option.key" :value="option.key">
        {{ option.label }}
        <span v-if="option.key !== 'all'" class="filter-count">{{ counts[option.key as FeedbackStatus] }}</span>
      </a-radio-button>
    </a-radio-group>

    <a-select v-model:value="typeFilter" :options="TYPE_OPTIONS" style="width: 130px" @change="reload" />

    <a-input-search
      v-model:value="keyword"
      placeholder="搜标题、正文或提交人"
      allow-clear
      :style="isMobile ? 'width: 100%' : 'width: 240px'"
      @search="reload"
    />

    <a-checkbox v-model:checked="unreadOnly" @change="reload">只看未读</a-checkbox>
  </div>

  <a-table
    :columns="columns"
    :data-source="items"
    :loading="loading"
    :pagination="pagination"
    row-key="id"
    :class="{ 'card-table': isMobile }"
    @change="handleTableChange"
  >
    <template #emptyText>
      <span class="empty">{{ statusFilter === 'pending' ? '没有待处理的反馈' : '暂无反馈记录' }}</span>
    </template>

    <template #bodyCell="{ column, record }">
      <template v-if="column.key === 'card'">
        <DataCard>
          <template #title>
            <div class="submitter">
              <UserAvatar :src="record.avatar" :name="record.nickname" :size="32" />
              <div>
                <div>{{ record.nickname }}</div>
                <div class="mono muted">{{ record.username }}</div>
              </div>
            </div>
          </template>
          <template #extra>
            <a-badge :dot="record.adminUnread">
              <a-tag :color="STATUS_TAG_COLORS[record.status as FeedbackStatus]">
                {{ FEEDBACK_STATUS_LABELS[record.status as FeedbackStatus] }}
              </a-tag>
            </a-badge>
          </template>
          <div class="field">
            <span class="field-key">类型</span>
            <span class="field-value">
              <a-tag :color="TYPE_TAG_COLORS[record.type as FeedbackType]">
                {{ FEEDBACK_TYPE_LABELS[record.type as FeedbackType] }}
              </a-tag>
            </span>
          </div>
          <div class="field">
            <span class="field-key">标题</span>
            <span class="field-value">{{ record.title }}</span>
          </div>
          <div class="field">
            <span class="field-key">正文</span>
            <span class="field-value">{{ contentSummary(record.content) }}</span>
          </div>
          <div class="field">
            <span class="field-key">环境</span>
            <span class="field-value mono">{{ environmentText(record) }}</span>
          </div>
          <div class="field">
            <span class="field-key">最后更新</span>
            <span class="field-value">{{ formatTime(lastActivityAt(record)) }}</span>
          </div>
          <template #actions>
            <a-button :loading="detailLoading" @click="openDetail(record)">
              <template #icon><EyeOutlined /></template>
              查看对话
            </a-button>
            <a-button v-if="canDelete" danger @click="deleteTarget = record">
              <template #icon><DeleteOutlined /></template>
              删除
            </a-button>
          </template>
        </DataCard>
      </template>

      <template v-else-if="column.key === 'submitter'">
        <div class="submitter">
          <UserAvatar :src="record.avatar" :name="record.nickname" :size="32" />
          <div>
            <strong>{{ record.nickname }}</strong>
            <div class="mono muted">{{ record.username }}</div>
          </div>
        </div>
      </template>

      <template v-else-if="column.key === 'type'">
        <a-tag :color="TYPE_TAG_COLORS[record.type as FeedbackType]">
          {{ FEEDBACK_TYPE_LABELS[record.type as FeedbackType] }}
        </a-tag>
      </template>

      <template v-else-if="column.key === 'title'">
        <a-badge :dot="record.adminUnread" :offset="[4, 2]">
          <strong>{{ record.title }}</strong>
        </a-badge>
        <div class="muted note">{{ contentSummary(record.content) }}</div>
      </template>

      <template v-else-if="column.key === 'status'">
        <a-tag :color="STATUS_TAG_COLORS[record.status as FeedbackStatus]">
          {{ FEEDBACK_STATUS_LABELS[record.status as FeedbackStatus] }}
        </a-tag>
        <div v-if="record.replyCount" class="muted note">{{ record.replyCount }} 条对话</div>
      </template>

      <template v-else-if="column.key === 'environment'">
        <span class="mono muted">{{ environmentText(record) }}</span>
      </template>

      <template v-else-if="column.key === 'updatedAt'">
        <span class="muted">{{ formatTime(lastActivityAt(record)) }}</span>
      </template>

      <template v-else-if="column.key === 'actions'">
        <a-space :size="6" wrap>
          <a-button size="small" :loading="detailLoading" @click="openDetail(record)">
            <template #icon><EyeOutlined /></template>
            对话
          </a-button>
          <a-button v-if="canDelete" size="small" danger @click="deleteTarget = record">
            <template #icon><DeleteOutlined /></template>
            删除
          </a-button>
        </a-space>
      </template>
    </template>
  </a-table>

  <a-modal
    :open="Boolean(deleteTarget)"
    title="删除这条反馈"
    ok-text="确认删除"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="deleting"
    @ok="confirmDelete"
    @cancel="deleteTarget = null"
  >
    <p>
      将删除 <strong>{{ deleteTarget?.username }}</strong> 的反馈
      「{{ deleteTarget?.title }}」及其 {{ deleteTarget?.replyCount || 0 }} 条对话记录，删除后无法恢复。
    </p>
    <p class="muted">用来清理垃圾或重复内容；正常反馈建议标记为已解决 / 已关闭，保留记录便于回溯。</p>
  </a-modal>

  <a-drawer
    :open="Boolean(detail)"
    :title="detail ? detail.title : '反馈详情'"
    :width="isMobile ? '100%' : 640"
    placement="right"
    @close="detail = null"
  >
    <template v-if="detail">
      <a-descriptions :column="1" size="small" bordered>
        <a-descriptions-item label="提交人">
          {{ detail.nickname }}
          <span class="mono muted">（{{ detail.username }}）</span>
        </a-descriptions-item>
        <a-descriptions-item label="角色">{{ ROLE_LABELS[detail.userRole] }}</a-descriptions-item>
        <a-descriptions-item label="联系邮箱">
          <!--
            提交表单里没有「联系方式」这一栏，官方一律用账号邮箱联系，所以这里既是注册邮箱
            也是唯一的站外通道。空值要写明后果：没邮箱的人收不到回复邮件，只会在客户端里
            看到红点，回复的措辞得按「他可能几天后才看到」来写。
          -->
          <span v-if="detail.email" class="mono">{{ detail.email }}</span>
          <span v-else class="muted">未填写，回复只能在客户端内送达</span>
        </a-descriptions-item>
        <a-descriptions-item label="类型">
          <a-tag :color="TYPE_TAG_COLORS[detail.type]">{{ FEEDBACK_TYPE_LABELS[detail.type] }}</a-tag>
        </a-descriptions-item>
        <a-descriptions-item label="状态">
          <a-tag :color="STATUS_TAG_COLORS[detail.status]">{{ FEEDBACK_STATUS_LABELS[detail.status] }}</a-tag>
        </a-descriptions-item>
        <a-descriptions-item label="客户端环境">
          <span class="mono">{{ environmentText(detail) }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="提交时间">{{ formatTime(detail.createdAt) }}</a-descriptions-item>
      </a-descriptions>

      <h4 class="detail-title">对话记录</h4>
      <div class="conversation">
        <div
          v-for="(entry, index) in conversation"
          :key="`${entry.isStaff ? 'staff' : 'user'}-${entry.id}-${index}`"
          class="bubble-row"
          :class="{ staff: entry.isStaff }"
        >
          <div class="bubble">
            <div class="bubble-head">
              <span class="bubble-author">{{ entry.isStaff ? '官方团队' : entry.authorName }}</span>
              <span class="bubble-time">{{ formatTime(entry.createdAt) }}</span>
            </div>
            <p class="bubble-text">{{ entry.content }}</p>
            <a-image-preview-group v-if="entry.attachments.length">
              <div class="bubble-shots">
                <a-image v-for="url in entry.attachments" :key="url" :src="url" :width="72" :height="72" />
              </div>
            </a-image-preview-group>
          </div>
        </div>
      </div>

      <template v-if="canReply">
        <h4 class="detail-title">回复</h4>
        <a-alert
          v-if="isClosedTicket"
          type="info"
          :message="`这条反馈已${FEEDBACK_STATUS_LABELS[detail.status]}，提交人无法继续追问；如需重开请先点下方「重新打开」`"
          show-icon
          class="page-alert"
        />
        <a-textarea
          v-model:value="replyContent"
          :rows="4"
          :maxlength="1000"
          show-count
          placeholder="回复内容会展示在提交人的客户端里，并触发一封邮件通知"
        />
        <div class="reply-actions">
          <a-select v-model:value="replyStatus" :options="REPLY_STATUS_OPTIONS" style="width: 170px" />
          <a-button type="primary" :loading="replying" @click="submitReply">
            <template #icon><SendOutlined /></template>
            发送回复
          </a-button>
        </div>

        <a-space class="detail-actions" wrap>
          <a-button
            v-if="detail.status !== 'resolved'"
            :loading="statusBusy"
            @click="changeStatus('resolved')"
          >
            <template #icon><CheckCircleOutlined /></template>
            标记已解决
          </a-button>
          <a-button v-if="detail.status !== 'closed'" :loading="statusBusy" @click="changeStatus('closed')">
            <template #icon><StopOutlined /></template>
            关闭
          </a-button>
          <a-button v-if="isClosedTicket" :loading="statusBusy" @click="changeStatus('pending')">
            <template #icon><UndoOutlined /></template>
            重新打开
          </a-button>
          <a-button v-if="canDelete" danger @click="deleteTarget = detail">
            <template #icon><DeleteOutlined /></template>
            删除
          </a-button>
        </a-space>
      </template>
    </template>
  </a-drawer>
</template>

<style scoped>
.page-alert {
  margin-bottom: 14px;
}

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.filter-count {
  margin-left: 5px;
  opacity: 0.7;
  font-size: 12px;
}

.submitter {
  display: flex;
  align-items: center;
  gap: 10px;
}

.note {
  margin-top: 2px;
  font-size: 12px;
}

.detail-title {
  margin: 20px 0 8px;
}

/* 对话流：用户靠左、官方靠右，和聊天窗口一致的读法。 */
.conversation {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bubble-row {
  display: flex;
  justify-content: flex-start;
}

.bubble-row.staff {
  justify-content: flex-end;
}

.bubble {
  max-width: 82%;
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-soft);
}

.bubble-row.staff .bubble {
  border-color: transparent;
  background: var(--accent-soft);
}

.bubble-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 4px;
}

.bubble-author {
  font-weight: 600;
  font-size: 13px;
}

.bubble-time {
  color: var(--text-faint);
  font-size: 12px;
}

.bubble-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.bubble-shots {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.bubble-shots :deep(.ant-image-img) {
  border-radius: var(--radius-sm);
  object-fit: cover;
}

.reply-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}

.detail-actions {
  margin-top: 20px;
}
</style>
