<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import { CheckOutlined, CloseOutlined, EyeOutlined, ReloadOutlined } from '@ant-design/icons-vue'
import DataCard from '../components/DataCard.vue'
import PageHeader from '../components/PageHeader.vue'
import UserAvatar from '../components/UserAvatar.vue'
import { fetchDeveloperApplications, reviewDeveloperApplication } from '../api'
import {
  CONTACT_TYPE_LABELS,
  DEVELOPER_APPLICATION_STATUS_LABELS,
  ROLE_LABELS,
  formatTime
} from '../format'
import { isMobile } from '../stores/responsive'
import type {
  DeveloperApplication,
  DeveloperApplicationContactType,
  DeveloperApplicationStatus,
  UserRole
} from '../types'

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'DeveloperApplications' })

type StatusFilter = 'all' | DeveloperApplicationStatus

const applications = ref<DeveloperApplication[]>([])
// 当前筛选下的申请列表。
const counts = ref<Record<DeveloperApplicationStatus, number>>({ pending: 0, approved: 0, rejected: 0 })
// 各状态的申请条数，用于筛选器上的计数。
const canReview = ref(false)
// 当前账号能否执行通过 / 驳回。只有查看权限时列表只读。
const loading = ref(false)
// 列表加载中。
const error = ref('')
// 页面级错误提示。
const statusFilter = ref<StatusFilter>('pending')
// 状态筛选。默认停在待审核：这是这个页面唯一需要每天来看的视图。
const busyId = ref<number | null>(null)
// 正在处理的申请 ID：只锁那一行的按钮。

const approveTarget = ref<DeveloperApplication | null>(null)
// 待确认通过的申请。
const rejectTarget = ref<DeveloperApplication | null>(null)
// 待驳回的申请。
const rejectReason = ref('')
// 驳回理由。
const detailTarget = ref<DeveloperApplication | null>(null)
// 详情抽屉里展示的申请。

const STATUS_TAG_COLORS: Record<DeveloperApplicationStatus, string> = {
  pending: 'gold',
  approved: 'green',
  rejected: 'red'
}
// 申请状态对应的标签颜色，与插件审核页保持同一套语义。

const STATUS_FILTERS: { key: StatusFilter; label: string }[] = [
  { key: 'pending', label: '待审核' },
  { key: 'approved', label: '已通过' },
  { key: 'rejected', label: '已驳回' },
  { key: 'all', label: '全部' }
]

const DESKTOP_COLUMNS = [
  { title: '申请人', key: 'applicant' },
  { title: '联系方式', key: 'contact', width: 190 },
  { title: '想做的插件', key: 'plan' },
  { title: '状态', key: 'status', width: 150 },
  { title: '提交时间', key: 'createdAt', width: 150 },
  { title: '操作', key: 'actions', width: 210 }
]
// 桌面端完整列定义。

/** 手机端只留一列，单元格里渲染一整张卡片。与用户管理页同样的处理。 */
const MOBILE_COLUMNS = [{ title: '', key: 'card' }]

const columns = computed(() => (isMobile.value ? MOBILE_COLUMNS : DESKTOP_COLUMNS))
// 当前视口使用的表格列。

