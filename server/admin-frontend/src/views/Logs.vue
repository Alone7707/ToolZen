<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import DataCard from '../components/DataCard.vue'
import IpAddressCell from '../components/IpAddressCell.vue'
import PageHeader from '../components/PageHeader.vue'
import { clearLogs, fetchClientLogReport, fetchClientLogReports, fetchLoginLogs, fetchLogs } from '../api'
import { formatTime, loginStatusLabel, logTypeLabel } from '../format'
import { hasAdminPermission } from '../session'
import { isMobile } from '../stores/responsive'
import type { ClientLogReportDetail, ClientLogReportSummary, LoginLog, OperationLog } from '../types'

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'Logs' })

/** 当前页签。三个 tab 各有独立的筛选与分页状态，切回来时保持原样。 */
const activeTab = ref<'operation' | 'login' | 'client'>('operation')

const items = ref<OperationLog[]>([])
const allTypes = ref<string[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')

const keyword = ref('')
const typeFilter = ref('')

const PAGE = 50
const offset = ref(0)

/** 清空确认弹窗：null=未打开，非null=正在确认清空的范围。 */
const clearConfirm = ref<{ userId?: number; label: string } | null>(null)
const clearing = ref(false)

const canClearLogs = computed(() => hasAdminPermission('logs.clear'))
// 是否可以清理操作日志。

// ---------- 登录日志 ----------

const loginItems = ref<LoginLog[]>([])
const loginTotal = ref(0)
const loginLoading = ref(false)
const loginError = ref('')
/** 最近 24 小时的登录失败次数，由服务端统计，用来在页头挂一条安全提示。 */
const recentFailures = ref(0)
const loginKeyword = ref('')
/** 成败筛选：'' 全部，'1' 只看成功，'0' 只看失败。'0' 是有效值，不能用真值判断挤掉。 */
const loginStatusFilter = ref<'' | '0' | '1'>('')
const loginOffset = ref(0)
/** 已加载过登录日志：这一 tab 懒加载，切过去才发第一次请求。 */
const loginLoaded = ref(false)

// ---------- 客户端日志上报 ----------

const clientItems = ref<ClientLogReportSummary[]>([])
// 当前页的客户端日志上报。
const clientTotal = ref(0)
// 当前筛选下的客户端日志上报总数。
const clientLoading = ref(false)
// 客户端日志列表加载状态。
const clientError = ref('')
// 客户端日志页面错误提示。
const clientKeyword = ref('')
// 客户端日志搜索关键词。
const clientOffset = ref(0)
// 客户端日志分页偏移量。
const clientLoaded = ref(false)
// 客户端日志页签是否已经完成首次加载。
const clientDetail = ref<ClientLogReportDetail | null>(null)
// 当前打开的客户端日志上报详情。
const clientDetailLoading = ref(false)
// 客户端日志详情加载状态。

const DESKTOP_COLUMNS = [
  { title: 'ID', key: 'id', dataIndex: 'id', width: 80 },
  { title: '用户', key: 'user', dataIndex: 'username', width: 140 },
  { title: '类型', key: 'type', dataIndex: 'type', width: 110 },
  { title: '目标', key: 'target', dataIndex: 'target', width: 220 },
  { title: '详情', key: 'detail', dataIndex: 'detail', width: 320 },
  { title: 'IP', key: 'ip', dataIndex: 'ip', width: 130 },
  { title: '时间', key: 'createdAt', dataIndex: 'createdAt', width: 150 }
]

const LOGIN_DESKTOP_COLUMNS = [
  { title: 'ID', key: 'id', dataIndex: 'id', width: 80 },
  { title: '用户名', key: 'username', dataIndex: 'username', width: 160 },
  { title: '结果', key: 'status', dataIndex: 'status', width: 90 },
  { title: '原因', key: 'reason', dataIndex: 'reason', width: 160 },
  { title: 'IP', key: 'ip', dataIndex: 'ip', width: 130 },
  { title: '客户端', key: 'userAgent', dataIndex: 'userAgent' },
  { title: '时间', key: 'createdAt', dataIndex: 'createdAt', width: 150 }
]

const CLIENT_DESKTOP_COLUMNS = [
  { title: 'ID', key: 'id', dataIndex: 'id', width: 80 },
  { title: '用户', key: 'username', dataIndex: 'username', width: 160 },
  { title: '客户端', key: 'environment', width: 190 },
  { title: '日志数', key: 'logCount', dataIndex: 'logCount', width: 90 },
  { title: 'IP', key: 'ip', dataIndex: 'ip', width: 130 },
  { title: '时间', key: 'createdAt', dataIndex: 'createdAt', width: 150 },
  { title: '操作', key: 'actions', width: 90 }
]

/**
 * 手机端只留一列，单元格里渲染一整张卡片。
 *
 * 用同一个 a-table 而不是另起一条渲染路径：pagination / loading / emptyText / rowKey
 * 全部沿用，不必为手机端再实现一遍空态与分页。
 */
const MOBILE_COLUMNS = [{ title: '', key: 'card' }]

const columns = computed(() => (isMobile.value ? MOBILE_COLUMNS : DESKTOP_COLUMNS))
const loginColumns = computed(() => (isMobile.value ? MOBILE_COLUMNS : LOGIN_DESKTOP_COLUMNS))
const clientColumns = computed(() => (isMobile.value ? MOBILE_COLUMNS : CLIENT_DESKTOP_COLUMNS))

/**
 * a-table 的分页配置。
 *
 * 服务端按 limit/offset 分页，这里把 offset 换算成页码交给 antd 渲染，
 * 翻页事件再换回 offset 重新拉数据——列表本身始终只持有当前页。
 *
 * 手机端切简洁模式：50 条一页，页数一多默认分页器的页码按钮在 390px 下会溢出。
 * simple 模式只有「上一页 / 输入框 / 下一页」，它本身不显示 showTotal。
 */
function buildPagination(currentOffset: number, count: number) {
  return {
    current: Math.floor(currentOffset / PAGE) + 1,
    pageSize: PAGE,
    total: count,
    showSizeChanger: false,
    simple: isMobile.value,
    showTotal: (value: number) => `共 ${value} 条`
  }
}

const pagination = computed(() => buildPagination(offset.value, total.value))
const loginPagination = computed(() => buildPagination(loginOffset.value, loginTotal.value))
const clientPagination = computed(() => buildPagination(clientOffset.value, clientTotal.value))

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const res = await fetchLogs({
      keyword: keyword.value || undefined,
      type: typeFilter.value || undefined,
      limit: PAGE,
      offset: offset.value
    })
    items.value = res.items
    allTypes.value = res.types
    total.value = res.total
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '加载日志失败'
  } finally {
    loading.value = false
  }
}

async function loadLoginLogs(): Promise<void> {
  loginLoading.value = true
  loginError.value = ''
  try {
    const res = await fetchLoginLogs({
      keyword: loginKeyword.value || undefined,
      status: loginStatusFilter.value || undefined,
      limit: PAGE,
      offset: loginOffset.value
    })
    loginItems.value = res.items
    loginTotal.value = res.total
    recentFailures.value = res.recentFailures
    loginLoaded.value = true
  } catch (caught) {
    loginError.value = caught instanceof Error ? caught.message : '加载登录日志失败'
  } finally {
    loginLoading.value = false
  }
}

/** 加载客户端日志上报列表。 */
async function loadClientReports(): Promise<void> {
  clientLoading.value = true
  clientError.value = ''
  try {
    const res = await fetchClientLogReports({
      keyword: clientKeyword.value || undefined,
      limit: PAGE,
      offset: clientOffset.value
    })
    clientItems.value = res.items
    clientTotal.value = res.total
    clientLoaded.value = true
  } catch (caught) {
    clientError.value = caught instanceof Error ? caught.message : '加载客户端日志失败'
  } finally {
    clientLoading.value = false
  }
}

/** 打开客户端日志上报详情抽屉并读取完整日志内容。 */
async function openClientReport(record: ClientLogReportSummary): Promise<void> {
  clientDetail.value = { ...record, logs: [] }
  clientDetailLoading.value = true
  try {
    clientDetail.value = await fetchClientLogReport(record.id)
  } catch (caught) {
    clientError.value = caught instanceof Error ? caught.message : '加载客户端日志详情失败'
  } finally {
    clientDetailLoading.value = false
  }
}