/** 计划正文在列表里的截断展示，完整内容在详情抽屉里看。 */
function planSummary(plan: string): string {
  const text = plan.replace(/\s+/g, ' ').trim()
  // 压平换行后的正文。
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

/** 待审核的申请才能被处理，且当前账号要有审核权限。 */
function canHandle(application: DeveloperApplication): boolean {
  return canReview.value && application.status === 'pending'
}

/** 拉取申请列表。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const result = await fetchDeveloperApplications(statusFilter.value)
    applications.value = result.items
    counts.value = result.counts
    canReview.value = result.canReview
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '加载开发者申请失败'
  } finally {
    loading.value = false
  }
}

/** 切换状态筛选并重新拉取。列表在服务端按状态过滤，切换必然要重新请求。 */
async function selectStatus(next: StatusFilter): Promise<void> {
  if (next === statusFilter.value) return
  statusFilter.value = next
  await load()
}

/**
 * 提交一次审核结论。
 *
 * 处理完整表重拉而不是就地改那一行：当前筛选是「待审核」时，处理过的这条本就
 * 不该继续留在列表里，就地改状态会把它留在原位，看着像没生效。
 */
async function submitReview(
  application: DeveloperApplication,
  decision: 'approved' | 'rejected',
  note: string
): Promise<void> {
  busyId.value = application.id
  error.value = ''
  try {
    const result = await reviewDeveloperApplication(application.id, decision, note)
    message.success(
      decision === 'approved'
        ? (result.promoted
            ? `已通过，${application.username} 现在是插件开发者`
            : `已通过，${application.username} 原有角色已包含开发者权限`)
        : `已驳回 ${application.username} 的申请`
    )
    approveTarget.value = null
    rejectTarget.value = null
    rejectReason.value = ''
    await load()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '审核失败'
  } finally {
    busyId.value = null
  }
}

/** 通过：申请人角色由服务端一并提升为插件开发者。 */
async function handleApprove(): Promise<void> {
  const target = approveTarget.value
  // 待通过的申请。
  if (target) await submitReview(target, 'approved', '')
}

/** 驳回：必须带理由，申请人要靠它知道改什么再来。 */
async function handleReject(): Promise<void> {
  const target = rejectTarget.value
  // 待驳回的申请。
  if (!target) return
  const reason = rejectReason.value.trim()
  // 驳回理由。
  if (!reason) {
    message.warning('请填写驳回理由')
    return
  }
  await submitReview(target, 'rejected', reason)
}

onMounted(load)
</script>

<template>
  <PageHeader title="开发者申请" subtitle="通过后该账号即成为插件开发者，可登录后台上传并提交插件">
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
    v-if="!canReview && !loading"
    type="info"
    message="当前账号只有查看权限，无法通过或驳回申请"
    show-icon
    class="page-alert"
  />

  <div class="filters">
    <a-radio-group :value="statusFilter" button-style="solid" @change="selectStatus($event.target.value)">
      <a-radio-button v-for="item in STATUS_FILTERS" :key="item.key" :value="item.key">
        {{ item.label }}
        <span v-if="item.key !== 'all'" class="filter-count">{{ counts[item.key as DeveloperApplicationStatus] }}</span>
      </a-radio-button>
    </a-radio-group>
  </div>

  <a-table
    :columns="columns"
    :data-source="applications"
    :loading="loading"
    :pagination="false"
    row-key="id"
    :class="{ 'card-table': isMobile }"
  >
    <template #emptyText>
      <span class="empty">{{ statusFilter === 'pending' ? '没有待审核的申请' : '暂无申请记录' }}</span>
    </template>

    <template #bodyCell="{ column, record }">
      <template v-if="column.key === 'card'">
        <DataCard>
          <template #title>
            <div class="card-applicant">
              <UserAvatar :src="record.avatar" :name="record.nickname" :size="32" />
              <div>
                <div>{{ record.nickname }}</div>
                <div class="mono muted">{{ record.username }}</div>
              </div>
            </div>
          </template>
          <template #extra>
            <a-tag :color="STATUS_TAG_COLORS[record.status as DeveloperApplicationStatus]">
              {{ DEVELOPER_APPLICATION_STATUS_LABELS[record.status as DeveloperApplicationStatus] }}
            </a-tag>
          </template>
          <div class="field">
            <span class="field-key">联系方式</span>
            <span class="field-value mono">
              {{ CONTACT_TYPE_LABELS[record.contactType as DeveloperApplicationContactType] }} {{ record.contact }}
            </span>
          </div>
          <div class="field">
            <span class="field-key">当前角色</span>
            <span class="field-value">{{ ROLE_LABELS[record.userRole as UserRole] }}</span>
          </div>
          <div class="field">
            <span class="field-key">提交时间</span>
            <span class="field-value">{{ formatTime(record.createdAt) }}</span>
          </div>
          <div v-if="record.attempts > 1" class="field">
            <span class="field-key">提交次数</span>
            <span class="field-value">第 {{ record.attempts }} 次</span>
          </div>
          <div class="field">
            <span class="field-key">想做的插件</span>
            <span class="field-value">{{ planSummary(record.plan) }}</span>
          </div>
          <div v-if="record.reviewNote" class="field">
            <span class="field-key">审核意见</span>
            <span class="field-value">{{ record.reviewNote }}</span>
          </div>
          <template #actions>
            <a-button @click="detailTarget = record">
              <template #icon><EyeOutlined /></template>
              查看详情
            </a-button>
            <a-button
              v-if="canHandle(record)"
              type="primary"
              :loading="busyId === record.id"
              @click="approveTarget = record"
            >
              <template #icon><CheckOutlined /></template>
              通过
            </a-button>
            <a-button
              v-if="canHandle(record)"
              danger
              :disabled="busyId === record.id"
              @click="rejectTarget = record; rejectReason = ''"
            >
              <template #icon><CloseOutlined /></template>
              驳回
            </a-button>
          </template>
        </DataCard>
      </template>

      <template v-else-if="column.key === 'applicant'">
        <div class="applicant">
          <UserAvatar :src="record.avatar" :name="record.nickname" :size="32" />
          <div>
            <strong>{{ record.nickname }}</strong>
            <div class="mono muted">{{ record.username }}</div>
            <div class="muted note">{{ ROLE_LABELS[record.userRole as UserRole] }}</div>
          </div>
        </div>
      </template>

      <template v-else-if="column.key === 'contact'">
        <div>{{ CONTACT_TYPE_LABELS[record.contactType as DeveloperApplicationContactType] }}</div>
        <div class="mono">{{ record.contact }}</div>
      </template>

      <template v-else-if="column.key === 'plan'">
        <a-tooltip :title="record.plan">
          <span>{{ planSummary(record.plan) }}</span>
        </a-tooltip>
        <div v-if="record.attempts > 1" class="muted note">第 {{ record.attempts }} 次提交</div>
      </template>

      <template v-else-if="column.key === 'status'">
        <a-tag :color="STATUS_TAG_COLORS[record.status as DeveloperApplicationStatus]">
          {{ DEVELOPER_APPLICATION_STATUS_LABELS[record.status as DeveloperApplicationStatus] }}
        </a-tag>
        <div v-if="record.reviewedByName" class="muted note">{{ record.reviewedByName }} 处理</div>
      </template>

      <template v-else-if="column.key === 'createdAt'">
        <span class="muted">{{ formatTime(record.createdAt) }}</span>
      </template>

      <template v-else-if="column.key === 'actions'">
        <a-space :size="6" wrap>
          <a-button size="small" @click="detailTarget = record">
            <template #icon><EyeOutlined /></template>
            详情
          </a-button>
          <a-button
            v-if="canHandle(record)"
            type="primary"
            size="small"
            :loading="busyId === record.id"
            @click="approveTarget = record"
          >
            <template #icon><CheckOutlined /></template>
            通过
          </a-button>
          <a-button
            v-if="canHandle(record)"
            size="small"
            danger
            :disabled="busyId === record.id"
            @click="rejectTarget = record; rejectReason = ''"
          >
            <template #icon><CloseOutlined /></template>
            驳回
          </a-button>
        </a-space>
      </template>
    </template>
  </a-table>

  <a-modal
    :open="Boolean(approveTarget)"
    title="通过开发者申请"
    ok-text="确认通过"
    cancel-text="取消"
    :confirm-loading="Boolean(approveTarget && busyId === approveTarget.id)"
    @ok="handleApprove"
    @cancel="approveTarget = null"
  >
    <p>
      将把 <strong>{{ approveTarget?.username }}</strong> 设为插件开发者，
      该账号即可登录本后台上传插件包并提交审核。
    </p>
    <p v-if="approveTarget && approveTarget.userRole !== 'user'" class="muted">
      该账号当前是{{ ROLE_LABELS[(approveTarget.userRole || 'user') as UserRole] }}，
      本就包含开发者权限，通过后角色保持不变。
    </p>
  </a-modal>

  <a-modal
    :open="Boolean(rejectTarget)"
    title="驳回开发者申请"
    ok-text="确认驳回"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="Boolean(rejectTarget && busyId === rejectTarget.id)"
    @ok="handleReject"
    @cancel="rejectTarget = null; rejectReason = ''"
  >
    <p>驳回理由会展示给 <strong>{{ rejectTarget?.username }}</strong>，对方可据此修改后重新申请。</p>
    <a-textarea
      v-model:value="rejectReason"
      :rows="4"
      :maxlength="500"
      show-count
      placeholder="例如：插件说明过于笼统，请补充具体功能与使用场景"
    />
  </a-modal>

  <a-drawer
    :open="Boolean(detailTarget)"
    :title="detailTarget ? `${detailTarget.nickname} 的申请` : '申请详情'"
    :width="isMobile ? '100%' : 560"
    placement="right"
    @close="detailTarget = null"
  >
    <template v-if="detailTarget">
      <a-descriptions :column="1" size="small" bordered>
        <a-descriptions-item label="账号">
          <span class="mono">{{ detailTarget.username }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="邮箱">{{ detailTarget.email || '—' }}</a-descriptions-item>
        <a-descriptions-item label="当前角色">
          {{ ROLE_LABELS[detailTarget.userRole as UserRole] }}
        </a-descriptions-item>
        <a-descriptions-item :label="CONTACT_TYPE_LABELS[detailTarget.contactType]">
          <span class="mono">{{ detailTarget.contact }}</span>
        </a-descriptions-item>
        <a-descriptions-item label="状态">
          <a-tag :color="STATUS_TAG_COLORS[detailTarget.status]">
            {{ DEVELOPER_APPLICATION_STATUS_LABELS[detailTarget.status] }}
          </a-tag>
        </a-descriptions-item>
        <a-descriptions-item label="提交时间">{{ formatTime(detailTarget.createdAt) }}</a-descriptions-item>
        <a-descriptions-item label="提交次数">第 {{ detailTarget.attempts }} 次</a-descriptions-item>
        <a-descriptions-item v-if="detailTarget.reviewedByName" label="处理人">
          {{ detailTarget.reviewedByName }}
        </a-descriptions-item>
        <a-descriptions-item v-if="detailTarget.reviewedAt" label="处理时间">
          {{ formatTime(detailTarget.reviewedAt) }}
        </a-descriptions-item>
        <a-descriptions-item v-if="detailTarget.reviewNote" label="审核意见">
          {{ detailTarget.reviewNote }}
        </a-descriptions-item>
      </a-descriptions>

      <h4 class="detail-title">打算开发的插件</h4>
      <p class="detail-plan">{{ detailTarget.plan }}</p>

      <a-space v-if="canHandle(detailTarget)" class="detail-actions">
        <a-button type="primary" @click="approveTarget = detailTarget; detailTarget = null">
          <template #icon><CheckOutlined /></template>
          通过
        </a-button>
        <a-button danger @click="rejectTarget = detailTarget; rejectReason = ''; detailTarget = null">
          <template #icon><CloseOutlined /></template>
          驳回
        </a-button>
      </a-space>
    </template>
  </a-drawer>
</template>

<style scoped>
.page-alert {
  margin-bottom: 14px;
}

.filters {
  margin-bottom: 14px;
}

.filter-count {
  margin-left: 5px;
  opacity: 0.7;
  font-size: 12px;
}

.applicant,
.card-applicant {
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

.detail-plan {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-soft);
  white-space: pre-wrap;
  word-break: break-word;
}

.detail-actions {
  margin-top: 20px;
}
</style>