// 登录日志懒加载：只在第一次切到那个 tab 时拉一次，之后靠刷新按钮。
// 页面本身 keepAlive: true，切走再回来不会重新 onMounted，这个标记因此能一直有效。
watch(activeTab, (tab) => {
  if (tab === 'login' && !loginLoaded.value) loadLoginLogs()
  if (tab === 'client' && !clientLoaded.value) loadClientReports()
})

/** 翻页：antd 给页码，换算回 offset。 */
function handleTableChange(page: { current?: number }): void {
  offset.value = ((page.current || 1) - 1) * PAGE
  load()
}

function handleLoginTableChange(page: { current?: number }): void {
  loginOffset.value = ((page.current || 1) - 1) * PAGE
  loadLoginLogs()
}

/** 客户端日志翻页：将页码转换为服务端偏移量。 */
function handleClientTableChange(page: { current?: number }): void {
  clientOffset.value = ((page.current || 1) - 1) * PAGE
  loadClientReports()
}

/** 搜索时回到第一页。 */
function onSearch(): void {
  offset.value = 0
  load()
}

function onLoginSearch(): void {
  loginOffset.value = 0
  loadLoginLogs()
}

/** 客户端日志搜索时回到第一页。 */
function onClientSearch(): void {
  clientOffset.value = 0
  loadClientReports()
}

/** 刷新按钮：只刷当前这一个 tab，另一个 tab 的筛选态与页码不受影响。 */
function refreshActive(): void {
  if (activeTab.value === 'login') loadLoginLogs()
  else if (activeTab.value === 'client') loadClientReports()
  else load()
}

/** 执行清空。 */
async function doClear(): Promise<void> {
  const params = clearConfirm.value
  if (!params) return
  clearing.value = true
  error.value = ''
  try {
    const res = await clearLogs(params.userId)
    message.success(`已清空 ${res.removed} 条操作日志${params.userId ? `（用户 ${params.userId}）` : ''}`)
    clearConfirm.value = null
    offset.value = 0
    await load()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '清空失败'
  } finally {
    clearing.value = false
  }
}

onMounted(load)
</script>

<template>
  <PageHeader title="审计日志" subtitle="操作流水、登录记录与客户端日志上报，仅供审计追溯">
    <template #actions>
      <a-button :loading="loading || loginLoading || clientLoading" @click="refreshActive">刷新</a-button>
      <!-- 清空只对操作日志开放：登录日志是安全证据，没有「一键抹掉」的入口，
           要控制体量走系统设置里的保留天数，让它按时间自然滚动。 -->
      <a-button
        v-if="canClearLogs && activeTab === 'operation'"
        danger
        :disabled="!total"
        @click="clearConfirm = { label: '清空全站操作日志' }"
      >
        清空全部
      </a-button>
    </template>
  </PageHeader>

  <a-tabs v-model:active-key="activeTab" class="tabs">
    <a-tab-pane key="operation" tab="操作日志">
      <!-- 用普通 div 而不是 a-space（与 Users.vue 的工具栏一致）：a-space 带 wrap 时会往根节点
           写内联 margin-bottom: -10px，内联样式压过 .toolbar 的 margin-bottom，表格会顶上来盖住工具栏。 -->
      <div class="toolbar">
        <a-input-search
          v-model:value="keyword"
          class="search"
          placeholder="搜索用户名 / 操作目标 / 详情"
          allow-clear
          @search="onSearch"
        />
        <a-select v-model:value="typeFilter" class="type-select" @change="onSearch">
          <a-select-option value="">全部类型</a-select-option>
          <a-select-option v-for="type in allTypes" :key="type" :value="type">{{ logTypeLabel(type) }}</a-select-option>
        </a-select>
      </div>

      <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />

      <a-table
        :columns="columns"
        :data-source="items"
        :loading="loading"
        :pagination="pagination"
        row-key="id"
        size="middle"
        :show-header="!isMobile"
        :scroll="isMobile ? undefined : { x: 'max-content' }"
        :class="{ 'card-table': isMobile }"
        @change="handleTableChange"
      >
        <template #emptyText>
          <span class="empty">暂无操作日志</span>
        </template>

        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'card'">
            <DataCard>
              <template #title>
                <a-tag class="card-type">{{ logTypeLabel(record.type) }}</a-tag>
                <span class="card-user">{{ record.username || `uid ${record.userId}` }}</span>
              </template>
              <template #extra>
                <span class="muted card-time">{{ formatTime(record.createdAt) }}</span>
              </template>

              <div class="field">
                <span class="field-key">目标</span>
                <img v-if="record.type === 'avatar' && record.target" :src="record.target" alt="头像" class="avatar-target" />
                <span v-else class="field-value">{{ record.target || '—' }}</span>
              </div>
              <!-- 详情在手机上完整换行显示：桌面端靠 tooltip 看全文，触屏没有 hover。 -->
              <div class="field">
                <span class="field-key">详情</span>
                <span class="field-value">{{ record.detail || '—' }}</span>
              </div>
              <div class="field">
                <span class="field-key">IP</span>
                <IpAddressCell class="field-value" :value="record.ip" />
              </div>
            </DataCard>
          </template>

          <template v-else-if="column.key === 'id'">
            <span class="mono">{{ record.id }}</span>
          </template>

          <template v-else-if="column.key === 'user'">
            {{ record.username || `uid ${record.userId}` }}
          </template>

          <template v-else-if="column.key === 'type'">
            <a-tag>{{ logTypeLabel(record.type) }}</a-tag>
          </template>

          <template v-else-if="column.key === 'target'">
            <img v-if="record.type === 'avatar' && record.target" :src="record.target" alt="头像" class="avatar-target" />
            <span v-else class="muted">{{ record.target || '—' }}</span>
          </template>

          <template v-else-if="column.key === 'detail'">
            <a-tooltip :title="record.detail">
              <div class="detail-cell">{{ record.detail || '—' }}</div>
            </a-tooltip>
          </template>

          <template v-else-if="column.key === 'ip'">
            <IpAddressCell class="muted" :value="record.ip" />
          </template>

          <template v-else-if="column.key === 'createdAt'">
            <span class="muted">{{ formatTime(record.createdAt) }}</span>
          </template>
        </template>
      </a-table>
    </a-tab-pane>

    <a-tab-pane key="login" tab="登录日志">
      <a-alert
        v-if="recentFailures > 0"
        type="warning"
        show-icon
        class="alert"
        :message="`最近 24 小时有 ${recentFailures} 次登录失败`"
        description="连续失败集中在同一个 IP 或同一个用户名上，通常意味着有人在试密码。"
      />

      <div class="toolbar">
        <a-input-search
          v-model:value="loginKeyword"
          class="search"
          placeholder="搜索用户名 / 失败原因 / IP"
          allow-clear
          @search="onLoginSearch"
        />
        <a-select v-model:value="loginStatusFilter" class="type-select" @change="onLoginSearch">
          <a-select-option value="">全部结果</a-select-option>
          <a-select-option value="1">仅成功</a-select-option>
          <a-select-option value="0">仅失败</a-select-option>
        </a-select>
      </div>

      <a-alert
        v-if="loginError"
        type="error"
        :message="loginError"
        show-icon
        closable
        class="alert"
        @close="loginError = ''"
      />

      <a-table
        :columns="loginColumns"
        :data-source="loginItems"
        :loading="loginLoading"
        :pagination="loginPagination"
        row-key="id"
        size="middle"
        :show-header="!isMobile"
        :scroll="isMobile ? undefined : { x: 'max-content' }"
        :class="{ 'card-table': isMobile }"
        @change="handleLoginTableChange"
      >
        <template #emptyText>
          <span class="empty">暂无登录记录</span>
        </template>

        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'card'">
            <DataCard>
              <template #title>
                <a-tag :color="record.status === 1 ? 'green' : 'red'" class="card-type">
                  {{ loginStatusLabel(record.status) }}
                </a-tag>
                <span class="card-user">{{ record.username || '—' }}</span>
              </template>
              <template #extra>
                <span class="muted card-time">{{ formatTime(record.createdAt) }}</span>
              </template>

              <div v-if="record.status !== 1" class="field">
                <span class="field-key">原因</span>
                <span class="field-value">{{ record.reason || '—' }}</span>
              </div>
              <div class="field">
                <span class="field-key">IP</span>
                <IpAddressCell class="field-value" :value="record.ip" />
              </div>
              <div class="field">
                <span class="field-key">客户端</span>
                <span class="field-value">{{ record.userAgent || '—' }}</span>
              </div>
            </DataCard>
          </template>

          <template v-else-if="column.key === 'id'">
            <span class="mono">{{ record.id }}</span>
          </template>

          <template v-else-if="column.key === 'username'">
            <!-- 失败记录里这个名字可能压根不存在于用户表，原样显示才看得出对方在试哪些名字。 -->
            {{ record.username || '—' }}
          </template>

          <template v-else-if="column.key === 'status'">
            <a-tag :color="record.status === 1 ? 'green' : 'red'">{{ loginStatusLabel(record.status) }}</a-tag>
          </template>

          <template v-else-if="column.key === 'reason'">
            <span class="muted">{{ record.reason || '—' }}</span>
          </template>

          <template v-else-if="column.key === 'ip'">
            <IpAddressCell class="muted" :value="record.ip" />
          </template>

          <template v-else-if="column.key === 'userAgent'">
            <a-tooltip :title="record.userAgent">
              <div class="detail-cell">{{ record.userAgent || '—' }}</div>
            </a-tooltip>
          </template>

          <template v-else-if="column.key === 'createdAt'">
            <span class="muted">{{ formatTime(record.createdAt) }}</span>
          </template>
        </template>
      </a-table>
    </a-tab-pane>

    <a-tab-pane key="client" tab="客户端日志">
      <div class="toolbar">
        <a-input-search
          v-model:value="clientKeyword"
          class="search"
          placeholder="搜索用户名 / 版本 / 日志内容"
          allow-clear
          @search="onClientSearch"
        />
      </div>

      <a-alert
        v-if="clientError"
        type="error"
        :message="clientError"
        show-icon
        closable
        class="alert"
        @close="clientError = ''"
      />

      <a-table
        :columns="clientColumns"
        :data-source="clientItems"
        :loading="clientLoading"
        :pagination="clientPagination"
        row-key="id"
        size="middle"
        :show-header="!isMobile"
        :scroll="isMobile ? undefined : { x: 'max-content' }"
        :class="{ 'card-table': isMobile }"
        @change="handleClientTableChange"
      >
        <template #emptyText>
          <span class="empty">暂无客户端日志上报</span>
        </template>

        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'card'">
            <DataCard>
              <template #title>
                <a-tag color="blue" class="card-type">上报 #{{ record.id }}</a-tag>
                <span class="card-user">{{ record.username || '匿名用户' }}</span>
              </template>
              <template #extra>
                <span class="muted card-time">{{ formatTime(record.createdAt) }}</span>
              </template>

              <div class="field">
                <span class="field-key">客户端</span>
                <span class="field-value">{{ record.appVersion || '—' }} · {{ record.platform || '—' }} · {{ record.arch || '—' }}</span>
              </div>
              <div class="field">
                <span class="field-key">日志数</span>
                <span class="field-value">{{ record.logCount }}</span>
              </div>
              <div class="field">
                <span class="field-key">IP</span>
                <IpAddressCell class="field-value" :value="record.ip" />
              </div>
              <div class="card-actions">
                <a-button type="link" size="small" @click="openClientReport(record)">查看详情</a-button>
              </div>
            </DataCard>
          </template>

          <template v-else-if="column.key === 'id'">
            <span class="mono">{{ record.id }}</span>
          </template>

          <template v-else-if="column.key === 'username'">
            {{ record.username || '匿名用户' }}
          </template>

          <template v-else-if="column.key === 'environment'">
            <span class="muted">{{ record.appVersion || '—' }} · {{ record.platform || '—' }} · {{ record.arch || '—' }}</span>
          </template>

          <template v-else-if="column.key === 'logCount'">
            <span class="mono">{{ record.logCount }}</span>
          </template>

          <template v-else-if="column.key === 'ip'">
            <IpAddressCell class="muted" :value="record.ip" />
          </template>

          <template v-else-if="column.key === 'createdAt'">
            <span class="muted">{{ formatTime(record.createdAt) }}</span>
          </template>

          <template v-else-if="column.key === 'actions'">
            <a-button type="link" size="small" @click="openClientReport(record)">详情</a-button>
          </template>
        </template>
      </a-table>
    </a-tab-pane>
  </a-tabs>

  <a-modal
    :open="Boolean(clearConfirm)"
    title="清空操作日志"
    ok-text="确认清空"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="clearing"
    @ok="doClear"
    @cancel="clearConfirm = null"
  >
    <p class="confirm">确认<strong>{{ clearConfirm?.label }}</strong>？此操作不可撤销。</p>
  </a-modal>

  <a-drawer
    :open="Boolean(clientDetail)"
    :title="clientDetail ? `客户端日志上报 #${clientDetail.id}` : '客户端日志详情'"
    :width="isMobile ? '100%' : 720"
    placement="right"
    @close="clientDetail = null"
  >
    <a-spin :spinning="clientDetailLoading">
      <template v-if="clientDetail">
        <a-descriptions :column="1" size="small" bordered>
          <a-descriptions-item label="用户">{{ clientDetail.username || '匿名用户' }}</a-descriptions-item>
          <a-descriptions-item label="客户端环境">
            <span class="mono">{{ clientDetail.appVersion || '—' }} · {{ clientDetail.platform || '—' }} · {{ clientDetail.arch || '—' }}</span>
          </a-descriptions-item>
          <a-descriptions-item label="日志数量">{{ clientDetail.logCount }}</a-descriptions-item>
          <a-descriptions-item label="来源 IP"><IpAddressCell :value="clientDetail.ip" /></a-descriptions-item>
          <a-descriptions-item label="User-Agent"><span class="breakable">{{ clientDetail.userAgent || '—' }}</span></a-descriptions-item>
          <a-descriptions-item label="上报时间">{{ formatTime(clientDetail.createdAt) }}</a-descriptions-item>
        </a-descriptions>

        <h4 class="detail-title">日志内容</h4>
        <div v-if="clientDetail.logs.length" class="client-log-list">
          <article v-for="entry in clientDetail.logs" :key="`${entry.id}-${entry.createdAt}`" class="client-log-entry">
            <div class="client-log-head">
              <a-tag>{{ entry.type }}</a-tag>
              <span class="muted">{{ formatTime(entry.createdAt) }}</span>
            </div>
            <div v-if="entry.target" class="client-log-target"><span>目标：</span>{{ entry.target }}</div>
            <pre v-if="entry.detail" class="client-log-detail">{{ entry.detail }}</pre>
          </article>
        </div>
        <a-empty v-else description="暂无日志内容" />
      </template>
    </a-spin>
  </a-drawer>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.search {
  width: 260px;
}

.type-select {
  width: 140px;
}

.detail-cell {
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.avatar-target {
  display: block;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  object-fit: cover;
}

.alert {
  margin-bottom: 12px;
}

.confirm {
  margin: 0;
}

.confirm strong {
  font-weight: 500;
}

.card-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
}

.detail-title {
  margin: 22px 0 12px;
  font-size: 15px;
}

.breakable {
  word-break: break-all;
}

.client-log-list {
  display: grid;
  gap: 10px;
}

.client-log-entry {
  padding: 12px;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  background: #fafafa;
}

.client-log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.client-log-target {
  margin-bottom: 6px;
  color: rgba(0, 0, 0, 0.65);
  word-break: break-all;
}

.client-log-detail {
  margin: 0;
  padding: 8px;
  overflow: auto;
  border-radius: 4px;
  background: #fff;
  white-space: pre-wrap;
  word-break: break-word;
  font: inherit;
  font-size: 12px;
}

/* ---------- 手机端卡片 ---------- */

.card-type {
  margin-inline-end: 6px;
}

.card-user {
  font-weight: 600;
}

.card-time {
  font-size: 12px;
  white-space: nowrap;
}

@media (max-width: 767.98px) {
  /* 搜索框与类型选择各占整行：并排的话 260 + 140 已经超过 390px 的可用宽度。
     直接改成纵向，不指望靠 wrap 撞行。 */
  .toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .search,
  .type-select {
    width: 100%;
  }
}
</style>
